/**
 * =====================================================================
 * ⚠️  LATENT MODULE — NOT WIRED INTO THE LIVE SERVER. DO NOT EXPOSE. ⚠️
 * =====================================================================
 * Nothing in the live server imports this file (verified by grep
 * 2026-12-14: no importers in src/ or tests/). It must NOT be exposed
 * to chat, the HTTP API, plugins, or any other caller-supplied input
 * without a fresh auth + allowlist review: several functions here can
 * install packages, toggle services, schedule cron jobs, and move or
 * delete files in the user's home directory. Wiring it up casually
 * would turn any prompt-injection / unauthenticated-request bug into
 * local code execution and data loss.
 *
 * Hardening applied 2026-12-14 (while it stays latent):
 * - DELETED the generic arbitrary-execution surface: `runCommand`,
 *   `runCommandArgs`, and the `executeCommand` alias are gone. They
 *   executed any caller-supplied binary, were imported nowhere, and
 *   duplicated what the named, allowlisted functions below already do
 *   internally. Internal commands now go through the unexported
 *   runFixed() with fixed binary names and argv arrays (no shell, no
 *   string interpolation of user-controlled values).
 * - File operations are confined to the user's home directory with
 *   realpath/symlink resolution: traversal, symlink escapes, the home
 *   root itself, system paths, and credential dirs (~/.ssh etc.) are
 *   refused. Well-known top-level dirs (~/Documents, ...) cannot be
 *   recursively deleted, and move/copy refuse to overwrite.
 * - createScheduledTask MERGES into the existing crontab (preserving
 *   unrelated entries, replacing only its own `# ai-os:<name>` line)
 *   instead of replacing the whole crontab. If the existing crontab
 *   cannot be read for a reason other than "no crontab", it refuses
 *   rather than clobbering unknown entries. NOTE: a cron command is
 *   still arbitrary shell by design — that is exactly why this module
 *   must stay unwired without review.
 * - sudo is never invoked by surprise: installPackage/removePackage
 *   (apt) and configureServices (systemctl) refuse on Linux unless the
 *   caller explicitly passes { allowSudo: true }. (Chocolatey on
 *   Windows may itself require an elevated terminal; Homebrew does
 *   not use sudo.)
 * - setupDesktopEnvironment labels theme/layout as not-implemented /
 *   plan-only instead of reporting fake success.
 * - setWallpaper resolves symlinks, checks containment with
 *   path.relative (separator-correct on win32), refuses quote/control
 *   characters, and on macOS passes the path to osascript as an argv
 *   item instead of interpolating it into an AppleScript string.
 * - Package names keep their strict pattern; service names keep their
 *   allowlist. Unknown platforms are refused instead of defaulting to
 *   the Linux/sudo path.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, realpathSync } from 'node:fs';
import { rename, cp, rm, writeFile, mkdir, realpath, lstat, stat } from 'node:fs/promises';
import { join, resolve, dirname, basename, relative, isAbsolute, sep } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

const execFileAsync = promisify(execFile);

// Package names: lowercase letters/digits, may contain + . - after the
// first character (Debian/apt, Homebrew and Chocolatey all accept this).
const PACKAGE_NAME_RE = /^[a-z0-9][a-z0-9+.-]*$/;

// Services allowed to be enabled/disabled via systemctl. Anything else
// is refused rather than passed on.
const ALLOWED_SERVICES = new Set([
  'git', 'docker', 'ssh', 'sshd', 'network-manager', 'networkmanager',
  'bluetooth', 'cups', 'ufw', 'cron', 'avahi-daemon', 'game-mode',
  'gamemode', 'notifications', 'email', 'calendar-sync', 'streaming',
  'audio', 'pulseaudio', 'pipewire', 'vscode', 'gpu', 'gpu-art',
  'color-profile', 'brush-presets', 'bookmark-backup', 'note-sync',
  'dictionary-overlay', 'remote-control', 'audio-enhancement'
]);

// Home subdirectories file operations must never touch.
const SENSITIVE_HOME_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.kube', '.azure', '.gcloud']);

// Well-known top-level home dirs that must not be recursively deleted
// (deleting files *inside* them is still allowed).
const PROTECTED_TOP_LEVEL = new Set([
  'Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos',
  'Projects', '.config', '.local'
]);

const WALLPAPER_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);

/**
 * Internal only — deliberately NOT exported. Runs a FIXED binary with
 * an argv array, no shell. Callers in this file validate every
 * user-controlled argument before it reaches here.
 */
