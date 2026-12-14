/**
 * Command permissions — what the AI (voice / chat / dashboard
 * command buttons) is allowed to do on this PC.
 *
 * One switch per category, persisted in configs/permissions.json
 * (atomic, owner-only write via config-paths). These switches gate
 * AI-issued commands only: the owner's own manual dashboard
 * controls (theme picker, WiFi widget, game tiles) keep working
 * even when a category is off — turning a category off means "the
 * AI may not do this", not "I may not do this".
 *
 * Defaults are chosen so a fresh install is useful but safe:
 * everyday reversible things are on, anything that changes the
 * network or opens real apps asks for confirmation first, and
 * power actions are OFF until the owner turns them on (and still
 * always need confirmation after that).
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const PERMISSION_CATEGORIES = [
  {
    id: 'dashboard',
    label: 'Dashboard look & panels',
    description: 'Let the AI change the theme, layout and panels when you ask by voice or chat.',
    defaultEnabled: true,
    requiresConfirmation: false
  },
  {
    id: 'media',
    label: 'Music control',
    description: 'Let the AI play, pause and skip music in the dashboard player.',
    defaultEnabled: true,
    requiresConfirmation: false
  },
  {
    id: 'reminders',
    label: 'Reminders & timers',
    description: 'Let the AI create, list and delete reminders/timers stored only on this PC.',
    defaultEnabled: true,
    requiresConfirmation: false
  },
  {
    id: 'network-scan',
    label: 'WiFi scanning',
    description: 'Let the AI scan for nearby WiFi networks and report WiFi status.',
    defaultEnabled: true,
    requiresConfirmation: false
  },
  {
    id: 'network-connect',
    label: 'WiFi connecting',
    description: 'Let the AI connect to an open WiFi network. Always asks first; passwords are never taken by voice or chat — secured networks stay in the WiFi widget.',
    defaultEnabled: true,
    requiresConfirmation: true
  },
  {
    id: 'apps',
    label: 'Launch games & apps',
    description: 'Let the AI launch games/apps it found in a scan, by their scanned id only.',
    defaultEnabled: true,
    requiresConfirmation: false
  },
  {
    id: 'system-info',
    label: 'System info',
    description: 'Let the AI report a status summary of this computer.',
    defaultEnabled: true,
    requiresConfirmation: false
  },
  {
    id: 'system-actions',
    label: 'Open apps & lock screen',
    description: 'Let the AI open the calculator, file manager, browser or terminal, or lock the screen. Always asks first.',
    defaultEnabled: true,
    requiresConfirmation: true
  },
  {
    id: 'power',
    label: 'Power (shutdown / restart / sleep)',
    description: 'Let the AI shut down, restart or sleep this computer. Off by default, and always asks first even when on.',
    defaultEnabled: false,
    requiresConfirmation: true
  }
];

export const CATEGORY_IDS = PERMISSION_CATEGORIES.map((c) => c.id);

const MAX_PERMISSIONS_FILE_BYTES = 64 * 1024;

export function permissionsFilePath() {
  return join(configsDir(), 'permissions.json');
}

/**
 * Persisted category switches. State is loaded once and kept in
 * memory; every change writes the whole file atomically (same
 * last-writer-wins honesty as layout/themes if two kernels run).
 */
export class PermissionsStore {
  constructor(options = {}) {
    this.filePath = options.filePath || permissionsFilePath();
    this._enabled = new Map(
      PERMISSION_CATEGORIES.map((c) => [c.id, c.defaultEnabled])
    );
    this._load();
  }

  _load() {
    try {
      if (statSync(this.filePath).size > MAX_PERMISSIONS_FILE_BYTES) return;
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const categories = parsed?.categories;
      if (!categories || typeof categories !== 'object') return;
      for (const category of PERMISSION_CATEGORIES) {
        const saved = categories[category.id];
        // Only a real boolean overrides the default — a corrupt or
        // hand-edited value can never silently enable power.
        if (saved && typeof saved.enabled === 'boolean') {
          this._enabled.set(category.id, saved.enabled);
        }
      }
    } catch {
      // No file yet (fresh install) or unreadable: defaults apply.
    }
  }

  _persist() {
    const categories = {};
    for (const category of PERMISSION_CATEGORIES) {
      categories[category.id] = { enabled: this._enabled.get(category.id) };
    }
    writeJsonAtomic(this.filePath, { version: 1, categories });
  }

  /** True only for a known category the owner has left on. */
  isEnabled(categoryId) {
    return this._enabled.get(categoryId) === true;
  }

  category(categoryId) {
    return PERMISSION_CATEGORIES.find((c) => c.id === categoryId) || null;
  }

  /** Public shape for GET /api/permissions. */
  listCategories() {
    return PERMISSION_CATEGORIES.map((c) => ({
      id: c.id,
      label: c.label,
      description: c.description,
      enabled: this._enabled.get(c.id),
      requiresConfirmation: c.requiresConfirmation
    }));
  }

  /**
   * Flip one category and persist. Returns the updated category
   * list, or null for an unknown category (caller answers 400).
   * Throws only if the write itself fails — the in-memory value is
   * rolled back so memory and disk never disagree silently.
   */
  setEnabled(categoryId, enabled) {
    if (!this.category(categoryId) || typeof enabled !== 'boolean') return null;
    const previous = this._enabled.get(categoryId);
    this._enabled.set(categoryId, enabled);
    try {
      this._persist();
    } catch (error) {
      this._enabled.set(categoryId, previous);
      throw error;
    }
    return this.listCategories();
  }
}

export default PermissionsStore;
