/**
 * Customization tests — themes, layout, restyle intents, games scan.
 * No real games, no real Steam install, no network: the scanner is
 * pointed at fake directories made in a temp folder.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BUILTIN_THEMES, ThemeManager, validateTheme, themeToCssVars, DEFAULT_THEME_ID
} from '../src/ui/themes.js';
import {
  LayoutManager, defaultLayout, validateLayout, WIDGETS
} from '../src/ui/layout.js';
import { parseRestyle, applyRestyle } from '../src/ui/restyle.js';
import {
  scanGames, scanSteamGames, scanDesktopGames, parseDesktopFile, launchGame
} from '../src/games/games.js';

const TRADEMARKED = ['xbox', 'playstation', 'sony', 'microsoft', 'nintendo', 'steam deck'];

// --- Themes ---

test('built-in themes are valid and contain no trademarked names or assets', () => {
  assert.ok(BUILTIN_THEMES.length >= 3, 'ships at least 3 built-in themes');
  const ids = new Set();
  for (const theme of BUILTIN_THEMES) {
    assert.deepEqual(validateTheme(theme), [], `theme ${theme.id} should be valid`);
    assert.ok(!ids.has(theme.id), `duplicate theme id ${theme.id}`);
    ids.add(theme.id);
    const haystack = `${theme.id} ${theme.name} ${theme.description}`.toLowerCase();
    for (const word of TRADEMARKED) {
      assert.ok(!haystack.includes(word), `theme '${theme.id}' mentions trademarked word '${word}'`);
    }
    // No artwork / logo / font files are referenced by any theme.
    assert.ok(!theme.backgroundImage, 'built-in themes ship no images');
  }
  assert.equal(DEFAULT_THEME_ID, 'minimal-dark');
});

test('theme validation rejects bad colors, ids, and tile shapes', () => {
  const base = structuredClone(BUILTIN_THEMES[0]);
  assert.deepEqual(validateTheme({ ...base, colors: { ...base.colors, accent: 'blue' } }).length > 0, true);
  assert.ok(validateTheme({ ...base, id: 'Xbox Theme' }).length > 0);
  assert.ok(validateTheme({ ...base, tileShape: 'triangle' }).length > 0);
  assert.ok(validateTheme({ ...base, spacing: 99 }).length > 0);
});

test('theme manager: list, apply, unknown theme, export/import round-trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-themes-'));
  const manager = new ThemeManager({ baseDir: dir });
  assert.equal(manager.getCurrentTheme().id, DEFAULT_THEME_ID);
  assert.equal(manager.listThemes().length, BUILTIN_THEMES.length);

  const applied = manager.applyTheme('console');
  assert.equal(applied.id, 'console');
  assert.equal(manager.getCurrentTheme().id, 'console');
  assert.throws(() => manager.applyTheme('nope'), /Unknown theme/);

  const exported = manager.exportTheme('light');
  assert.equal(exported.id, 'light');
  const css = themeToCssVars(exported);
  assert.equal(css['--theme-accent'], '#0284c7');
  assert.equal(css['--theme-radius'], '16px');
  // Derived inset/border keep tiles and bubbles visible on the
  // light theme's white surface (not white-on-white).
  assert.match(css['--theme-inset'], /^#[0-9a-f]{6}$/);
  assert.notEqual(css['--theme-inset'], '#ffffff');
  assert.match(css['--theme-border'], /^#[0-9a-f]{6}$/);
  assert.notEqual(css['--theme-border'], '#ffffff');

  const custom = {
    id: 'my-neon', name: 'My Neon', description: 'Made it myself',
    colors: { background: '#000000', surface: '#111111', text: '#ffffff', muted: '#888888', accent: '#ff00ff' },
    font: 'monospace', spacing: 8, tileShape: 'pill', layout: 'grid'
  };
  manager.importTheme(custom);
  assert.equal(manager.listThemes().length, BUILTIN_THEMES.length + 1);
  assert.equal(manager.getTheme('my-neon').name, 'My Neon');
  assert.ok(existsSync(join(dir, 'themes', 'my-neon.json')));
  assert.throws(() => manager.importTheme({ ...custom, id: 'light' }), /built-in theme/);
  assert.throws(() => manager.importTheme({ ...custom, colors: { ...custom.colors, accent: 'red' } }), /Invalid theme/);
});

// --- Layout ---

test('default layout is valid and contains the games widget', () => {
  assert.deepEqual(validateLayout(defaultLayout()), []);
  assert.ok(defaultLayout().widgets.some((w) => w.id === 'games'));
  for (const widget of defaultLayout().widgets) {
    assert.ok(WIDGETS[widget.id], `unknown widget ${widget.id} in default layout`);
  }
});

test('layout validation rejects duplicates, unknown widgets, bad sizes', () => {
  assert.ok(validateLayout({ widgets: [{ id: 'games', size: 'wide' }, { id: 'games', size: 'wide' }] }).length > 0);
  assert.ok(validateLayout({ widgets: [{ id: 'nope', size: 'wide' }] }).length > 0);
  assert.ok(validateLayout({ widgets: [{ id: 'games', size: 'huge' }] }).length > 0);
  assert.ok(validateLayout({ widgets: [] }).length > 0);
});

test('layout manager: save/load round-trip, move/add/remove/resize, reset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-layout-'));
  const manager = new LayoutManager({ filePath: join(dir, 'layout.json') });
  assert.deepEqual(manager.getLayout(), defaultLayout());

  manager.moveWidget('games', 3);
  assert.equal(manager.getLayout().widgets[3].id, 'games');

  manager.removeWidget('music');
  assert.ok(!manager.getLayout().widgets.some((w) => w.id === 'music'));
  assert.throws(() => manager.removeWidget('music'), /not in layout/);

  manager.addWidget('music', 'small');
  assert.equal(manager.getLayout().widgets.at(-1).id, 'music');
  assert.throws(() => manager.addWidget('music'), /already in layout/);
  assert.throws(() => manager.addWidget('nope'), /Unknown widget/);

  manager.resizeWidget('chat', 'wide');
  assert.equal(manager.getLayout().widgets.find((w) => w.id === 'chat').size, 'wide');
  assert.throws(() => manager.resizeWidget('chat', 'huge'), /Invalid size/);

  // Saved to disk and reloaded by a fresh manager.
  const fresh = new LayoutManager({ filePath: join(dir, 'layout.json') });
  assert.deepEqual(fresh.getLayout(), manager.getLayout());

  const reset = manager.reset();
  assert.deepEqual(reset, defaultLayout());
  assert.deepEqual(manager.getLayout(), defaultLayout());

  // A corrupt saved layout falls back to the default, not a crash.
  writeFileSync(join(dir, 'layout.json'), '{ not json');
  const corrupt = new LayoutManager({ filePath: join(dir, 'layout.json') });
  assert.deepEqual(corrupt.getLayout(), defaultLayout());
});

// --- Restyle intents ---

test('restyle parser maps each example phrase to the right change', () => {
  const cases = [
    ['make it dark', 'apply-theme', 'minimal-dark'],
    ['Make it dark mode please', 'apply-theme', 'minimal-dark'],
    ['make it light', 'apply-theme', 'light'],
    ['switch to light mode', 'apply-theme', 'light'],
    ['make it look like a console', 'apply-theme', 'console'],
    ['big tiles', 'apply-theme', 'console'],
    ['make it minimal', 'apply-theme', 'minimal-dark'],
    ['no clutter', 'apply-theme', 'minimal-dark'],
    ['put my games on the front screen', 'games-front', undefined],
    ['games first', 'games-front', undefined],
    ['hide the games', 'hide-widget', undefined],
    ['show the games', 'show-widget', undefined],
    ['reset the layout', 'reset', undefined]
  ];
  for (const [message, type, themeId] of cases) {
    const parsed = parseRestyle(message);
    assert.ok(parsed, `'${message}' should parse as a restyle`);
    assert.equal(parsed.action.type, type, `'${message}'`);
    if (themeId) assert.equal(parsed.action.themeId, themeId, `'${message}'`);
    assert.ok(parsed.summary.length > 0);
  }
});

test('restyle parser leaves normal chat alone', () => {
  for (const message of [
    'hello there',
    'what is the weather like?',
    'tell me a joke',
    'how do I install ollama?',
    ''
  ]) {
    assert.equal(parseRestyle(message), null, `'${message}' should not be a restyle`);
  }
});

test('applyRestyle actually changes theme and layout, and is honest when it cannot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-restyle-'));
  const themeManager = new ThemeManager({ baseDir: dir });
  const layoutManager = new LayoutManager({ filePath: join(dir, 'layout.json') });
  const managers = { themeManager, layoutManager };

  let result = applyRestyle(parseRestyle('make it light'), managers);
  assert.equal(result.applied, true);
  assert.equal(themeManager.getCurrentTheme().id, 'light');

  result = applyRestyle(parseRestyle('put my games on the front screen'), managers);
  assert.equal(result.applied, true);
  assert.equal(layoutManager.getLayout().widgets[0].id, 'games');

  result = applyRestyle(parseRestyle('hide the games'), managers);
  assert.equal(result.applied, true);
  assert.ok(!layoutManager.getLayout().widgets.some((w) => w.id === 'games'));

  // Hiding twice: honest failure, not a crash.
  result = applyRestyle(parseRestyle('hide the games'), managers);
  assert.equal(result.applied, false);
  assert.match(result.reason, /not on screen/);

  result = applyRestyle(parseRestyle('reset the layout'), managers);
  assert.equal(result.applied, true);
  assert.deepEqual(layoutManager.getLayout(), defaultLayout());
  assert.equal(themeManager.getCurrentTheme().id, 'minimal-dark');

  assert.deepEqual(applyRestyle(null, managers), { applied: false, reason: 'Not a restyle request.' });
});

// --- Games ---

function makeFakeSteam(root) {
  const common = join(root, 'steamapps', 'common');
  mkdirSync(join(common, 'Stardew Valley'), { recursive: true });
  writeFileSync(join(common, 'Stardew Valley', 'StardewValley'), '#!/bin/sh\necho hi\n');
  mkdirSync(join(common, 'Empty Game'), { recursive: true });
  mkdirSync(join(common, 'Celeste'), { recursive: true });
  writeFileSync(join(common, 'Celeste', 'Celeste'), 'binary-ish');
  return root;
}

test('games scan finds Steam games from a fake library, skips empty folders', () => {
  const root = makeFakeSteam(mkdtempSync(join(tmpdir(), 'ai-os-steam-')));
  const games = scanSteamGames([root]);
  const names = games.map((g) => g.name).sort();
  assert.deepEqual(names, ['Celeste', 'Stardew Valley']);
  assert.ok(games.every((g) => g.source === 'steam' && g.id.startsWith('steam-')));
});

test('games scan finds .desktop games and ignores non-games and broken Exec paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-desktop-'));
  writeFileSync(join(dir, 'supertux.desktop'), '[Desktop Entry]\nName=SuperTux\nExec=/usr/games/supertux\nCategories=Game;Arcade;\n');
  writeFileSync(join(dir, 'writer.desktop'), '[Desktop Entry]\nName=Writer\nExec=/usr/bin/writer\nCategories=Office;\n');
  writeFileSync(join(dir, 'broken.desktop'), '[Desktop Entry]\nName=Broken Game\nExec=/nonexistent/game\nCategories=Game;\n');
  const binDir = mkdtempSync(join(tmpdir(), 'ai-os-bin-'));
  const execName = process.platform === 'win32' ? 'supertux.exe' : 'supertux';
  writeFileSync(join(binDir, execName), '#!/bin/sh\n');
  const oldPath = process.env.PATH;
  const separator = process.platform === 'win32' ? ';' : ':';
  process.env.PATH = binDir + separator + oldPath;
  try {
    writeFileSync(join(dir, 'supertux.desktop'), '[Desktop Entry]\nName=SuperTux\nExec=' + execName + '\nCategories=Game;Arcade;\n');
    const games = scanDesktopGames([dir]);
    assert.equal(games.length, 1);
    assert.equal(games[0].name, 'SuperTux');
    assert.equal(games[0].source, 'desktop');
  } finally {
    process.env.PATH = oldPath;
  }
  assert.equal(parseDesktopFile(join(dir, 'nope.desktop')), null);
});
test('games scan with no games returns an honest empty state, not fake games', () => {
  const result = scanGames({ steamRoots: [], desktopDirs: [] });
  // In this environment there may genuinely be no Steam/desktop games;
  // the contract is: never invent one, and say so in the note.
  assert.ok(Array.isArray(result.games));
  assert.ok(result.games.every((g) => typeof g.name === 'string' && g.name.length > 0));
  if (result.games.length === 0) {
    assert.match(result.note, /No games found/);
  }
});

test('launchGame only launches ids from the scan, never a caller-supplied path', async () => {
  const games = [
    { id: 'steam-celeste', name: 'Celeste', source: 'steam', path: '/x', executable: null },
    { id: 'steam-fake', name: 'Fake', source: 'steam', path: '/x', executable: process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe') : '/bin/true' }
  ];
  assert.deepEqual((await launchGame(games, 'nope')).success, false);
  assert.deepEqual((await launchGame(games, '/bin/rm')).success, false);
  assert.deepEqual((await launchGame(games, 'steam-celeste')).success, false); // no executable
  const launched = await launchGame(games, 'steam-fake');
  assert.equal(launched.success, true);
  assert.equal(launched.game, 'Fake');
  assert.deepEqual((await launchGame([], 'steam-fake')).success, false);
});
