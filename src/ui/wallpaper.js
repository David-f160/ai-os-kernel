/**
 * Wallpaper — one locally stored background image.
 *
 * The image lives only on this PC: configs/wallpaper/<random-id>.<ext>
 * plus configs/wallpaper.json metadata { id, ext, mime, bytes,
 * updatedAt }. It is never part of a theme export (themes only say
 * background.type: 'image'), never committed (configs/wallpaper/ and
 * configs/wallpaper.json are gitignored), and is served by random id
 * only — a request can never name a filesystem path.
 *
 * Uploads arrive as base64 JSON from the dashboard file picker
 * (which downscales in the browser before uploading; there is no
 * image library on the server, so the server enforces a hard size
 * cap instead of re-encoding). Type is decided by magic bytes, never
 * by the declared mime or a filename: PNG/JPEG/WebP/GIF only. SVG
 * and HTML are rejected outright — they are documents, not pictures,
 * and serving one back would be a stored-XSS hole.
 */

import { randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const MAX_WALLPAPER_BYTES = 5 * 1024 * 1024;
export const WALLPAPER_ID_RE = /^[a-f0-9]{32}$/;

const TYPES = {
  'image/png': { ext: 'png', mime: 'image/png' },
  'image/jpeg': { ext: 'jpg', mime: 'image/jpeg' },
  'image/jpg': { ext: 'jpg', mime: 'image/jpeg' },
  'image/webp': { ext: 'webp', mime: 'image/webp' },
  'image/gif': { ext: 'gif', mime: 'image/gif' }
};

/** Identify an image by magic bytes. Returns { ext, mime } or null. */
export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
      buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
    return TYPES['image/png'];
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return TYPES['image/jpeg'];
  }
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return TYPES['image/webp'];
  }
  const gif = buffer.toString('ascii', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return TYPES['image/gif'];
  return null;
}

function wallpaperError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/**
 * Decode an upload payload: { imageBase64, mime? }. imageBase64 may
 * be raw base64 or a data: URL (what a file input produces). Size is
 * checked on the encoded text before decoding and on the decoded
 * bytes after, so an oversized upload is refused either way.
 */
export function decodeWallpaperUpload(input) {
  const payload = input && typeof input === 'object' ? input : {};
  let encoded = payload.imageBase64;
  let declaredMime = typeof payload.mime === 'string' ? payload.mime.toLowerCase() : null;
  if (typeof encoded !== 'string' || !encoded.trim()) {
    throw wallpaperError('imageBase64 is required');
  }
  encoded = encoded.trim();
  const dataUrl = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(encoded);
  if (dataUrl) {
    if (!dataUrl[2]) throw wallpaperError('Wallpaper image must be base64-encoded');
    if (dataUrl[1]) declaredMime = dataUrl[1].toLowerCase();
    encoded = dataUrl[3];
  }
  encoded = encoded.replace(/\s+/g, '');
  // 4 base64 chars -> 3 bytes; refuse before allocating the decode.
  if (encoded.length > Math.ceil(MAX_WALLPAPER_BYTES / 3) * 4 + 4) {
    throw wallpaperError(`Wallpaper is too large (max ${MAX_WALLPAPER_BYTES / (1024 * 1024)} MB)`, 413);
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw wallpaperError('imageBase64 is not valid base64');
  }
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length === 0) throw wallpaperError('Wallpaper image is empty');
  if (buffer.length > MAX_WALLPAPER_BYTES) {
    throw wallpaperError(`Wallpaper is too large (max ${MAX_WALLPAPER_BYTES / (1024 * 1024)} MB)`, 413);
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    throw wallpaperError('Wallpaper must be a PNG, JPEG, WebP, or GIF image');
  }
  if (declaredMime && TYPES[declaredMime] && TYPES[declaredMime].mime !== detected.mime) {
    throw wallpaperError(
      `Wallpaper contents (${detected.mime}) do not match the declared type (${declaredMime})`
    );
  }
  if (declaredMime && !TYPES[declaredMime]) {
    throw wallpaperError('Wallpaper must be a PNG, JPEG, WebP, or GIF image');
  }
  return { buffer, ...detected };
}

