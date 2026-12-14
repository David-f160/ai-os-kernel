/**
 * Reminders — local, persisted, no external service.
 *
 * Stored in configs/reminders.json (atomic owner-only JSON via
 * config-paths). A reminder is only text + a due time; the
 * dashboard polls the authenticated list endpoint and shows an
 * in-page due banner (plus an optional browser Notification the
 * owner explicitly enables). Nothing is sent anywhere.
 *
 * Safety/caps: at most MAX_REMINDERS stored, text is short plain
 * text (control characters refused), due times must be in the
 * future and within a year, ids are random. Loading a corrupt or
 * oversized file falls back to an empty list instead of crashing
 * the kernel; invalid entries are dropped, never executed —
 * reminder text is data, rendered with textContent in the UI.
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const MAX_REMINDERS = 100;
export const MAX_REMINDER_TEXT = 200;
export const MAX_REMINDER_DELAY_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 256 * 1024;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const ID_RE = /^[a-f0-9]{16}$/;

export function remindersFilePath() {
  return join(configsDir(), 'reminders.json');
}

export function validateReminderText(text) {
  if (typeof text !== 'string') return 'Reminder text is required.';
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Reminder text is required.';
  if (clean.length > MAX_REMINDER_TEXT) {
    return `Reminder text is too long (max ${MAX_REMINDER_TEXT} characters).`;
  }
  if (CONTROL_CHARS.test(text)) return 'Reminder text must be plain text.';
  return null;
}

export class RemindersStore {
  constructor(options = {}) {
    this.filePath = options.filePath || remindersFilePath();
    this._now = options.now || (() => Date.now());
    this._reminders = this._load();
  }

  _load() {
    try {
      if (statSync(this.filePath).size > MAX_FILE_BYTES) return [];
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const list = Array.isArray(parsed?.reminders) ? parsed.reminders : [];
      const seen = new Set();
      const clean = [];
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (typeof entry.id !== 'string' || !ID_RE.test(entry.id) || seen.has(entry.id)) continue;
        if (validateReminderText(entry.text)) continue;
        const dueAt = Date.parse(entry.dueAt);
        if (!Number.isFinite(dueAt)) continue;
        seen.add(entry.id);
        clean.push({
          id: entry.id,
          text: entry.text.replace(/\s+/g, ' ').trim(),
          dueAt: new Date(dueAt).toISOString(),
          createdAt: typeof entry.createdAt === 'string' && Number.isFinite(Date.parse(entry.createdAt))
            ? new Date(Date.parse(entry.createdAt)).toISOString()
            : new Date(dueAt).toISOString(),
          done: entry.done === true
        });
        if (clean.length >= MAX_REMINDERS) break;
      }
      return clean.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
    } catch {
      return [];
    }
  }

  _persist() {
    writeJsonAtomic(this.filePath, { version: 1, reminders: this._reminders });
  }

  list() {
    const now = this._now();
    return this._reminders.map((r) => ({
      ...r,
      due: !r.done && Date.parse(r.dueAt) <= now
    }));
  }

  /**
   * Create a reminder. Accepts exactly one of delayMs / dueAt.
   * Returns { reminder } or { error } (plain-words refusal).
   */
  create({ text, delayMs, dueAt } = {}) {
    const textError = validateReminderText(text);
    if (textError) return { error: textError };
    const hasDelay = delayMs !== undefined && delayMs !== null;
    const hasDue = dueAt !== undefined && dueAt !== null && dueAt !== '';
    if (hasDelay === hasDue) {
      return { error: 'Give exactly one of delayMs or dueAt.' };
    }
    const now = this._now();
    let dueMs;
    if (hasDelay) {
      if (typeof delayMs !== 'number' || !Number.isFinite(delayMs)) {
        return { error: 'delayMs must be a number of milliseconds.' };
      }
      dueMs = now + delayMs;
    } else {
      if (typeof dueAt !== 'string') return { error: 'dueAt must be an ISO date string.' };
      dueMs = Date.parse(dueAt);
      if (!Number.isFinite(dueMs)) return { error: 'dueAt must be a valid date.' };
    }
    if (dueMs <= now) return { error: 'That reminder time is in the past — pick a future time.' };
    if (dueMs - now > MAX_REMINDER_DELAY_MS) {
      return { error: 'Reminders can be at most a year ahead.' };
    }
    if (this._reminders.length >= MAX_REMINDERS) {
      return { error: `You already have ${MAX_REMINDERS} reminders — delete some first.` };
    }
    const reminder = {
      id: randomBytes(8).toString('hex'),
      text: text.replace(/\s+/g, ' ').trim(),
      dueAt: new Date(dueMs).toISOString(),
      createdAt: new Date(now).toISOString(),
      done: false
    };
    const previous = this._reminders;
    this._reminders = [...previous, reminder]
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
    try {
      this._persist();
    } catch {
      this._reminders = previous;
      return { error: 'Could not save that reminder on this machine.' };
    }
    return { reminder: { ...reminder, due: false } };
  }

  /** Delete by id. Returns true when something was removed. */
  remove(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return false;
    const previous = this._reminders;
    this._reminders = previous.filter((r) => r.id !== id);
    if (this._reminders.length === previous.length) return false;
    try {
      this._persist();
    } catch {
      this._reminders = previous;
      return false;
    }
    return true;
  }

  /** Mark done/undone by id. Returns the reminder or null. */
  setDone(id, done) {
    if (typeof id !== 'string' || !ID_RE.test(id) || typeof done !== 'boolean') return null;
    const previous = this._reminders;
    let updated = null;
    this._reminders = previous.map((r) => {
      if (r.id !== id) return r;
      updated = { ...r, done };
      return updated;
    });
    if (!updated) return null;
    try {
      this._persist();
    } catch {
      this._reminders = previous;
      return null;
    }
    return { ...updated, due: !updated.done && Date.parse(updated.dueAt) <= this._now() };
  }
}

export default RemindersStore;
