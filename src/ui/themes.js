/**
 * Themes — the look of the AI OS dashboard, as plain data.
 *
 * A theme is a small JSON-shaped object: colors, font, spacing, tile
 * shape, background. It carries NO artwork, NO logos, NO fonts files —
 * just settings — so a theme is a single shareable file and switching
 * one never needs a restart.
 *
 * Built-in themes are original designs made for this project. The
 * "console" theme is a game-tiles-first layout inspired by the IDEA of
 * a console menu (big tiles in a row, one game in focus); it does not
 * copy any console maker's artwork, logos, fonts, or names, and no
 * theme here is named after any console or company.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { configsDir, writeJsonAtomic } from '../core/config-paths.js';

export const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// Resource caps. A valid theme is ~1 KB of bounded fields, so these
// are generous for real use and only stop runaway/abusive stores.
// Loading a directory that is already over the count cap still loads
// what is there (nothing is deleted); only importing a NEW theme is
// refused. Re-importing an existing id (updating it) always works.
export const MAX_CUSTOM_THEMES = 50;
export const MAX_THEME_FILE_BYTES = 64 * 1024;
export const MAX_THEME_FILES_SCANNED = 500;

// A widget's tile shape on the front screen.
const TILE_SHAPES = ['rounded', 'square', 'pill'];

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function validateTheme(theme) {
  const errors = [];
  if (!theme || typeof theme !== 'object' || Array.isArray(theme)) {
    return ['theme must be an object'];
  }
  if (typeof theme.id !== 'string' || !THEME_ID_RE.test(theme.id)) {
    errors.push('id must be a lowercase slug (letters, digits, hyphens)');
  }
  if (typeof theme.name !== 'string' || !theme.name.trim() || theme.name.length > 60) {
    errors.push('name must be a non-empty string (max 60 chars)');
  }
  if (typeof theme.description !== 'string' || theme.description.length > 200) {
    errors.push('description must be a string (max 200 chars)');
  }
  if (!theme.colors || typeof theme.colors !== 'object') {
    errors.push('colors is required');
  } else {
    for (const key of ['background', 'surface', 'text', 'muted', 'accent']) {
      if (!isHexColor(theme.colors[key])) {
        errors.push(`colors.${key} must be a #rrggbb hex color`);
      }
    }
  }
  if (typeof theme.font !== 'string' || !/^[\w\s,'"-]+$/.test(theme.font) || theme.font.length > 80) {
    errors.push('font must be a plain font-family name (letters, spaces, commas, quotes)');
  }
  if (typeof theme.spacing !== 'number' || theme.spacing < 0 || theme.spacing > 48) {
    errors.push('spacing must be a number between 0 and 48 (px)');
  }
  if (!TILE_SHAPES.includes(theme.tileShape)) {
    errors.push(`tileShape must be one of: ${TILE_SHAPES.join(', ')}`);
  }
  if (theme.layout && !['grid', 'rows'].includes(theme.layout)) {
    errors.push("layout must be 'grid' or 'rows'");
  }
  if (theme.backgroundImage !== undefined &&
      (typeof theme.backgroundImage !== 'string' || theme.backgroundImage.length > 500 ||
       /^\s*(javascript|data):/i.test(theme.backgroundImage))) {
    errors.push('backgroundImage must be a short URL or file path (no javascript:/data: URIs)');
  }
  return errors;
}

/**
 * Built-in themes — original designs, no third-party artwork.
 * `layout: 'rows'` puts the games row first, full-width; 'grid' is the
 * default card grid.
 */
