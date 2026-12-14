/**
 * Customize frontend tests — static assertions on dashboard.html.
 * The backend contract (extended themes, wallpaper, layout
 * settings) is provided separately, so these tests pin the
 * frontend wiring without needing those endpoints to exist.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const html = readFileSync(join(root, 'src', 'ui', 'dashboard.html'), 'utf8');
const layoutJs = readFileSync(join(root, 'src', 'ui', 'layout.js'), 'utf8');

// The customize section, for assertions that must not be satisfied
// by unrelated widgets elsewhere in the file.
const start = html.indexOf('// --- Customize widget');
const end = html.indexOf('// --- end Customize widget');
assert.ok(start !== -1 && end > start, 'customize section markers exist');
const cz = html.slice(start, end);

test('customize widget is registered and reachable from the toolbar', () => {
  assert.match(html, /case 'customize':/);
  assert.match(html, /buildCustomizeWidget\(id\)/);
  assert.match(html, /id="customizeBtn"/);
  assert.match(html, /openCustomize/);
  // Adds the widget through a layout save when it is missing.
  assert.match(cz, /saveLayout\(\[\.\.\.layout\.widgets, \{ id: 'customize', size: 'large' \}\]\)/);
  assert.match(cz, /scrollIntoView/);
  // layout.js knows the widget too (add-a-widget list / validation).
  assert.match(layoutJs, /customize: \{ id: 'customize', name: 'Customize'/);
});

test('theme editor has every live-preview control from the contract', () => {
  for (const id of [
    'customizeName', 'customizeColorBackground', 'customizeColorSurface',
    'customizeColorAccent', 'customizeColorText', 'customizeColorMuted',
    'customizeColorBorder', 'customizeFontStack', 'customizeFontScale',
    'customizeSpacing', 'customizeCornerRadius', 'customizeDensity',
    'customizeTileShape', 'customizeShadow', 'customizeGlow',
    'customizeWidgetOpacity', 'customizeAnimationSpeed', 'customizeAnimations',
    'customizeBgType', 'customizeBgPattern', 'customizeGradientFrom',
    'customizeGradientTo', 'customizeGradientAngle', 'customizeBgBlur',
    'customizeBgDim'
  ]) {
    assert.ok(cz.includes(`'${id}'`), `editor control ${id}`);
  }
  // Font stacks and background/pattern/density options.
  for (const option of ['system', 'rounded', 'serif', 'mono', 'condensed', 'humanist',
    'solid', 'gradient', 'pattern', 'image', 'dots', 'grid', 'diagonal',
    'compact', 'comfortable', 'spacious', 'rounded', 'square', 'pill']) {
    assert.ok(cz.includes(`'${option}'`), `option ${option}`);
  }
  // fontScale slider covers the contract range.
  assert.match(cz, /customizeFontScale', 'Text size', '0\.85', '1\.3'/);
  // Live preview applies CSS vars immediately; Revert restores saved.
  assert.match(cz, /applyThemeObject\(draft, null, true\)/);
  assert.match(cz, /customizeRevertBtn/);
  assert.match(cz, /customizeDraft = normalizeTheme\(currentTheme/);
  // New CSS vars are derived and consumed by the stylesheet.
  for (const cssVar of ['--theme-font-scale', '--theme-widget-opacity', '--theme-shadow',
    '--theme-glow', '--theme-animation-speed', '--theme-corner-radius']) {
    assert.ok(html.includes(cssVar), `css var ${cssVar}`);
  }
  assert.match(html, /color-mix\(in srgb, var\(--theme-surface.*--theme-widget-opacity/);
  assert.match(html, /body\.no-animations/);
});

test('contrast warning computes ratios and warns below 4.5 without blocking', () => {
  assert.match(cz, /function contrastRatio\(a, b\)/);
  assert.match(cz, /contrastRatio\(draft\.colors\.text, draft\.colors\.background\)/);
  assert.match(cz, /contrastRatio\(draft\.colors\.muted, draft\.colors\.background\)/);
  assert.match(cz, /textRatio < 4\.5/);
  assert.match(cz, /mutedRatio < 4\.5/);
  assert.match(cz, /You can still save it/);
});

test('preset gallery renders swatches for API themes and applies on click', () => {
  assert.match(cz, /customizeGallery/);
  assert.match(cz, /customize-swatches/);
  assert.match(cz, /for \(const theme of themesList\)/);
  assert.match(cz, /applyThemeById\(theme\.id\)/);
  // New builtins are known so Delete stays disabled for them.
  for (const id of ['neon', 'cozy-warm', 'forest', 'ocean', 'mono-terminal', 'pastel']) {
    assert.ok(cz.includes(`'${id}'`), `builtin ${id}`);
  }
  // Header theme select is populated from the API list (new presets
  // appear automatically), not a hard-coded list.
  assert.match(html, /themesList\.forEach/);
});

test('theme save/apply/duplicate/delete/export/import use the contract APIs', () => {
  assert.match(cz, /api\('\/themes', \{ method: 'POST'/);
  assert.match(cz, /api\('\/themes\/apply'/);
  assert.match(cz, /\/duplicate`/);
  assert.match(cz, /method: 'DELETE'.*apiKey: API_KEY/s);
  assert.match(cz, /\/export`/);
  assert.match(cz, /api\('\/themes\/import'/);
  assert.match(cz, /JSON\.parse\(await file\.text\(\)\)/);
  assert.match(cz, /accept: 'application\/json,\.json'/);
  // Delete is user-themes only.
  assert.match(cz, /Built-in themes cannot be deleted/);
  assert.match(cz, /deleteBtn\.disabled = isBuiltinTheme\(draft\)/);
  // 401s are explained plainly.
  assert.match(cz, /error\.status === 401/);
  assert.match(cz, /unlock it in the API Keys widget/);
  assert.match(html, /err\.status = r\.status/);
});

test('wallpaper: downscale to 1920px at quality 0.85, upload, preview, remove', () => {
  assert.match(cz, /customizeWallpaperFile/);
  assert.match(cz, /accept: 'image\/\*'/);
  assert.match(cz, /1920 \/ Math\.max\(width, height\)/);
  assert.match(cz, /createElement\('canvas'\)/);
  assert.match(cz, /toBlob\('image\/webp', 0\.85\)/);
  assert.match(cz, /toBlob\('image\/jpeg', 0\.85\)/);
  // Canvas-failure fallback keeps a plain size cap message.
  assert.match(cz, /WALLPAPER_MAX_BYTES = 4 \* 1024 \* 1024/);
  assert.match(cz, /over the 4 MB upload cap/);
  assert.match(cz, /api\('\/wallpaper', \{ method: 'POST'/);
  assert.match(cz, /imageBase64/);
  assert.match(cz, /api\('\/wallpaper', \{ method: 'DELETE'/);
  assert.match(cz, /\/api\/wallpaper\/image\//);
  assert.match(cz, /preview\.loading = 'lazy'/);
  assert.match(cz, /preview\.decoding = 'async'/);
  // Local-only note, and export strips wallpaper data.
  assert.match(cz, /never included in an exported theme/);
  assert.match(cz, /const \{ wallpaper, backgroundImage, \.\.\.exportable \} = theme/);
  // Background layer exists with blur/dim handling.
  assert.match(html, /id="bgLayer"/);
  assert.match(html, /id="bgDim"/);
  assert.match(cz, /layer\.style\.filter = bg\.blur > 0/);
  assert.match(cz, /dim\.style\.opacity/);
});

test('layout freedom: columns, headers/controls, title/greeting, clock, renames', () => {
  for (const id of ['customizeColumns', 'customizeShowHeaders', 'customizeShowControls',
    'customizeLayoutTitle', 'customizeLayoutGreeting', 'customizeClockFormat',
    'customizeDateFormat', 'customizeSaveLayoutBtn', 'customizeRenameWrap']) {
    assert.ok(cz.includes(`'${id}'`), `layout control ${id}`);
  }
  assert.match(cz, /\['0', 'Auto'\], \['2', '2'\], \['3', '3'\], \['4', '4'\], \['5', '5'\], \['6', '6'\]/);
  // Settings save preserves widgets/panels via the layout spread.
  assert.match(cz, /const next = \{ \.\.\.\(layout \|\| \{\}\), version: 1, widgets, settings:/);
  assert.match(cz, /saveLayout\(layout\.widgets, settings\)/);
  // Header renders from settings via textContent.
  assert.match(html, /id="dashboardTitle"/);
  assert.match(html, /id="dashboardGreeting"/);
  assert.match(cz, /title\.textContent = s\.title/);
  assert.match(cz, /greeting\.textContent = s\.greeting/);
  // Clock honours 12/24 + date format settings.
  assert.match(html, /hour12: settings\.clockFormat !== '24'/);
  assert.match(html, /settings\.dateFormat === 'iso'/);
  // Grid columns via class, mobile still one column.
  for (const n of [2, 3, 4, 5, 6]) assert.ok(html.includes(`.grid.cols-${n}`), `cols-${n} css`);
  assert.match(html, /@media \(max-width: 700px\) \{\s*\n\s*\.grid, \.grid\.rows, \.grid\.cols-2/);
  // Hide headers/controls classes; toolbar Customize stays visible.
  assert.match(html, /body\.hide-widget-headers \.widget-head \{ display: none; \}/);
  assert.match(html, /body\.hide-widget-controls \.widget-controls \{ display: none; \}/);
  assert.match(cz, /Customize button in the toolbar always stays visible/);
  // Per-widget rename inputs for widgets on screen.
  assert.match(cz, /data-rename-widget|dataset\.renameWidget/);
  assert.match(cz, /widgetTitles\[input\.dataset\.renameWidget\]/);
});

test('xlarge widget size is in the cycle, the card, and the CSS', () => {
  assert.match(html, /\['small', 'medium', 'large', 'xlarge', 'wide'\]/);
  assert.match(html, /\.widget\.size-xlarge \{ grid-column: 1 \/ -1; \}/);
  assert.match(html, /\.grid\.rows \.widget\.size-xlarge/);
});

test('security: no custom CSS, no innerHTML with user strings in the editor', () => {
  assert.ok(!/customCss|custom_css/.test(html), 'no custom CSS field anywhere');
  assert.ok(!/\.innerHTML\s*=/.test(cz), 'customize section never assigns innerHTML');
  // Widget titles (incl. renames) render via textContent.
  assert.match(html, /heading\.textContent = shownTitle/);
  // Imported JSON is parsed and sent to the server for validation.
  assert.match(cz, /validated on the server/);
  // Wallpaper id is charset-checked before it reaches a CSS url().
  assert.match(cz, /\^\[A-Za-z0-9\._-\]\+\$/);
});
