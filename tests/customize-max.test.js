/**
 * Customize-max backend tests: extended theme schema (sanitize /
 * normalize / presets / export), layout settings + xlarge + the
 * customize widget, wallpaper storage, new restyle intents, and the
 * theme/wallpaper API endpoints with auth.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BUILTIN_THEMES, FONT_STACKS, ThemeManager, applyThemePatch, contrastRatio,
  normalizeTheme, sanitizeTheme, sanitizeThemePatch, themeContrastWarnings,
  themeToCssVars, validateTheme
} from '../src/ui/themes.js';
import {
  LayoutManager, WIDGETS, WIDGET_SIZES, defaultLayout, sanitizeLayoutSettings,
  validateLayout
} from '../src/ui/layout.js';
import {
  MAX_WALLPAPER_BYTES, WallpaperManager, detectImageType
} from '../src/ui/wallpaper.js';
import { parseRestyle, applyRestyle } from '../src/ui/restyle.js';
import { initAPI } from '../src/core/api.js';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'ai-os-customize-max-'));
}

function userTheme(overrides = {}) {
  return {
    id: 'my-theme',
    name: 'My Theme',
    description: 'mine',
    colors: {
      background: '#101820', surface: '#1c2836', text: '#f2f6fa',
      muted: '#a9bccd', accent: '#7c3aed', border: '#334155'
    },
    fontStack: 'rounded',
    spacing: 20,
    tileShape: 'rounded',
    layout: 'grid',
    ...overrides
  };
}

// --- Theme schema ---

test('FONT_STACKS has the six system stacks and no downloads', () => {
  assert.deepEqual(
    Object.keys(FONT_STACKS).sort(),
    ['condensed', 'humanist', 'mono', 'rounded', 'serif', 'system']
  );
  for (const stack of Object.values(FONT_STACKS)) {
    assert.doesNotMatch(stack, /url\(|http|@font-face/i);
  }
});

test('sanitizeTheme clamps numbers, falls back colors, strips unknown/raw fields', () => {
  const clean = sanitizeTheme({
    id: 'evil',
    name: 'Evil',
    colors: { background: '#000000', surface: '#111111', text: '#ffffff', muted: '#aaaaaa', accent: 'red; } body { display: none' },
    font: 'Comic Sans MS',
    spacing: 999,
    tileShape: 'triangle',
    fontScale: 99,
    density: 'cozy',
    cornerRadius: 400,
    shadow: -3,
    glow: 7,
    animations: 'yes',
    animationSpeed: 0.01,
    widgetOpacity: 0.1,
    background: { type: 'image', gradientFrom: 'url(javascript:alert(1))', gradientAngle: 720, pattern: 'stars', blur: 99, dim: 4 },
    backgroundImage: 'javascript:alert(1)',
    customCss: 'body { display: none }',
    onclick: 'alert(1)'
  });
  assert.equal(clean.spacing, 48);
  assert.equal(clean.fontScale, 1.3);
  assert.equal(clean.cornerRadius, 40);
  assert.equal(clean.shadow, 0);
  assert.equal(clean.glow, 1);
  assert.equal(clean.animationSpeed, 0.5);
  assert.equal(clean.widgetOpacity, 0.55);
  assert.equal(clean.tileShape, 'rounded');
  assert.equal(clean.density, 'comfortable');
  assert.equal(clean.animations, true);
  // Invalid accent falls back to the default theme's, never raw CSS.
  assert.match(clean.colors.accent, /^#[0-9a-f]{6}$/);
  assert.notEqual(clean.colors.accent, 'red; } body { display: none');
  assert.equal(clean.background.gradientAngle, 360);
  assert.equal(clean.background.blur, 24);
  assert.equal(clean.background.dim, 0.85);
  assert.equal(clean.background.pattern, 'none');
  assert.match(clean.background.gradientFrom, /^#[0-9a-f]{6}$/);
  assert.equal(clean.backgroundImage, undefined);
  assert.equal(clean.customCss, undefined);
  assert.equal(clean.onclick, undefined);
  assert.deepEqual(validateTheme(clean), []);
});

test('normalizeTheme migrates legacy fonts to stack ids and fills defaults', () => {
  const mono = normalizeTheme({ ...userTheme(), fontStack: undefined, font: 'monospace' });
  assert.equal(mono.fontStack, 'mono');
  assert.equal(mono.font, FONT_STACKS.mono);

  const legacyStack = normalizeTheme({
    ...userTheme(), fontStack: undefined,
    font: "system-ui, -apple-system, 'Segoe UI', sans-serif"
  });
  assert.equal(legacyStack.fontStack, 'system');

  const byId = normalizeTheme({ ...userTheme(), font: undefined, fontStack: 'serif' });
  assert.equal(byId.font, FONT_STACKS.serif);

  const defaults = normalizeTheme(userTheme());
  assert.equal(defaults.fontScale, 1);
  assert.equal(defaults.density, 'comfortable');
  assert.equal(defaults.animations, true);
  assert.equal(defaults.widgetOpacity, 1);
  assert.equal(defaults.background.type, 'solid');
  assert.equal(defaults.cornerRadius, undefined, 'no explicit radius unless set');
});

test('validateTheme accepts extended fields and rejects out-of-range ones', () => {
  const full = userTheme({
    fontScale: 1.2, density: 'spacious', cornerRadius: 24, shadow: 0.5,
    glow: 0.5, animations: false, animationSpeed: 1.5, widgetOpacity: 0.8,
    background: { type: 'gradient', gradientFrom: '#000000', gradientTo: '#222222', gradientAngle: 90, pattern: 'dots', blur: 4, dim: 0.2 }
  });
  assert.deepEqual(validateTheme(full), []);
  for (const bad of [
    { fontScale: 2 }, { density: 'cozy' }, { cornerRadius: 41 },
    { shadow: 2 }, { glow: -1 }, { animations: 'off' },
    { animationSpeed: 3 }, { widgetOpacity: 0.2 },
    { colors: { ...full.colors, border: 'blue' } },
    { fontStack: 'comic-sans' },
    { background: { type: 'video' } },
    { background: { type: 'pattern', pattern: 'stars' } },
    { background: { blur: 25 } },
    { background: { dim: 0.9 } }
  ]) {
    assert.ok(validateTheme({ ...full, ...bad }).length > 0, JSON.stringify(bad));
  }
  // Legacy backgroundImage never errors — it is stripped, not stored.
  assert.deepEqual(validateTheme({ ...full, backgroundImage: 'https://example.com/x.png' }), []);
});

test('all built-in presets pass AA contrast for text and muted', () => {
  const ids = BUILTIN_THEMES.map((t) => t.id);
  for (const id of ['minimal-dark', 'light', 'console', 'neon', 'cozy-warm',
                    'forest', 'ocean', 'mono-terminal', 'pastel']) {
    assert.ok(ids.includes(id), `preset ${id} exists`);
  }
  for (const theme of BUILTIN_THEMES) {
    const t = normalizeTheme(theme);
    assert.ok(contrastRatio(t.colors.text, t.colors.background) >= 4.5, `${t.id} text/bg`);
    assert.ok(contrastRatio(t.colors.muted, t.colors.background) >= 4.5, `${t.id} muted/bg`);
    assert.deepEqual(themeContrastWarnings(t), [], `${t.id} has no contrast warnings`);
    assert.deepEqual(validateTheme(theme), [], `${t.id} validates`);
  }
  // The original three defaults are unchanged.
  const dark = BUILTIN_THEMES.find((t) => t.id === 'minimal-dark');
  assert.equal(dark.colors.background, '#0f172a');
  assert.equal(dark.spacing, 16);
  assert.equal(BUILTIN_THEMES.find((t) => t.id === 'console').tileShape, 'square');
});

test('themeToCssVars emits every extended var from validated values only', () => {
  const vars = themeToCssVars(userTheme({
    cornerRadius: 30, fontScale: 1.15, density: 'compact', shadow: 0.5,
    glow: 0.5, animations: false, animationSpeed: 1.5, widgetOpacity: 0.8,
    background: { type: 'gradient', gradientFrom: '#101820', gradientTo: '#7c3aed', gradientAngle: 45, pattern: 'none', blur: 6, dim: 0.3 }
  }));
  assert.equal(vars['--theme-border'], '#334155', 'explicit border wins');
  assert.equal(vars['--theme-radius'], '30px', 'cornerRadius overrides tileShape');
  assert.equal(vars['--theme-font-scale'], '1.15');
  assert.equal(vars['--theme-gap'], '13px', 'compact density shrinks the 20px gap');
  assert.equal(vars['--theme-shadow'], '0.5');
  assert.equal(vars['--theme-glow'], '0.5');
  assert.equal(vars['--theme-widget-opacity'], '0.8');
  assert.equal(vars['--theme-animations'], 'off');
  assert.equal(vars['--theme-animation-speed'], '1.5');
  assert.equal(vars['--theme-bg-gradient'], 'linear-gradient(45deg, #101820, #7c3aed)');
  assert.equal(vars['--theme-bg-blur'], '6px');
  assert.equal(vars['--theme-bg-dim'], '0.3');
  assert.equal(vars['--theme-font'], FONT_STACKS.rounded);

  const pattern = themeToCssVars(userTheme({
    background: { type: 'pattern', pattern: 'dots' }
  }));
  assert.match(pattern['--theme-bg-pattern'], /^radial-gradient\(circle, rgba\(/);
  assert.equal(pattern['--theme-bg-gradient'], 'none');

  // Hostile input cannot smuggle CSS through the vars.
  const hostile = themeToCssVars({ colors: { accent: 'x; } * { display:none' }, font: 'x' });
  for (const value of Object.values(hostile)) {
    assert.doesNotMatch(value, /display:none/);
  }
});

test('theme manager: import strips image/css, export excludes wallpaper, delete/duplicate', () => {
  const dir = tempDir();
  const manager = new ThemeManager({ baseDir: dir });

  const saved = manager.importTheme(userTheme({
    background: { type: 'image', blur: 8, dim: 0.4 },
    backgroundImage: 'https://example.com/secret.png',
    customCss: 'body{display:none}'
  }));
  assert.equal(saved.backgroundImage, undefined);
  assert.equal(saved.customCss, undefined);
  const onDisk = readFileSync(join(dir, 'themes', 'my-theme.json'), 'utf8');
  assert.doesNotMatch(onDisk, /secret\.png|customCss|display:none/);

  const { theme: exported, warnings } = manager.exportThemeWithNotes('my-theme');
  assert.equal(exported.background.type, 'solid', 'image background exports as solid');
  assert.equal(exported.background.blur, 8, 'blur/dim survive for a future wallpaper');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /wallpaper/i);
  assert.equal(manager.exportTheme('my-theme').background.type, 'solid');
  assert.deepEqual(manager.exportThemeWithNotes('neon').warnings, []);

  const copy = manager.duplicateTheme('neon', 'my-neon', 'My Neon');
  assert.equal(copy.id, 'my-neon');
  assert.equal(copy.name, 'My Neon');
  assert.equal(copy.colors.accent, '#00e5ff');
  assert.throws(() => manager.duplicateTheme('nope', 'x'), /Unknown theme/);
  assert.throws(() => manager.duplicateTheme('neon', 'light'), /built-in/);

  manager.applyTheme('my-neon');
  const deleted = manager.deleteTheme('my-neon');
  assert.equal(deleted.deleted, true);
  assert.equal(manager.getCurrentTheme().id, 'minimal-dark', 'deleting current falls back');
  assert.ok(!existsSync(join(dir, 'themes', 'my-neon.json')));
  assert.throws(() => manager.deleteTheme('neon'), /built-in/);
  assert.throws(() => manager.deleteTheme('nope'), /Unknown theme/);
});

test('model theme patches are sanitized: no raw CSS, no id change, clamped', () => {
  const patch = sanitizeThemePatch({
    id: 'hacked',
    colors: { accent: '#ff0000', background: 'url(javascript:alert(1))' },
    fontScale: 99,
    customCss: '* { display: none }',
    backgroundImage: 'data:image/png;base64,AAAA',
    background: { type: 'gradient', gradientFrom: '#000000', dim: 9 }
  });
  assert.equal(patch.id, undefined);
  assert.equal(patch.colors.accent, '#ff0000');
  assert.equal(patch.colors.background, undefined, 'invalid color dropped, not replaced');
  assert.equal(patch.fontScale, 1.3);
  assert.equal(patch.customCss, undefined);
  assert.equal(patch.backgroundImage, undefined);
  assert.equal(patch.background.dim, 0.85);

  const base = normalizeTheme(userTheme());
  const patched = applyThemePatch(base, patch);
  assert.equal(patched.id, 'my-theme');
  assert.equal(patched.colors.accent, '#ff0000');
  assert.equal(patched.colors.background, base.colors.background, 'untouched colors stay');
  assert.deepEqual(validateTheme(patched), []);

  const pill = applyThemePatch(
    applyThemePatch(base, { cornerRadius: 12 }),
    { tileShape: 'pill', cornerRadius: null }
  );
  assert.equal(pill.cornerRadius, undefined, 'null radius clears back to tileShape');
  assert.equal(themeToCssVars(pill)['--theme-radius'], '999px');
});

// --- Layout ---

test('layout: xlarge size, customize widget in default before apikeys', () => {
  assert.ok(WIDGET_SIZES.includes('xlarge'));
  assert.equal(WIDGETS.customize.defaultSize, 'large');
  const ids = defaultLayout().widgets.map((w) => w.id);
  assert.ok(ids.indexOf('customize') > ids.indexOf('reminders'));
  assert.ok(ids.indexOf('customize') < ids.indexOf('apikeys'));
  assert.equal(ids.at(-2), 'apikeys');
  assert.equal(ids.at(-1), 'permissions');
  assert.deepEqual(validateLayout(defaultLayout()), []);
  assert.equal(defaultLayout().settings.title, 'AI OS Dashboard');
  assert.match(defaultLayout().settings.greeting, /Your computer, your way/);
});

test('layout settings validate strictly and sanitize with salvage', () => {
  const layout = defaultLayout();
  assert.deepEqual(validateLayout({
    ...layout,
    settings: {
      columns: 4, showHeaders: false, showControls: false,
      title: 'My PC', greeting: 'hi', clockFormat: '24',
      dateFormat: 'iso', widgetTitles: { games: 'Arcade', 'panel-x': 'Mine' }
    }
  }), []);
  for (const settings of [
    { columns: 7 }, { columns: 1 }, { showHeaders: 'no' },
    { title: '' }, { title: 'x'.repeat(61) }, { greeting: 'x'.repeat(121) },
    { clockFormat: '13' }, { dateFormat: 'fancy' },
    { widgetTitles: { nope: 'x' } }, { widgetTitles: { games: 'x'.repeat(41) } }
  ]) {
    assert.ok(validateLayout({ ...layout, settings }).length > 0, JSON.stringify(settings));
  }

  const salvaged = sanitizeLayoutSettings({
    columns: 99, showHeaders: 'no', title: '<b>Hi</b>', clockFormat: '24',
    widgetTitles: { games: 'Arcade', nope: 'x', chat: 42 }
  });
  assert.equal(salvaged.columns, 0, 'invalid columns fall back to auto');
  assert.equal(salvaged.showHeaders, true);
  assert.equal(salvaged.title, 'bHi/b', 'markup stripped from titles');
  assert.equal(salvaged.clockFormat, '24');
  assert.deepEqual(salvaged.widgetTitles, { games: 'Arcade' });
});

test('layout manager migrates old layouts and salvages settings separately', () => {
  const dir = tempDir();
  const file = join(dir, 'layout.json');
  // Old saved layout: no settings, no customize widget.
  writeFileSync(file, JSON.stringify({
    version: 1,
    widgets: [{ id: 'games', size: 'wide' }, { id: 'chat', size: 'large' }]
  }));
  const manager = new LayoutManager({ filePath: file });
  const migrated = manager.getLayout();
  assert.equal(migrated.settings.title, 'AI OS Dashboard');
  assert.equal(migrated.settings.columns, 0);
  assert.ok(manager.availableWidgets().some((w) => w.id === 'customize'),
    'existing users gain customize in the Add list');

  manager.resizeWidget('games', 'xlarge');
  assert.equal(manager.getLayout().widgets[0].size, 'xlarge');

  const updated = manager.updateSettings({ columns: 3, widgetTitles: { games: 'Arcade' } });
  assert.equal(updated.settings.columns, 3);
  assert.equal(updated.settings.widgetTitles.games, 'Arcade');
  assert.equal(updated.settings.title, 'AI OS Dashboard', 'other settings kept');
  assert.throws(() => manager.updateSettings({ columns: 9 }), /Invalid layout/);

  // Bad widget + good settings: settings survive. Good widgets + bad
  // settings: widgets survive with salvaged settings.
  writeFileSync(file, JSON.stringify({
    widgets: [{ id: 'games', size: 'wide' }, { id: 'nope', size: 'wide' }],
    settings: { title: 'Kept Title', columns: 4 }
  }));
  const salvaged = new LayoutManager({ filePath: file }).getLayout();
  assert.deepEqual(salvaged.widgets, [{ id: 'games', size: 'wide' }]);
  assert.equal(salvaged.settings.title, 'Kept Title');
  assert.equal(salvaged.settings.columns, 4);

  writeFileSync(file, JSON.stringify({
    widgets: [{ id: 'games', size: 'xlarge' }],
    settings: { columns: 42, clockFormat: '24' }
  }));
  const salvaged2 = new LayoutManager({ filePath: file }).getLayout();
  assert.equal(salvaged2.widgets[0].size, 'xlarge');
  assert.equal(salvaged2.settings.columns, 0);
  assert.equal(salvaged2.settings.clockFormat, '24');
});

// --- Wallpaper ---

test('wallpaper manager: magic bytes, caps, replace, traversal, delete', () => {
  const dir = tempDir();
  const manager = new WallpaperManager({ baseDir: dir });
  assert.equal(manager.getMetadata(), null);

  const saved = manager.save({ imageBase64: PNG_1PX, mime: 'image/png' });
  assert.match(saved.id, /^[a-f0-9]{32}$/);
  assert.equal(saved.mime, 'image/png');
  assert.equal(saved.url, `/api/wallpaper/image/${saved.id}`);
  assert.equal(saved.path, undefined, 'metadata never exposes a path');
  const meta = manager.getMetadata();
  assert.equal(meta.id, saved.id);
  assert.ok(meta.bytes > 0);
  assert.ok(existsSync(join(dir, 'wallpaper', `${saved.id}.png`)));
  assert.ok(existsSync(join(dir, 'wallpaper.json')));
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(dir, 'wallpaper', `${saved.id}.png`)).mode & 0o777, 0o600);
  }
  assert.equal(manager.resolveImage(saved.id).mime, 'image/png');

  // Data URLs (what a file input produces) work too, and replacing
  // removes the previous file.
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]).toString('base64');
  const replaced = manager.save({ imageBase64: `data:image/gif;base64,${gif}` });
  assert.equal(replaced.mime, 'image/gif');
  assert.notEqual(replaced.id, saved.id);
  assert.ok(!existsSync(join(dir, 'wallpaper', `${saved.id}.png`)), 'old wallpaper removed');
  assert.equal(manager.resolveImage(saved.id), null, 'old id no longer resolves');

  // Traversal / non-id requests never resolve.
  for (const bad of ['../../etc/passwd', '..%2f..%2fsecret', 'wallpaper.json', '', null, 42]) {
    assert.equal(manager.resolveImage(bad), null, String(bad));
  }

  // SVG/HTML and mime mismatches are refused by magic bytes.
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
  assert.throws(() => manager.save({ imageBase64: svg, mime: 'image/png' }), /PNG, JPEG, WebP, or GIF/);
  assert.throws(() => manager.save({ imageBase64: PNG_1PX, mime: 'image/jpeg' }), /do not match/);
  assert.throws(() => manager.save({ imageBase64: '!!!not-base64!!!' }), /base64/);
  assert.throws(() => manager.save({}), /imageBase64 is required/);

  // Oversized decoded image is refused (413), even with valid magic.
  const huge = Buffer.alloc(MAX_WALLPAPER_BYTES + 1);
  Buffer.from(PNG_1PX, 'base64').copy(huge);
  assert.throws(
    () => manager.save({ imageBase64: huge.toString('base64') }),
    (err) => err.status === 413
  );

  assert.equal(manager.remove(), true);
  assert.equal(manager.getMetadata(), null);
  assert.equal(manager.remove(), false);
});

test('detectImageType recognizes png/jpeg/webp/gif only', () => {
  assert.equal(detectImageType(Buffer.from(PNG_1PX, 'base64')).mime, 'image/png');
  assert.equal(
    detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])).mime,
    'image/jpeg'
  );
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)]);
  assert.equal(detectImageType(webp).mime, 'image/webp');
  assert.equal(detectImageType(Buffer.from('<html>hello world</html>')), null);
  assert.equal(detectImageType(Buffer.from('short')), null);
});

// --- Restyle ---

test('restyle: new preset, color, tile, motion, density, opacity intents', () => {
  const cases = [
    ['make it neon', 'apply-theme', 'neon'],
    ['cozy warm', 'apply-theme', 'cozy-warm'],
    ['switch to the forest theme', 'apply-theme', 'forest'],
    ['ocean look', 'apply-theme', 'ocean'],
    ['mono terminal', 'apply-theme', 'mono-terminal'],
    ['make it pastel', 'apply-theme', 'pastel'],
    ['make it purple', 'customize-theme', undefined],
    ['make it dark blue', 'customize-theme', undefined],
    ['light pink theme', 'customize-theme', undefined],
    ['big rounded tiles', 'customize-theme', undefined],
    ['square tiles', 'customize-theme', undefined],
    ['pill tiles', 'customize-theme', undefined],
    ['minimal no animations', 'customize-theme', undefined],
    ['turn animations off', 'customize-theme', undefined],
    ['turn animations back on', 'customize-theme', undefined],
    ['games huge', 'widget-size', undefined],
    ['make games bigger', 'widget-size', undefined],
    ['bigger text', 'customize-theme', undefined],
    ['make the text smaller', 'customize-theme', undefined],
    ['compact', 'customize-theme', undefined],
    ['make it spacious', 'customize-theme', undefined],
    ['transparent widgets', 'customize-theme', undefined],
    ['solid widgets', 'customize-theme', undefined],
    ['hide the widget headers', 'layout-settings', undefined],
    ['show the controls', 'layout-settings', undefined]
  ];
  for (const [message, type, themeId] of cases) {
    const parsed = parseRestyle(message);
    assert.ok(parsed, `'${message}' should parse`);
    assert.equal(parsed.action.type, type, `'${message}'`);
    if (themeId) assert.equal(parsed.action.themeId, themeId, `'${message}'`);
  }
  assert.equal(parseRestyle('make it dark blue').action.shade, 'dark');
  assert.equal(parseRestyle('make it dark blue').action.color, 'blue');
  assert.equal(parseRestyle('games huge').action.size, 'xlarge');
});

test('restyle: color/preset words in statements and questions do not fire', () => {
  for (const message of [
    'purple is my favorite color',
    'the sky is blue today',
    'i like green',
    'what does neon mean?',
    'is pastel a good look?',
    'forest fires are scary',
    'i went to the ocean yesterday',
    'yellow submarine is a song',
    'red dead redemption is fun',
    "don't make it purple",
    "i don't want a neon theme",
    'never make it compact',
    'my friend told me to make it neon',
    'he said "make it purple"',
    'how do i make it purple?',
    'compact cars are efficient',
    'transparent pricing is good',
    'bigger text is easier to read'
  ]) {
    assert.equal(parseRestyle(message), null, `'${message}' should not restyle`);
  }
});

test('applyRestyle customize-theme clones built-ins to my-look, then updates it', () => {
  const dir = tempDir();
  const themeManager = new ThemeManager({ baseDir: dir });
  const layoutManager = new LayoutManager({ filePath: join(dir, 'layout.json') });
  const managers = { themeManager, layoutManager };

  let result = applyRestyle(parseRestyle('make it purple'), managers);
  assert.equal(result.applied, true);
  assert.equal(result.themeId, 'my-look');
  let current = themeManager.getCurrentTheme();
  assert.equal(current.id, 'my-look');
  assert.equal(current.colors.accent, '#a855f7');
  assert.equal(current.background.type, 'gradient');
  assert.ok(contrastRatio(current.colors.text, current.colors.background) >= 4.5);
  // The built-in it was based on is untouched.
  assert.equal(themeManager.getTheme('minimal-dark').colors.accent, '#3b82f6');

  // Second customization updates my-look in place, keeping the color.
  result = applyRestyle(parseRestyle('bigger text'), managers);
  assert.equal(result.themeId, 'my-look');
  current = themeManager.getCurrentTheme();
  assert.equal(current.fontScale, 1.1);
  assert.equal(current.colors.accent, '#a855f7');
  for (let i = 0; i < 5; i++) applyRestyle(parseRestyle('bigger text'), managers);
  assert.equal(themeManager.getCurrentTheme().fontScale, 1.3, 'font scale clamps');

  applyRestyle(parseRestyle('turn animations off'), managers);
  assert.equal(themeManager.getCurrentTheme().animations, false);
  applyRestyle(parseRestyle('make it compact'), managers);
  assert.equal(themeManager.getCurrentTheme().density, 'compact');
  applyRestyle(parseRestyle('transparent widgets'), managers);
  assert.equal(themeManager.getCurrentTheme().widgetOpacity, 0.75);
  applyRestyle(parseRestyle('pill tiles'), managers);
  assert.equal(themeManager.getCurrentTheme().tileShape, 'pill');

  result = applyRestyle(parseRestyle('games huge'), managers);
  assert.equal(result.applied, true);
  const layout = layoutManager.getLayout();
  assert.equal(layout.widgets[0].id, 'games');
  assert.equal(layout.widgets[0].size, 'xlarge');

  applyRestyle(parseRestyle('hide the headers'), managers);
  assert.equal(layoutManager.getLayout().settings.showHeaders, false);

  // A light current theme gets the light color tint.
  themeManager.applyTheme('light');
  applyRestyle(parseRestyle('make it teal'), managers);
  current = themeManager.getCurrentTheme();
  assert.equal(current.colors.background, '#f0fdfa');
  assert.ok(contrastRatio(current.colors.text, current.colors.background) >= 4.5);
});

// --- API ---

async function startApi() {
  const dir = tempDir();
  const themeManager = new ThemeManager({ baseDir: dir });
  const layoutManager = new LayoutManager({ filePath: join(dir, 'layout.json') });
  const wallpaperManager = new WallpaperManager({ baseDir: dir });
  const app = express();
  initAPI(app, {
    ai: {
      chat: async (msg) => `echo: ${msg}`,
      lastResult: { backend: 'mock' },
      getInfo: () => ({ backend: 'mock', mode: 'hybrid' })
    },
    apiKey: 'test-configured-key-123',
    keyManager: null,
    themeManager,
    layoutManager,
    wallpaperManager
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return {
    dir, themeManager, layoutManager, wallpaperManager, server,
    base: `http://127.0.0.1:${server.address().port}`,
    auth: { 'Content-Type': 'application/json', 'x-api-key': 'test-configured-key-123' }
  };
}

async function stopApi(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

test('API: theme create/get/duplicate/delete with auth', async () => {
  const { server, base, auth } = await startApi();
  try {
    // Mutations require auth once a key is configured.
    for (const [method, path, body] of [
      ['POST', '/api/themes', userTheme()],
      ['DELETE', '/api/themes/my-theme', undefined],
      ['POST', '/api/themes/neon/duplicate', { id: 'copy' }]
    ]) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      });
      assert.equal(res.status, 401, `${method} ${path} without key`);
    }

    const created = await fetch(`${base}/api/themes`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ theme: userTheme({ customCss: 'x{}' }) })
    });
    assert.equal(created.status, 200);
    const createdBody = await created.json();
    assert.equal(createdBody.theme.id, 'my-theme');
    assert.equal(createdBody.theme.customCss, undefined);
    assert.ok(createdBody.cssVars['--theme-accent']);
    assert.deepEqual(createdBody.contrastWarnings, []);

    // Reads stay open for the pre-unlock dashboard.
    const got = await fetch(`${base}/api/themes/my-theme`);
    assert.equal(got.status, 200);
    assert.equal((await got.json()).theme.name, 'My Theme');
    assert.equal((await fetch(`${base}/api/themes/nope`)).status, 404);

    const list = await (await fetch(`${base}/api/themes`)).json();
    assert.ok(list.themes.some((t) => t.id === 'neon' && t.builtin));
    assert.ok(list.current.cssVars['--theme-bg-gradient'] !== undefined);

    const dup = await fetch(`${base}/api/themes/my-theme/duplicate`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ id: 'my-theme-2', name: 'Second' })
    });
    assert.equal(dup.status, 200);
    assert.equal((await dup.json()).theme.name, 'Second');

    const del = await fetch(`${base}/api/themes/my-theme-2`, { method: 'DELETE', headers: auth });
    assert.equal(del.status, 200);
    assert.equal((await fetch(`${base}/api/themes/my-theme-2`)).status, 404);
    const delBuiltin = await fetch(`${base}/api/themes/neon`, { method: 'DELETE', headers: auth });
    assert.equal(delBuiltin.status, 400);

    // Invalid theme is a clean 400 with details.
    const bad = await fetch(`${base}/api/themes`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ theme: userTheme({ fontScale: 9 }) })
    });
    assert.equal(bad.status, 400);
    assert.ok((await bad.json()).details.length > 0);
  } finally {
    await stopApi(server);
  }
});

test('API: export of an image-background theme warns and excludes the image', async () => {
  const { server, base, auth, themeManager } = await startApi();
  try {
    themeManager.importTheme(userTheme({
      id: 'wall-theme',
      background: { type: 'image', blur: 10, dim: 0.5 }
    }));
    const res = await fetch(`${base}/api/themes/wall-theme/export`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('x-ai-os-warning') || '', /wallpaper/i);
    const exported = await res.json();
    assert.equal(exported.background.type, 'solid');
    assert.equal(exported.backgroundImage, undefined);
    void auth;
  } finally {
    await stopApi(server);
  }
});

test('API: wallpaper upload/metadata/image/delete with auth and headers', async () => {
  const { server, base, auth } = await startApi();
  try {
    assert.equal((await fetch(`${base}/api/wallpaper`)).status, 401);
    const empty = await (await fetch(`${base}/api/wallpaper`, { headers: auth })).json();
    assert.equal(empty.wallpaper, null);

    const unauth = await fetch(`${base}/api/wallpaper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: PNG_1PX, mime: 'image/png' })
    });
    assert.equal(unauth.status, 401);
    assert.equal((await fetch(`${base}/api/wallpaper`, { method: 'DELETE' })).status, 401);

    const uploaded = await fetch(`${base}/api/wallpaper`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ imageBase64: PNG_1PX, mime: 'image/png' })
    });
    assert.equal(uploaded.status, 200);
    const { wallpaper } = await uploaded.json();
    assert.match(wallpaper.id, /^[a-f0-9]{32}$/);
    assert.equal(wallpaper.path, undefined);

    const meta = await (await fetch(`${base}/api/wallpaper`, { headers: auth })).json();
    assert.equal(meta.wallpaper.id, wallpaper.id);

    const image = await fetch(`${base}${wallpaper.url}`);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.match(image.headers.get('cache-control') || '', /immutable/);
    assert.ok((await image.arrayBuffer()).byteLength > 0);

    // Traversal and unknown ids are 404, never a file read.
    assert.equal((await fetch(`${base}/api/wallpaper/image/..%2f..%2fwallpaper.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/wallpaper/image/${'a'.repeat(32)}`)).status, 404);

    // SVG upload is refused even with a png mime claim.
    const svg = Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64');
    const refused = await fetch(`${base}/api/wallpaper`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ imageBase64: svg, mime: 'image/png' })
    });
    assert.equal(refused.status, 400);

    const removed = await fetch(`${base}/api/wallpaper`, { method: 'DELETE', headers: auth });
    assert.equal(removed.status, 200);
    assert.equal((await removed.json()).removed, true);
    assert.equal((await (await fetch(`${base}/api/wallpaper`, { headers: auth })).json()).wallpaper, null);
    assert.equal((await fetch(`${base}${wallpaper.url}`)).status, 404);
  } finally {
    await stopApi(server);
  }
});

test('API: layout save carries settings; other routes keep the small body cap', async () => {
  const { server, base, auth } = await startApi();
  try {
    const layout = defaultLayout();
    layout.settings = { ...layout.settings, columns: 4, title: 'David OS' };
    layout.widgets = layout.widgets.map((w) =>
      w.id === 'games' ? { ...w, size: 'xlarge' } : w);
    const saved = await fetch(`${base}/api/layout`, {
      method: 'POST', headers: auth, body: JSON.stringify({ layout })
    });
    assert.equal(saved.status, 200);
    const body = await saved.json();
    assert.equal(body.layout.settings.columns, 4);
    assert.equal(body.layout.settings.title, 'David OS');

    const got = await (await fetch(`${base}/api/layout`)).json();
    assert.equal(got.layout.settings.title, 'David OS');
    assert.ok(got.widgets.customize, 'customize widget is offered');

    // The 8mb wallpaper allowance does not leak to other routes.
    const huge = await fetch(`${base}/api/themes`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ theme: userTheme({ description: 'x'.repeat(300 * 1024) }) })
    });
    assert.equal(huge.status, 413);
  } finally {
    await stopApi(server);
  }
});

test('hardening: duplicate/import collisions, bare reset, panel salvage', async () => {
  const { ThemeManager } = await import('../src/ui/themes.js');
  const { parseRestyle } = await import('../src/ui/restyle.js');
  const dir = mkdtempSync(join(tmpdir(), 'aios-hard-'));
  const tm = new ThemeManager({ baseDir: dir });
  tm.duplicateTheme('neon', 'mine', 'Mine');
  assert.throws(() => tm.duplicateTheme('forest', 'mine', 'Clobber'), /already exists/);
  assert.equal(parseRestyle('reset it'), null);
  assert.equal(parseRestyle('clean up'), null);
  assert.ok(parseRestyle('reset the layout'));
});
