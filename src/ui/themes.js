/**
 * Themes — the look of the AI OS dashboard, as plain data.
 *
 * A theme is a small JSON-shaped object: colors, font, spacing, tile
 * shape, background. It carries NO artwork, NO logos, NO font files,
 * and NO raw CSS — just bounded settings — so a theme is a single
 * shareable file and switching one never needs a restart. Custom CSS
 * is deliberately NOT supported: imported/model-suggested themes are
 * reduced to the known fields below (unknown fields, including any
 * `customCss`, are stripped), so a theme file can never inject CSS,
 * URLs, or scripts into the dashboard.
 *
 * Canonical (normalized) theme shape — every field optional in input
 * except id/name/colors, filled with defaults by normalizeTheme():
 *   id, name, description
 *   colors { background, surface, text, muted, accent, border? } #rrggbb
 *   fontStack  one of FONT_STACKS ids; font = that stack string
 *   spacing 0-48 (px), tileShape rounded|square|pill, layout grid|rows
 *   fontScale 0.85-1.3, density compact|comfortable|spacious
 *   cornerRadius 0-40 (px, optional; overrides tileShape radius)
 *   shadow 0-1, glow 0-1, animations boolean, animationSpeed 0.5-2
 *   widgetOpacity 0.55-1
 *   background { type solid|gradient|pattern|image,
 *     gradientFrom, gradientTo (#rrggbb), gradientAngle 0-360,
 *     pattern dots|grid|diagonal|none, blur 0-24, dim 0-0.85 }
 * `background.type: 'image'` means "the locally stored wallpaper"
 * (src/ui/wallpaper.js). The image itself is never part of a theme:
 * the legacy `backgroundImage` field is stripped on import/load/
 * export, and exporting an image-background theme downgrades it to
 * solid with a warning (exportThemeWithNotes).
 *
 * Built-in themes are original designs made for this project. The
 * "console" theme is a game-tiles-first layout inspired by the IDEA of
 * a console menu (big tiles in a row, one game in focus); it does not
 * copy any console maker's artwork, logos, fonts, or names, and no
 * theme here is named after any console or company.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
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

/**
 * The only fonts a theme can pick: system font stacks, no downloads.
 * A theme names a stack id; the dashboard only ever receives the
 * stack string from this map, never a font string from a theme file.
 * (Legacy themes with a plain font name still validate and are
 * migrated to the nearest stack by normalizeTheme.)
 */
export const FONT_STACKS = {
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  rounded: "ui-rounded, 'SF Pro Rounded', 'Segoe UI', system-ui, sans-serif",
  serif: "Georgia, 'Iowan Old Style', 'Times New Roman', serif",
  mono: "ui-monospace, 'SF Mono', Consolas, 'Liberation Mono', monospace",
  condensed: "'Arial Narrow', 'Helvetica Neue Condensed', system-ui, sans-serif",
  humanist: "'Segoe UI', Frutiger, 'Trebuchet MS', system-ui, sans-serif"
};

const TILE_SHAPES = ['rounded', 'square', 'pill'];
const DENSITIES = ['compact', 'comfortable', 'spacious'];
const BACKGROUND_TYPES = ['solid', 'gradient', 'pattern', 'image'];
const BACKGROUND_PATTERNS = ['dots', 'grid', 'diagonal', 'none'];
const COLOR_KEYS = ['background', 'surface', 'text', 'muted', 'accent'];

