/**
 * Round-3 hardening regressions:
 * 1. Provider response bodies are size-capped (cloud chat, testKey,
 *    Ollama, API client) — oversized bodies are cancelled, not
 *    buffered, and errors leak no upstream text or key material.
 * 2. Sensitive GETs require auth once a key exists; dashboard-shell
 *    reads stay open and stripped (no ollamaHost, no uptime).
 * 3. Music track ids are salted capabilities, not guessable hashes
 *    of filenames.
 * 4. The key vault survives two processes: locked read-modify-write
 *    with reload, stale-lock stealing, honest lock timeout.
 *
 * All keys are obviously fake; all servers are loopback stubs.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { initAPI } from '../src/core/api.js';
import { createCloudModel } from '../src/ai/cloud.js';
import { LocalAIEngine } from '../src/ai/inference.js';
import { KeyManager } from '../src/security/key-manager.js';
import { ThemeManager } from '../src/ui/themes.js';
import { LayoutManager } from '../src/ui/layout.js';
import { PanelManager } from '../src/ui/panels.js';
import { createMusicLibrary } from '../src/music/library.js';
import { AIOSClient } from '../src/api-client.js';

const FAKE_KEY = 'fake-test-key-1234567890';
const MARKER = 'UPSTREAM-BODY-MARKER-DO-NOT-LEAK';

// --- Oversized-body stub provider -------------------------------------------
// Streams ~4 MiB of marker text (chunked, no Content-Length unless
// the path asks for one) so a client that buffers unbounded bodies
// would swallow it all; a capped client cancels partway.
let stub;
let stubBase;

function streamHuge(res, { contentLength = false } = {}) {
  const chunk = Buffer.alloc(64 * 1024, 'x');
  const marker = Buffer.from(MARKER);
  marker.copy(chunk, 0);
  const totalChunks = 64; // 4 MiB
  res.setHeader('Content-Type', 'application/json');
  if (contentLength) res.setHeader('Content-Length', String(chunk.length * totalChunks));
  let sent = 0;
  const timer = setInterval(() => {
    if (res.destroyed || res.writableEnded) {
      clearInterval(timer);
      return;
    }
    sent += 1;
    if (sent >= totalChunks) {
      clearInterval(timer);
      res.end(chunk);
    } else {
      res.write(chunk);
    }
  }, 2);
  res.on('close', () => clearInterval(timer));
  res.on('error', () => clearInterval(timer));
}

before(async () => {
  stub = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url.startsWith('/err/')) {
        res.statusCode = 500;
        streamHuge(res);
      } else if (req.url.startsWith('/biglen/')) {
        streamHuge(res, { contentLength: true });
      } else if (req.url.startsWith('/big/') || req.url.startsWith('/bigmodels/')) {
        streamHuge(res);
      } else if (req.url.startsWith('/ok/')) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          choices: [{ message: { content: 'stub answer' } }],
          message: { content: 'stub answer' },
          data: []
        }));
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  stubBase = `http://127.0.0.1:${stub.address().port}`;
});

after(async () => {
  stub.closeAllConnections?.();
  await new Promise((resolve) => stub.close(resolve));
});

function cloudModel(path) {
  return createCloudModel({
    provider: 'custom',
    key: FAKE_KEY,
    apiUrl: `${stubBase}${path}`,
    model: 'fake-model'
  });
}

describe('provider response-body cap', () => {
  it('cloud chat cancels an oversized streamed body with an honest kind', async () => {
    await assert.rejects(cloudModel('/big').chat('hello'), (error) => {
      assert.equal(error.kind, 'response-too-large');
      assert.equal(error.status, 502);
      assert.ok(!error.message.includes(MARKER), 'no upstream body in error');
      assert.ok(!error.message.includes(FAKE_KEY), 'no key in error');
      return true;
    });
  });

  it('cloud chat refuses an oversized Content-Length up front', async () => {
    await assert.rejects(cloudModel('/biglen').chat('hello'), (error) => {
      assert.equal(error.kind, 'response-too-large');
      return true;
    });
  });

  it('cloud chat discards an oversized error body without leaking it', async () => {
    await assert.rejects(cloudModel('/err').chat('hello'), (error) => {
      assert.equal(error.status, 500);
      assert.equal(error.kind, 'provider-down');
      assert.ok(!error.message.includes(MARKER), 'no upstream body in error');
      assert.ok(!error.message.includes(FAKE_KEY), 'no key in error');
      return true;
    });
  });

  it('cloud chat still returns a normal-sized answer', async () => {
    assert.equal(await cloudModel('/ok').chat('hello'), 'stub answer');
  });

  it('testKey does not buffer an oversized /models body', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-round3-km-'));
    try {
      const km = new KeyManager({
        keysPath: join(dir, 'keys.enc'),
        masterKeyPath: join(dir, '.master.key')
      });
      await km.initialize();
      const id = await km.addKey({
        provider: 'custom',
        key: FAKE_KEY,
        apiUrl: `${stubBase}/bigmodels`,
        model: 'fake-model'
      });
      const result = await km.testKey(id);
      assert.equal(result.success, true);
      assert.equal(result.bodyTruncated, true);
      assert.ok(!JSON.stringify(result).includes(MARKER));
      assert.ok(!JSON.stringify(result).includes(FAKE_KEY));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Ollama chat cancels an oversized body with an honest kind', async () => {
    const engine = new LocalAIEngine({ host: `${stubBase}/big` });
    engine.hardware = { score: 1 };
    const model = engine.createOllamaModel({ model: 'fake', type: 'fake', size: 1 });
    await assert.rejects(model.chat('hello'), (error) => {
      assert.equal(error.kind, 'response-too-large');
      assert.ok(!error.message.includes(MARKER));
      return true;
    });
  });

  it('API client cancels an oversized body with an honest kind', async () => {
    const client = new AIOSClient(`${stubBase}/big`, FAKE_KEY);
    await assert.rejects(client.request('/anything'), (error) => {
      assert.equal(error.kind, 'response-too-large');
      assert.ok(!error.message.includes(MARKER));
      assert.ok(!error.message.includes(FAKE_KEY));
      return true;
    });
  });
});

// --- Unauthenticated GET review ----------------------------------------------

function makeState(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aios-round3-api-'));
  const musicDir = join(dir, 'music');
  mkdirSync(musicDir);
  writeFileSync(join(musicDir, 'Tone.mp3'), Buffer.alloc(100, 7));
  return {
    dir,
    state: {
      ai: {
        chat: async (msg) => `echo: ${msg}`,
        lastResult: { backend: 'mock' },
        getInfo: () => ({
          backend: 'mock', mode: 'hybrid', model: 'fake-model',
          host: 'http://127.0.0.1:11434', ollamaReachable: false,
          cloudConfigured: false, cloudProvider: null, cloudModel: null,
          cloudProviders: []
        })
      },
      hardware: { cpu: 'Fake CPU', cores: 4, ram: 8, storage: 256, gpu: null, os: 'FakeOS', architecture: 'x64', score: 50 },
      apiKey: FAKE_KEY,
      keyManager: null,
      privacyAI: null,
      themeManager: new ThemeManager({ baseDir: dir }),
      layoutManager: new LayoutManager({ filePath: join(dir, 'layout.json') }),
      panelManager: new PanelManager({ baseDir: dir }),
      performanceManager: {
        getProfile: () => ({ lightweight: false }),
        setProfile: (p) => p
      },
      network: {
        backend: 'stub', platform: 'linux',
        getStatus: async () => ({
          available: true, connected: true, ssid: 'FakeNet', signal: 50,
          security: 'WPA2', channel: 6, ip: '192.168.1.42',
          backend: 'stub', platform: 'linux', reason: null
        }),
        scan: async () => ({
          available: true, backend: 'stub', platform: 'linux',
          networks: [{ ssid: 'FakeNet', signal: 50, security: 'WPA2', secured: true, channel: 6, connected: true }],
          reason: null
        }),
        connect: async () => ({ success: false, connected: false, unavailable: true, message: 'stub' })
      },
      musicLibrary: createMusicLibrary({ dir: musicDir, idSaltPath: join(dir, '.music-id-salt') }),
      ...overrides
    }
  };
}

async function startApi(state) {
  // Fresh config dir per server so no setup-complete flag leaks in
  // from other tests; initAPI reads it once at construction.
  const saved = process.env.AI_OS_CONFIG_DIR;
  process.env.AI_OS_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'aios-round3-config-'));
  let server;
  try {
    const app = express();
    initAPI(app, state);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  } finally {
    if (saved === undefined) delete process.env.AI_OS_CONFIG_DIR;
    else process.env.AI_OS_CONFIG_DIR = saved;
  }
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopApi(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

describe('unauthenticated GET review', () => {
  it('sensitive GETs require auth once a key exists; shell reads stay open and stripped', async () => {
    const { dir, state } = makeState();
    const { server, base } = await startApi(state);
    try {
      for (const path of ['/api/hardware', '/api/wifi/status', '/api/wifi/scan', '/api/music', '/api/games', '/api/panels']) {
        const noKey = await fetch(`${base}${path}`);
        assert.equal(noKey.status, 401, `${path} without key`);
        await noKey.text();
        const wrongKey = await fetch(`${base}${path}`, { headers: { 'x-api-key': 'fake-wrong-key-123456' } });
        assert.equal(wrongKey.status, 401, `${path} with wrong key`);
        await wrongKey.text();
        const ok = await fetch(`${base}${path}`, { headers: { 'x-api-key': FAKE_KEY } });
        assert.equal(ok.status, 200, `${path} with key`);
        await ok.text();
      }

      // Dashboard shell renders before unlock from open reads.
      for (const path of ['/api/themes', '/api/layout', '/api/presets', '/api/performance']) {
        const res = await fetch(`${base}${path}`);
        assert.equal(res.status, 200, `${path} stays open`);
        await res.text();
      }
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.status, 'healthy');
      assert.ok(!('uptime' in health), 'health exposes no uptime');

      const statusRes = await fetch(`${base}/api/ai/status`);
      assert.equal(statusRes.status, 200);
      const status = await statusRes.json();
      assert.ok(!('ollamaHost' in status), 'ai/status exposes no ollamaHost');
      assert.ok(!JSON.stringify(status).includes('11434'), 'no host URL anywhere in ai/status');
    } finally {
      await stopApi(server);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('music stream needs the salted id from the authenticated list; filename hash guesses fail', async () => {
    const { dir, state } = makeState();
    const { server, base } = await startApi(state);
    try {
      const list = await (await fetch(`${base}/api/music`, {
        headers: { 'x-api-key': FAKE_KEY }
      })).json();
      assert.equal(list.tracks.length, 1);
      const id = list.tracks[0].id;

      // The id is not the unsalted filename hash anyone could compute.
      const guessed = createHash('sha256').update('Tone.mp3').digest('hex').slice(0, 16);
      assert.notEqual(id, guessed);
      const guessRes = await fetch(`${base}/api/music/${guessed}/stream`);
      assert.equal(guessRes.status, 404);
      await guessRes.text();

      // The real (salted) id streams without a header, as an
      // <audio> element requires.
      const stream = await fetch(`${base}/api/music/${id}/stream`);
      assert.equal(stream.status, 200);
      assert.equal((await stream.arrayBuffer()).byteLength, 100);
    } finally {
      await stopApi(server);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bootstrap (no key configured yet) still allows the sensitive GETs', async () => {
    const { dir, state } = makeState({ apiKey: null });
    const { server, base } = await startApi(state);
    try {
      for (const path of ['/api/hardware', '/api/wifi/status', '/api/music', '/api/games', '/api/panels']) {
        const res = await fetch(`${base}${path}`);
        assert.equal(res.status, 200, `${path} during bootstrap`);
        await res.text();
      }
    } finally {
      await stopApi(server);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- Multi-process vault safety ----------------------------------------------

describe('multi-process vault safety', () => {
  function vaultPaths(dir) {
    return { keysPath: join(dir, 'keys.enc'), masterKeyPath: join(dir, '.master.key') };
  }

  it('two managers (two processes) cannot clobber each other\'s keys', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-round3-vault-'));
    try {
      const a = new KeyManager(vaultPaths(dir));
      const b = new KeyManager(vaultPaths(dir));
      await a.initialize();
      await b.initialize(); // b now holds a stale (empty) in-memory list

      await a.addKey({ provider: 'openrouter', key: 'fake-test-key-aaaa-123456', apiUrl: 'https://openrouter.ai/api/v1' });
      // b's memory predates a's key; its save must preserve it.
      await b.addKey({ provider: 'groq', key: 'fake-test-key-bbbb-123456', apiUrl: 'https://api.groq.com/openai/v1' });

      const fresh = new KeyManager(vaultPaths(dir));
      await fresh.initialize();
      const providers = fresh.listKeyMetadata().map((k) => k.provider).sort();
      assert.deepEqual(providers, ['groq', 'openrouter']);
      const decrypted = await fresh.getAllKeys();
      assert.equal(decrypted.length, 2);
      assert.ok(decrypted.every((k) => k.key.startsWith('fake-test-key-')));

      // Removal from a stale manager also preserves the other key.
      const groqId = fresh.listKeyMetadata().find((k) => k.provider === 'groq').id;
      await a.removeKey(groqId); // a's memory predates the groq key
      const after = new KeyManager(vaultPaths(dir));
      await after.initialize();
      assert.deepEqual(after.listKeyMetadata().map((k) => k.provider), ['openrouter']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a live lock makes mutations fail honestly instead of writing unlocked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-round3-vault-'));
    try {
      const km = new KeyManager({ ...vaultPaths(dir), lockTimeoutMs: 200 });
      await km.initialize();
      mkdirSync(join(dir, 'keys.enc.lock')); // another process holds it
      await assert.rejects(
        km.addKey({ provider: 'openrouter', key: 'fake-test-key-cccc-123456', apiUrl: 'https://openrouter.ai/api/v1' }),
        (error) => {
          assert.equal(error.kind, 'config-locked');
          assert.match(error.message, /locked by another AI OS process/);
          return true;
        }
      );
      // Nothing was written while locked.
      assert.equal(km.listKeyMetadata().length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a stale lock from a crashed process is stolen, and released after use', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-round3-vault-'));
    try {
      const lockDir = join(dir, 'keys.enc.lock');
      mkdirSync(lockDir);
      const longAgo = new Date(Date.now() - 10 * 60 * 1000);
      utimesSync(lockDir, longAgo, longAgo);
      const km = new KeyManager({ ...vaultPaths(dir), lockTimeoutMs: 2000 });
      await km.initialize(); // steals the stale lock for first-run setup
      await km.addKey({ provider: 'openrouter', key: 'fake-test-key-dddd-123456', apiUrl: 'https://openrouter.ai/api/v1' });
      assert.equal(km.listKeyMetadata().length, 1);
      assert.equal(existsSync(lockDir), false, 'lock released after mutation');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
