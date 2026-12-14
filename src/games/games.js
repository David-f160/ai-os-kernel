/**
 * Games — find the games actually installed on this machine and launch
 * them from the front screen.
 *
 * Sources (platform-guarded, never crashes when nothing is found):
 * - Steam: <steam>/steamapps/common/<Game> — a folder per installed
 *   game, on Linux (~/.steam/steam, ~/.local/share/Steam), macOS
 *   (~/Library/Application Support/Steam) and Windows (Program Files).
 * - Linux .desktop files: /usr/share/applications and
 *   ~/.local/share/applications, only entries whose Categories include
 *   "Game" and whose Exec points at a real file.
 * - Windows: Start Menu shortcuts are skipped — .lnk is a binary
 *   format we do not parse — so Windows games come from Steam only,
 *   and the API says so honestly.
 *
 * Launching is safe by construction: the only thing ever executed is
 * a path we resolved ourselves from a scanned directory, run with
 * execFile and no shell, detached. A launch request must name a game
 * id from the last scan — never a raw path from the caller.
 */

import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';

const GAME_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/;

function slug(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'game';
}

function steamRoots() {
  const home = homedir();
  const roots = [];
  if (process.platform === 'win32') {
    for (const drive of ['C:', 'D:', 'E:']) {
      roots.push(join(drive, 'Program Files (x86)', 'Steam'));
      roots.push(join(drive, 'Program Files', 'Steam'));
    }
  } else if (process.platform === 'darwin') {
    roots.push(join(home, 'Library', 'Application Support', 'Steam'));
  } else {
    roots.push(join(home, '.steam', 'steam'));
    roots.push(join(home, '.local', 'share', 'Steam'));
    roots.push(join(home, '.steam', 'debian-installation'));
  }
  return roots;
}

/** Extra roots a test (or a user) can point the scanner at. */
export function scanSteamGames(extraRoots = []) {
  const games = [];
  const roots = [...steamRoots(), ...extraRoots];
  for (const root of roots) {
    const common = join(root, 'steamapps', 'common');
    if (!existsSync(common)) continue;
    let entries;
    try {
      entries = readdirSync(common, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = join(common, entry.name);
      // A game folder has something launchable in it — an executable or
      // at least files; empty folders are not games.
      let hasContent = false;
      try {
        hasContent = readdirSync(dir).length > 0;
      } catch {
        hasContent = false;
      }
      if (!hasContent) continue;
      games.push({
        id: `steam-${slug(entry.name)}`,
        name: entry.name,
        source: 'steam',
        path: dir,
        executable: findExecutable(dir)
      });
    }
  }
  return games;
}

/** First plausible executable inside a game folder (best effort). */
function findExecutable(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  // Never the uninstaller / crash handler / redist installer that
  // ships beside the game — clicking a tile must not run those.
  const junk = /^(unins|uninstall|.*crash.*|.*setup.*|.*redist.*|.*prereq.*)/i;
  const folderSlug = slug(basename(dir));
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isFile() || junk.test(entry.name)) continue;
    const lower = entry.name.toLowerCase();
    const full = join(dir, entry.name);
    if (process.platform === 'win32') {
      if (!lower.endsWith('.exe')) continue;
    } else {
      if (lower.endsWith('.so') || lower.endsWith('.dll') || lower.endsWith('.txt') || lower.endsWith('.png') || lower.endsWith('.jpg')) continue;
      const scriptLike = lower.endsWith('.sh') || lower.endsWith('.x86_64');
      let executableBit = false;
      try { accessSync(full, constants.X_OK); executableBit = true; } catch { /* not executable */ }
      if (!scriptLike && !executableBit) continue;
    }
    // Prefer a binary named like the game folder.
    const score = slug(entry.name.replace(/\.[^.]+$/, '')) === folderSlug ? 0 : 1;
    candidates.push({ full, score });
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0]?.full || null;
}

/** Tokenize an Exec line respecting double quotes. */
function tokenizeExec(exec) {
  const tokens = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(exec)) !== null) tokens.push(m[1] ?? m[2]);
  return tokens;
}

