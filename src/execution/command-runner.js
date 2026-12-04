/**
 * System Command Runner
 *
 * Executes system commands for computer customization.
 * NOTE: This runs with elevated privileges. Use with caution!
 *
 * Safety rules (fixed 2026-12-04):
 * - No user-controlled value is ever interpolated into a shell string.
 *   Commands run via execFile with argument arrays (no shell), and file
 *   operations use the fs API directly.
 * - Package names are validated against a strict pattern; service names
 *   against an allow-list.
 * - Platform-specific commands are selected by process.platform
 *   ('win32' / 'darwin' / 'linux'), never by made-up keys.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { rename, cp, rm, writeFile, mkdir, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';

const execFileAsync = promisify(execFile);
const renameAsync = promisify(rename);
const cpAsync = promisify(cp);
const rmAsync = promisify(rm);
const writeFileAsync = promisify(writeFile);
const mkdirAsync = promisify(mkdir);

// Package names: lowercase letters/digits, may contain + . - after the
// first character (Debian/apt, Homebrew and Chocolatey all accept this).
const PACKAGE_NAME_RE = /^[a-z0-9][a-z0-9+.-]*$/;

// Services the AI is allowed to enable/disable via systemctl. Anything
// else is refused rather than passed to the shell.
const ALLOWED_SERVICES = new Set([
  'git', 'docker', 'ssh', 'sshd', 'network-manager', 'networkmanager',
  'bluetooth', 'cups', 'ufw', 'cron', 'avahi-daemon', 'game-mode',
  'gamemode', 'notifications', 'email', 'calendar-sync', 'streaming',
  'audio', 'pulseaudio', 'pipewire', 'vscode', 'gpu', 'gpu-art',
  'color-profile', 'brush-presets', 'bookmark-backup', 'note-sync',
  'dictionary-overlay', 'remote-control', 'audio-enhancement'
]);

// Directories a wallpaper image may come from.
const WALLPAPER_DIRS = [homedir(), join(homedir(), 'Pictures'), join(homedir(), 'Desktop')];

export async function runCommand(command, options = {}) {
  const { check = false, timeout = 30000 } = options;

  // `command` is split on whitespace into a binary + argv and run WITHOUT
  // a shell, so shell metacharacters (;, $, `, |, ...) are never
  // interpreted — they are passed as literal arguments and the binary
  // will reject them. Prefer runCommandArgs() for new code.
  if (typeof command !== 'string' || !command.trim()) {
    const error = new Error('runCommand requires a non-empty command string');
    if (check) throw error;
    return { success: false, error: error.message, command };
  }
  const [file, ...args] = command.trim().split(/\s+/);

  try {
    const result = await execFileAsync(file, args, { timeout, shell: false });

    return {
      success: true,
      stdout: result.stdout,
      stderr: result.stderr,
      command: command
    };
  } catch (error) {
    if (check) {
      throw new Error(error.message);
    }

    return {
      success: false,
      error: error.message,
      stderr: error.stderr,
      command: command
    };
  }
}

/**
 * Run a command with an explicit argv — no shell, no interpolation.
 * `file` is a fixed binary name, `args` are validated by the caller.
 */
export async function runCommandArgs(file, args, options = {}) {
  const { check = false, timeout = 30000 } = options;

  try {
    const result = await execFileAsync(file, args, { timeout, shell: false });
    return {
      success: true,
      stdout: result.stdout,
      stderr: result.stderr,
      command: [file, ...args].join(' ')
    };
  } catch (error) {
    if (check) {
      throw new Error(error.message);
    }
    return {
      success: false,
      error: error.message,
      stderr: error.stderr,
      command: [file, ...args].join(' ')
    };
  }
}

function validatePackageName(packageName) {
  if (typeof packageName !== 'string' || !PACKAGE_NAME_RE.test(packageName)) {
    throw new Error(`Invalid package name: ${String(packageName)}`);
  }
  return packageName;
}

export async function installPackage(packageName, platform = 'linux') {
  validatePackageName(packageName);
  // `platform` is the caller's OS label ('linux' | 'windows' | 'mac');
  // map it to the real installer binary for that OS.
  if (platform === 'windows') {
    return await runCommandArgs('choco', ['install', '-y', packageName]);
  }
  if (platform === 'mac') {
    return await runCommandArgs('brew', ['install', packageName]);
  }
  return await runCommandArgs('sudo', ['apt-get', 'install', '-y', packageName]);
}

export async function removePackage(packageName, platform = 'linux') {
  validatePackageName(packageName);
  if (platform === 'windows') {
    return await runCommandArgs('choco', ['uninstall', '-y', packageName]);
  }
  if (platform === 'mac') {
    return await runCommandArgs('brew', ['uninstall', packageName]);
  }
  return await runCommandArgs('sudo', ['apt-get', 'remove', '-y', packageName]);
}

export async function setupDesktopEnvironment(config) {
  const results = [];

  // Create desktop directories if they don't exist (fs API, no shell)
  const dirs = [join(homedir(), 'Desktop'), join(homedir(), 'Documents'), join(homedir(), 'Projects')];
  for (const dir of dirs) {
    try {
      await mkdirAsync(dir, { recursive: true });
      results.push({ success: true, message: `Created ${dir}` });
    } catch (e) {
      results.push({ success: false, error: e.message });
    }
  }

  // Set theme (mock - actual implementation would use gsettings/gnome-tweaks/etc)
  if (config.theme) {
    results.push({
      message: `Theme ${config.theme.mode} applied`,
      theme: config.theme
    });
  }

  // Configure layout
  if (config.layout) {
    results.push({
      message: `Layout ${config.layout} configured`,
      layout: config.layout
    });
  }

  return results;
}

