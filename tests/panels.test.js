/**
 * Custom panels tests — definitions, allowlist, AI panel requests,
 * persistence, and button actions.
 * No network, no real games, no real AI: managers are pointed at temp
 * folders and fake engines.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  PANEL_ACTIONS, PanelManager, validatePanel, validateAction, runPanelAction
} from '../src/ui/panels.js';
import { parsePanelRequest, buildPanelFromRequest } from '../src/ui/panel-intent.js';
import { PerformanceManager, defaultProfile } from '../src/ui/performance.js';
import { ThemeManager } from '../src/ui/themes.js';
import { LayoutManager } from '../src/ui/layout.js';

function goodPanel(overrides = {}) {
  return {
    id: 'my-panel',
    title: 'My Panel',
    description: 'A test panel',
    buttons: [
      { id: 'dark-mode', label: 'Dark mode', action: { type: 'apply-theme', themeId: 'minimal-dark' } },
      { id: 'lightweight', label: 'Lightweight mode', action: { type: 'toggle-lightweight', enabled: true } }
    ],
    ...overrides
  };
}

function managers(dir) {
  const themeManager = new ThemeManager({ baseDir: dir });
  const layoutManager = new LayoutManager({ filePath: join(dir, 'layout.json') });
  const panelManager = new PanelManager({ baseDir: dir });
  const performanceManager = new PerformanceManager({ filePath: join(dir, 'performance.json') });
  return { themeManager, layoutManager, panelManager, performanceManager };
}

// --- Validation ---

test('panel validation accepts a good definition', () => {
  assert.deepEqual(validatePanel(goodPanel()), []);
});

test('panel validation rejects unknown actions and arbitrary commands', () => {
  const unknown = goodPanel({ buttons: [{ id: 'x', label: 'Do it', action: { type: 'run-command', command: 'rm -rf /' } }] });
  const errors = validatePanel(unknown);
  assert.ok(errors.some((e) => e.includes("not an allowed action")), errors.join('; '));

  const shell = goodPanel({ buttons: [{ id: 'x', label: 'Do it', action: { type: 'apply-theme', themeId: 'light', command: 'echo hi' } }] });
  assert.ok(validatePanel(shell).some((e) => e.includes('unknown parameter')), 'stray command param must be rejected');

  const url = goodPanel({ buttons: [{ id: 'x', label: 'Do it', action: { type: 'refresh-games', url: 'https://example.com' } }] });
  assert.ok(validatePanel(url).some((e) => e.includes('unknown parameter')), 'stray url param must be rejected');
});

test('panel validation rejects bad ids, titles, and button counts', () => {
  assert.ok(validatePanel(goodPanel({ id: 'Bad ID' })).length > 0);
  assert.ok(validatePanel(goodPanel({ title: '' })).length > 0);
  assert.ok(validatePanel(goodPanel({ buttons: [] })).length > 0);
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, label: `Button ${i}`, action: { type: 'reset-layout' } }));
  assert.ok(validatePanel(goodPanel({ buttons: many })).length > 0, 'more than 8 buttons rejected');
  const dup = goodPanel({ buttons: [
    { id: 'same', label: 'One', action: { type: 'reset-layout' } },
    { id: 'same', label: 'Two', action: { type: 'reset-layout' } }
  ] });
  assert.ok(validatePanel(dup).some((e) => e.includes('appears twice')));
});

test('action validation rejects bad params for allowlisted actions', () => {
  assert.ok(validateAction({ type: 'apply-theme', themeId: 'nope' }).length > 0);
  assert.ok(validateAction({ type: 'apply-theme', themeId: 'light' }).length === 0);
  assert.ok(validateAction({ type: 'layout-preset', preset: 'chaos' }).length > 0);
  assert.ok(validateAction({ type: 'show-widget', widget: 'nope' }).length > 0);
  assert.ok(validateAction({ type: 'set-ai-mode', mode: 'super' }).length > 0);
  assert.ok(validateAction({ type: 'toggle-lightweight', enabled: 'yes' }).length > 0);
  assert.ok(validateAction({ type: 'set-volume', level: 101 }).length > 0);
  assert.ok(validateAction({ type: 'refresh-games' }).length === 0);
  assert.ok(validateAction({ type: 'reset-layout' }).length === 0);
});

test('the allowlist has no dangerous actions', () => {
  for (const [type, def] of Object.entries(PANEL_ACTIONS)) {
    assert.ok(!def.params.includes('command'), `${type} must not take a command`);
    assert.ok(!def.params.includes('path'), `${type} must not take a path`);
    assert.ok(!def.params.includes('url'), `${type} must not take a url`);
    assert.ok(!def.params.includes('password'), `${type} must not take a password`);
    assert.ok(!def.params.includes('key'), `${type} must not take a key`);
  }
});

// --- Panel intent parser ---

test('panel request: dark mode + games first becomes two allowlisted buttons', () => {
  const parsed = parsePanelRequest('make me a panel with buttons for dark mode and games first');
  assert.ok(parsed, 'should recognise a panel request');
  assert.equal(parsed.buttons.length, 2);
  assert.deepEqual(parsed.buttons.map((b) => b.action.type), ['apply-theme', 'layout-preset']);
  assert.deepEqual(parsed.skipped, []);
});

test('panel request: performance panel gets a lightweight button', () => {
  const parsed = parsePanelRequest('make a small panel on the side for performance');
  assert.ok(parsed);
  assert.equal(parsed.title, 'Performance');
  assert.ok(parsed.buttons.some((b) => b.action.type === 'toggle-lightweight' && b.action.enabled === true));
});

test('panel request: theme buttons', () => {
  const parsed = parsePanelRequest('add buttons to switch themes, dark and light');
  assert.ok(parsed);
  assert.equal(parsed.buttons.length, 2);
  assert.deepEqual(parsed.buttons.map((b) => b.action.themeId), ['minimal-dark', 'light']);
});

test('panel request: unlisted asks are skipped, not invented', () => {
  const parsed = parsePanelRequest('make me a panel with buttons to install Steam and for dark mode');
  assert.ok(parsed);
  assert.equal(parsed.buttons.length, 1, 'only the allowed button is made');
  assert.equal(parsed.buttons[0].action.type, 'apply-theme');
  assert.ok(parsed.skipped.includes('installing apps or games'), parsed.skipped.join(', '));
});

test('panel request: no recognised buttons means an empty panel with a note', () => {
  const parsed = parsePanelRequest('make me a panel with a button to install Steam');
  assert.ok(parsed);
  assert.deepEqual(parsed.buttons, []);
  assert.ok(parsed.skipped.length > 0);
});

test('non-panel messages are not panel requests', () => {
  assert.equal(parsePanelRequest('make it dark'), null);
  assert.equal(parsePanelRequest('hello there'), null);
  assert.equal(parsePanelRequest('what games do I have?'), null);
});

test('buildPanelFromRequest gives unique ids', () => {
  const first = buildPanelFromRequest('make me a panel with buttons for dark mode', []);
  const second = buildPanelFromRequest('make me a panel with buttons for dark mode', [first.panel.id]);
  assert.notEqual(first.panel.id, second.panel.id);
  assert.equal(first.panel.buttons.length, 1);
});

// --- Persistence ---

test('panel manager: create, list, get, delete round-trip on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-panels-'));
  const { panelManager } = managers(dir);
  assert.deepEqual(panelManager.listPanels(), []);
  const created = panelManager.createPanel(goodPanel());
  assert.ok(existsSync(join(dir, 'panels', 'my-panel.json')), 'panel file saved');
  assert.equal(panelManager.listPanels().length, 1);
  assert.equal(panelManager.getPanel('my-panel').title, 'My Panel');
  assert.equal(panelManager.getPanel('nope'), null);
  assert.throws(() => panelManager.createPanel(goodPanel()), /already exists/);
  assert.equal(panelManager.deletePanel('my-panel'), true);
  assert.equal(panelManager.deletePanel('my-panel'), false);
  assert.deepEqual(panelManager.listPanels(), []);
});

test('panel manager: invalid stored files are ignored, valid ones load', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-panels-'));
  const { panelManager } = managers(dir);
  panelManager.createPanel(goodPanel());
  // Corrupt the file on disk, then reload in a fresh manager.
  writeFileSync(join(dir, 'panels', 'my-panel.json'), '{"id": "my-panel", "buttons": []}');
  const fresh = new PanelManager({ baseDir: dir });
  assert.deepEqual(fresh.listPanels(), [], 'invalid stored panel ignored');
});

test('panel manager: invalid definitions are never stored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-panels-'));
  const { panelManager } = managers(dir);
  assert.throws(() => panelManager.createPanel(goodPanel({
    buttons: [{ id: 'x', label: 'Run', action: { type: 'run-command', command: 'id' } }]
  })), /not an allowed action/);
  assert.deepEqual(panelManager.listPanels(), []);
  assert.ok(!existsSync(join(dir, 'panels')));
});

// --- Button actions actually flip settings ---

test('button actions flip the setting they claim to flip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-panels-'));
  const { themeManager, layoutManager, performanceManager } = managers(dir);
  const fakeAi = {
    mode: 'hybrid',
    setMode(mode) { this.mode = mode; return mode; }
  };
  const context = {
    themeManager, layoutManager, ai: fakeAi, performance: performanceManager,
    refreshGames: () => ({ games: [{ id: 'steam-doom', name: 'Doom' }] })
  };

  let result = runPanelAction({ type: 'apply-theme', themeId: 'light' }, context);
  assert.equal(result.success, true);
  assert.equal(themeManager.getCurrentTheme().id, 'light');

  result = runPanelAction({ type: 'layout-preset', preset: 'games-first' }, context);
  assert.equal(result.success, true);
  assert.equal(layoutManager.getLayout().widgets[0].id, 'games');

  result = runPanelAction({ type: 'toggle-lightweight', enabled: true }, context);
  assert.equal(result.success, true);
  assert.equal(performanceManager.getProfile().lightweight, true);
  assert.equal(performanceManager.getProfile().animations, false);

  result = runPanelAction({ type: 'toggle-lightweight' }, context);
  assert.equal(result.success, true);
  assert.equal(performanceManager.getProfile().lightweight, false);

  result = runPanelAction({ type: 'set-ai-mode', mode: 'local' }, context);
  assert.equal(result.success, true);
  assert.equal(fakeAi.mode, 'local');

  result = runPanelAction({ type: 'refresh-games' }, context);
  assert.equal(result.success, true);
  assert.equal(result.games, 1);

  result = runPanelAction({ type: 'reset-layout' }, context);
  assert.equal(result.success, true);
  assert.equal(themeManager.getCurrentTheme().id, 'minimal-dark');
  assert.deepEqual(layoutManager.getLayout().widgets.map((w) => w.id), ['games', 'clock', 'chat', 'stats', 'apps', 'wifi', 'music', 'reminders', 'customize', 'apikeys', 'permissions']);
});

test('button actions: minimal preset keeps only chat and clock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-panels-'));
  const { layoutManager } = managers(dir);
  const result = runPanelAction({ type: 'layout-preset', preset: 'minimal' }, { layoutManager });
  assert.equal(result.success, true);
  assert.deepEqual(layoutManager.getLayout().widgets.map((w) => w.id), ['clock', 'chat']);
});

test('button actions: volume is an honest stub, never pretends', () => {
  const result = runPanelAction({ type: 'set-volume', muted: true }, {});
  assert.equal(result.success, false);
  assert.match(result.message, /No audio backend/);
});

test('button actions: show/hide widget round-trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-panels-'));
  const { layoutManager } = managers(dir);
  let result = runPanelAction({ type: 'hide-widget', widget: 'music' }, { layoutManager });
  assert.equal(result.success, true);
  assert.ok(!layoutManager.getLayout().widgets.some((w) => w.id === 'music'));
  result = runPanelAction({ type: 'show-widget', widget: 'music' }, { layoutManager });
  assert.equal(result.success, true);
  assert.ok(layoutManager.getLayout().widgets.some((w) => w.id === 'music'));
});

test('panel manager runButton: only stored buttons, by id only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-panels-'));
  const { themeManager, panelManager } = managers(dir);
  panelManager.createPanel(goodPanel());
  const context = { themeManager };
  const result = panelManager.runButton('my-panel', 'dark-mode', context);
  assert.equal(result.success, true);
  assert.equal(themeManager.getCurrentTheme().id, 'minimal-dark');
  assert.equal(panelManager.runButton('my-panel', 'nope', context).success, false);
  assert.equal(panelManager.runButton('nope', 'dark-mode', context).success, false);
});

test('performance profile: lightweight switch and validation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-perf-'));
  const manager = new PerformanceManager({ filePath: join(dir, 'performance.json') });
  assert.deepEqual(manager.getProfile(), defaultProfile());
  const on = manager.setLightweight(true);
  assert.equal(on.lightweight, true);
  assert.equal(on.animations, false);
  assert.equal(on.refreshIntervalMs, 10000);
  assert.equal(on.modelSize, 'small');
  const off = manager.setLightweight(false);
  assert.equal(off.lightweight, false);
  assert.equal(off.animations, true);
  assert.throws(() => manager.setProfile({ refreshIntervalMs: 5 }), /refreshIntervalMs/);
  assert.throws(() => manager.setProfile({ modelSize: 'huge' }), /modelSize/);
  assert.throws(() => manager.setProfile({ rmRf: true }), /unknown setting/);
  // Saved profile is restored on a fresh manager.
  const fresh = new PerformanceManager({ filePath: join(dir, 'performance.json') });
  assert.equal(fresh.getProfile().lightweight, false);
});