async function runFixed(file, args, { timeout = 30000 } = {}) {
  try {
    const result = await execFileAsync(file, args, { timeout, shell: false });
    return { success: true, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return { success: false, error: error.message, stderr: error.stderr || '' };
  }
}

// ---------------------------------------------------------------------
// Home-directory path confinement
// ---------------------------------------------------------------------

/** True when `child` is strictly inside `parent` (separator-correct). */
function isInside(child, parent) {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function homeRealPath() {
  try {
    return realpathSync(homedir());
  } catch {
    return resolve(homedir());
  }
}

/**
 * Validate a caller-supplied path for a file operation.
 *
 * Rules: must be a non-empty string without NUL/control characters;
 * relative paths resolve against the home directory; the lexical path
 * AND its realpath (nearest existing ancestor for not-yet-existing
 * leaves, so symlinked ancestors cannot escape) must lie strictly
 * inside home; the home root itself, system paths, and credential
 * dirs are refused; a symlinked leaf is refused unless
 * allowSymlinkLeaf is set (wallpaper), because acting on the link
 * target instead of the link is a nasty surprise for delete/move.
 *
 * Returns { ok: true, path } with the realpath-resolved target, or
 * { ok: false, error }.
 */
async function validateHomePath(input, { mustExist = false, allowSymlinkLeaf = false } = {}) {
  if (typeof input !== 'string' || !input || /[\0-\x1f\x7f]/.test(input)) {
    return { ok: false, error: 'Path must be a non-empty string without control characters' };
  }
  const homeLexical = resolve(homedir());
  const homeReal = homeRealPath();
  const lexical = isAbsolute(input) ? resolve(input) : resolve(homeLexical, input);

  if (lexical === homeLexical || lexical === homeReal) {
    return { ok: false, error: 'Refusing to operate on the home directory itself' };
  }
  if (!isInside(lexical, homeLexical) && !isInside(lexical, homeReal)) {
    return { ok: false, error: `Path is outside the home directory: ${input}` };
  }
  const lexicalRel = isInside(lexical, homeLexical)
    ? relative(homeLexical, lexical)
    : relative(homeReal, lexical);
  if (SENSITIVE_HOME_DIRS.has(lexicalRel.split(sep)[0])) {
    return { ok: false, error: `Refusing to operate inside a credential directory: ${input}` };
  }

  if (!allowSymlinkLeaf) {
    try {
      const leaf = await lstat(lexical);
      if (leaf.isSymbolicLink()) {
        return { ok: false, error: `Refusing to operate on a symlink: ${input}` };
      }
    } catch { /* does not exist yet — handled by ancestor walk below */ }
  }

  // Resolve the nearest existing ancestor so symlinks anywhere in the
  // chain are followed before the containment check.
  let cursor = lexical;
  const suffix = [];
  let ancestorReal = null;
  for (;;) {
    try {
      ancestorReal = await realpath(cursor);
      break;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) {
        return { ok: false, error: `Path does not exist: ${input}` };
      }
      suffix.unshift(basename(cursor));
      cursor = parent;
    }
  }
  if (mustExist && suffix.length > 0) {
    return { ok: false, error: `Path does not exist: ${input}` };
  }
  if (ancestorReal === homeReal && suffix.length === 0) {
    return { ok: false, error: 'Refusing to operate on the home directory itself' };
  }
  if (ancestorReal !== homeReal && !isInside(ancestorReal, homeReal)) {
    return { ok: false, error: `Path escapes the home directory via a symlink: ${input}` };
  }
  const finalPath = suffix.length ? join(ancestorReal, ...suffix) : ancestorReal;
  const finalRel = relative(homeReal, finalPath);
  if (SENSITIVE_HOME_DIRS.has(finalRel.split(sep)[0])) {
    return { ok: false, error: `Refusing to operate inside a credential directory: ${input}` };
  }
  return { ok: true, path: finalPath, relative: finalRel };
}

// ---------------------------------------------------------------------
// Packages / services (allowlisted; sudo only on explicit opt-in)
// ---------------------------------------------------------------------

function validatePackageName(packageName) {
  if (typeof packageName !== 'string' || !PACKAGE_NAME_RE.test(packageName)) {
    throw new Error(`Invalid package name: ${String(packageName)}`);
  }
  return packageName;
}

const SUDO_REFUSAL =
  'Refusing to run sudo implicitly. Pass { allowSudo: true } only from a ' +
  'reviewed, authenticated code path that the user explicitly approved.';

export async function installPackage(packageName, platform = 'linux', options = {}) {
  validatePackageName(packageName);
  // `platform` is the caller's OS label ('linux' | 'windows' | 'mac').
  if (platform === 'windows') {
    // Chocolatey may itself require an elevated terminal; we never elevate.
    return runFixed('choco', ['install', '-y', packageName]);
  }
  if (platform === 'mac') {
    return runFixed('brew', ['install', packageName]);
  }
  if (platform === 'linux') {
    if (options.allowSudo !== true) return { success: false, error: SUDO_REFUSAL };
    return runFixed('sudo', ['apt-get', 'install', '-y', packageName]);
  }
  return { success: false, error: `Unknown platform: ${String(platform)}` };
}

export async function removePackage(packageName, platform = 'linux', options = {}) {
  validatePackageName(packageName);
  if (platform === 'windows') {
    return runFixed('choco', ['uninstall', '-y', packageName]);
  }
  if (platform === 'mac') {
    return runFixed('brew', ['uninstall', packageName]);
  }
  if (platform === 'linux') {
    if (options.allowSudo !== true) return { success: false, error: SUDO_REFUSAL };
    return runFixed('sudo', ['apt-get', 'remove', '-y', packageName]);
  }
  return { success: false, error: `Unknown platform: ${String(platform)}` };
}

export async function installApplications(appList, platform = 'linux', options = {}) {
  if (!Array.isArray(appList)) {
    return [{ success: false, error: 'appList must be an array' }];
  }
  const results = [];
  for (const app of appList) {
    try {
      const result = await installPackage(app, platform, options);
      results.push({
        app,
        success: result.success,
        message: result.success ? 'Installed' : result.error
      });
    } catch (e) {
      results.push({ app, success: false, error: e.message });
    }
  }
  return results;
}

export async function configureServices(services, options = {}) {
  if (!Array.isArray(services)) {
    return [{ success: false, error: 'services must be an array' }];
  }
  if (process.platform !== 'linux') {
    return services.map(service => ({
      service,
      success: false,
      error: `systemctl is only available on Linux (current platform: ${process.platform})`
    }));
  }

  const results = [];
  for (const service of services) {
    let action = null;
    let name = null;
    if (typeof service === 'string' && service.startsWith('enable-')) {
      action = 'enable';
      name = service.slice('enable-'.length);
    } else if (typeof service === 'string' && service.startsWith('disable-')) {
      action = 'disable';
      name = service.slice('disable-'.length);
    } else {
      results.push({ service, success: false, error: `Unknown service action: ${String(service)}` });
      continue;
    }

    if (!ALLOWED_SERVICES.has(name)) {
      results.push({ service, success: false, error: `Service not allowed: ${name}` });
      continue;
    }
    if (options.allowSudo !== true) {
      results.push({ service, success: false, error: SUDO_REFUSAL });
      continue;
    }

    const result = await runFixed('sudo', ['systemctl', action, name]);
    results.push({ service, success: result.success, error: result.success ? undefined : result.error });
  }
  return results;
}

// ---------------------------------------------------------------------
// Desktop setup / wallpaper
// ---------------------------------------------------------------------

export async function setupDesktopEnvironment(config = {}) {
  const results = [];
  const cfg = config && typeof config === 'object' ? config : {};

  // Create desktop directories if they don't exist (fs API, no shell).
  // Report honestly whether each already existed.
  const dirs = [join(homedir(), 'Desktop'), join(homedir(), 'Documents'), join(homedir(), 'Projects')];
  for (const dir of dirs) {
    try {
      const existed = existsSync(dir);
      await mkdir(dir, { recursive: true });
      results.push({ success: true, message: existed ? `Already exists: ${dir}` : `Created ${dir}` });
    } catch (e) {
      results.push({ success: false, error: e.message });
    }
  }

  // Theme/layout are NOT implemented here. Say so plainly — never
  // report them as applied/configured.
  if (cfg.theme) {
    results.push({
      success: false,
      implemented: false,
      status: 'not-implemented',
      message: 'Theme not applied: setupDesktopEnvironment has no theme backend (plan-only). ' +
        'Use the dashboard theme system instead.',
      theme: cfg.theme
    });
  }
  if (cfg.layout) {
    results.push({
      success: false,
      implemented: false,
      status: 'not-implemented',
      message: 'Layout not configured: setupDesktopEnvironment has no layout backend (plan-only). ' +
        'Use the dashboard layout system instead.',
      layout: cfg.layout
    });
  }
  return results;
}

export async function setWallpaper(imagePath) {
  if (typeof imagePath !== 'string' || !imagePath) {
    return { success: false, error: 'imagePath is required' };
  }
  // Defense in depth against AppleScript/shell quote injection: the
  // path is passed as argv everywhere, but a quote or control
  // character in a wallpaper filename is refused outright.
  if (/["\0-\x1f\x7f]/.test(imagePath)) {
    return { success: false, error: 'Wallpaper path contains disallowed characters (quote/control)' };
  }
  // Only existing image files inside the home directory, with
  // symlinks resolved before the containment check (a symlink inside
  // home pointing outside is refused). Containment uses
  // path.relative, so it is separator-correct on win32 too.
  const validated = await validateHomePath(imagePath, { mustExist: true, allowSymlinkLeaf: true });
  if (!validated.ok) {
    return { success: false, error: `Wallpaper image not found or not allowed: ${imagePath} (${validated.error})` };
  }
  const resolved = validated.path;
  const dot = resolved.lastIndexOf('.');
  const ext = dot === -1 ? '' : resolved.slice(dot).toLowerCase();
  if (!WALLPAPER_EXTENSIONS.has(ext)) {
    return { success: false, error: `Wallpaper must be an image file (${[...WALLPAPER_EXTENSIONS].join(' ')}): ${imagePath}` };
  }
  try {
    if (!(await stat(resolved)).isFile()) {
      return { success: false, error: `Wallpaper path is not a file: ${imagePath}` };
    }
  } catch (e) {
    return { success: false, error: e.message };
  }

  const platform = process.platform;
  if (platform === 'linux') {
    return runFixed('gsettings', [
      'set', 'org.gnome.desktop.background', 'picture-uri', pathToFileURL(resolved).href
    ]);
  }
  if (platform === 'win32') {
    return runFixed('reg', ['add', 'HKCU\\Control Panel\\Desktop', '/v', 'Wallpaper', '/t', 'REG_SZ', '/d', resolved, '/f']);
  }
  if (platform === 'darwin') {
    // Path travels as an argv item (`item 1 of argv`), never
    // interpolated into the AppleScript source.
    return runFixed('osascript', [
      '-e', 'on run argv',
      '-e', 'tell application "System Events" to set picture of every desktop to POSIX file (item 1 of argv)',
      '-e', 'end run',
      resolved
    ]);
  }
  return { success: false, error: `Setting wallpaper is unsupported on ${platform}` };
}

// ---------------------------------------------------------------------
// Scheduled tasks (merge into crontab, never clobber it)
// ---------------------------------------------------------------------

const CRON_FIELD_RE = /^[\d*,\-\/]+$/;
const TASK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * Merge one ai-os cron line into existing crontab content: every
 * unrelated line (comments, blanks, other jobs) is preserved verbatim;
 * only a previous line carrying the same `# ai-os:<taskName>` marker
 * is replaced. Exported for tests.
 */
export function mergeCrontab(existing, taskName, cronLine) {
  const marker = ` # ai-os:${taskName}`;
  const kept = String(existing || '')
    .split('\n')
    .filter(line => !line.endsWith(marker));
  // Drop trailing blank lines so we don't accumulate them on each merge.
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  kept.push(cronLine.replace(/\n$/, ''));
  return kept.join('\n') + '\n';
}

export async function createScheduledTask(taskName, schedule, command) {
  if (typeof taskName !== 'string' || !TASK_NAME_RE.test(taskName)) {
    return { success: false, error: 'Invalid task name (letters, digits, - and _ only)' };
  }
  if (typeof schedule !== 'string' || schedule.trim().split(/\s+/).length !== 5 ||
      !schedule.trim().split(/\s+/).every(field => CRON_FIELD_RE.test(field))) {
    return { success: false, error: 'Schedule must be a 5-field cron expression (minute hour day month weekday)' };
  }
  // Single line, and no `%`: cron turns an unescaped % into a newline
  // fed to the command's stdin, which would smuggle a second command.
  if (typeof command !== 'string' || !command.trim() || /[\n\r%]/.test(command)) {
    return { success: false, error: 'Command must be a single line without %' };
  }
  if (process.platform === 'win32') {
    return { success: false, error: 'Scheduled tasks via crontab are not supported on Windows' };
  }

  // Read the existing crontab first and MERGE. The old code installed
  // a one-line crontab, silently deleting every existing job.
  const existingResult = await runFixed('crontab', ['-l']);
  let existing = '';
  if (existingResult.success) {
    existing = existingResult.stdout;
  } else if (/no crontab/i.test(`${existingResult.stderr} ${existingResult.error}`)) {
    existing = '';
  } else {
    return {
      success: false,
      error: `Could not read existing crontab (${existingResult.error}); ` +
        'refusing to install, so existing jobs are not clobbered'
    };
  }

  const cronLine = `${schedule.trim()} ${command.trim()} # ai-os:${taskName}`;
  const merged = mergeCrontab(existing, taskName, cronLine);
  const tmpFile = join(
    homedir(),
    `.ai-os-cron-${taskName}-${process.pid}-${randomBytes(6).toString('hex')}.tmp`
  );
  try {
    await writeFile(tmpFile, merged, { mode: 0o600, flag: 'wx' });
    const result = await runFixed('crontab', [tmpFile]);
    if (!result.success) {
      return { success: false, error: result.error, message: 'Failed to install crontab' };
    }
    return {
      success: true,
      message: `Scheduled task "${taskName}" created (merged into existing crontab; other entries preserved)`,
      task: taskName,
      schedule: schedule.trim()
    };
  } catch (e) {
    return { success: false, error: e.message };
  } finally {
    await rm(tmpFile, { force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------
// File operations (home-confined, symlink-checked; see validateHomePath)
// ---------------------------------------------------------------------

export async function moveFile(src, dest) {
  const from = await validateHomePath(src, { mustExist: true });
  if (!from.ok) return { success: false, error: from.error };
  const to = await validateHomePath(dest);
  if (!to.ok) return { success: false, error: to.error };
  if (existsSync(to.path)) {
    return { success: false, error: `Destination already exists (refusing to overwrite): ${dest}` };
  }
  try {
    await rename(from.path, to.path);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function copyFile(src, dest) {
  const from = await validateHomePath(src, { mustExist: true });
  if (!from.ok) return { success: false, error: from.error };
  const to = await validateHomePath(dest);
  if (!to.ok) return { success: false, error: to.error };
  if (existsSync(to.path)) {
    return { success: false, error: `Destination already exists (refusing to overwrite): ${dest}` };
  }
  if (to.path === from.path || isInside(to.path, from.path)) {
    return { success: false, error: 'Destination is inside the source (refusing recursive copy into itself)' };
  }
  try {
    // dereference:false (default) copies symlinks as links rather than
    // following them out of the home directory.
    await cp(from.path, to.path, { recursive: true, dereference: false, errorOnExist: true, force: false });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function deletePath(path) {
  const target = await validateHomePath(path, { mustExist: true });
  if (!target.ok) return { success: false, error: target.error };
  const segments = target.relative.split(sep).filter(Boolean);
  if (segments.length === 1 && PROTECTED_TOP_LEVEL.has(segments[0])) {
    return {
      success: false,
      error: `Refusing to recursively delete a well-known home directory: ${path}`
    };
  }
  try {
    await rm(target.path, { recursive: true, force: false });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function createFile(path) {
  const target = await validateHomePath(path);
  if (!target.ok) return { success: false, error: target.error };
  try {
    await writeFile(target.path, '', { flag: 'wx' });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// Named, allowlisted operations only. The generic runCommand /
// runCommandArgs / executeCommand exports were deleted 2026-12-14
// (unused, arbitrary-binary execution). Do NOT dispatch to this map
// from chat/API input — see the header warning.
export const EXECUTABLE_COMMANDS = {
  installPackage,
  removePackage,
  setupDesktopEnvironment,
  configureServices,
  installApplications,
  setWallpaper,
  createScheduledTask,
  moveFile,
  copyFile,
  deletePath,
  createFile
};
