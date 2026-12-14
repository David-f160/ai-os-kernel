/**
 * Music library — real local files, played in the dashboard.
 *
 * Scans one folder (env AI_OS_MUSIC_DIR, default ~/Music) recursively
 * for audio files the browser can play natively: mp3, wav, ogg,
 * flac, m4a. No streaming service, no account, no subscription —
 * just files already on this PC.
 *
 * Safety shape (same as games):
 * - The API only ever exposes a scanned track id, title, relative
 *   folder, format and size. Absolute paths never leave the server,
 *   and a stream request can only name an id from a scan — never a
 *   path, so directory traversal has nothing to traverse.
 * - Symlinks cannot smuggle files in from outside the music folder:
 *   every track's real path must stay inside the folder's real path,
 *   checked at scan time and again when streaming. Symlinked
 *   directories are not descended into at all.
 * - Caps (tracks / depth / entries visited) keep a giant or looping
 *   folder from hanging the dashboard on a weak PC; hitting a cap is
 *   reported as `truncated: true`, not hidden.
 * - Track ids are salted with a per-install secret
 *   (configs/.music-id-salt, owner-only): the stream endpoint cannot
 *   take an auth header from an <audio> element, so the id itself
 *   is the capability — unguessable without the salt, and only
 *   revealed by the authenticated track-list endpoint. (An unsalted
 *   hash of "song.mp3" would be computable by anyone.)
 */

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { homedir as osHomedir } from 'node:os';
import { configsDir } from '../core/config-paths.js';

export const MUSIC_FORMATS = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4'
};

export const MAX_TRACKS = 1000;
export const MAX_DEPTH = 6;
export const MAX_ENTRIES = 10000;
const CACHE_TTL_MS = 30000;

export function musicDirFromEnv(env = process.env) {
  const custom = typeof env.AI_OS_MUSIC_DIR === 'string' && env.AI_OS_MUSIC_DIR.trim()
    ? env.AI_OS_MUSIC_DIR.trim()
    : null;
  return {
    dir: custom || join(osHomedir(), 'Music'),
    source: custom ? 'AI_OS_MUSIC_DIR' : 'default'
  };
}

function trackId(relativePath, idSalt = '') {
  return createHash('sha256').update(idSalt).update('\0').update(relativePath)
    .digest('hex').slice(0, 16);
}

/**
 * Load the per-install track-id salt, creating it on first use.
 * Creation uses the exclusive 'wx' flag so two processes racing on
 * first run keep the winner's salt instead of clobbering it. If the
 * salt file cannot be written (read-only configs), fall back to a
 * per-process random salt: ids still work for this run's list +
 * stream, they just change on restart.
 */
export function loadOrCreateIdSalt(saltPath) {
  const readValid = () => {
    try {
      const value = readFileSync(saltPath, 'utf8').trim();
      return /^[a-f0-9]{32,128}$/.test(value) ? value : null;
    } catch {
      return null;
    }
  };
  const existing = readValid();
  if (existing) return existing;
  const generated = randomBytes(32).toString('hex');
  try {
    mkdirSync(dirname(saltPath), { recursive: true, mode: 0o700 });
    writeFileSync(saltPath, generated + '\n', { mode: 0o600, flag: 'wx' });
    return generated;
  } catch (error) {
    if (error.code === 'EEXIST') return readValid() || generated;
    return generated; // unwritable: per-process salt, still unguessable
  }
}

function isInside(root, candidate) {
  return candidate === root || candidate.startsWith(root + sep);
}

/**
 * Scan the music folder. Returns
 * { available, folderName, source, tracks, truncated, reason }
 * where tracks are API-safe (no absolute paths) and each also
 * carries a server-only `path` the API layer must strip.
 */
export async function scanMusicLibrary({ dir, source = 'default', idSalt = '' } = {}) {
  const folderName = basename(dir) || 'Music';
  let root;
  try {
    root = await realpath(dir);
    if (!(await stat(root)).isDirectory()) throw new Error('not a directory');
  } catch {
    return {
      available: false,
      folderName,
      source,
      tracks: [],
      truncated: false,
      reason: source === 'AI_OS_MUSIC_DIR'
        ? 'The folder set in AI_OS_MUSIC_DIR was not found — check that path, or unset it to use your Music folder'
        : 'No Music folder found on this PC yet — create one and put audio files in it, or set AI_OS_MUSIC_DIR to your music folder'
    };
  }

  const tracks = [];
  const usedIds = new Set();
  let entriesVisited = 0;
  let truncated = false;

  async function walk(current, depth) {
    if (truncated) return;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return; // unreadable subfolder: skip it, keep the rest honest
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      entriesVisited += 1;
      if (entriesVisited > MAX_ENTRIES || tracks.length >= MAX_TRACKS) {
        truncated = true;
        return;
      }
      if (entry.name.startsWith('.')) continue; // hidden files/folders
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(full, depth + 1);
        continue;
      }
      // Symlinked directories are never descended into (loop/escape
      // risk). A symlinked file counts only if its real target is
      // still inside the music folder.
      const isFile = entry.isFile();
      if (!isFile && !entry.isSymbolicLink()) continue;
      const ext = extname(entry.name).toLowerCase();
      if (!Object.hasOwn(MUSIC_FORMATS, ext)) continue;
      let real;
      let info;
      try {
        real = await realpath(full);
        if (!isInside(root, real)) continue;
        info = await stat(real);
      } catch {
        continue;
      }
      if (!info.isFile()) continue;
      const rel = relative(root, real);
      let id = trackId(rel, idSalt);
      let n = 2;
      while (usedIds.has(id)) id = `${trackId(rel, idSalt)}-${n++}`;
      usedIds.add(id);
      const folder = relative(root, current);
      tracks.push({
        id,
        title: basename(entry.name, extname(entry.name)),
        folder: folder === '.' ? '' : folder.split(sep).join('/'),
        format: ext.slice(1),
        sizeBytes: info.size,
        path: real // server-only; stripped before any API response
      });
    }
  }

  await walk(root, 0);
  tracks.sort((a, b) =>
    a.folder.localeCompare(b.folder) || a.title.localeCompare(b.title));
  return { available: true, folderName, source, tracks, truncated, reason: null };
}

