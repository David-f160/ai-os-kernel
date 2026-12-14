/**
 * Layout — the dashboard as widgets the user owns.
 *
 * Every block on screen is a widget: games, clock, chat, music, stats,
 * apps, wifi, presets. The user can add, move, resize, or remove any
 * of them. The layout is the ordered list of visible widgets plus
 * their sizes, saved to configs/layout.json and restored on boot.
 * "Reset to default" restores the shipped default layout.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const WIDGETS = {
  games: { id: 'games', name: 'Games', description: 'Your games, as launch tiles on the front screen', defaultSize: 'wide' },
  clock: { id: 'clock', name: 'Clock', description: 'Time and date', defaultSize: 'small' },
  chat: { id: 'chat', name: 'AI Chat', description: 'Talk to the AI, including restyle requests', defaultSize: 'large' },
  music: { id: 'music', name: 'Music', description: 'Play music files from your Music folder (AI_OS_MUSIC_DIR) right in the dashboard', defaultSize: 'medium' },
  stats: { id: 'stats', name: 'System Stats', description: 'Hardware info: CPU, RAM, model, AI readiness', defaultSize: 'medium' },
  apps: { id: 'apps', name: 'Apps', description: 'Quick presets: coding, gaming, media, and more', defaultSize: 'medium' },
  wifi: { id: 'wifi', name: 'WiFi', description: 'Real WiFi status, scan and connect (nmcli on Linux, netsh on Windows)', defaultSize: 'medium' },
  apikeys: { id: 'apikeys', name: 'API Keys', description: 'Add cloud AI keys (OpenRouter, Groq, OpenAI, custom) — stored encrypted on this PC, rotation picks the best working model', defaultSize: 'large' },
  reminders: { id: 'reminders', name: 'Reminders', description: 'Local reminders and timers — stored only on this PC, due ones show a banner here', defaultSize: 'medium' },
  permissions: { id: 'permissions', name: 'Permissions', description: 'Choose what the AI is allowed to do on this PC — power is off by default, and risky actions ask first', defaultSize: 'large' }
};

export const WIDGET_SIZES = ['small', 'medium', 'large', 'wide'];

export const MAX_WIDGETS = 20;
// A valid layout (max 20 widgets) is ~1 KB; this only stops a
// runaway/corrupt file from being parsed whole on every boot.
export const MAX_LAYOUT_FILE_BYTES = 256 * 1024;

export function defaultLayout() {
  return {
    version: 1,
    widgets: [
      { id: 'games', size: 'wide' },
      { id: 'clock', size: 'small' },
      { id: 'chat', size: 'large' },
      { id: 'stats', size: 'medium' },
      { id: 'apps', size: 'medium' },
      { id: 'wifi', size: 'medium' },
      { id: 'music', size: 'medium' },
      { id: 'reminders', size: 'medium' },
      // Last by default: key setup and permissions matter, but the
      // dashboard is a home screen first, not a settings page.
      // Removable/re-addable like every widget; existing saved
      // layouts just gain them in the Add-a-widget list.
      { id: 'apikeys', size: 'large' },
      { id: 'permissions', size: 'large' }
    ]
  };
}

/** Validate a layout object. Returns an array of error strings (empty = valid). */
export function validateLayout(layout) {
  const errors = [];
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
    return ['layout must be an object'];
  }
  if (!Array.isArray(layout.widgets)) return ['layout.widgets must be an array'];
  if (layout.widgets.length === 0) errors.push('layout.widgets must not be empty (at least one widget)');
  if (layout.widgets.length > MAX_WIDGETS) errors.push(`layout.widgets must have at most ${MAX_WIDGETS} widgets`);
  const seen = new Set();
  for (const [index, widget] of layout.widgets.entries()) {
    if (!widget || typeof widget !== 'object') {
      errors.push(`widgets[${index}] must be an object`);
      continue;
    }
    // Panels render as widgets too: 'panel-<panel-id>' entries are
    // custom panels made by the AI, not built-in widgets.
    if (typeof widget.id === 'string' && widget.id.startsWith('panel-')) {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(widget.id.slice('panel-'.length))) {
        errors.push(`widgets[${index}].id '${widget.id}' is not a valid panel id`);
      }
    } else if (!Object.hasOwn(WIDGETS, widget.id) && !String(widget.id).startsWith('panel-')) {
      errors.push(`widgets[${index}].id '${widget.id}' is not a known widget`);
    }
    if (seen.has(widget.id)) errors.push(`widgets[${index}].id '${widget.id}' appears twice`);
    seen.add(widget.id);
    if (!WIDGET_SIZES.includes(widget.size)) {
      errors.push(`widgets[${index}].size must be one of: ${WIDGET_SIZES.join(', ')}`);
    }
  }
  return errors;
}

export class LayoutManager {
  constructor(options = {}) {
    this.filePath = options.filePath || join(configsDir(), 'layout.json');
    this.layout = defaultLayout();
    this._loaded = false;
  }