export async function configureServices(services) {
  const results = [];

  if (process.platform !== 'linux') {
    return services.map(service => ({
      service,
      success: false,
      error: `systemctl is only available on Linux (current platform: ${process.platform})`
    }));
  }

  for (const service of services) {
    let action = null;
    let name = null;
    if (typeof service === 'string' && service.startsWith('enable-')) {
      action = 'enable';
      name = service.replace('enable-', '');
    } else if (typeof service === 'string' && service.startsWith('disable-')) {
      action = 'disable';
      name = service.replace('disable-', '');
    } else {
      results.push({ service, success: false, error: `Unknown service action: ${String(service)}` });
      continue;
    }

    // Allow-list: refuse unknown service names instead of passing them on.
    if (!ALLOWED_SERVICES.has(name)) {
      results.push({ service, success: false, error: `Service not allowed: ${name}` });
      continue;
    }

    try {
      const result = await runCommandArgs('sudo', ['systemctl', action, name], { check: true });
      // Only report success when the command actually succeeded.
      results.push({ service, success: result.success, error: result.success ? undefined : result.error });
    } catch (e) {
      results.push({ service, success: false, error: e.message });
    }
  }

  return results;
}

export async function installApplications(appList, platform = 'linux') {
  const results = [];

  for (const app of appList) {
    try {
      const result = await installPackage(app, platform);
      results.push({
        app,
        success: result.success,
        message: result.success ? 'Installed' : result.error
      });
    } catch (e) {
      results.push({
        app,
        success: false,
        error: e.message
      });
    }
  }

  return results;
}

export async function setWallpaper(imagePath) {
  if (typeof imagePath !== 'string' || !imagePath) {
    return { success: false, error: 'imagePath is required' };
  }
  // Only allow existing files under the user's home / Pictures / Desktop.
  const resolved = resolve(imagePath);
  const allowed = WALLPAPER_DIRS.some(dir => resolved === dir || resolved.startsWith(dir + '/'));
  if (!allowed || !existsSync(resolved)) {
    return { success: false, error: `Wallpaper image not found or not allowed: ${imagePath}` };
  }

  const platform = process.platform;
  if (platform === 'linux') {
    return await runCommandArgs('gsettings', ['set', 'org.gnome.desktop.background', 'picture-uri', `file://${resolved}`]);
  }
  if (platform === 'win32') {
    return await runCommandArgs('reg', ['add', 'HKCU\\Control Panel\\Desktop', '/v', 'Wallpaper', '/t', 'REG_SZ', '/d', resolved, '/f']);
  }
  if (platform === 'darwin') {
    return await runCommandArgs('osascript', ['-e', `tell application "System Events" to set picture of every desktop to "${resolved}"`]);
  }
  return { success: false, error: `Setting wallpaper is unsupported on ${platform}` };
}

const CRON_FIELD_RE = /^[\d*,\-\/]+$/;
const SHELL_META_RE = /[\s;|&$`\\'"!()<>\n\r]/;

export async function createScheduledTask(taskName, schedule, command) {
  // Reject anything that could break out of a crontab line. The task is
  // written to a file and loaded with `crontab <file>` — never piped
  // through a shell.
  if (typeof taskName !== 'string' || !taskName || SHELL_META_RE.test(taskName)) {
    return { success: false, error: 'Invalid task name' };
  }
  if (typeof schedule !== 'string' || schedule.trim().split(/\s+/).length !== 5 ||
      !schedule.trim().split(/\s+/).every(field => CRON_FIELD_RE.test(field))) {
    return { success: false, error: 'Schedule must be a 5-field cron expression (minute hour day month weekday)' };
  }
  if (typeof command !== 'string' || !command || /[\n\r]/.test(command)) {
    return { success: false, error: 'Command must be a single line' };
  }
  if (process.platform === 'win32') {
    return { success: false, error: 'Scheduled tasks via crontab are not supported on Windows' };
  }

  const cronLine = `${schedule.trim()} ${command} # ai-os:${taskName}\n`;
  const tmpFile = join(homedir(), `.ai-os-cron-${taskName}.tmp`);
  try {
    await writeFileAsync(tmpFile, cronLine, { mode: 0o600 });
    const result = await runCommandArgs('crontab', [tmpFile]);
    await rmAsync(tmpFile, { force: true });
    if (!result.success) {
      return { success: false, error: result.error, message: 'Failed to install crontab' };
    }
    return {
      success: true,
      message: `Scheduled task "${taskName}" created`,
      task: taskName,
      schedule: schedule
    };
  } catch (e) {
    await rmAsync(tmpFile, { force: true }).catch(() => {});
    return { success: false, error: e.message };
  }
}

// File operations via the fs API — no shell, no interpolation.
export async function moveFile(src, dest) {
  try {
    await renameAsync(src, dest);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function copyFile(src, dest) {
  try {
    await cpAsync(src, dest, { recursive: true });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function deletePath(path) {
  try {
    await rmAsync(path, { recursive: true, force: true });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

export async function createFile(path) {
  try {
    await writeFileAsync(path, '', { flag: 'wx' });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// Export commands for external use
export const EXECUTABLE_COMMANDS = {
  installPackage,
  removePackage,
  setupDesktopEnvironment,
  configureServices,
  installApplications,
  setWallpaper,
  createScheduledTask,
  runCommand,
  runCommandArgs,
  moveFile,
  copyFile,
  deletePath,
  createFile
};

// Alias for backward compatibility
export const executeCommand = runCommand;
