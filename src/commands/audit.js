/**
 * Command audit log — append-only JSONL at
 * configs/command-audit.jsonl (gitignored user data).
 *
 * Every command attempt lands here: executed, refused, and
 * confirmation-required alike, so the owner can always see what
 * the AI did or tried to do. Entries carry ONLY a timestamp, the
 * command id, the source (voice/chat/button), the result and a
 * short server-written message. Arguments, prompt text, passwords
 * and keys are never written — the sanitizers below enforce that
 * even if a caller passes something unexpected.
 *
 * The file is capped: once it grows past MAX_LINES entries it is
 * rewritten keeping the newest ones, so a chatty voice assistant
 * cannot fill the disk. Writes are owner-only (0600) where the
 * platform supports it.
 */

import {
  appendFileSync, chmodSync, existsSync, mkdirSync,
  readFileSync, statSync, writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { configsDir } from '../core/config-paths.js';

export const AUDIT_MAX_LINES = 500;
export const AUDIT_RECENT_LIMIT = 20;
const MAX_AUDIT_FILE_BYTES = 1024 * 1024;

const COMMAND_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SOURCES = new Set(['voice', 'chat', 'button']);
const RESULTS = new Set(['executed', 'confirmation-required', 'refused']);

export function auditFilePath() {
  return join(configsDir(), 'command-audit.jsonl');
}

function sanitizeEntry(entry, now) {
  return {
    timestamp: new Date(now()).toISOString(),
    // An unknown/garbage command id is recorded as 'unknown', never
    // echoed — ids are from a fixed allowlist, anything else could
    // be pasted secret material.
    commandId: COMMAND_ID_RE.test(entry?.commandId || '') ? entry.commandId : 'unknown',
    source: SOURCES.has(entry?.source) ? entry.source : 'unknown',
    result: RESULTS.has(entry?.result) ? entry.result : 'refused',
    message: String(entry?.message || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 300)
  };
}

export class AuditLog {
  constructor(options = {}) {
    this.filePath = options.filePath || auditFilePath();
    this.maxLines = options.maxLines || AUDIT_MAX_LINES;
    this._now = options.now || (() => Date.now());
    this._entries = this._load();
    this._fileLines = this._entries.length;
  }

  _load() {
    try {
      if (!existsSync(this.filePath)) return [];
      if (statSync(this.filePath).size > MAX_AUDIT_FILE_BYTES) return [];
      const lines = readFileSync(this.filePath, 'utf8').split(/\r?\n/).filter(Boolean);
      const entries = [];
      for (const line of lines.slice(-this.maxLines)) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === 'object') {
            entries.push({
              timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : '',
              commandId: COMMAND_ID_RE.test(parsed.commandId || '') ? parsed.commandId : 'unknown',
              source: SOURCES.has(parsed.source) ? parsed.source : 'unknown',
              result: RESULTS.has(parsed.result) ? parsed.result : 'refused',
              message: String(parsed.message || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').slice(0, 300)
            });
          }
        } catch { /* skip a torn line rather than lose the log */ }
      }
      return entries;
    } catch {
      return [];
    }
  }

  /**
   * Record one attempt. Never throws into the command path — if
   * the disk write fails the entry still lives in memory for
   * recentActivity, and the command result stands on its own.
   */
  append(entry) {
    const clean = sanitizeEntry(entry, this._now);
    this._entries.push(clean);
    if (this._entries.length > this.maxLines) {
      this._entries = this._entries.slice(-this.maxLines);
    }
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      this._fileLines += 1;
      const needsRotate = this._fileLines > this.maxLines ||
        (existsSync(this.filePath) && statSync(this.filePath).size > MAX_AUDIT_FILE_BYTES);
      if (needsRotate) {
        // Keep exactly the newest maxLines entries on disk.
        writeFileSync(
          this.filePath,
          this._entries.map((e) => JSON.stringify(e)).join('\n') + '\n',
          { mode: 0o600 }
        );
        this._fileLines = this._entries.length;
      } else {
        appendFileSync(this.filePath, JSON.stringify(clean) + '\n', { mode: 0o600 });
      }
      try { chmodSync(this.filePath, 0o600); } catch { /* Windows ACLs: best effort */ }
    } catch { /* in-memory copy above still serves recentActivity */ }
    return clean;
  }

  /** Newest first, for GET /api/permissions recentActivity. */
  recent(limit = AUDIT_RECENT_LIMIT) {
    return this._entries.slice(-limit).reverse().map((e) => ({ ...e }));
  }
}

export default AuditLog;
