/**
 * Layout — the dashboard as widgets the user owns.
 *
 * Every block on screen is a widget: games, clock, chat, music, stats,
 * apps, wifi, presets, customize. The user can add, move, resize, or
 * remove any of them. The layout is the ordered list of visible
 * widgets plus their sizes and dashboard-wide settings (columns,
 * headers/controls visibility, title/greeting, clock/date format,
 * per-widget title overrides), saved to configs/layout.json and
 * restored on boot. "Reset to default" restores the shipped default
 * layout. Old saved layouts without settings migrate by gaining the
 * defaults on load.
 */

import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const WIDGETS = {
  games: { id: 'games', name: 'Games', description: 'Your games, as launch tiles on the front screen', defaultSize: 'wide' },
  clock: { id: 'clock', name: 'Clock', description: 'Time and date', defaultSize: 'small' },
  chat: { id: 'chat', name: 'AI Chat', description: 'Talk to the AI, including restyle requests', defaultSize: 'large' },
  music: { id: 'music', name: 'Music', description: 'Play music files from your Music folder (AI_OS_MUSIC_DIR) right in the dashboard', defaultSize: 'medium' },
  stats: { id: 'stats', name: 'System Stats', description: 'Hardware info: CPU, RAM, model, AI readiness', defaultSize: 'medium' },
  apps: { id: 'apps', name: 'Apps', description: 'Quick presets: coding, gaming, media, and more', defaultSize: 'medium' },
  wifi: { id: 'wifi', name: 'WiFi', description: 'Real WiFi status, scan and connect (nmcli on Linux, netsh on Windows)', defaultSize: 'medium' },
  customize: { id: 'customize', name: 'Customize', description: 'Make it yours: themes, colors, fonts, wallpaper, spacing and layout settings', defaultSize: 'large' },
  apikeys: { id: 'apikeys', name: 'API Keys', description: 'Add cloud AI keys (OpenRouter, Groq, OpenAI, custom) — stored encrypted on this PC, rotation picks the best working model', defaultSize: 'large' },
  reminders: { id: 'reminders', name: 'Reminders', description: 'Local reminders and timers — stored only on this PC, due ones show a banner here', defaultSize: 'medium' },
  permissions: { id: 'permissions', name: 'Permissions', description: 'Choose what the AI is allowed to do on this PC — power is off by default, and risky actions ask first', defaultSize: 'large' }
};

export const WIDGET_SIZES = ['small', 'medium', 'large', 'wide', 'xlarge'];

export const MAX_WIDGETS = 20;
// A valid layout (max 20 widgets) is ~1 KB; this only stops a
// runaway/corrupt file from being parsed whole on every boot.
export const MAX_LAYOUT_FILE_BYTES = 256 * 1024;

export const LAYOUT_COLUMNS = [0, 2, 3, 4, 5, 6]; // 0 = auto
export const CLOCK_FORMATS = ['12', '24'];
export const DATE_FORMATS = ['short', 'long', 'iso'];

export const DEFAULT_LAYOUT_SETTINGS = {
  columns: 0,
  showHeaders: true,
  showControls: true,
  title: 'AI OS Dashboard',
  greeting: 'Your computer, your way — move things around, pick a theme, or just ask the AI.',
  clockFormat: '12',
  dateFormat: 'short',
  widgetTitles: {}
};

function isWidgetId(id) {
  return typeof id === 'string' &&
    (Object.hasOwn(WIDGETS, id) ||
     (id.startsWith('panel-') && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id.slice('panel-'.length))));
}

function cleanText(value, maxLength) {
  // Titles/greetings are plain text: strip control characters and
  // angle brackets so a saved layout can never carry markup, then
  // cap the length.
  return value.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, maxLength);
}

/**
 * Reduce layout settings input to the known fields with defaults:
 * invalid values fall back, strings are cleaned/truncated, unknown
 * widget-title keys are dropped. Never throws — used when loading a
 * saved layout (salvage) and when normalizing. validateLayout() is
 * the strict counterpart for saves.
 */
export function sanitizeLayoutSettings(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const settings = { ...DEFAULT_LAYOUT_SETTINGS, widgetTitles: {} };
  if (LAYOUT_COLUMNS.includes(raw.columns)) settings.columns = raw.columns;
  if (typeof raw.showHeaders === 'boolean') settings.showHeaders = raw.showHeaders;
  if (typeof raw.showControls === 'boolean') settings.showControls = raw.showControls;
  if (typeof raw.title === 'string' && cleanText(raw.title, 60)) {
    settings.title = cleanText(raw.title, 60);
  }
  if (typeof raw.greeting === 'string') settings.greeting = cleanText(raw.greeting, 120);
  if (CLOCK_FORMATS.includes(raw.clockFormat)) settings.clockFormat = raw.clockFormat;
  if (DATE_FORMATS.includes(raw.dateFormat)) settings.dateFormat = raw.dateFormat;
  if (raw.widgetTitles && typeof raw.widgetTitles === 'object' && !Array.isArray(raw.widgetTitles)) {
    for (const [id, title] of Object.entries(raw.widgetTitles)) {
      if (isWidgetId(id) && typeof title === 'string' && cleanText(title, 40)) {
        settings.widgetTitles[id] = cleanText(title, 40);
      }
    }
  }
  return settings;
}