export const BUILTIN_THEMES = [
  {
    id: 'minimal-dark',
    name: 'Minimal Dark',
    description: 'Quiet dark dashboard, small tiles, nothing shouting.',
    colors: { background: '#0f172a', surface: '#1e293b', text: '#f1f5f9', muted: '#94a3b8', accent: '#3b82f6' },
    font: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    spacing: 16,
    tileShape: 'rounded',
    layout: 'grid'
  },
  {
    id: 'light',
    name: 'Light',
    description: 'Bright and airy, for a daytime desk.',
    // muted darkened from #64748b: that was 4.34:1 on the background
    // (below WCAG AA 4.5:1 for small text); #5b6b82 is 4.95:1 there
    // and 5.43:1 on the white surface.
    colors: { background: '#f1f5f9', surface: '#ffffff', text: '#0f172a', muted: '#5b6b82', accent: '#0284c7' },
    font: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    spacing: 16,
    tileShape: 'rounded',
    layout: 'grid'
  },
  {
    id: 'console',
    name: 'Console',
    description: 'Game-tiles-first: a wide row of big launch tiles up front, everything else below. Inspired by the idea of a console menu — original art only.',
    colors: { background: '#101014', surface: '#1c1c22', text: '#f4f4f5', muted: '#a1a1aa', accent: '#22c55e' },
    font: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    spacing: 20,
    tileShape: 'square',
    layout: 'rows'
  }
];

export const DEFAULT_THEME_ID = 'minimal-dark';

