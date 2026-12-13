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
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
  const exts = process.platform === 'win32' ? ['.exe'] : ['', '.sh', '.x86_64'];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (process.platform === 'win32' && !lower.endsWith('.exe')) continue;
    if (process.platform !== 'win32' && (lower.endsWith('.so') || lower.endsWith('.dll'))) continue;
    if (exts.some((ext) => lower.endsWith(ext)) || !entry.name.includes('.')) {
      return join(dir, entry.name);
    }
  }
  return null;
}

/** Parse a .desktop file into { name, exec, categories } or null. */
export function parseDesktopFile(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const get = (key) => {
    const match = text.match(new RegExp(`^${key}=([^\\n]+)`, 'm'));
    return match ? match[1].trim() : null;
  };
  const name = get('Name');
  const exec = get('Exec');
  if (!name || !exec) return null;
  const categories = (get('Categories') || '').split(';').filter(Boolean);
  return { name, exec: exec.split(/\s+/)[0], categories };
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
        executable: execPath
      });
    }
  }
  return games;
}

/** Resolve an Exec token to a real file: absolute path, or on PATH. */
export function resolveExecutable(execToken) {
  if (!execToken) return null;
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
  const pathDirs = (process.env.PATH || '').split(separator);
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
    if (!byId.has(game.id)) byId.set(game.id, game);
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
export function launchGame(games, id) {
  if (typeof id !== 'string' || !GAME_ID_RE.test(id)) {
    return { success: false, error: 'Invalid game id' };
  }
  const game = (games || []).find((g) => g.id === id);
  if (!game) return { success: false, error: `Unknown game: ${id}` };
  if (!game.executable) {
    return { success: false, error: `No executable found for ${game.name} — cannot launch it` };
  }
  // The executable came from our own scan, never from the request.
  const resolved = resolve(game.executable);
  try {
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      return { success: false, error: `Executable no longer exists: ${game.name}` };
    }
  } catch {
    return { success: false, error: `Executable no longer exists: ${game.name}` };
  }
  const child = execFile(resolved, [], {
    detached: true,
    stdio: 'ignore',
    cwd: dirname(resolved)
  });
  child.unref();
  return { success: true, game: game.name, message: `Launched ${game.name}` };
}

export default scanGames;