/** Strict settings validation for saves. Returns error strings. */
export function validateLayoutSettings(settings) {
  const errors = [];
  if (settings === undefined) return errors;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return ['layout.settings must be an object'];
  }
  if (settings.columns !== undefined && !LAYOUT_COLUMNS.includes(settings.columns)) {
    errors.push(`settings.columns must be one of: ${LAYOUT_COLUMNS.join(', ')} (0 = auto)`);
  }
  for (const field of ['showHeaders', 'showControls']) {
    if (settings[field] !== undefined && typeof settings[field] !== 'boolean') {
      errors.push(`settings.${field} must be a boolean`);
    }
  }
  if (settings.title !== undefined &&
      (typeof settings.title !== 'string' || !settings.title.trim() || settings.title.length > 60)) {
    errors.push('settings.title must be a non-empty string (max 60 chars)');
  }
  if (settings.greeting !== undefined &&
      (typeof settings.greeting !== 'string' || settings.greeting.length > 120)) {
    errors.push('settings.greeting must be a string (max 120 chars)');
  }
  if (settings.clockFormat !== undefined && !CLOCK_FORMATS.includes(settings.clockFormat)) {
    errors.push(`settings.clockFormat must be one of: ${CLOCK_FORMATS.join(', ')}`);
  }
  if (settings.dateFormat !== undefined && !DATE_FORMATS.includes(settings.dateFormat)) {
    errors.push(`settings.dateFormat must be one of: ${DATE_FORMATS.join(', ')}`);
  }
  if (settings.widgetTitles !== undefined) {
    const titles = settings.widgetTitles;
    if (!titles || typeof titles !== 'object' || Array.isArray(titles)) {
      errors.push('settings.widgetTitles must be an object');
    } else {
      for (const [id, title] of Object.entries(titles)) {
        if (!isWidgetId(id)) {
          errors.push(`settings.widgetTitles key '${id}' is not a known widget`);
        } else if (typeof title !== 'string' || title.length > 40) {
          errors.push(`settings.widgetTitles['${id}'] must be a string (max 40 chars)`);
        }
      }
    }
  }
  return errors;
}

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
      // Customize sits before API Keys/Permissions so the look
      // editor is discoverable on a fresh install; existing saved
      // layouts gain it in the Add-a-widget list instead.
      { id: 'customize', size: 'large' },
      // Last by default: key setup and permissions matter, but the
      // dashboard is a home screen first, not a settings page.
      // Removable/re-addable like every widget; existing saved
      // layouts just gain them in the Add-a-widget list.
      { id: 'apikeys', size: 'large' },
      { id: 'permissions', size: 'large' }
    ],
    settings: structuredClone(DEFAULT_LAYOUT_SETTINGS)
  };
}

/**
 * Canonical layout: version, widget id/size pairs only, and settings
 * with defaults filled in. This is what getLayout/save/load return,
 * so an old layout file without settings migrates transparently.
 */
export function normalizeLayout(layout) {
  const raw = layout && typeof layout === 'object' ? layout : {};
  const widgets = (Array.isArray(raw.widgets) ? raw.widgets : [])
    .filter((w) => w && typeof w === 'object')
    .map((w) => ({ id: w.id, size: w.size }));
  return { version: 1, widgets, settings: sanitizeLayoutSettings(raw.settings) };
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
  errors.push(...validateLayoutSettings(layout.settings));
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
        // saved layout over one bad entry. Settings salvage
        // separately: one bad setting must not cost the widgets,
        // and one bad widget must not cost the settings.
        const seen = new Set();
        const widgets = (Array.isArray(parsed?.widgets) ? parsed.widgets : []).filter((w) => {
          if (!w || typeof w.id !== 'string' || seen.has(w.id)) return false;
          if (!Object.hasOwn(WIDGETS, w.id) && !(w.id.startsWith('panel-') && /^[a-z0-9][a-z0-9-]{0,63}$/.test(w.id.slice('panel-'.length)))) return false;
          if (!WIDGET_SIZES.includes(w.size)) return false;
          seen.add(w.id);
          return true;
        }).slice(0, MAX_WIDGETS); // salvage must honour the cap too
        console.warn(`[Layout] Saved layout had problems (${errors.join('; ')}) — kept ${widgets.length} valid widget(s)`);
        this.layout = widgets.length
          ? normalizeLayout({ widgets, settings: parsed?.settings })
          : defaultLayout();
      } else {
        this.layout = normalizeLayout(parsed);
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
    // Store the canonical form: settings defaults filled in, text
    // cleaned, unknown fields dropped.
    const canonical = normalizeLayout(layout);
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeJsonAtomic(this.filePath, canonical);
    this.layout = structuredClone(canonical);
    return structuredClone(canonical);
  }

  /** Merge a settings patch into the current layout and save. */
  updateSettings(patch) {
    const layout = this.getLayout();
    const settings = {
      ...layout.settings,
      ...(patch && typeof patch === 'object' ? patch : {}),
      widgetTitles: {
        ...layout.settings.widgetTitles,
        ...(patch?.widgetTitles && typeof patch.widgetTitles === 'object' ? patch.widgetTitles : {})
      }
    };
    return this.save({ ...layout, settings });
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
    return structuredClone(layout);
  }

  /** Widgets the user can still add (not already on screen). */
  availableWidgets() {
    const onScreen = new Set(this.getLayout().widgets.map((w) => w.id));
    return Object.values(WIDGETS).filter((w) => !onScreen.has(w.id));
  }
}

export default LayoutManager;
