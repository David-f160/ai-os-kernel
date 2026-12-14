/**
 * Custom panels — small cards the AI makes on demand, with buttons
 * that flip real OS settings.
 *
 * A panel is a DEFINITION, not code: a plain JSON object with an id, a
 * title, and a list of buttons. Each button names one action from the
 * fixed allowlist below — never a shell command, never arbitrary code,
 * never a URL, never a path. Anything not on the allowlist is rejected
 * at validation time, before it is ever stored or run.
 *
 * Panel definitions live as JSON files under configs/panels/ (user data,
 * gitignored) and are loaded at boot. On the dashboard a panel renders
 * as a widget card, just like games or the clock, and can be moved,
 * resized, or removed like any other widget.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WIDGETS } from './layout.js';
import { BUILTIN_THEMES } from './themes.js';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const PANEL_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const BUTTON_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_BUTTONS = 8;

// Resource caps. A valid panel (max 8 bounded buttons) is a few KB,
// so these are generous for real use and only stop runaway/abusive
// stores (chat can create panels, so the count cap matters). Loading
// a directory already over the count cap still loads what is there
// (nothing is deleted); only creating a NEW panel is refused.
export const MAX_PANELS = 50;
export const MAX_PANEL_FILE_BYTES = 64 * 1024;
export const MAX_PANEL_FILES_SCANNED = 500;

export const LAYOUT_PRESETS = ['games-first', 'minimal'];
export const AI_MODES = ['local', 'hybrid', 'cloud'];

/**
 * The allowlist — the ONLY actions a panel button may do. Each entry
 * describes the action in plain words and the exact params it takes.
 * No action here runs a command, installs anything, touches a password
 * or a key, or opens a URL.
 */
export const PANEL_ACTIONS = {
  'apply-theme': {
    description: 'Apply a theme by id',
    params: ['themeId']
  },
  'layout-preset': {
    description: 'Apply a layout preset (games-first or minimal)',
    params: ['preset']
  },
  'show-widget': {
    description: 'Put a named widget back on the screen',
    params: ['widget']
  },
  'hide-widget': {
    description: 'Take a named widget off the screen',
    params: ['widget']
  },
  'set-ai-mode': {
    description: 'Switch the AI between local, hybrid, and cloud modes',
    params: ['mode']
  },
  'toggle-lightweight': {
    description: 'Turn lightweight mode on or off (animations off, slower widget refresh, smallest local model)',
    params: ['enabled']
  },
  'set-volume': {
    description: 'Mute or unmute (honest stub — there is no audio backend yet)',
    params: ['muted', 'level']
  },
  'refresh-games': {
    description: 'Re-scan for installed games',
    params: []
  },
  'reset-layout': {
    description: 'Reset the dashboard to the default look and layout',
    params: []
  }
};