/** Parse a .desktop file into { name, exec, args, categories } or null. */
export function parseDesktopFile(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  // Only the [Desktop Entry] section counts — [Desktop Action ...]
  // sections have their own Name/Exec and must not supply values.
  const section = text.split(/^\[/m).find((part) => part.startsWith('Desktop Entry]'));
  if (!section) return null;
  const get = (key) => {
    const match = section.match(new RegExp(`^${key}=([^\\n]+)`, 'm'));
    return match ? match[1].trim() : null;
  };
  const name = get('Name');
  const execLine = get('Exec');
  if (!name || !execLine) return null;
  let tokens = tokenizeExec(execLine);
  // Skip leading `env VAR=value ...` prefixes.
  if (tokens[0] === 'env' || tokens[0]?.endsWith('/env')) {
    tokens = tokens.slice(1);
    while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens = tokens.slice(1);
  }
  if (!tokens.length) return null;
  const [exec, ...rest] = tokens;
  // Strip freedesktop field codes (%U, %f, ...); keep real args.
  const args = rest.filter((a) => !/^%[a-zA-Z]$/.test(a));
  const categories = (get('Categories') || '').split(';').filter(Boolean);
  return { name, exec, args, categories };
}

export function scanDesktopGames(extraDirs = []) {
  if (process.platform === 'darwin') return [];
  const home = homedir();
  const dirs = process.platform === 'win32'
    ? [...extraDirs]
    : ['/usr/share/applications', join(home, '.local', 'share', 'applications'), ...extraDirs];
  const games = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of entries) {
      if (!file.endsWith('.desktop')) continue;
      const parsed = parseDesktopFile(join(dir, file));
      if (!parsed) continue;
      if (!parsed.categories.some((c) => c.toLowerCase() === 'game')) continue;
      // The Exec target must be a real file — a broken shortcut is not a game.
      const execPath = resolveExecutable(parsed.exec);
      if (!execPath) continue;
      games.push({
        id: `desktop-${slug(parsed.name)}`,
        name: parsed.name,
        source: 'desktop',
        path: execPath,
        executable: execPath,
        args: parsed.args || []
      });
    }
  }
  return games;
}

/** Resolve an Exec token to a real file: absolute path, or on PATH. */
export function resolveExecutable(execToken) {
  if (!execToken || typeof execToken !== 'string') return null;
  // A relative path with slashes must not resolve outside PATH/cwd.
  if (execToken.includes('/') && !execToken.startsWith('/')) return null;
  if (execToken.startsWith('/')) {
    try {
      if (existsSync(execToken) && statSync(execToken).isFile()) return execToken;
    } catch {
      return null;
    }
    return null;
  }
  // Bare command name — look on PATH (no shell involved).
  const separator = process.platform === 'win32' ? ';' : ':';
  const pathDirs = (process.env.PATH || '').split(separator).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = join(dir, execToken);
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

/**
 * Scan for installed games. Returns { games, scanned, note }.
 * `games` is de-duplicated by id; `note` is honest about what was
 * (and was not) scanned on this platform.
 */
export function scanGames(options = {}) {
  const steam = scanSteamGames(options.steamRoots || []);
  const desktop = scanDesktopGames(options.desktopDirs || []);
  const byId = new Map();
  for (const game of [...steam, ...desktop]) {
    // Slug collisions ("Game!" vs "Game?") get a suffix instead of
    // one game silently hiding the other.
    let id = game.id;
    let n = 2;
    while (byId.has(id)) id = `${game.id}-${n++}`;
    byId.set(id, { ...game, id });
  }
  const games = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  const notes = [];
  if (process.platform === 'win32') {
    notes.push('Windows: games are found from Steam libraries. Start Menu shortcuts are not parsed.');
  }
  if (games.length === 0) {
    notes.push('No games found — install a game (e.g. via Steam) or add one to a scanned location.');
  }
  return { games, scanned: { steam: steam.length, desktop: desktop.length }, note: notes.join(' ') };
}

/**
 * Launch a game from a previous scan. `games` must be the list returned
 * by scanGames() — the caller supplies an id, never a path. The
 * executable is run detached with execFile (no shell); a game with no
 * detected executable cannot be launched and the caller is told why.
 */
export async function launchGame(games, id) {
  if (typeof id !== 'string' || !GAME_ID_RE.test(id)) {
    return { success: false, error: 'Invalid game id' };
  }
  const game = (games || []).find((g) => g.id === id);
  if (!game) return { success: false, error: `Unknown game: ${id}` };
  if (!game.executable) {
    return { success: false, error: `No executable found for ${game.name} — cannot launch it` };
  }
  const resolved = resolve(game.executable);
  try {
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      return { success: false, error: `Executable no longer exists: ${game.name}` };
    }
  } catch {
    return { success: false, error: `Executable no longer exists: ${game.name}` };
  }
  // Report success only once the process actually spawns — a failed
  // spawn (no exec bit, bad format) must not claim "Launched".
  return new Promise((resolvePromise) => {
    const child = execFile(resolved, Array.isArray(game.args) ? game.args : [], {
      detached: true,
      stdio: 'ignore',
      cwd: dirname(resolved)
    });
    let settled = false;
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      resolvePromise({ success: false, error: `Could not launch ${game.name}: ${error.code || error.message}` });
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolvePromise({ success: true, game: game.name, message: `Launched ${game.name}` });
    });
  });
}

export default scanGames;