function mixHex(a, b, weightB) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const mixed = pa.map((v, i) => Math.round(v + (pb[i] - v) * weightB));
  return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function relativeLuminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastRatio(a, b) {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Turn a theme into CSS custom properties the dashboard reads. */
export function themeToCssVars(theme) {
  const c = theme.colors;
  // Status/button text colors derived from the theme instead of
  // hard-coded in the dashboard: white on the console theme's green
  // accent was 2.28:1, and the old fixed error/ok greens/reds were
  // ~2:1 on the light theme's white surface. Pick whichever of
  // black/white reads better on the accent, and dark/light status
  // colors by surface luminance, so custom themes stay readable too.
  const onAccent = contrastRatio('#000000', c.accent) >= contrastRatio('#ffffff', c.accent)
    ? '#000000' : '#ffffff';
  const lightSurface = relativeLuminance(c.surface) > 0.35;
  return {
    '--theme-bg': c.background,
    '--theme-surface': c.surface,
    // Derived so inset tiles/bubbles/inputs and borders stay visible
    // on light surfaces too, not just dark ones.
    '--theme-inset': mixHex(c.surface, c.background, 0.55),
    '--theme-border': mixHex(c.surface, c.muted, 0.45),
    '--theme-text': c.text,
    '--theme-muted': c.muted,
    '--theme-accent': c.accent,
    '--theme-on-accent': onAccent,
    '--theme-error': lightSurface ? '#b91c1c' : '#f87171',
    '--theme-ok': lightSurface ? '#047857' : '#34d399',
    '--theme-font': theme.font,
    '--theme-gap': `${theme.spacing}px`,
    '--theme-radius': theme.tileShape === 'square' ? '4px' : theme.tileShape === 'pill' ? '999px' : '16px'
  };
}

export function themeToCssText(theme) {
  return Object.entries(themeToCssVars(theme))
    .map(([key, value]) => `${key}: ${value};`)
    .join('\n  ');
}

/**
 * ThemeManager — built-ins plus user themes stored as JSON files under
 * <baseDir>/themes/. A user theme file is one JSON object; export is the
 * same JSON, so sharing a theme is sending one file.
 */
export class ThemeManager {
  constructor(options = {}) {
    this.baseDir = options.baseDir || configsDir();
    this.themesDir = join(this.baseDir, 'themes');
    this._userThemes = new Map();
    // The chosen theme persists across restarts (configs/theme.json),
    // like layout/panels/performance already did.
    this.currentId = options.defaultThemeId || this._loadPersistedThemeId() || DEFAULT_THEME_ID;
  }

  _loadPersistedThemeId() {
    try {
      const path = join(this.baseDir, 'theme.json');
      if (statSync(path).size > MAX_THEME_FILE_BYTES) return null;
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      return typeof parsed?.currentId === 'string' ? parsed.currentId : null;
    } catch {
      return null;
    }
  }

  loadUserThemes() {
    this._userThemes.clear();
    if (!existsSync(this.themesDir)) return;
    let files;
    try { files = readdirSync(this.themesDir); } catch { return; }
    // Sorted so which files load is stable when the scan cap bites.
    files = files.filter((f) => f.endsWith('.json')).sort();
    if (files.length > MAX_THEME_FILES_SCANNED) {
      console.warn(`[Themes] ${files.length} theme files found — only scanning the first ${MAX_THEME_FILES_SCANNED}`);
      files = files.slice(0, MAX_THEME_FILES_SCANNED);
    }
    for (const file of files) {
      try {
        const path = join(this.themesDir, file);
        const stat = statSync(path);
        if (!stat.isFile()) continue;
        if (stat.size > MAX_THEME_FILE_BYTES) {
          console.warn(`[Themes] Ignoring oversized theme file ${file} (${stat.size} bytes, max ${MAX_THEME_FILE_BYTES})`);
          continue;
        }
        const theme = JSON.parse(readFileSync(path, 'utf8'));
        const errors = validateTheme(theme);
        if (errors.length > 0) {
          console.warn(`[Themes] Ignoring invalid theme file ${file}: ${errors.join('; ')}`);
          continue;
        }
        this._userThemes.set(theme.id, theme);
      } catch (error) {
        console.warn(`[Themes] Could not read theme file ${file}: ${error.message}`);
      }
    }
  }

  listThemes() {
    this.loadUserThemes();
    const all = [...BUILTIN_THEMES];
    for (const theme of this._userThemes.values()) {
      if (!all.some((t) => t.id === theme.id)) all.push(theme);
    }
    return all.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      builtin: BUILTIN_THEMES.some((b) => b.id === t.id),
      current: t.id === this.currentId
    }));
  }

  getTheme(id) {
    this.loadUserThemes();
    return BUILTIN_THEMES.find((t) => t.id === id) || this._userThemes.get(id) || null;
  }

  getCurrentTheme() {
    return this.getTheme(this.currentId) || BUILTIN_THEMES[0];
  }

  applyTheme(id) {
    const theme = this.getTheme(id);
    if (!theme) throw new Error(`Unknown theme: ${id}`);
    this.currentId = theme.id;
    try { writeJsonAtomic(join(this.baseDir, 'theme.json'), { currentId: theme.id }); }
    catch (error) { console.warn(`[Themes] Could not persist theme choice: ${error.message}`); }
    return theme;
  }

  /** Save a validated user theme as <id>.json under configs/themes/. */
  importTheme(theme) {
    const errors = validateTheme(theme);
    if (errors.length > 0) {
      const error = new Error(`Invalid theme: ${errors.join('; ')}`);
      error.details = errors;
      throw error;
    }
    if (BUILTIN_THEMES.some((b) => b.id === theme.id)) {
      throw new Error(`Theme id '${theme.id}' is a built-in theme and cannot be overwritten`);
    }
    if (Buffer.byteLength(JSON.stringify(theme, null, 2), 'utf8') > MAX_THEME_FILE_BYTES) {
      throw new Error(`Theme is too large (max ${MAX_THEME_FILE_BYTES / 1024} KB)`);
    }
    // Count what is actually on disk, not just this process's cache.
    this.loadUserThemes();
    if (!this._userThemes.has(theme.id) && this._userThemes.size >= MAX_CUSTOM_THEMES) {
      throw new Error(
        `Theme limit reached (max ${MAX_CUSTOM_THEMES} custom themes) — ` +
        'delete a theme file from configs/themes to add another'
      );
    }
    mkdirSync(this.themesDir, { recursive: true });
    const path = join(this.themesDir, `${theme.id}.json`);
    writeJsonAtomic(path, theme);
    this._userThemes.set(theme.id, theme);
    return theme;
  }

  /** Export a theme as a plain object (JSON) — the shareable file. */
  exportTheme(id) {
    const theme = this.getTheme(id);
    if (!theme) throw new Error(`Unknown theme: ${id}`);
    return { ...theme, colors: { ...theme.colors } };
  }
}

export default ThemeManager;
