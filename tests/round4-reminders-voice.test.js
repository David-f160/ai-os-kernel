/**
 * Round 4 (2026-12-14): reminders/timers widget + commands,
 * music volume/status/track-by-name, pending-confirmation cap,
 * audit hygiene for user-derived names.
 * Everything effectful is stubbed/temp-dir; no real apps, power,
 * network or audio are touched.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initAPI } from '../src/core/api.js';
import { RemindersStore, MAX_REMINDERS } from '../src/reminders/store.js';
import { parseCommandIntent } from '../src/commands/intent.js';
import { CommandService, MAX_PENDING_CONFIRMATIONS } from '../src/commands/registry.js';
import { PermissionsStore } from '../src/commands/permissions.js';
import { AuditLog } from '../src/commands/audit.js';
import { WIDGETS, defaultLayout, validateLayout } from '../src/ui/layout.js';

const API_KEY = 'test-round4-key-123456';
const html = readFileSync(new URL('../src/ui/dashboard.html', import.meta.url), 'utf8');

function makeState() {
  const dir = mkdtempSync(join(tmpdir(), 'aios-round4-'));
  const tracks = [
    { id: 'aaaaaaaaaaaaaaaa', title: 'Blue Sky', folder: '', format: 'mp3', sizeBytes: 10 },
    { id: 'bbbbbbbbbbbbbbbb', title: 'Chess', folder: '', format: 'mp3', sizeBytes: 10 }
  ];
  const state = {
    ai: {
      chat: async (msg) => `echo: ${msg}`,
      lastResult: { backend: 'mock' },
      getInfo: () => ({ backend: 'mock', mode: 'hybrid' })
    },
    apiKey: API_KEY,
    keyManager: null,
    privacyAI: null,
    hardware: { cpu: 'Test CPU', cores: 6, ram: 48, gpu: 'Test GPU', os: 'TestOS' },
    games: [{ id: 'desktop-chess', name: 'Chess', source: 'desktop' }],
    musicLibrary: {
      list: async () => ({
        available: true, folderName: 'Music', source: 'default',
        tracks, truncated: false, reason: null, note: null
      }),
      resolveTrack: async () => null
    },
    network: {
      backend: 'nmcli', platform: 'linux',
      getStatus: async () => ({ available: true, connected: false, ssid: null, signal: null }),
      scan: async () => ({ available: true, networks: [], reason: null }),
      connect: async () => ({ success: false, message: 'no' })
    },
    commandOptions: {
      platform: 'linux',
      permissionsPath: join(dir, 'permissions.json'),
      auditPath: join(dir, 'command-audit.jsonl'),
      remindersPath: join(dir, 'reminders.json'),
      execFile: async () => ({ stdout: '', stderr: '' }),
      scanGames: () => ({ games: state.games, scanned: {}, note: '' }),
      launchGame: async (id) => ({ success: true, game: id, message: `Launched ${id}` })
    }
  };
  return { state, dir };
}

async function withServer(fn) {
  const { state, dir } = makeState();
  const app = express();
  initAPI(app, state);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const post = (path, body) => call('POST', path, { apiKey: API_KEY, ...body });
  const get = (path, headers = { 'x-api-key': API_KEY }) => call('GET', path, undefined, headers);
  try {
    await fn({ state, dir, base, post, get, call });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('reminders store', () => {
  it('creates, lists due state, persists, done/delete round-trip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-reminders-'));
    const path = join(dir, 'reminders.json');
    let now = Date.parse('2026-12-14T12:00:00Z');
    const store = new RemindersStore({ filePath: path, now: () => now });
    const made = store.create({ text: '  call   mom ', delayMs: 10 * 60000 });
    assert.equal(made.reminder.text, 'call mom');
    assert.equal(made.reminder.due, false);
    now += 11 * 60000;
    assert.equal(store.list()[0].due, true);
    const reread = new RemindersStore({ filePath: path, now: () => now });
    assert.equal(reread.list().length, 1);
    assert.equal(reread.setDone(made.reminder.id, true).done, true);
    assert.equal(reread.list()[0].due, false);
    assert.equal(reread.remove(made.reminder.id), true);
    assert.equal(reread.remove(made.reminder.id), false);
    assert.deepEqual(reread.list(), []);
  });

  it('refuses past/oversized/control-char reminders and caps count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-reminders-cap-'));
    const store = new RemindersStore({ filePath: join(dir, 'r.json') });
    assert.match(store.create({ text: 'x', delayMs: -5 }).error, /past/);
    assert.match(store.create({ text: 'x'.repeat(201), delayMs: 1000 }).error, /too long/);
    assert.match(store.create({ text: 'bad\ntext', delayMs: 1000 }).error, /plain text/);
    assert.match(store.create({ text: 'x', delayMs: 1000, dueAt: new Date(Date.now() + 1000).toISOString() }).error, /exactly one/);
    for (let i = 0; i < MAX_REMINDERS; i++) {
      assert.ok(store.create({ text: `r${i}`, delayMs: 60000 }).reminder);
    }
    assert.match(store.create({ text: 'one more', delayMs: 60000 }).error, /delete some/);
  });

  it('corrupt file falls back to empty, invalid entries dropped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-reminders-corrupt-'));
    const path = join(dir, 'r.json');
    writeFileSync(path, 'not json');
    assert.deepEqual(new RemindersStore({ filePath: path }).list(), []);
    writeFileSync(path, JSON.stringify({ reminders: [
      { id: 'aaaaaaaaaaaaaaaa', text: 'ok', dueAt: new Date(Date.now() + 60000).toISOString() },
      { id: 'bad', text: 'no', dueAt: 'nope' },
      { id: 'aaaaaaaaaaaaaaaa', text: 'dupe', dueAt: new Date(Date.now() + 60000).toISOString() }
    ] }));
    assert.equal(new RemindersStore({ filePath: path }).list().length, 1);
  });
});

describe('reminder + volume intents', () => {
  it('parses reminder/timer shapes, refuses discussion', () => {
    assert.deepEqual(
      parseCommandIntent('remind me in 10 minutes to call mom'),
      { commandId: 'reminder-create', args: { text: 'call mom', delayMs: 600000 } }
    );
    assert.deepEqual(
      parseCommandIntent('can you remind me to stretch in five minutes?'),
      { commandId: 'reminder-create', args: { text: 'stretch', delayMs: 300000 } }
    );
    assert.deepEqual(
      parseCommandIntent('set a timer for 2 hours'),
      { commandId: 'reminder-create', args: { text: 'Timer done', delayMs: 7200000 } }
    );
    assert.equal(parseCommandIntent('my friend told me to remind me in 10 minutes to call mom'), null);
    assert.equal(parseCommandIntent("don't remind me in 10 minutes to call mom"), null);
    assert.equal(parseCommandIntent('how do reminders work?'), null);
    assert.deepEqual(parseCommandIntent("what's playing?"),
      { commandId: 'music-status', args: {} });
    assert.deepEqual(parseCommandIntent('what are my reminders?'),
      { commandId: 'reminder-list', args: {} });
  });

  it('parses volume and exact track titles; ambiguous titles do not guess', () => {
    assert.deepEqual(parseCommandIntent('volume up'),
      { commandId: 'music-volume', args: { action: 'up' } });
    assert.deepEqual(parseCommandIntent('set the volume to 40 percent'),
      { commandId: 'music-volume', args: { percent: 40 } });
    assert.equal(parseCommandIntent('set the volume to 140 percent').commandId, 'music-volume');
    assert.match(parseCommandIntent('set the volume to 140 percent').refused, /0 to 100/);
    const tracks = [
      { id: 'aaaaaaaaaaaaaaaa', title: 'Blue Sky' },
      { id: 'bbbbbbbbbbbbbbbb', title: 'Blue Sky' },
      { id: 'cccccccccccccccc', title: 'Solo Song' }
    ];
    assert.deepEqual(parseCommandIntent('play Solo Song', { tracks }),
      { commandId: 'music-play', args: { trackId: 'cccccccccccccccc' } });
    assert.notEqual(parseCommandIntent('play Blue Sky', { tracks })?.commandId, 'music-play');
  });

  it('delete-by-text resolves only a unique exact reminder', () => {
    const reminders = [
      { id: 'aaaaaaaaaaaaaaaa', text: 'call mom', done: false },
      { id: 'bbbbbbbbbbbbbbbb', text: 'call mom', done: false },
      { id: 'cccccccccccccccc', text: 'stretch', done: false }
    ];
    assert.deepEqual(parseCommandIntent('delete reminder stretch', { reminders }),
      { commandId: 'reminder-delete', args: { reminderId: 'cccccccccccccccc' } });
    assert.match(parseCommandIntent('cancel my reminder to call mom', { reminders }).refused, /More than one/);
    assert.match(parseCommandIntent('delete reminder nope', { reminders }).refused, /could not find/);
  });
});

describe('reminders API + commands', () => {
  it('manual endpoints require auth and round-trip', async () => {
    await withServer(async ({ post, get, call }) => {
      assert.equal((await get('/api/reminders', {})).status, 401);
      const made = await post('/api/reminders', { text: 'stretch', delayMs: 600000 });
      assert.equal(made.status, 201);
      const id = made.data.reminder.id;
      assert.equal((await get('/api/reminders')).data.reminders.length, 1);
      const done = await post(`/api/reminders/${id}/done`, { done: true });
      assert.equal(done.data.reminder.done, true);
      const removed = await call('DELETE', `/api/reminders/${id}`, { apiKey: API_KEY });
      assert.equal(removed.status, 200);
      assert.deepEqual((await get('/api/reminders')).data.reminders, []);
      assert.equal((await post('/api/reminders', { text: '', delayMs: 1 })).status, 400);
    });
  });

  it('chat creates/lists reminders; permission off refuses AI but not manual', async () => {
    await withServer(async ({ post, get, dir }) => {
      const chat = await post('/api/chat', {
        message: 'remind me in 10 minutes to call mom', source: 'voice'
      });
      assert.equal(chat.data.response.command.status, 'executed');
      assert.equal(chat.data.response.command.commandId, 'reminder-create');
      assert.equal((await get('/api/reminders')).data.reminders[0].text, 'call mom');

      const list = await post('/api/chat', { message: 'what are my reminders?' });
      assert.match(list.data.response.text, /call mom/);

      // Audit log must not carry the reminder text.
      const audit = readFileSync(join(dir, 'command-audit.jsonl'), 'utf8');
      assert.ok(!audit.includes('call mom'), 'audit has no reminder text');

      await post('/api/permissions', { category: 'reminders', enabled: false });
      const refused = await post('/api/chat', { message: 'set a timer for 5 minutes' });
      assert.equal(refused.data.response.command.status, 'refused');
      assert.match(refused.data.response.text, /turned off/);
      const manual = await post('/api/reminders', { text: 'manual still works', delayMs: 60000 });
      assert.equal(manual.status, 201);
    });
  });

  it('volume/status/track commands return client actions', async () => {
    await withServer(async ({ post }) => {
      const vol = await post('/api/chat', { message: 'volume up', source: 'voice' });
      assert.equal(vol.data.response.command.result.clientAction, 'music-volume');
      assert.equal(vol.data.response.command.result.action, 'up');
      const status = await post('/api/chat', { message: "what's playing?" });
      assert.equal(status.data.response.command.result.clientAction, 'music-status');
      const track = await post('/api/chat', { message: 'play Blue Sky' });
      assert.equal(track.data.response.command.commandId, 'music-play');
      assert.equal(track.data.response.command.result.trackId, 'aaaaaaaaaaaaaaaa');
    });
  });
});

describe('confirmation flooding + audit hygiene', () => {
  it('pending confirmations are capped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-pending-'));
    const permissions = new PermissionsStore({ filePath: join(dir, 'p.json') });
    const service = new CommandService({
      permissions,
      audit: new AuditLog({ filePath: join(dir, 'a.jsonl') }),
      context: () => ({ execFile: async () => ({ stdout: '', stderr: '' }), platform: 'linux' })
    });
    for (let i = 0; i < MAX_PENDING_CONFIRMATIONS; i++) {
      const outcome = await service.execute({ commandId: 'open-calculator', args: {}, source: 'button' });
      assert.equal(outcome.status, 'confirmation-required');
    }
    const flooded = await service.execute({ commandId: 'open-calculator', args: {}, source: 'button' });
    assert.equal(flooded.status, 'refused');
    assert.match(flooded.message, /Too many commands/);
  });
});

describe('reminders frontend wiring', () => {
  it('widget registered, in default layout, fallback mirrors it', () => {
    assert.equal(WIDGETS.reminders.defaultSize, 'medium');
    assert.deepEqual(validateLayout(defaultLayout()), []);
    const ids = defaultLayout().widgets.map((w) => w.id);
    assert.ok(ids.includes('reminders'));
    assert.equal(ids.at(-1), 'permissions');
    assert.match(html, /case 'reminders':/);
    assert.match(html, /id="reminderBanner"/);
    assert.match(html, /loadReminders/);
    assert.match(html, /Notification\.requestPermission/);
    // Reminder text rendered via textContent, never innerHTML.
    const render = html.slice(html.indexOf('function renderReminders'), html.indexOf('async function loadReminders'));
    assert.match(render, /text\.textContent = reminder\.text/);
    assert.ok([...render.matchAll(/innerHTML\s*=\s*([^;]+);/g)].every((m) => m[1].trim() === "''"), 'innerHTML only clears');
  });
});

describe('round 4 hardening (audit findings)', () => {
  it('quoted negations/attribution never become commands', () => {
    for (const message of [
      'i "don\'t" want to play music',
      'i "never" want to lock my screen',
      'i "don\'t" want to shut down my computer',
      '"he said" shut down my computer',
      'he said "shut down my computer"',
      '"shut down"'
    ]) {
      assert.equal(parseCommandIntent(message, {
        games: [{ id: 'steam-fortnite', name: 'Fortnite' }]
      }), null, message);
    }
  });

  it('defaultExecFile does not kill a spawned GUI child at timeoutMs', async () => {
    const { defaultExecFile } = await import('../src/commands/registry.js');
    const dir = mkdtempSync(join(tmpdir(), 'aios-exec-'));
    const heartbeat = join(dir, 'heartbeat.txt');
    const script = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(heartbeat)}, 'alive'), 700); setTimeout(() => {}, 2000);`;
    const outcome = await defaultExecFile(process.execPath, ['-e', script], {
      waitMs: 100, timeoutMs: 300
    });
    assert.equal(outcome.spawned, true);
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(readFileSync(heartbeat, 'utf8'), 'alive');
  });

  it('disabling a category cancels pending tokens (off->on cannot revive)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-revive-'));
    const service = new CommandService({
      permissions: new PermissionsStore({ filePath: join(dir, 'p.json') }),
      audit: new AuditLog({ filePath: join(dir, 'a.jsonl') }),
      context: () => ({ execFile: async () => ({ stdout: '', stderr: '' }), platform: 'linux' })
    });
    const pending = await service.execute({ commandId: 'open-calculator', args: {}, source: 'button' });
    assert.equal(pending.status, 'confirmation-required');
    service.setPermissionEnabled('system-actions', false);
    service.setPermissionEnabled('system-actions', true);
    const confirmed = await service.confirm({ confirmationToken: pending.confirmationToken });
    assert.equal(confirmed.status, 'refused');
  });

  it('invalid gameId is refused even with a valid id fallback', async () => {
    await withServer(async ({ post }) => {
      for (const args of [{ gameId: 123, id: 'desktop-chess' }, { gameId: 'x'.repeat(200), id: 'desktop-chess' }]) {
        const outcome = await post('/api/commands/execute', {
          commandId: 'launch-game', args, source: 'button'
        });
        assert.equal(outcome.data.status, 'refused');
      }
    });
  });

  it('audit log carries no SSIDs, game names, typed names or unknown ids', async () => {
    await withServer(async ({ post, dir }) => {
      await post('/api/commands/execute', { commandId: 'wifi-scan', args: {}, source: 'button' });
      await post('/api/commands/execute', { commandId: 'scan-games', args: {}, source: 'button' });
      await post('/api/commands/execute', { commandId: 'hunter2-secret-ish', args: {}, source: 'button' });
      await post('/api/chat', { message: 'launch my secret diary game' });
      const audit = readFileSync(join(dir, 'command-audit.jsonl'), 'utf8');
      for (const leak of ['HomeNet', 'OpenNet', 'Chess', 'hunter2', 'secret diary']) {
        assert.ok(!audit.includes(leak), `audit must not contain ${leak}`);
      }
    });
  });

  it('multi-clause restyle+command does neither and says so', async () => {
    await withServer(async ({ post }) => {
      for (const message of ['make it dark and shut down', 'shut down and make it dark']) {
        const chat = await post('/api/chat', { message });
        assert.match(chat.data.response.text, /two things at once/);
        assert.equal(chat.data.response.applied, false);
      }
    });
  });

  it('bootstrap cannot enable power or run confirmation-required commands', async () => {
    // Fresh state: no API key, setup not complete. Isolated config
    // dir via tests/setup.js keeps setup flag out of the repo.
    const { state } = makeState();
    state.apiKey = '';
    const app = express();
    initAPI(app, state);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (path, body) => {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      return { status: res.status, data: await res.json() };
    };
    try {
      const enable = await post('/api/permissions', { category: 'power', enabled: true });
      assert.equal(enable.status, 403);
      const exec = await post('/api/commands/execute', {
        commandId: 'open-calculator', args: {}, source: 'button'
      });
      assert.equal(exec.data.status, 'refused');
      assert.match(exec.data.message, /first-run setup/);
      const chat = await post('/api/chat', { message: 'open calculator' });
      assert.equal(chat.data.response.command.status, 'refused');
      // Non-confirmation commands still work in bootstrap.
      const music = await post('/api/commands/execute', {
        commandId: 'music-play', args: {}, source: 'button'
      });
      assert.equal(music.data.status, 'executed');
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