/** Validate one action object. Returns an array of error strings. */
export function validateAction(action, where = 'action') {
  const errors = [];
  if (!action || typeof action !== 'object' || Array.isArray(action)) {
    return [`${where} must be an object`];
  }
  const def = Object.hasOwn(PANEL_ACTIONS, action.type) ? PANEL_ACTIONS[action.type] : undefined;
  if (typeof action.type !== 'string' || !def) {
    return [`${where}.type '${action.type}' is not an allowed action`];
  }
  // No extra params beyond the allowlist for this action — a stray
  // "command", "path", or "url" field is rejected, not ignored.
  for (const key of Object.keys(action)) {
    if (key !== 'type' && !def.params.includes(key)) {
      errors.push(`${where} has unknown parameter '${key}' for action '${action.type}'`);
    }
  }
  switch (action.type) {
    case 'apply-theme': {
      if (typeof action.themeId !== 'string' || !BUILTIN_THEMES.some((t) => t.id === action.themeId)) {
        errors.push(`${where}.themeId must be a built-in theme id (${BUILTIN_THEMES.map((t) => t.id).join(', ')})`);
      }
      break;
    }
    case 'layout-preset': {
      if (!LAYOUT_PRESETS.includes(action.preset)) {
        errors.push(`${where}.preset must be one of: ${LAYOUT_PRESETS.join(', ')}`);
      }
      break;
    }
    case 'show-widget':
    case 'hide-widget': {
      if (typeof action.widget !== 'string' || !Object.hasOwn(WIDGETS, action.widget)) {
        errors.push(`${where}.widget must be a known widget (${Object.keys(WIDGETS).join(', ')})`);
      }
      break;
    }
    case 'set-ai-mode': {
      if (!AI_MODES.includes(action.mode)) {
        errors.push(`${where}.mode must be one of: ${AI_MODES.join(', ')}`);
      }
      break;
    }
    case 'toggle-lightweight': {
      if (action.enabled !== undefined && typeof action.enabled !== 'boolean') {
        errors.push(`${where}.enabled must be a boolean`);
      }
      break;
    }
    case 'set-volume': {
      if (action.muted !== undefined && typeof action.muted !== 'boolean') {
        errors.push(`${where}.muted must be a boolean`);
      }
      if (action.level !== undefined && (!Number.isInteger(action.level) || action.level < 0 || action.level > 100)) {
        errors.push(`${where}.level must be an integer between 0 and 100`);
      }
      break;
    }
    default:
      break;
  }
  return errors;
}

/** Validate a whole panel definition. Returns an array of errors. */
export function validatePanel(panel) {
  const errors = [];
  if (!panel || typeof panel !== 'object' || Array.isArray(panel)) {
    return ['panel must be an object'];
  }
  if (typeof panel.id !== 'string' || !PANEL_ID_RE.test(panel.id)) {
    errors.push('id must be a lowercase slug (letters, digits, hyphens)');
  }
  if (typeof panel.title !== 'string' || !panel.title.trim() || panel.title.length > 60) {
    errors.push('title must be a non-empty string (max 60 chars)');
  }
  if (panel.description !== undefined && (typeof panel.description !== 'string' || panel.description.length > 200)) {
    errors.push('description must be a string (max 200 chars)');
  }
  if (!Array.isArray(panel.buttons)) {
    errors.push('buttons must be an array');
    return errors;
  }
  if (panel.buttons.length === 0) errors.push('buttons must have at least one button');
  if (panel.buttons.length > MAX_BUTTONS) errors.push(`buttons must have at most ${MAX_BUTTONS} buttons`);
  const seen = new Set();
  for (const [index, button] of panel.buttons.entries()) {
    const where = `buttons[${index}]`;
    if (!button || typeof button !== 'object') {
      errors.push(`${where} must be an object`);
      continue;
    }
    if (typeof button.id !== 'string' || !BUTTON_ID_RE.test(button.id)) {
      errors.push(`${where}.id must be a lowercase slug`);
    } else if (seen.has(button.id)) {
      errors.push(`${where}.id '${button.id}' appears twice`);
    }
    seen.add(button.id);
    if (typeof button.label !== 'string' || !button.label.trim() || button.label.length > 40) {
      errors.push(`${where}.label must be a non-empty string (max 40 chars)`);
    }
    errors.push(...validateAction(button.action, `${where}.action`));
  }
  return errors;
}

/**
 * Run one validated action. `context` is the live OS pieces the action
 * needs: { themeManager, layoutManager, ai, performance, refreshGames }.
 * Returns { success, message }. Never throws for a user-facing action —
 * failures come back as a plain-words message instead.
 */