  load() {
    if (!existsSync(this.filePath)) {
      this.layout = defaultLayout();
      this._loaded = true;
      return this.layout;
    }
    try {
      if (statSync(this.filePath).size > MAX_LAYOUT_FILE_BYTES) {
        console.warn(`[Layout] Saved layout is oversized (max ${MAX_LAYOUT_FILE_BYTES} bytes) — using default`);
        this.layout = defaultLayout();
        this._loaded = true;
        return this.layout;
      }
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const errors = validateLayout(parsed);
      if (errors.length > 0) {
        // Salvage the valid widgets instead of discarding the whole
        // saved layout over one bad entry.
        const seen = new Set();
        const widgets = (Array.isArray(parsed?.widgets) ? parsed.widgets : []).filter((w) => {
          if (!w || typeof w.id !== 'string' || seen.has(w.id)) return false;
          if (!Object.hasOwn(WIDGETS, w.id) && !w.id.startsWith('panel-')) return false;
          if (!WIDGET_SIZES.includes(w.size)) return false;
          seen.add(w.id);
          return true;
        }).slice(0, MAX_WIDGETS); // salvage must honour the cap too
        console.warn(`[Layout] Saved layout had problems (${errors.join('; ')}) — kept ${widgets.length} valid widget(s)`);
        this.layout = widgets.length ? { version: 1, widgets } : defaultLayout();
      } else {
        this.layout = parsed;
      }
    } catch (error) {
      console.warn(`[Layout] Could not read saved layout: ${error.message} — using default`);
      this.layout = defaultLayout();
    }
    this._loaded = true;
    return this.layout;
  }

  getLayout() {
    if (!this._loaded) this.load();
    // Copy, so callers cannot mutate the manager's internal layout.
    return structuredClone(this.layout);
  }

  save(layout) {
    const errors = validateLayout(layout);
    if (errors.length > 0) {
      const error = new Error(`Invalid layout: ${errors.join('; ')}`);
      error.details = errors;
      throw error;
    }
    if (Buffer.byteLength(JSON.stringify(layout, null, 2), 'utf8') > MAX_LAYOUT_FILE_BYTES) {
      throw new Error(`Layout is too large (max ${MAX_LAYOUT_FILE_BYTES / 1024} KB)`);
    }
    writeJsonAtomic(this.filePath, layout);
    this.layout = structuredClone(layout);
    return structuredClone(layout);
  }

  /** Move a widget to a new position (0-based). Returns the new layout. */
  moveWidget(id, toIndex) {
    const layout = this.getLayout();
    const fromIndex = layout.widgets.findIndex((w) => w.id === id);
    if (fromIndex === -1) throw new Error(`Widget not in layout: ${id}`);
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= layout.widgets.length) {
      throw new Error(`toIndex must be between 0 and ${layout.widgets.length - 1}`);
    }
    const widgets = [...layout.widgets];
    const [widget] = widgets.splice(fromIndex, 1);
    widgets.splice(toIndex, 0, widget);
    return this.save({ ...layout, widgets });
  }

  addWidget(id, size) {
    const layout = this.getLayout();
    if (!Object.hasOwn(WIDGETS, id)) throw new Error(`Unknown widget: ${id}`);
    if (layout.widgets.some((w) => w.id === id)) throw new Error(`Widget already in layout: ${id}`);
    const widgetSize = size || WIDGETS[id].defaultSize;
    if (!WIDGET_SIZES.includes(widgetSize)) throw new Error(`Invalid size: ${widgetSize}`);
    return this.save({ ...layout, widgets: [...layout.widgets, { id, size: widgetSize }] });
  }

  /** Add a custom panel (made by the AI) to the layout as a widget. */
  addPanelWidget(panelId, size) {
    const layout = this.getLayout();
    const id = `panel-${panelId}`;
    if (layout.widgets.some((w) => w.id === id)) return layout;
    if (!WIDGET_SIZES.includes(size || 'medium')) throw new Error(`Invalid size: ${size}`);
    return this.save({ ...layout, widgets: [...layout.widgets, { id, size: size || 'medium' }] });
  }

  removeWidget(id) {
    const layout = this.getLayout();
    const widgets = layout.widgets.filter((w) => w.id !== id);
    if (widgets.length === layout.widgets.length) throw new Error(`Widget not in layout: ${id}`);
    if (widgets.length === 0) throw new Error('Cannot remove the last widget — the dashboard needs at least one');
    return this.save({ ...layout, widgets });
  }

  resizeWidget(id, size) {
    const layout = this.getLayout();
    if (!WIDGET_SIZES.includes(size)) throw new Error(`Invalid size: ${size}`);
    const widgets = layout.widgets.map((w) => (w.id === id ? { ...w, size } : w));
    if (!layout.widgets.some((w) => w.id === id)) throw new Error(`Widget not in layout: ${id}`);
    return this.save({ ...layout, widgets });
  }

  reset() {
    const layout = defaultLayout();
    try {
      writeJsonAtomic(this.filePath, layout);
    } catch (error) {
      console.warn(`[Layout] Could not save default layout: ${error.message}`);
    }
    this.layout = layout;
    return layout;
  }

  /** Widgets the user can still add (not already on screen). */
  availableWidgets() {
    const onScreen = new Set(this.getLayout().widgets.map((w) => w.id));
    return Object.values(WIDGETS).filter((w) => !onScreen.has(w.id));
  }
}

export default LayoutManager;