// Numeric ranges: [min, max, default]. sanitizeTheme clamps into
// these; validateTheme reports values outside them.
const NUMERIC_FIELDS = {
  spacing: [0, 48, 16],
  fontScale: [0.85, 1.3, 1],
  shadow: [0, 1, 0.35],
  glow: [0, 1, 0],
  animationSpeed: [0.5, 2, 1],
  widgetOpacity: [0.55, 1, 1]
};
const BACKGROUND_NUMERIC = {
  gradientAngle: [0, 360, 135],
  blur: [0, 24, 0],
  dim: [0, 0.85, 0]
};

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function clampNumber(value, [min, max, fallback]) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function legacyFontStackId(font) {
  if (typeof font !== 'string') return 'system';
  const f = font.toLowerCase();
  if (Object.hasOwn(FONT_STACKS, f)) return f;
  for (const [id, stack] of Object.entries(FONT_STACKS)) {
    if (font === stack) return id;
  }
  if (/mono|courier|consolas|menlo/.test(f)) return 'mono';
  if (/rounded/.test(f)) return 'rounded';
  if (/narrow|condensed/.test(f)) return 'condensed';
  if (/georgia|times|serif|garamond|book/.test(f) && !/sans/.test(f)) return 'serif';
  if (/trebuchet|frutiger|verdana|humanist/.test(f)) return 'humanist';
  return 'system';
}

function sanitizeBackground(input, fallbackColors) {
  const bg = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    type: BACKGROUND_TYPES.includes(bg.type) ? bg.type : 'solid',
    gradientFrom: isHexColor(bg.gradientFrom) ? bg.gradientFrom.toLowerCase() : fallbackColors.background,
    gradientTo: isHexColor(bg.gradientTo) ? bg.gradientTo.toLowerCase() : fallbackColors.surface,
    gradientAngle: clampNumber(bg.gradientAngle, BACKGROUND_NUMERIC.gradientAngle),
    pattern: BACKGROUND_PATTERNS.includes(bg.pattern) ? bg.pattern : 'none',
    blur: clampNumber(bg.blur, BACKGROUND_NUMERIC.blur),
    dim: clampNumber(bg.dim, BACKGROUND_NUMERIC.dim)
  };
}

/**
 * Reduce any input to a canonical theme: only known fields, numbers
 * clamped, enums validated, invalid colors replaced with the default
 * theme's color for that slot (never passed through as raw CSS),
 * legacy font names migrated to a FONT_STACKS id, and any
 * backgroundImage/customCss/unknown field stripped. Never throws;
 * a non-object input yields the default theme's look under a
 * placeholder id/name. Use validateTheme() first when bad input
 * should be an error instead of a fallback (theme import does).
 */
export function sanitizeTheme(input) {
  const theme = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const defaults = BUILTIN_THEMES[0];
  const rawColors = theme.colors && typeof theme.colors === 'object' ? theme.colors : {};
  const colors = {};
  for (const key of COLOR_KEYS) {
    colors[key] = isHexColor(rawColors[key]) ? rawColors[key].toLowerCase() : defaults.colors[key];
  }
  if (isHexColor(rawColors.border)) colors.border = rawColors.border.toLowerCase();

  const fontStack = Object.hasOwn(FONT_STACKS, theme.fontStack)
    ? theme.fontStack
    : legacyFontStackId(theme.font);

  const canonical = {
    id: typeof theme.id === 'string' && THEME_ID_RE.test(theme.id) ? theme.id : 'custom-theme',
    name: typeof theme.name === 'string' && theme.name.trim()
      ? theme.name.trim().slice(0, 60) : 'Custom Theme',
    description: typeof theme.description === 'string' ? theme.description.slice(0, 200) : '',
    colors,
    font: FONT_STACKS[fontStack],
    fontStack,
    spacing: clampNumber(theme.spacing, NUMERIC_FIELDS.spacing),
    tileShape: TILE_SHAPES.includes(theme.tileShape) ? theme.tileShape : 'rounded',
    layout: ['grid', 'rows'].includes(theme.layout) ? theme.layout : 'grid',
    fontScale: clampNumber(theme.fontScale, NUMERIC_FIELDS.fontScale),
    density: DENSITIES.includes(theme.density) ? theme.density : 'comfortable',
    shadow: clampNumber(theme.shadow, NUMERIC_FIELDS.shadow),
    glow: clampNumber(theme.glow, NUMERIC_FIELDS.glow),
    animations: typeof theme.animations === 'boolean' ? theme.animations : true,
    animationSpeed: clampNumber(theme.animationSpeed, NUMERIC_FIELDS.animationSpeed),
    widgetOpacity: clampNumber(theme.widgetOpacity, NUMERIC_FIELDS.widgetOpacity),
    background: sanitizeBackground(theme.background, colors)
  };
  // cornerRadius stays absent unless explicitly set, so tileShape
  // keeps deciding the radius for themes that never picked one.
  if (theme.cornerRadius !== undefined && theme.cornerRadius !== null) {
    canonical.cornerRadius = clampNumber(theme.cornerRadius, [0, 40, 16]);
  }
  return canonical;
}