/** Strip server-only fields before a track goes over the API. */
export function publicTrack(track) {
  const { id, title, folder, format, sizeBytes } = track;
  return { id, title, folder, format, sizeBytes };
}

/**
 * Cached library: the dashboard list and stream lookups share one
 * scan, refreshed at most every 30s (or on demand), so polling and
 * seeking never re-walk the folder.
 */
export function createMusicLibrary(options = {}) {
  let cache = null;
  let cacheAt = 0;
  let inflight = null;
  // Loaded lazily on first scan so merely constructing the library
  // writes nothing. options.idSalt / idSaltPath exist for tests.
  let idSalt = options.idSalt ?? null;

  async function scan(force = false) {
    if (!force && cache && Date.now() - cacheAt < CACHE_TTL_MS) return cache;
    if (inflight) return inflight;
    if (idSalt === null) {
      idSalt = loadOrCreateIdSalt(options.idSaltPath || join(configsDir(), '.music-id-salt'));
    }
    const { dir, source } = options.dir
      ? { dir: options.dir, source: options.source || 'default' }
      : musicDirFromEnv(options.env || process.env);
    inflight = scanMusicLibrary({ dir, source, idSalt })
      .then((result) => {
        cache = { ...result, rootDir: dir };
        cacheAt = Date.now();
        return cache;
      })
      .finally(() => { inflight = null; });
    return inflight;
  }

  async function list(force = false) {
    const result = await scan(force);
    return {
      available: result.available,
      folderName: result.folderName,
      source: result.source,
      tracks: result.tracks.map(publicTrack),
      truncated: result.truncated,
      reason: result.reason,
      note: result.available && result.tracks.length === 0
        ? 'No music files found yet — put mp3, wav, ogg, flac or m4a files in your music folder and press Refresh'
        : null
    };
  }

  /**
   * Resolve a track id to a streamable file, re-checking at stream
   * time that the real path is still inside the music folder (a
   * file swapped for an escaping symlink after the scan must not
   * become readable). Returns null for anything unknown/unsafe.
   */
  async function resolveTrack(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16}(-\d+)?$/.test(id)) return null;
    let result = await scan(false);
    let track = result.tracks.find((t) => t.id === id);
    if (!track) {
      // Maybe the file appeared after the last scan (or the server
      // just restarted and this id came from an older page load).
      result = await scan(true);
      track = result.tracks.find((t) => t.id === id);
    }
    if (!track) return null;
    try {
      const root = await realpath(result.rootDir);
      const real = await realpath(track.path);
      if (!isInside(root, real)) return null;
      const info = await stat(real);
      if (!info.isFile()) return null;
      return { ...track, path: real, sizeBytes: info.size };
    } catch {
      return null;
    }
  }

  return { list, resolveTrack, scan };
}

/**
 * Parse a single-range `Range: bytes=...` header.
 * Returns { start, end } inclusive, 'unsatisfiable', or null when
 * the header is absent/invalid/multi-range (serve the full file,
 * which HTTP allows).
 */
export function parseRangeHeader(header, size) {
  if (typeof header !== 'string') return null;
  const match = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (match[1] === '' && match[2] === '')) return null;
  if (size === 0) return 'unsatisfiable';
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    if (start > end || start >= size) return 'unsatisfiable';
  }
  return { start, end };
}

/** Stream one resolved track with Range support (seeking works). */
export function streamTrack(req, res, track) {
  const size = track.sizeBytes;
  const contentType = MUSIC_FORMATS[`.${track.format}`] || 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
  // A filename for save-as contexts; quotes/control chars stripped.
  const safeName = `${track.title}.${track.format}`.replace(/["\r\n]/g, '');
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);

  const range = parseRangeHeader(req.headers?.range, size);
  if (range === 'unsatisfiable') {
    res.setHeader('Content-Range', `bytes */${size}`);
    return res.status(416).json({ error: 'Requested range not satisfiable' });
  }
  if (req.method === 'HEAD') {
    res.setHeader('Content-Length', String(size));
    return res.status(200).end();
  }
  if (range) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    res.setHeader('Content-Length', String(range.end - range.start + 1));
  } else {
    res.status(200);
    res.setHeader('Content-Length', String(size));
  }
  const stream = createReadStream(track.path,
    range ? { start: range.start, end: range.end } : {});
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).json({ error: 'Could not read that track' });
    else res.destroy();
  });
  req.on('close', () => stream.destroy());
  return stream.pipe(res);
}
