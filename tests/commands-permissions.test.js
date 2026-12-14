/**
 * Voice/chat/button command permissions (2026-12-14).
 *
 * Everything effectful is stubbed: execFile records argv instead
 * of launching/shutting down anything, WiFi is a fake manager,
 * game launch/scan are fakes, and permissions/audit files live in
 * a temp dir per server. The suite must never open an app or
 * touch power on the machine running it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initAPI } from '../src/core/api.js';
import { PermissionsStore } from '../src/commands/permissions.js';
import { AuditLog } from '../src/commands/audit.js';
import { platformPrograms } from '../src/commands/registry.js';
import { parseCommandIntent } from '../src/commands/intent.js';

const API_KEY = 'test-command-key-123456';

function makeState(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aios-commands-'));
  const calls = { exec: [], wifiConnect: [], launch: [] };
  const games = [
    { id: 'steam-fortnite', name: 'Fortnite', source: 'steam' },
    { id: 'desktop-chess', name: 'Chess', source: 'desktop' }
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
    games,
    network: {
      backend: 'nmcli',
      platform: 'linux',
      getStatus: async () => ({
        available: true, connected: true, ssid: 'HomeNet', signal: 80,
        security: 'WPA2', channel: 6, ip: '192.168.1.2',
        backend: 'nmcli', platform: 'linux', reason: null
      }),
      scan: async () => ({
        available: true, backend: 'nmcli', platform: 'linux', reason: null,
        networks: [
          { ssid: 'HomeNet', signal: 80, security: 'WPA2', secured: true, channel: 6, connected: true },
          { ssid: 'OpenNet', signal: 60, security: 'Open', secured: false, channel: 1, connected: false }
        ]
      }),
      connect: async (ssid, password) => {
        calls.wifiConnect.push([ssid, password]);
        return { success: true, connected: true, ssid, message: `Connected to "${ssid}"` };
      }
    },
    commandOptions: {
      platform: 'linux',
      permissionsPath: join(dir, 'permissions.json'),
      auditPath: join(dir, 'command-audit.jsonl'),
      execFile: async (file, args, options) => {
        calls.exec.push([file, args, options]);
        return { stdout: '', stderr: '' };
      },
      scanGames: () => ({ games, scanned: { steam: 1, desktop: 1 }, note: '' }),
      launchGame: async (id) => {
        calls.launch.push(id);
        const game = games.find((g) => g.id === id);
        return game
          ? { success: true, game: game.name, message: `Launched ${game.name}` }
          : { success: false, error: `Unknown game: ${id}` };
      },
      ...overrides.commandOptions
    },
    ...overrides.state
  };
  return { state, calls, dir, games };
}

async function withServer(overrides, fn) {
  const made = makeState(overrides);
  const app = express();
  initAPI(app, made.state);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: API_KEY, ...body })
    });
    return { status: res.status, data: await res.json() };
  };
  const get = async (path, headers = { 'x-api-key': API_KEY }) => {
    const res = await fetch(`${base}${path}`, { headers });
    return { status: res.status, data: await res.json() };
  };
  try {
    await fn({ ...made, base, post, get });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('permissions defaults + contract shape', () => {
  it('GET /api/permissions returns categories, commands, recentActivity with safe defaults', async () => {
    await withServer({}, async ({ get }) => {
      const { status, data } = await get('/api/permissions');
      assert.equal(status, 200);
      const byId = Object.fromEntries(data.categories.map((c) => [c.id, c]));
      assert.deepEqual(Object.keys(byId).sort(), [
        'apps', 'dashboard', 'media', 'network-connect', 'network-scan',
        'power', 'reminders', 'system-actions', 'system-info'
      ]);
      for (const id of ['dashboard', 'media', 'network-scan', 'network-connect', 'apps', 'system-info', 'system-actions']) {
        assert.equal(byId[id].enabled, true, `${id} on by default`);
      }
      assert.equal(byId.power.enabled, false, 'power OFF by default');
      assert.equal(byId.power.requiresConfirmation, true);
      assert.equal(byId['network-connect'].requiresConfirmation, true);
      assert.equal(byId['system-actions'].requiresConfirmation, true);
      assert.equal(byId.dashboard.requiresConfirmation, false);
      for (const category of data.categories) {
        assert.ok(category.label && category.description, `${category.id} labelled`);
      }
      const commandIds = data.commands.map((c) => c.id);
      for (const id of ['music-play', 'wifi-scan', 'wifi-connect', 'launch-game',
        'system-status', 'open-calculator', 'lock-screen', 'power-shutdown']) {
        assert.ok(commandIds.includes(id), `command ${id} listed`);
      }
      for (const command of data.commands) {
        assert.ok(byId[command.category], `${command.id} category exists`);
        assert.equal(typeof command.requiresConfirmation, 'boolean');
      }
      assert.deepEqual(data.recentActivity, []);
    });
  });

  it('auth is required on every permissions/command endpoint', async () => {
    await withServer({}, async ({ base, get }) => {
      assert.equal((await get('/api/permissions', {})).status, 401);
      assert.equal((await get('/api/permissions', { 'x-api-key': 'wrong-key-123456' })).status, 401);
      for (const path of ['/api/permissions', '/api/commands/execute', '/api/commands/confirm']) {
        const res = await fetch(`${base}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        assert.equal(res.status, 401, `${path} without key`);
      }
    });
  });

  it('toggling a category persists to disk; unknown category is a 400', async () => {
    await withServer({}, async ({ post, get, dir }) => {
      const bad = await post('/api/permissions', { category: 'everything', enabled: true });
      assert.equal(bad.status, 400);
      const badType = await post('/api/permissions', { category: 'power', enabled: 'yes' });
      assert.equal(badType.status, 400);

      const updated = await post('/api/permissions', { category: 'power', enabled: true });
      assert.equal(updated.status, 200);
      assert.equal(updated.data.categories.find((c) => c.id === 'power').enabled, true);
      assert.equal((await get('/api/permissions')).data.categories
        .find((c) => c.id === 'power').enabled, true);

      // A fresh store over the same file sees the saved switch.
      const reread = new PermissionsStore({ filePath: join(dir, 'permissions.json') });
      assert.equal(reread.isEnabled('power'), true);
      const onDisk = JSON.parse(readFileSync(join(dir, 'permissions.json'), 'utf8'));
      assert.equal(onDisk.categories.power.enabled, true);
    });
  });

  it('a corrupt permissions file falls back to safe defaults (power off)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-perms-corrupt-'));
    const path = join(dir, 'permissions.json');
    writeFileSync(path, '{"categories":{"power":{"enabled":"yes"}}}');
    const store = new PermissionsStore({ filePath: path });
    assert.equal(store.isEnabled('power'), false);
    assert.equal(store.isEnabled('dashboard'), true);
  });
});

describe('command execution safety', () => {
  it('unknown command is refused and lists what is allowed', async () => {
    await withServer({}, async ({ post, calls }) => {
      const { data } = await post('/api/commands/execute', {
        commandId: 'rm-everything', args: {}, source: 'button'
      });
      assert.equal(data.status, 'refused');
      assert.match(data.message, /allowlisted/);
      assert.match(data.message, /power \(power-shutdown/);
      assert.deepEqual(calls.exec, []);
    });
  });

  it('permission-off category refuses plainly (API and chat)', async () => {
    await withServer({}, async ({ post, calls }) => {
      await post('/api/permissions', { category: 'media', enabled: false });
      const direct = await post('/api/commands/execute', {
        commandId: 'music-play', args: {}, source: 'voice'
      });
      assert.equal(direct.data.status, 'refused');
      assert.match(direct.data.message, /turned off in Permissions/);

      const chat = await post('/api/chat', { message: 'play music', source: 'voice' });
      assert.equal(chat.data.response.command.status, 'refused');
      assert.match(chat.data.response.text, /turned off/);
      assert.deepEqual(calls.exec, []);
    });
  });

  it('confirmation flow: token required, single-use, exact argv, no shell', async () => {
    await withServer({}, async ({ post, calls }) => {
      const ask = await post('/api/commands/execute', {
        commandId: 'open-calculator', args: {}, source: 'button'
      });
      assert.equal(ask.data.status, 'confirmation-required');
      assert.ok(ask.data.confirmationToken);
      assert.ok(ask.data.expiresAt);
      assert.deepEqual(calls.exec, [], 'nothing runs before confirmation');

      const done = await post('/api/commands/confirm', {
        confirmationToken: ask.data.confirmationToken
      });
      assert.equal(done.data.status, 'executed');
      assert.equal(done.data.commandId, 'open-calculator');
      assert.deepEqual(calls.exec, [['gnome-calculator', [], { shell: false }]]);

      const replay = await post('/api/commands/confirm', {
        confirmationToken: ask.data.confirmationToken
      });
      assert.equal(replay.data.status, 'refused', 'token is single-use');
      assert.equal(calls.exec.length, 1);
    });
  });

  it('expired confirmation is refused (injected clock)', async () => {
    let nowMs = 1_000_000;
    await withServer(
      { commandOptions: { now: () => nowMs, confirmationTtlMs: 1000 } },
      async ({ post, calls }) => {
        const ask = await post('/api/commands/execute', {
          commandId: 'lock-screen', args: {}, source: 'chat'
        });
        assert.equal(ask.data.status, 'confirmation-required');
        nowMs += 2000;
        const done = await post('/api/commands/confirm', {
          confirmationToken: ask.data.confirmationToken
        });
        assert.equal(done.data.status, 'refused');
        assert.match(done.data.message, /expired|not valid/);
        assert.deepEqual(calls.exec, []);
      }
    );
  });

  it('confirm after the category is disabled is refused', async () => {
    await withServer({}, async ({ post, calls }) => {
      const ask = await post('/api/commands/execute', {
        commandId: 'open-browser', args: {}, source: 'voice'
      });
      assert.equal(ask.data.status, 'confirmation-required');
      await post('/api/permissions', { category: 'system-actions', enabled: false });
      const done = await post('/api/commands/confirm', {
        confirmationToken: ask.data.confirmationToken
      });
      assert.equal(done.data.status, 'refused');
      assert.match(done.data.message, /turned off/);
      assert.deepEqual(calls.exec, []);
    });
  });

  it('a confirmation token is bound to its command', async () => {
    await withServer({}, async ({ post, calls }) => {
      const ask = await post('/api/commands/execute', {
        commandId: 'open-calculator', args: {}, source: 'button'
      });
      const mismatched = await post('/api/commands/confirm', {
        confirmationToken: ask.data.confirmationToken,
        commandId: 'power-shutdown'
      });
      assert.equal(mismatched.data.status, 'refused');
      assert.deepEqual(calls.exec, []);
      // The mismatched attempt consumed the token.
      const retry = await post('/api/commands/confirm', {
        confirmationToken: ask.data.confirmationToken
      });
      assert.equal(retry.data.status, 'refused');
    });
  });

  it('power is off by default, and still confirms when enabled', async () => {
    await withServer({}, async ({ post, calls }) => {
      const refused = await post('/api/commands/execute', {
        commandId: 'power-shutdown', args: {}, source: 'voice'
      });
      assert.equal(refused.data.status, 'refused');
      assert.match(refused.data.message, /turned off/);

      const chat = await post('/api/chat', { message: 'shut down my computer', source: 'voice' });
      assert.equal(chat.data.response.command.status, 'refused');
      assert.deepEqual(calls.exec, []);

      await post('/api/permissions', { category: 'power', enabled: true });
      const ask = await post('/api/commands/execute', {
        commandId: 'power-shutdown', args: {}, source: 'voice'
      });
      assert.equal(ask.data.status, 'confirmation-required');
      assert.deepEqual(calls.exec, []);
      const done = await post('/api/commands/confirm', {
        confirmationToken: ask.data.confirmationToken
      });
      assert.equal(done.data.status, 'executed');
      assert.deepEqual(calls.exec, [['systemctl', ['poweroff'], { shell: false }]]);
    });
  });

  it('secret-shaped and unknown arguments are refused, never run', async () => {
    await withServer({}, async ({ post, calls }) => {
      const withPassword = await post('/api/commands/execute', {
        commandId: 'wifi-connect',
        args: { ssid: 'OpenNet', password: 'hunter2secret' },
        source: 'button'
      });
      assert.equal(withPassword.data.status, 'refused');
      assert.match(withPassword.data.message, /never accepted/);

      const unknownArg = await post('/api/commands/execute', {
        commandId: 'music-play', args: { command: 'rm -rf /' }, source: 'button'
      });
      assert.equal(unknownArg.data.status, 'refused');
      assert.deepEqual(calls.exec, []);
      assert.deepEqual(calls.wifiConnect, []);
    });
  });
});

describe('platform program tables', () => {
  it('fixed argv per platform for system actions and power', () => {
    assert.deepEqual(platformPrograms('open-calculator', 'win32'), [['calc.exe', []]]);
    assert.deepEqual(platformPrograms('open-file-manager', 'win32', 'C:\\Users\\David'),
      [['explorer.exe', ['C:\\Users\\David']]]);
    assert.deepEqual(platformPrograms('lock-screen', 'win32'),
      [['rundll32.exe', ['user32.dll,LockWorkStation']]]);
    assert.deepEqual(platformPrograms('power-shutdown', 'win32'),
      [['shutdown.exe', ['/s', '/t', '0']]]);
    assert.deepEqual(platformPrograms('power-restart', 'linux'),
      [['systemctl', ['reboot']]]);
    assert.deepEqual(platformPrograms('power-sleep', 'linux'),
      [['systemctl', ['suspend']]]);
    assert.deepEqual(platformPrograms('open-calculator', 'darwin'),
      [['open', ['-a', 'Calculator']]]);
    assert.deepEqual(platformPrograms('open-file-manager', 'darwin', '/Users/david'),
      [['open', ['-a', 'Finder', '/Users/david']]]);
    assert.deepEqual(platformPrograms('lock-screen', 'darwin'),
      [['pmset', ['displaysleep']]]);
    assert.equal(platformPrograms('open-calculator', 'freebsd'), null);
  });

  it('missing binary falls through to the next allowlisted one, then refuses honestly', async () => {
    const tried = [];
    await withServer(
      {
        commandOptions: {
          execFile: async (file, args, options) => {
            tried.push([file, args, options]);
            if (file === 'gnome-calculator') {
              const error = new Error('missing');
              error.code = 'ENOENT';
              throw error;
            }
            return { stdout: '', stderr: '' };
          }
        }
      },
      async ({ post }) => {
        const ask = await post('/api/commands/execute', {
          commandId: 'open-calculator', args: {}, source: 'button'
        });
        const done = await post('/api/commands/confirm', {
          confirmationToken: ask.data.confirmationToken
        });
        assert.equal(done.data.status, 'executed');
        assert.deepEqual(tried.map((t) => t[0]), ['gnome-calculator', 'kcalc']);
      }
    );

    await withServer(
      {
        commandOptions: {
          platform: 'freebsd',
          execFile: async () => { throw new Error('must not be called'); }
        }
      },
      async ({ post }) => {
        const ask = await post('/api/commands/execute', {
          commandId: 'open-calculator', args: {}, source: 'button'
        });
        const done = await post('/api/commands/confirm', {
          confirmationToken: ask.data.confirmationToken
        });
        assert.equal(done.data.status, 'refused');
        assert.match(done.data.message, /not supported on this platform/);
      }
    );
  });
});

describe('wifi, games, media, system info commands', () => {
  it('wifi scan/status execute and report honestly', async () => {
    await withServer({}, async ({ post }) => {
      const scan = await post('/api/commands/execute', {
        commandId: 'wifi-scan', args: {}, source: 'voice'
      });
      assert.equal(scan.data.status, 'executed');
      assert.match(scan.data.message, /HomeNet/);
      assert.equal(scan.data.result.networks.length, 2);

      const chat = await post('/api/chat', { message: 'what wifi networks are there?', source: 'voice' });
      assert.equal(chat.data.response.command.status, 'executed');
      assert.match(chat.data.response.text, /OpenNet/);
    });
  });

  it('wifi connect: secured refused with widget guidance, open confirms then connects', async () => {
    await withServer({}, async ({ post, calls }) => {
      const secured = await post('/api/commands/execute', {
        commandId: 'wifi-connect', args: { ssid: 'HomeNet' }, source: 'voice'
      });
      assert.equal(secured.data.status, 'refused');
      assert.match(secured.data.message, /WiFi widget/);
      assert.equal(secured.data.confirmationToken, undefined);

      const missing = await post('/api/commands/execute', {
        commandId: 'wifi-connect', args: { ssid: 'NopeNet' }, source: 'voice'
      });
      assert.equal(missing.data.status, 'refused');

      const ask = await post('/api/commands/execute', {
        commandId: 'wifi-connect', args: { ssid: 'OpenNet' }, source: 'voice'
      });
      assert.equal(ask.data.status, 'confirmation-required');
      assert.deepEqual(calls.wifiConnect, []);
      const done = await post('/api/commands/confirm', {
        confirmationToken: ask.data.confirmationToken
      });
      assert.equal(done.data.status, 'executed');
      assert.deepEqual(calls.wifiConnect, [['OpenNet', '']]);

      // Voice: "connect to opennet" (transcript loses SSID case)
      // still confirms first, then connects with scanned spelling.
      const voice = await post('/api/chat', { message: 'connect to opennet', source: 'voice' });
      assert.equal(voice.data.response.command.status, 'confirmation-required');
      const voiceDone = await post('/api/commands/confirm', {
        confirmationToken: voice.data.response.command.confirmationToken
      });
      assert.equal(voiceDone.data.status, 'executed');
      assert.deepEqual(calls.wifiConnect[1], ['OpenNet', '']);

      const securedVoice = await post('/api/chat', { message: 'connect to homenet', source: 'voice' });
      assert.equal(securedVoice.data.response.command.status, 'refused');
      assert.match(securedVoice.data.response.text, /WiFi widget/);
    });
  });

  it('launch-game only by scanned id; chat resolves names against the scan', async () => {
    await withServer({}, async ({ post, calls }) => {
      const direct = await post('/api/commands/execute', {
        commandId: 'launch-game', args: { gameId: 'steam-fortnite' }, source: 'button'
      });
      assert.equal(direct.data.status, 'executed');

      const path = await post('/api/commands/execute', {
        commandId: 'launch-game', args: { gameId: '/usr/bin/evil' }, source: 'button'
      });
      assert.equal(path.data.status, 'refused');

      const chat = await post('/api/chat', { message: 'launch Fortnite', source: 'voice' });
      assert.equal(chat.data.response.command.status, 'executed');
      assert.match(chat.data.response.text, /Launched Fortnite/);

      const unknown = await post('/api/chat', { message: 'launch Minecraft', source: 'voice' });
      assert.equal(unknown.data.response.command.status, 'refused');
      assert.match(unknown.data.response.text, /not in the scan/);
      assert.deepEqual(calls.launch, ['steam-fortnite', 'steam-fortnite']);
    });
  });

  it('music commands return clientAction hints for the dashboard player', async () => {
    await withServer({}, async ({ post }) => {
      const play = await post('/api/chat', { message: 'play music', source: 'voice' });
      assert.equal(play.data.response.command.status, 'executed');
      assert.equal(play.data.response.command.result.clientAction, 'music-play');

      const pause = await post('/api/commands/execute', {
        commandId: 'music-pause', args: {}, source: 'button'
      });
      assert.equal(pause.data.result.clientAction, 'music-pause');

      const badTrack = await post('/api/commands/execute', {
        commandId: 'music-play', args: { trackId: 42 }, source: 'button'
      });
      assert.equal(badTrack.data.status, 'refused');
    });
  });

  it('system status summarizes hardware and AI backend', async () => {
    await withServer({}, async ({ post }) => {
      const chat = await post('/api/chat', { message: 'how is my computer?', source: 'voice' });
      assert.equal(chat.data.response.command.status, 'executed');
      assert.equal(chat.data.response.command.commandId, 'system-status');
      assert.match(chat.data.response.text, /Test CPU/);
      assert.match(chat.data.response.text, /48 GB/);
    });
  });
});

describe('chat intent mapping', () => {
  const games = [{ id: 'steam-fortnite', name: 'Fortnite' }];

  it('direct requests map to command ids', () => {
    const cases = [
      ['open calculator', 'open-calculator'],
      ['open the file manager', 'open-file-manager'],
      ['open browser', 'open-browser'],
      ['open terminal', 'open-terminal'],
      ['lock my computer', 'lock-screen'],
      ['lock the screen', 'lock-screen'],
      ['can you lock my screen?', 'lock-screen'],
      ['shut down my computer', 'power-shutdown'],
      ['restart my pc', 'power-restart'],
      ['put my computer to sleep', 'power-sleep'],
      ['play music', 'music-play'],
      ['pause the music', 'music-pause'],
      ['next song', 'music-next'],
      ['scan wifi', 'wifi-scan'],
      ['what wifi networks are there?', 'wifi-scan'],
      ['system status', 'system-status'],
      ['how is my computer?', 'system-status'],
      ['please open calculator', 'open-calculator'],
      ['hey, play music', 'music-play']
    ];
    for (const [message, commandId] of cases) {
      assert.equal(parseCommandIntent(message, { games })?.commandId, commandId, message);
    }
    assert.deepEqual(
      parseCommandIntent('launch Fortnite', { games }),
      { commandId: 'launch-game', args: { gameId: 'steam-fortnite' } }
    );
  });

  it('reported speech, negations, questions and quotes never map', () => {
    for (const message of [
      'my friend told me to shut down',
      'my mom told me to lock my computer',
      'she said open calculator',
      "don't shut down",
      "don't lock my screen",
      'never restart my computer',
      'does shutdown save power?',
      'how do I lock my screen?',
      'what does sleep mode do?',
      'should I restart my computer?',
      'he said "shut down my computer" lol',
      'open my downloads',
      'start my homework',
      'play a song about computers',
      'I love playing music',
      'the calculator is broken'
    ]) {
      assert.equal(parseCommandIntent(message, { games }), null, message);
    }
  });

  it('chat: dangerous talk falls through to the AI, real asks need confirmation', async () => {
    await withServer({}, async ({ post, calls, get }) => {
      for (const message of [
        'my friend told me to shut down',
        "don't shut down",
        'does shutdown save power?'
      ]) {
        const chat = await post('/api/chat', { message, source: 'voice' });
        assert.match(chat.data.response.text, /^echo:/, message);
        assert.equal(chat.data.response.command, undefined, message);
      }
      const ask = await post('/api/chat', { message: 'open calculator', source: 'voice' });
      assert.equal(ask.data.response.command.status, 'confirmation-required');
      assert.ok(ask.data.response.command.confirmationToken);
      assert.match(ask.data.response.text, /[Cc]onfirm/);
      assert.deepEqual(calls.exec, []);

      // Audit recorded the voice-originated confirmation request.
      const activity = (await get('/api/permissions')).data.recentActivity;
      assert.ok(activity.some((a) =>
        a.commandId === 'open-calculator' && a.source === 'voice' &&
        a.result === 'confirmation-required'));

      const badSource = await post('/api/chat', { message: 'hello', source: 'telepathy' });
      assert.equal(badSource.status, 400);
    });
  });

  it('dashboard category gates restyle/panel chat actions', async () => {
    await withServer({}, async ({ post }) => {
      const dark = await post('/api/chat', { message: 'make it dark', source: 'voice' });
      assert.equal(dark.data.response.applied, true);
      assert.equal(dark.data.response.command.status, 'executed');

      await post('/api/permissions', { category: 'dashboard', enabled: false });
      const light = await post('/api/chat', { message: 'make it light', source: 'voice' });
      assert.equal(light.data.response.applied, false);
      assert.equal(light.data.response.command.status, 'refused');
      assert.match(light.data.response.text, /turned off/);
      assert.equal(light.data.response.themeId, 'minimal-dark', 'theme unchanged');

      const panel = await post('/api/chat', {
        message: 'make me a panel with buttons for dark mode', source: 'chat'
      });
      assert.equal(panel.data.response.command.status, 'refused');
    });
  });
});

describe('audit log', () => {
  it('records outcomes without secrets or prompt text, newest first', async () => {
    await withServer({}, async ({ post, get, dir }) => {
      await post('/api/commands/execute', {
        commandId: 'wifi-connect',
        args: { ssid: 'OpenNet', password: 'hunter2secret' },
        source: 'button'
      });
      await post('/api/chat', { message: 'play music', source: 'voice' });
      await post('/api/commands/execute', {
        commandId: 'totally-unknown', args: {}, source: 'button'
      });

      const raw = readFileSync(join(dir, 'command-audit.jsonl'), 'utf8');
      assert.doesNotMatch(raw, /hunter2secret/);
      assert.doesNotMatch(raw, /play music/);
      const lines = raw.trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(lines.length, 3);
      for (const line of lines) {
        assert.deepEqual(Object.keys(line).sort(),
          ['commandId', 'message', 'result', 'source', 'timestamp']);
      }

      const activity = (await get('/api/permissions')).data.recentActivity;
      assert.equal(activity[0].commandId, 'unknown', 'newest first');
      assert.ok(activity.some((a) => a.commandId === 'music-play' && a.result === 'executed'));
    });
  });

  it('audit file rotates to the newest entries only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-audit-rotate-'));
    const path = join(dir, 'command-audit.jsonl');
    const log = new AuditLog({ filePath: path, maxLines: 5 });
    for (let i = 0; i < 12; i++) {
      log.append({ commandId: 'music-play', source: 'voice', result: 'executed', message: `entry ${i}` });
    }
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    assert.equal(lines.length, 5);
    assert.match(lines[4], /entry 11/);
    assert.equal(log.recent(20).length, 5);
  });
});