export class WallpaperManager {
  constructor(options = {}) {
    this.baseDir = options.baseDir || configsDir();
    this.wallpaperDir = join(this.baseDir, 'wallpaper');
    this.metadataPath = join(this.baseDir, 'wallpaper.json');
  }

  _readMetadata() {
    try {
      if (statSync(this.metadataPath).size > 4096) return null;
      const meta = JSON.parse(readFileSync(this.metadataPath, 'utf8'));
      if (!meta || typeof meta !== 'object') return null;
      if (!WALLPAPER_ID_RE.test(meta.id || '')) return null;
      const type = Object.values(TYPES).find((t) => t.ext === meta.ext && t.mime === meta.mime);
      if (!type) return null;
      return {
        id: meta.id,
        ext: type.ext,
        mime: type.mime,
        bytes: Number.isInteger(meta.bytes) ? meta.bytes : null,
        updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : null
      };
    } catch {
      return null;
    }
  }

  _imagePath(meta) {
    // id/ext come from validated metadata, never from a request.
    return join(this.wallpaperDir, `${meta.id}.${meta.ext}`);
  }

  /**
   * Current wallpaper metadata (no filesystem path), or null when
   * none is set or the stored file is gone.
   */
  getMetadata() {
    const meta = this._readMetadata();
    if (!meta) return null;
    try {
      const stat = statSync(this._imagePath(meta));
      if (!stat.isFile()) return null;
      return { ...meta, bytes: stat.size, url: `/api/wallpaper/image/${meta.id}` };
    } catch {
      return null;
    }
  }

  /**
   * Store a new wallpaper from an upload payload (see
   * decodeWallpaperUpload), replacing any previous one. The file is
   * written atomically with owner-only permissions under a fresh
   * random id, so the image URL is unguessable and changes on every
   * upload (which also makes it safe to cache hard).
   */
  save(input) {
    const { buffer, ext, mime } = decodeWallpaperUpload(input);
    const previous = this._readMetadata();
    const id = randomBytes(16).toString('hex');
    mkdirSync(this.wallpaperDir, { recursive: true });
    const finalPath = join(this.wallpaperDir, `${id}.${ext}`);
    const tmpPath = join(this.wallpaperDir, `.tmp-${process.pid}-${Date.now()}`);
    writeFileSync(tmpPath, buffer, { mode: 0o600 });
    try { chmodSync(tmpPath, 0o600); } catch { /* Windows ACLs: best effort */ }
    renameSync(tmpPath, finalPath);
    try { chmodSync(finalPath, 0o600); } catch { /* best effort */ }
    const meta = { id, ext, mime, bytes: buffer.length, updatedAt: new Date().toISOString() };
    writeJsonAtomic(this.metadataPath, meta);
    if (previous && previous.id !== id) {
      try { rmSync(this._imagePath(previous), { force: true }); } catch { /* orphan cleanup is best effort */ }
    }
    return { ...meta, url: `/api/wallpaper/image/${id}` };
  }

  /**
   * Resolve an image request id to the stored file. Only the exact
   * current id resolves; anything else (including traversal attempts)
   * is null. Returns { path, mime, bytes } for the API to stream.
   */
  resolveImage(id) {
    if (typeof id !== 'string' || !WALLPAPER_ID_RE.test(id)) return null;
    const meta = this._readMetadata();
    if (!meta || meta.id !== id) return null;
    const path = this._imagePath(meta);
    try {
      const stat = statSync(path);
      if (!stat.isFile()) return null;
      return { path, mime: meta.mime, bytes: stat.size };
    } catch {
      return null;
    }
  }

  /** Remove the wallpaper image and its metadata. Returns true if one existed. */
  remove() {
    const meta = this._readMetadata();
    let existed = false;
    if (meta) {
      existed = existsSync(this._imagePath(meta));
      try { rmSync(this._imagePath(meta), { force: true }); } catch { /* best effort */ }
    }
    try { rmSync(this.metadataPath, { force: true }); } catch { /* best effort */ }
    return existed;
  }
}

export default WallpaperManager;