/**
 * Canonical form of a (valid) theme. Same reduction as sanitizeTheme;
 * the name exists so callers migrating a stored/legacy theme do not
 * have to care which one they need.
 */
export function normalizeTheme(theme) {
  return sanitizeTheme(theme);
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
  if (theme.description !== undefined &&
      (typeof theme.description !== 'string' || theme.description.length > 200)) {
    errors.push('description must be a string (max 200 chars)');
  }
  if (!theme.colors || typeof theme.colors !== 'object') {
    errors.push('colors is required');
  } else {
    for (const key of COLOR_KEYS) {
      if (!isHexColor(theme.colors[key])) {
        errors.push(`colors.${key} must be a #rrggbb hex color`);
      }
    }
    if (theme.colors.border !== undefined && !isHexColor(theme.colors.border)) {
      errors.push('colors.border must be a #rrggbb hex color');
    }
  }
  // Font: a FONT_STACKS id (in fontStack, or as font) or a legacy
  // plain font-family string. Either way normalizeTheme turns it
  // into a stack id + stack string; raw CSS never survives.
  if (theme.fontStack !== undefined && !Object.hasOwn(FONT_STACKS, theme.fontStack)) {
    errors.push(`fontStack must be one of: ${Object.keys(FONT_STACKS).join(', ')}`);
  }
  const hasFont = typeof theme.font === 'string' && theme.font.length > 0;
  if (hasFont && (!/^[\w\s,'"-]+$/.test(theme.font) || theme.font.length > 80)) {
    errors.push('font must be a plain font-family name (letters, spaces, commas, quotes)');
  }
  if (!hasFont && theme.fontStack === undefined) {
    errors.push('font or fontStack is required');
  }
  for (const [field, [min, max]] of Object.entries(NUMERIC_FIELDS)) {
    if (theme[field] === undefined) {
      if (field === 'spacing') errors.push(`spacing must be a number between ${min} and ${max} (px)`);
      continue;
    }
    if (typeof theme[field] !== 'number' || !Number.isFinite(theme[field]) ||
        theme[field] < min || theme[field] > max) {
      errors.push(`${field} must be a number between ${min} and ${max}`);
    }
  }
  if (theme.cornerRadius !== undefined && theme.cornerRadius !== null &&
      (typeof theme.cornerRadius !== 'number' || theme.cornerRadius < 0 || theme.cornerRadius > 40)) {
    errors.push('cornerRadius must be a number between 0 and 40 (px)');
  }
  if (!TILE_SHAPES.includes(theme.tileShape)) {
    errors.push(`tileShape must be one of: ${TILE_SHAPES.join(', ')}`);
  }
  if (theme.density !== undefined && !DENSITIES.includes(theme.density)) {
    errors.push(`density must be one of: ${DENSITIES.join(', ')}`);
  }
  if (theme.animations !== undefined && typeof theme.animations !== 'boolean') {
    errors.push('animations must be a boolean');
  }
  if (theme.layout && !['grid', 'rows'].includes(theme.layout)) {
    errors.push("layout must be 'grid' or 'rows'");
  }
  if (theme.background !== undefined) {
    const bg = theme.background;
    if (!bg || typeof bg !== 'object' || Array.isArray(bg)) {
      errors.push('background must be an object');
    } else {
      if (bg.type !== undefined && !BACKGROUND_TYPES.includes(bg.type)) {
        errors.push(`background.type must be one of: ${BACKGROUND_TYPES.join(', ')}`);
      }
      for (const key of ['gradientFrom', 'gradientTo']) {
        if (bg[key] !== undefined && !isHexColor(bg[key])) {
          errors.push(`background.${key} must be a #rrggbb hex color`);
        }
      }
      if (bg.pattern !== undefined && !BACKGROUND_PATTERNS.includes(bg.pattern)) {
        errors.push(`background.pattern must be one of: ${BACKGROUND_PATTERNS.join(', ')}`);
      }
      for (const [field, [min, max]] of Object.entries(BACKGROUND_NUMERIC)) {
        if (bg[field] !== undefined &&
            (typeof bg[field] !== 'number' || !Number.isFinite(bg[field]) ||
             bg[field] < min || bg[field] > max)) {
          errors.push(`background.${field} must be a number between ${min} and ${max}`);
        }
      }
    }
  }
  // backgroundImage is not validated: it is a legacy field that is
  // stripped wherever a theme enters or leaves (wallpaper is local
  // state, never theme data), so its value can do no harm.
  return errors;
}

/**
 * Sanitize a partial theme patch (e.g. suggested by a model or built
 * by a restyle intent): only known fields survive, numbers are
 * clamped, invalid colors/enums are dropped rather than replaced —
 * a patch must never reset a color it failed to specify. `id` is
 * never patchable. `cornerRadius: null` removes an explicit radius
 * so tileShape decides again.
 */
export function sanitizeThemePatch(patch) {
  const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const clean = {};
  if (typeof input.name === 'string' && input.name.trim()) clean.name = input.name.trim().slice(0, 60);
  if (typeof input.description === 'string') clean.description = input.description.slice(0, 200);
  if (input.colors && typeof input.colors === 'object') {
    const colors = {};
    for (const key of [...COLOR_KEYS, 'border']) {
      if (isHexColor(input.colors[key])) colors[key] = input.colors[key].toLowerCase();
    }
    if (Object.keys(colors).length) clean.colors = colors;
  }
  if (Object.hasOwn(FONT_STACKS, input.fontStack)) clean.fontStack = input.fontStack;
  else if (typeof input.font === 'string' && /^[\w\s,'"-]+$/.test(input.font)) {
    clean.fontStack = legacyFontStackId(input.font);
  }
  for (const [field, range] of Object.entries(NUMERIC_FIELDS)) {
    if (input[field] !== undefined) clean[field] = clampNumber(input[field], range);
  }
  if (input.cornerRadius === null) clean.cornerRadius = null;
  else if (input.cornerRadius !== undefined) {
    clean.cornerRadius = clampNumber(input.cornerRadius, [0, 40, 16]);
  }
  if (TILE_SHAPES.includes(input.tileShape)) clean.tileShape = input.tileShape;
  if (DENSITIES.includes(input.density)) clean.density = input.density;
  if (typeof input.animations === 'boolean') clean.animations = input.animations;
  if (['grid', 'rows'].includes(input.layout)) clean.layout = input.layout;
  if (input.background && typeof input.background === 'object' && !Array.isArray(input.background)) {
    const bg = {};
    const raw = input.background;
    if (BACKGROUND_TYPES.includes(raw.type)) bg.type = raw.type;
    for (const key of ['gradientFrom', 'gradientTo']) {
      if (isHexColor(raw[key])) bg[key] = raw[key].toLowerCase();
    }
    if (BACKGROUND_PATTERNS.includes(raw.pattern)) bg.pattern = raw.pattern;
    for (const [field, range] of Object.entries(BACKGROUND_NUMERIC)) {
      if (raw[field] !== undefined) bg[field] = clampNumber(raw[field], range);
    }
    if (Object.keys(bg).length) clean.background = bg;
  }
  return clean;
}

/**
 * Apply a (possibly model-suggested) patch to a theme, returning a
 * new canonical theme. The patch goes through sanitizeThemePatch, so
 * raw CSS, URLs, and unknown fields in it can never reach the
 * dashboard; the theme id is preserved.
 */
export function applyThemePatch(theme, patch) {
  const base = normalizeTheme(theme);
  const clean = sanitizeThemePatch(patch);
  const merged = {
    ...base,
    ...clean,
    id: base.id,
    colors: { ...base.colors, ...(clean.colors || {}) },
    background: { ...base.background, ...(clean.background || {}) }
  };
  if (clean.cornerRadius === null) delete merged.cornerRadius;
  return normalizeTheme(merged);
}

/**
 * Built-in themes — original designs, no third-party artwork.
 * `layout: 'rows'` puts the games row first, full-width; 'grid' is the
 * default card grid. The first three are the original defaults and
 * are unchanged; the rest are later presets. Every preset keeps
 * text/background and muted/background contrast at WCAG AA (4.5:1)
 * or better — tests/customize-max.test.js checks.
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
  },
  {
    id: 'neon',
    name: 'Neon',
    description: 'Dark violet with electric cyan and a soft glow.',
    colors: { background: '#070812', surface: '#14142e', text: '#f5f3ff', muted: '#c4bcf0', accent: '#00e5ff', border: '#3d348b' },
    fontStack: 'rounded',
    spacing: 18,
    tileShape: 'rounded',
    layout: 'grid',
    cornerRadius: 18,
    shadow: 0.6,
    glow: 0.8,
    background: { type: 'gradient', gradientFrom: '#070812', gradientTo: '#1e0a3c', gradientAngle: 135, pattern: 'none', blur: 0, dim: 0 }
  },
  {
    id: 'cozy-warm',
    name: 'Cozy Warm',
    description: 'Warm browns and amber, like a lamp-lit room.',
    colors: { background: '#241610', surface: '#38241a', text: '#fff4e5', muted: '#ecc9a3', accent: '#f5a623', border: '#6b4423' },
    fontStack: 'rounded',
    spacing: 18,
    tileShape: 'rounded',
    layout: 'grid',
    cornerRadius: 20,
    shadow: 0.45,
    glow: 0.15,
    background: { type: 'gradient', gradientFrom: '#241610', gradientTo: '#3a2010', gradientAngle: 160, pattern: 'none', blur: 0, dim: 0 }
  },
  {
    id: 'forest',
    name: 'Forest',
    description: 'Deep greens, calm and earthy.',
    colors: { background: '#0c1a12', surface: '#172b1e', text: '#ecfdf5', muted: '#b3d2bf', accent: '#4ade80', border: '#2f5238' },
    fontStack: 'humanist',
    spacing: 16,
    tileShape: 'rounded',
    layout: 'grid',
    cornerRadius: 14,
    shadow: 0.4,
    glow: 0.1,
    background: { type: 'gradient', gradientFrom: '#0c1a12', gradientTo: '#123524', gradientAngle: 150, pattern: 'none', blur: 0, dim: 0 }
  },
  {
    id: 'ocean',
    name: 'Ocean',
    description: 'Deep blue-teal, like looking into clear water.',
    colors: { background: '#06202e', surface: '#0c3245', text: '#ecfeff', muted: '#b0dcea', accent: '#22d3ee', border: '#155e75' },
    fontStack: 'humanist',
    spacing: 16,
    tileShape: 'rounded',
    layout: 'grid',
    cornerRadius: 16,
    shadow: 0.45,
    glow: 0.25,
    background: { type: 'gradient', gradientFrom: '#06202e', gradientTo: '#083344', gradientAngle: 140, pattern: 'none', blur: 0, dim: 0 }
  },
  {
    id: 'mono-terminal',
    name: 'Mono Terminal',
    description: 'Green monospace on near-black, square tiles, no fuss.',
    colors: { background: '#050805', surface: '#0e150e', text: '#c8f7c5', muted: '#93c48d', accent: '#22c55e', border: '#1e3a24' },
    fontStack: 'mono',
    spacing: 12,
    tileShape: 'square',
    layout: 'grid',
    cornerRadius: 4,
    shadow: 0.2,
    glow: 0.3,
    density: 'compact',
    background: { type: 'pattern', gradientFrom: '#050805', gradientTo: '#0e150e', gradientAngle: 135, pattern: 'grid', blur: 0, dim: 0 }
  },
  {
    id: 'pastel',
    name: 'Pastel',
    description: 'Soft light pinks and lilac with dark plum text.',
    colors: { background: '#fdf4ff', surface: '#ffffff', text: '#3b0764', muted: '#7c3aed', accent: '#db2777', border: '#f0abfc' },
    fontStack: 'rounded',
    spacing: 18,
    tileShape: 'rounded',
    layout: 'grid',
    cornerRadius: 22,
    shadow: 0.25,
    glow: 0,
    background: { type: 'gradient', gradientFrom: '#fdf4ff', gradientTo: '#e0f2fe', gradientAngle: 135, pattern: 'none', blur: 0, dim: 0 }
  }
];

export const DEFAULT_THEME_ID = 'minimal-dark';

function mixHex(a, b, weightB) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const mixed = pa.map((v, i) => Math.round(v + (pb[i] - v) * weightB));
  return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function hexToRgba(hex, alpha) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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

/**
 * Readability warnings for a theme: text/muted against background
 * and surface below WCAG AA 4.5:1. Returns [] when all pairs pass.
 * The editor shows these; saving a low-contrast theme is still
 * allowed (it is the user's screen), it just is not silent.
 */
export function themeContrastWarnings(theme) {
  const t = normalizeTheme(theme);
  const warnings = [];
  for (const [fg, bg] of [['text', 'background'], ['muted', 'background'],
                          ['text', 'surface'], ['muted', 'surface']]) {
    const ratio = contrastRatio(t.colors[fg], t.colors[bg]);
    if (ratio < 4.5) {
      warnings.push({
        pair: `${fg}/${bg}`,
        ratio: Math.round(ratio * 100) / 100,
        message: `${fg} on ${bg} is ${ratio.toFixed(2)}:1 — below the 4.5:1 readability guideline`
      });
    }
  }
  return warnings;
}
export const contrastWarnings = themeContrastWarnings;

const DENSITY_GAP_MULTIPLIER = { compact: 0.65, comfortable: 1, spacious: 1.5 };

function patternCss(pattern, color) {
  // Pattern artwork is generated here from the enum + a validated
  // color; a theme file never supplies the CSS itself.
  const line = hexToRgba(color, 0.18);
  switch (pattern) {
    case 'dots':
      return { image: `radial-gradient(circle, ${line} 1.5px, transparent 1.5px)`, size: '22px 22px' };
    case 'grid':
      return {
        image: `linear-gradient(${line} 1px, transparent 1px), linear-gradient(90deg, ${line} 1px, transparent 1px)`,
        size: '28px 28px'
      };
    case 'diagonal':
      return { image: `repeating-linear-gradient(45deg, ${line} 0 2px, transparent 2px 18px)`, size: 'auto' };
    default:
      return { image: 'none', size: 'auto' };
  }
}

/**
 * Turn a theme into CSS custom properties the dashboard reads. The
 * theme is normalized first, so every value here is a validated
 * color/number/enum or CSS generated from one — never raw input.
 */
export function themeToCssVars(theme) {
  const t = normalizeTheme(theme);
  const c = t.colors;
  // Status/button text colors derived from the theme instead of
  // hard-coded in the dashboard: white on the console theme's green
  // accent was 2.28:1, and the old fixed error/ok greens/reds were
  // ~2:1 on the light theme's white surface. Pick whichever of
  // black/white reads better on the accent, and dark/light status
  // colors by surface luminance, so custom themes stay readable too.
  const onAccent = contrastRatio('#000000', c.accent) >= contrastRatio('#ffffff', c.accent)
    ? '#000000' : '#ffffff';
  const lightSurface = relativeLuminance(c.surface) > 0.35;
  const border = c.border || mixHex(c.surface, c.muted, 0.45);
  const bg = t.background;
  const pattern = bg.type === 'pattern' ? patternCss(bg.pattern, c.muted) : { image: 'none', size: 'auto' };
  const gap = Math.round(t.spacing * DENSITY_GAP_MULTIPLIER[t.density] * 100) / 100;
  return {
    '--theme-bg': c.background,
    '--theme-surface': c.surface,
    // Derived so inset tiles/bubbles/inputs and borders stay visible
    // on light surfaces too, not just dark ones.
    '--theme-inset': mixHex(c.surface, c.background, 0.55),
    '--theme-border': border,
    '--theme-text': c.text,
    '--theme-muted': c.muted,
    '--theme-accent': c.accent,
    '--theme-on-accent': onAccent,
    '--theme-error': lightSurface ? '#b91c1c' : '#f87171',
    '--theme-ok': lightSurface ? '#047857' : '#34d399',
    '--theme-font': t.font,
    '--theme-font-scale': String(t.fontScale),
    '--theme-gap': `${gap}px`,
    '--theme-radius': t.cornerRadius !== undefined
      ? `${t.cornerRadius}px`
      : t.tileShape === 'square' ? '4px' : t.tileShape === 'pill' ? '999px' : '16px',
    '--theme-shadow': String(t.shadow),
    '--theme-widget-shadow': `0 8px 24px rgba(0, 0, 0, ${(t.shadow * 0.55).toFixed(3)})`,
    '--theme-glow': String(t.glow),
    '--theme-accent-glow': t.glow > 0
      ? `0 0 ${Math.round(t.glow * 24)}px ${hexToRgba(c.accent, 0.45)}` : 'none',
    '--theme-widget-opacity': String(t.widgetOpacity),
    '--theme-animations': t.animations ? 'on' : 'off',
    '--theme-animation-speed': String(t.animationSpeed),
    '--theme-density': t.density,
    '--theme-bg-type': bg.type,
    '--theme-bg-gradient': bg.type === 'gradient'
      ? `linear-gradient(${bg.gradientAngle}deg, ${bg.gradientFrom}, ${bg.gradientTo})` : 'none',
    '--theme-bg-gradient-from': bg.gradientFrom,
    '--theme-bg-gradient-to': bg.gradientTo,
    '--theme-bg-gradient-angle': `${bg.gradientAngle}deg`,
    '--theme-bg-pattern': pattern.image,
    '--theme-bg-pattern-size': pattern.size,
    '--theme-bg-blur': `${bg.blur}px`,
    '--theme-bg-dim': String(bg.dim)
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
 * same JSON, so sharing a theme is sending one file. Themes are
 * stored and returned in canonical (normalized) form.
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
        // Normalize on load: legacy fonts migrate, backgroundImage
        // and unknown fields are stripped from the in-memory copy.
        this._userThemes.set(theme.id, normalizeTheme(theme));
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

  /** Full canonical theme by id, or null. */
  getTheme(id) {
    this.loadUserThemes();
    const theme = BUILTIN_THEMES.find((t) => t.id === id) || this._userThemes.get(id) || null;
    return theme ? normalizeTheme(theme) : null;
  }

  getCurrentTheme() {
    return this.getTheme(this.currentId) || normalizeTheme(BUILTIN_THEMES[0]);
  }

  applyTheme(id) {
    const theme = this.getTheme(id);
    if (!theme) throw new Error(`Unknown theme: ${id}`);
    this.currentId = theme.id;
    try { writeJsonAtomic(join(this.baseDir, 'theme.json'), { currentId: theme.id }); }
    catch (error) { console.warn(`[Themes] Could not persist theme choice: ${error.message}`); }
    return theme;
  }

  /**
   * Save a validated user theme as <id>.json under configs/themes/.
   * Validation is strict (bad colors/ranges are errors, as before);
   * what is stored is the canonical form, so unknown fields,
   * backgroundImage, and any customCss are stripped here.
   */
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
    // Size-check the raw input, before stripping, so a padded file
    // is refused rather than silently shrunk.
    if (Buffer.byteLength(JSON.stringify(theme, null, 2), 'utf8') > MAX_THEME_FILE_BYTES) {
      throw new Error(`Theme is too large (max ${MAX_THEME_FILE_BYTES / 1024} KB)`);
    }
    // Count what is actually on disk, not just this process's cache.
    this.loadUserThemes();
    if (!this._userThemes.has(theme.id) && this._userThemes.size >= MAX_CUSTOM_THEMES) {
      throw new Error(
        `Theme limit reached (max ${MAX_CUSTOM_THEMES} custom themes) — ` +
        'delete a theme to add another'
      );
    }
    const canonical = normalizeTheme(theme);
    mkdirSync(this.themesDir, { recursive: true });
    writeJsonAtomic(join(this.themesDir, `${canonical.id}.json`), canonical);
    this._userThemes.set(canonical.id, canonical);
    return canonical;
  }

  /** Delete a user theme. Built-ins cannot be deleted. */
  deleteTheme(id) {
    if (BUILTIN_THEMES.some((b) => b.id === id)) {
      throw new Error(`Theme '${id}' is a built-in theme and cannot be deleted`);
    }
    this.loadUserThemes();
    if (!this._userThemes.has(id)) throw new Error(`Unknown theme: ${id}`);
    rmSync(join(this.themesDir, `${id}.json`), { force: true });
    this._userThemes.delete(id);
    // Deleting the theme in use falls back to the default look
    // instead of leaving currentId pointing at nothing.
    if (this.currentId === id) this.applyTheme(DEFAULT_THEME_ID);
    return { id, deleted: true, currentId: this.currentId };
  }

  /** Copy any theme (built-in or user) to a new user theme id. */
  duplicateTheme(id, newId, newName) {
    this.loadUserThemes();
    if (this._userThemes.has(newId) || BUILTIN_THEMES.some((b) => b.id === newId)) throw new Error(`Theme id '${newId}' already exists (built-in or user theme) — pick another id`);
    const source = this.getTheme(id);
    if (!source) throw new Error(`Unknown theme: ${id}`);
    const copy = {
      ...source,
      id: newId,
      name: typeof newName === 'string' && newName.trim() ? newName.trim() : `${source.name} Copy`
    };
    return this.importTheme(copy);
  }

  /**
   * Export a theme as a plain object (JSON) — the shareable file.
   * The wallpaper image is local state and never travels: an
   * image-background theme exports as solid (blur/dim are kept, so
   * re-picking a wallpaper on the other machine restores the feel).
   */
  exportThemeWithNotes(id) {
    const theme = this.getTheme(id);
    if (!theme) throw new Error(`Unknown theme: ${id}`);
    const warnings = [];
    const exported = normalizeTheme(theme);
    if (exported.background.type === 'image') {
      exported.background = { ...exported.background, type: 'solid' };
      warnings.push(
        'This theme uses a wallpaper image, which is stored only on this PC ' +
        'and is not included in the exported theme - the export uses a solid background.'
      );
    }
    return { theme: exported, warnings };
  }

  exportTheme(id) {
    return this.exportThemeWithNotes(id).theme;
  }
}

export default ThemeManager;