export function runPanelAction(action, context = {}) {
  const errors = validateAction(action);
  if (errors.length > 0) {
    return { success: false, message: `That button is not allowed: ${errors[0]}` };
  }
  const { themeManager, layoutManager, ai, performance, refreshGames } = context;
  try {
    switch (action.type) {
      case 'apply-theme': {
        if (!themeManager) return { success: false, message: 'Themes are not available right now.' };
        const theme = themeManager.applyTheme(action.themeId);
        return { success: true, message: `Applied theme '${theme.name}'.`, themeId: theme.id };
      }
      case 'layout-preset': {
        if (!layoutManager) return { success: false, message: 'Layout is not available right now.' };
        if (action.preset === 'games-first') {
          const layout = layoutManager.getLayout();
          if (!layout.widgets.some((w) => w.id === 'games')) layoutManager.addWidget('games', 'wide');
          layoutManager.moveWidget('games', 0);
          return { success: true, message: 'Games moved to the front of the screen.' };
        }
        // minimal: chat + clock, plus any custom panels (orphaning a
        // panel would make it unreachable — it stays on screen).
        const layout = layoutManager.getLayout();
        const kept = layout.widgets.filter((w) => w.id === 'chat' || w.id === 'clock' || w.id.startsWith('panel-'));
        const widgets = kept.some((w) => w.id === 'chat') ? kept
          : [{ id: 'chat', size: 'large' }, { id: 'clock', size: 'small' }, ...kept];
        layoutManager.save({ ...layout, widgets });
        return { success: true, message: 'Minimal layout — chat, clock, and your panels on screen.' };
      }
      case 'show-widget': {
        if (!layoutManager) return { success: false, message: 'Layout is not available right now.' };
        if (layoutManager.getLayout().widgets.some((w) => w.id === action.widget)) {
          return { success: false, message: `The ${action.widget} widget is already on screen.` };
        }
        layoutManager.addWidget(action.widget);
        return { success: true, message: `Put the ${action.widget} widget back on the screen.` };
      }
      case 'hide-widget': {
        if (!layoutManager) return { success: false, message: 'Layout is not available right now.' };
        layoutManager.removeWidget(action.widget);
        return { success: true, message: `Hid the ${action.widget} widget.` };
      }
      case 'set-ai-mode': {
        if (!ai || typeof ai.setMode !== 'function') {
          return { success: false, message: 'The AI engine cannot switch modes right now.' };
        }
        const mode = ai.setMode(action.mode);
        return { success: true, message: `AI mode set to ${mode}.`, mode };
      }
      case 'toggle-lightweight': {
        if (!performance) return { success: false, message: 'Performance settings are not available right now.' };
        const next = action.enabled !== undefined
          ? performance.setLightweight(action.enabled)
          : performance.toggleLightweight();
        return {
          success: true,
          message: next.lightweight ? 'Lightweight mode on — animations off, widgets refresh slower, smallest local model.' : 'Lightweight mode off.',
          lightweight: next.lightweight
        };
      }
      case 'set-volume': {
        // Honest stub: there is no audio backend in the OS yet, so a
        // volume button must say so — never pretend it changed anything.
        return { success: false, message: 'No audio backend on this machine yet — volume is not available.' };
      }
      case 'refresh-games': {
        if (typeof refreshGames !== 'function') {
          return { success: false, message: 'Game scanning is not available right now.' };
        }
        const result = refreshGames();
        const count = result.games?.length ?? 0;
        return { success: true, message: count === 0 ? 'Scanned for games — none found yet.' : `Scanned for games — found ${count}.`, games: count };
      }
      case 'reset-layout': {
        if (!themeManager || !layoutManager) {
          return { success: false, message: 'Customization is not available right now.' };
        }
        themeManager.applyTheme('minimal-dark');
        const panelWidgets = layoutManager.getLayout().widgets.filter((w) => w.id.startsWith('panel-'));
        const layout = layoutManager.reset();
        if (panelWidgets.length) {
          layoutManager.save({ ...layout, widgets: [...layout.widgets, ...panelWidgets] });
        }
        return { success: true, message: 'Layout reset to default (your panels stayed).' };
      }
      default:
        return { success: false, message: 'That action is not allowed.' };
    }
  } catch (error) {
    return { success: false, message: error.message };
  }
}

