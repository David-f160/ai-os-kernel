/**
 * Intent-parser false positives — ordinary chat, questions, and
 * discussion must not restyle the dashboard or build panels, while
 * real requests (including request-shaped questions) still parse to
 * the same actions as before. Both directions are pinned here.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseRestyle } from '../src/ui/restyle.js';
import { parsePanelRequest } from '../src/ui/panel-intent.js';

// --- Restyle: chat that used to trigger an action ---

test('restyle: questions and discussion are chat, not commands', () => {
  for (const message of [
    'does dark mode save battery?',
    'what is dark mode?',
    'what is a minimal install?',
    'how do I make it dark?',
    'how do I enable dark mode?',
    'should I use dark mode?',
    'is there a dark mode?',
    'should I remove the games to save space?',
    'explain dark mode',
    'tell me about the console theme',
    'dark mode?',
    'big tiles?',
    'minimal?'
  ]) {
    assert.equal(parseRestyle(message), null, `'${message}' should not restyle`);
  }
});

test('restyle: bare phrases inside a statement do not match', () => {
  for (const message of [
    'clean up my downloads',
    'clean up your room please',
    'clean up the downloads folder',
    'no games are installed on linux?',
    'there are no games on steam',
    'I have no games',
    'a minimal install is best for old pcs',
    'I like minimal design',
    'dark mode is easier on my eyes',
    'I love dark mode',
    'light mode hurts my eyes',
    'I switched to dark mode yesterday',
    'big tiles are ugly',
    'I hate big tiles',
    'console games are fun',
    'my console is broken',
    'I like the console style controllers',
    'chrome went back to the default search engine',
    'my phone went back to the default wallpaper',
    'games first person shooters are my favorite',
    'the games on the front page of steam look good',
    'when I switch to dark mode it looks better',
    'removing the games would free up space',
    'if I remove the games will it delete my saves?',
    'reset my password'
  ]) {
    assert.equal(parseRestyle(message), null, `'${message}' should not restyle`);
  }
});

test('restyle: games phrases about Steam/library are not widget commands', () => {
  for (const message of [
    'remove the games from steam',
    'add the games to my steam library',
    'show games like minecraft'
  ]) {
    assert.equal(parseRestyle(message), null, `'${message}' should not restyle`);
  }
});

test('restyle: negations and quotes never apply the refused thing', () => {
  for (const message of [
    "don't make it dark",
    "I don't want dark mode",
    'never hide the games',
    "don't reset the layout",
    'no dark mode please',
    'he said "make it dark" lol'
  ]) {
    assert.equal(parseRestyle(message), null, `'${message}' should not restyle`);
  }
});

// --- Restyle: real requests still parse to the same actions ---

test('restyle: real requests still work, including request questions', () => {
  const cases = [
    ['make it dark', 'apply-theme', 'minimal-dark'],
    ['make it light', 'apply-theme', 'light'],
    ['make it minimal', 'apply-theme', 'minimal-dark'],
    ['make it look like a console', 'apply-theme', 'console'],
    ['put my games on the front screen', 'games-front', undefined],
    ['reset the layout', 'reset', undefined],
    ['can you make it dark?', 'apply-theme', 'minimal-dark'],
    ['could you switch to dark mode please?', 'apply-theme', 'minimal-dark'],
    ['make it dark?', 'apply-theme', 'minimal-dark'],
    ['please make it light', 'apply-theme', 'light'],
    ['hey, make it dark', 'apply-theme', 'minimal-dark'],
    ['never mind, make it dark', 'apply-theme', 'minimal-dark'],
    ['when you get a chance, make it dark', 'apply-theme', 'minimal-dark'],
    ['I want dark mode', 'apply-theme', 'minimal-dark'],
    ['I want to switch to light mode', 'apply-theme', 'light'],
    ['switch to dark', 'apply-theme', 'minimal-dark'],
    ['use dark mode', 'apply-theme', 'minimal-dark'],
    ['turn on light mode', 'apply-theme', 'light'],
    ['turn dark mode on', 'apply-theme', 'minimal-dark'],
    ['put games first', 'games-front', undefined],
    ['make the dashboard dark', 'apply-theme', 'minimal-dark'],
    ['console style', 'apply-theme', 'console'],
    ['big game tiles please', 'apply-theme', 'console'],
    ['make the tiles big', 'apply-theme', 'console'],
    ['clean it up', 'apply-theme', 'minimal-dark'],
    ['clean up the dashboard', 'apply-theme', 'minimal-dark'],
    ['clean up', 'apply-theme', 'minimal-dark'],
    ['hide the games', 'hide-widget', undefined],
    ['remove the games widget', 'hide-widget', undefined],
    ['show the games', 'show-widget', undefined],
    ['bring back the games', 'show-widget', undefined],
    ['back to the default', 'reset', undefined],
    ['go back to the default layout', 'reset', undefined],
    ['reset it', 'reset', undefined],
    ['reset', 'reset', undefined]
  ];
  for (const [message, type, themeId] of cases) {
    const parsed = parseRestyle(message);
    assert.ok(parsed, `'${message}' should parse as a restyle`);
    assert.equal(parsed.action.type, type, `'${message}'`);
    if (themeId) assert.equal(parsed.action.themeId, themeId, `'${message}'`);
  }
});

test('restyle: short direct commands still work', () => {
  const cases = [
    ['dark mode', 'minimal-dark'],
    ['dark mode please', 'minimal-dark'],
    ['light mode', 'light'],
    ['minimal', 'minimal-dark'],
    ['no clutter', 'minimal-dark'],
    ['big tiles', 'console']
  ];
  for (const [message, themeId] of cases) {
    assert.equal(parseRestyle(message)?.action.themeId, themeId, `'${message}'`);
  }
  assert.equal(parseRestyle('games first')?.action.type, 'games-front');
  assert.equal(parseRestyle('no games')?.action.type, 'hide-widget');
  assert.equal(parseRestyle('no games please')?.action.type, 'hide-widget');
  assert.equal(parseRestyle('no games on my screen')?.action.type, 'hide-widget');
});

test('restyle: reported speech is chat, not a command', () => {
  for (const message of [
    'my friend told me to make it dark',
    'she said make it dark',
    'he wants me to reset the layout',
    'my mom asked me to hide the games',
    'someone suggested I make it minimal',
    'they told me to put my games on the front screen',
    'I was told to switch to light mode',
    'john told me to make it dark',
    'my teacher said you should make it light',
    'according to my friend, make it dark',
    'he keeps telling me to clean up the dashboard'
  ]) {
    assert.equal(parseRestyle(message), null, `'${message}' should not restyle`);
  }
});

test('restyle: direct requests near reported-speech shapes still work', () => {
  const cases = [
    ['make it dark', 'apply-theme', 'minimal-dark'],
    ['can you make it dark?', 'apply-theme', 'minimal-dark'],
    ['I want dark mode', 'apply-theme', 'minimal-dark'],
    // First person issuing the order is direct, not reported.
    ['I told you to make it dark', 'apply-theme', 'minimal-dark'],
    // A friend merely mentioned, with a direct command after.
    ['my friend loves dark mode, make it dark', 'apply-theme', 'minimal-dark'],
    ['make it dark and tell me a joke', 'apply-theme', 'minimal-dark'],
    ['reset the layout', 'reset', undefined]
  ];
  for (const [message, type, themeId] of cases) {
    const parsed = parseRestyle(message);
    assert.ok(parsed, `'${message}' should parse as a restyle`);
    assert.equal(parsed.action.type, type, `'${message}'`);
    if (themeId) assert.equal(parsed.action.themeId, themeId, `'${message}'`);
  }
});

// --- Panels: chat that used to build (or intercept for) a panel ---

test('panel: trigger words in ordinary chat fall through', () => {
  for (const message of [
    'make a card for my mom',
    'add buttons to my jacket',
    'make a panel for my fence',
    'how do I make a panel with buttons for dark mode?',
    "don't make a panel with buttons for dark mode",
    'never add buttons for dark mode',
    'make it dark',
    'he said "make me a panel with buttons for dark mode"',
    'make a panel with a dark blue background',
    'make a panel about my local weather and cloud storage',
    'make a panel with no dark mode button',
    'add buttons, mute my phone while you do it'
  ]) {
    assert.equal(parsePanelRequest(message), null, `'${message}' should not be a panel request`);
  }
});

test('panel: single words modifying something else add no button', () => {
  const cases = [
    // [message, expected button ids, expected skipped]
    ['make a lightweight panel with dark mode', ['dark-mode'], []],
    ['make a panel showing battery level and dark mode', ['dark-mode'], []],
    ['make a panel with minimal effort and dark mode', ['dark-mode'], []],
    ['make a panel with buttons for light mode, not dark', ['light-mode'], []],
    // "download" / "api key" as innocent words, not button asks.
    ['make a panel with buttons for dark mode for my download folder', ['dark-mode'], []],
    ['make me a panel with buttons for dark mode, my api key expired', ['dark-mode'], []]
  ];
  for (const [message, ids, skipped] of cases) {
    const parsed = parsePanelRequest(message);
    assert.ok(parsed, `'${message}' should parse`);
    assert.deepEqual(parsed.buttons.map((b) => b.id), ids, `'${message}'`);
    assert.deepEqual(parsed.skipped, skipped, `'${message}'`);
  }
  // Title follows the buttons made, not the adjective "lightweight".
  assert.equal(parsePanelRequest('make a lightweight panel with dark mode').title, 'Themes');
});

test('panel: a later unrelated sentence adds no buttons', () => {
  assert.equal(parsePanelRequest('make a panel for games. I love dark mode.'), null);
});

// --- Panels: real requests still parse to the same buttons ---

test('panel: real requests still work, including request questions', () => {
  const cases = [
    ['make me a panel with buttons for dark mode and games first', ['dark-mode', 'games-first'], []],
    ['add buttons to switch themes, dark and light', ['dark-mode', 'light-mode'], []],
    ['make a small panel on the side for performance', ['lightweight'], []],
    ['can you make me a panel with buttons for dark mode?', ['dark-mode'], []],
    ['add a button for dark mode', ['dark-mode'], []],
    ['make a panel with buttons for local, cloud and hybrid', ['local-mode', 'cloud-mode', 'hybrid-mode'], []],
    ['make a panel with buttons for mute and reset layout', ['mute', 'reset-layout'], []],
    ['I want a panel with buttons for console and minimal', ['console-theme', 'minimal-layout'], []],
    // Button order follows the intent list, not mention order.
    ['make a panel with buttons for clean up and dark mode', ['dark-mode', 'minimal-layout'], []],
    ['make me a panel. Buttons for dark mode and mute.', ['dark-mode', 'mute'], []]
  ];
  for (const [message, ids, skipped] of cases) {
    const parsed = parsePanelRequest(message);
    assert.ok(parsed, `'${message}' should parse as a panel request`);
    assert.deepEqual(parsed.buttons.map((b) => b.id), ids, `'${message}'`);
    assert.deepEqual(parsed.skipped, skipped, `'${message}'`);
  }
  assert.equal(
    parsePanelRequest('make a small panel on the side for performance').title,
    'Performance'
  );
});

test('panel: unsupported button asks are still skipped, not invented', () => {
  const mixed = parsePanelRequest('make me a panel with buttons to install Steam and for dark mode');
  assert.deepEqual(mixed.buttons.map((b) => b.id), ['dark-mode']);
  assert.ok(mixed.skipped.includes('installing apps or games'), mixed.skipped.join(', '));

  const only = parsePanelRequest('make me a panel with a button to install Steam');
  assert.deepEqual(only.buttons, []);
  assert.ok(only.skipped.length > 0);

  const download = parsePanelRequest('make a panel with buttons to download files and for dark mode');
  assert.deepEqual(download.buttons.map((b) => b.id), ['dark-mode']);
  assert.ok(download.skipped.includes('downloading files'), download.skipped.join(', '));
});

test('panel: reported speech builds no panel; direct requests still do', () => {
  for (const message of [
    'she said make a panel with buttons for dark mode',
    'he wants me to make a panel with buttons for dark mode',
    'my friend told me to add buttons for dark mode',
    'my mom asked me to make a panel with buttons for mute',
    'someone suggested I add a button for dark mode'
  ]) {
    assert.equal(parsePanelRequest(message), null, `'${message}' should not be a panel request`);
  }
  for (const message of [
    'make me a panel with buttons for dark mode',
    'can you make me a panel with buttons for dark mode?',
    'I want a panel with buttons for dark mode'
  ]) {
    const parsed = parsePanelRequest(message);
    assert.ok(parsed, `'${message}' should parse as a panel request`);
    assert.deepEqual(parsed.buttons.map((b) => b.id), ['dark-mode'], `'${message}'`);
  }
});