export class PanelManager {
  constructor(options = {}) {
    this.baseDir = options.baseDir || configsDir();
    this.panelsDir = join(this.baseDir, 'panels');
    this._panels = new Map();
    this._loaded = false;
  }

  load() {
    this._panels.clear();
    if (!existsSync(this.panelsDir)) {
      this._loaded = true;
      return this.listPanels();
    }
    let files;
    try {
      files = readdirSync(this.panelsDir);
    } catch (error) {
      console.warn(`[Panels] Could not list panel files: ${error.message}`);
      this._loaded = true;
      return this.listPanels();
    }
    // Sorted so which files load is stable when the scan cap bites.
    files = files.filter((f) => f.endsWith('.json')).sort();
    if (files.length > MAX_PANEL_FILES_SCANNED) {
      console.warn(`[Panels] ${files.length} panel files found — only scanning the first ${MAX_PANEL_FILES_SCANNED}`);
      files = files.slice(0, MAX_PANEL_FILES_SCANNED);
    }
    for (const file of files) {
      try {
        const path = join(this.panelsDir, file);
        const stat = statSync(path);
        if (!stat.isFile()) continue;
        if (stat.size > MAX_PANEL_FILE_BYTES) {
          console.warn(`[Panels] Ignoring oversized panel file ${file} (${stat.size} bytes, max ${MAX_PANEL_FILE_BYTES})`);
          continue;
        }
        const panel = JSON.parse(readFileSync(path, 'utf8'));
        const errors = validatePanel(panel);
        if (errors.length > 0) {
          console.warn(`[Panels] Ignoring invalid panel file ${file}: ${errors.join('; ')}`);
          continue;
        }
        this._panels.set(panel.id, panel);
      } catch (error) {
        console.warn(`[Panels] Could not read panel file ${file}: ${error.message}`);
      }
    }
    this._loaded = true;
    return this.listPanels();
  }

  listPanels() {
    if (!this._loaded) this.load();
    return [...this._panels.values()].map((p) => structuredClone(p));
  }

  getPanel(id) {
    if (!this._loaded) this.load();
    const panel = this._panels.get(id);
    return panel ? structuredClone(panel) : null;
  }

  createPanel(panel) {
    if (!this._loaded) this.load();
    const errors = validatePanel(panel);
    if (errors.length > 0) {
      const error = new Error(`Invalid panel: ${errors.join('; ')}`);
      error.details = errors;
      throw error;
    }
    if (this._panels.has(panel.id)) {
      throw new Error(`A panel with id '${panel.id}' already exists`);
    }
    if (this._panels.size >= MAX_PANELS) {
      throw new Error(`Panel limit reached (max ${MAX_PANELS} panels) — delete a panel to add another`);
    }
    if (Buffer.byteLength(JSON.stringify(panel, null, 2), 'utf8') > MAX_PANEL_FILE_BYTES) {
      throw new Error(`Panel is too large (max ${MAX_PANEL_FILE_BYTES / 1024} KB)`);
    }
    mkdirSync(this.panelsDir, { recursive: true });
    const stored = structuredClone(panel);
    writeJsonAtomic(join(this.panelsDir, `${panel.id}.json`), stored);
    this._panels.set(panel.id, stored);
    return structuredClone(stored);
  }

  deletePanel(id) {
    if (!this._loaded) this.load();
    if (!this._panels.has(id)) return false;
    this._panels.delete(id);
    try {
      rmSync(join(this.panelsDir, `${id}.json`), { force: true });
    } catch {
      // file already gone — the panel is still deleted
    }
    return true;
  }

  /** Run one button of a stored panel, by button id only. */
  runButton(panelId, buttonId, context = {}) {
    const panel = this.getPanel(panelId);
    if (!panel) return { success: false, message: `Unknown panel: ${panelId}` };
    const button = panel.buttons.find((b) => b.id === buttonId);
    if (!button) return { success: false, message: `Unknown button: ${buttonId}` };
    return runPanelAction(button.action, context);
  }
}

export default PanelManager;
