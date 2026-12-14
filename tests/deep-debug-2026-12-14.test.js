/**
 * Regression tests for the 2026-12-14 deep-debug pass.
 * Each test pins a bug that was confirmed live before the fix:
 * auth bypass via /api/key, preset __proto__ + fake success,
 * desktop/customize crash, HTML stack traces, PrivacyAI scrub gaps,
 * vault destruction on wrong passphrase, provider-URL key leak,
 * custom-provider rotation duplication, 403 surfacing, second-key
 * failover, panel-title XSS, cwd-dependent config paths.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initAPI } from '../src/core/api.js';
import { KeyManager } from '../src/security/key-manager.js';
import { PrivacyAI } from '../src/security/privacy-ai.js';
import { HybridAIEngine } from '../src/ai/hybrid.js';
import { LayoutManager } from '../src/ui/layout.js';
import { personalize } from '../src/personalization/personalizer.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

async function startServer(state) {
  const app = express();
  initAPI(app, state);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
async function stopServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aios-deep-debug-'));
}
async function makeVault(dir) {
  const km = new KeyManager({
    keysPath: path.join(dir, 'keys.enc'),
    masterKeyPath: path.join(dir, '.master.key')
  });
  await km.initialize();
  return km;
}

describe('deep-debug: /api/key auth bypass', () => {
  let server, base, dir;
  before(async () => {
    dir = tmpDir();
    const km = await makeVault(dir);
    await km.addKey({ provider: 'openrouter', key: 'sk-or-v1-testkey1234567890', apiUrl: 'https://openrouter.ai/api/v1' });
    ({ server, base } = await startServer({
      ai: { chat: async (m) => `echo: ${m}`, lastResult: { backend: 'mock' }, getInfo: () => ({ backend: 'mock', mode: 'hybrid' }) },
      apiKey: null, keyManager: km, privacyAI: null,
      themeManager: undefined, layoutManager: new LayoutManager({ filePath: path.join(dir, 'layout.json') })
    }));
  });
  after(async () => { await stopServer(server); fs.rmSync(dir, { recursive: true, force: true }); });

  it('unauthenticated caller cannot set a single key when vault keys exist', async () => {
    const res = await fetch(`${base}/api/key`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'attacker-chosen-key-123' })
    });
    assert.strictEqual(res.status, 401);
    const chat = await fetch(`${base}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hi', apiKey: 'attacker-chosen-key-123' })
    });
    assert.strictEqual(chat.status, 401);
  });

  it('preset __proto__ is rejected, real preset id works and is honest', async () => {
    const auth = { 'Content-Type': 'application/json', 'x-api-key': 'sk-or-v1-testkey1234567890' };
    const bad = await fetch(`${base}/api/preset/apply`, {
      method: 'POST', headers: auth, body: JSON.stringify({ preset: '__proto__' })
    });
    assert.strictEqual(bad.status, 400);
    const list = await (await fetch(`${base}/api/presets`)).json();
    assert.ok(list.presets.every((p) => typeof p.id === 'string' && p.id.length > 0));
    const good = await fetch(`${base}/api/preset/apply`, {
      method: 'POST', headers: auth, body: JSON.stringify({ preset: 'coding' })
    });
    const body = await good.json();
    assert.strictEqual(good.status, 200);
    assert.match(body.message, /plan only/);
    assert.strictEqual(body.configuration.applied, false);
  });

  it('desktop/customize validates types instead of crashing', async () => {
    const res = await fetch(`${base}/api/desktop/customize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'sk-or-v1-testkey1234567890' },
      body: JSON.stringify({ apps: 'vscode' })
    });
    assert.strictEqual(res.status, 400);
  });

  it('malformed JSON gets a JSON error, not an HTML stack trace', async () => {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope'
    });
    assert.strictEqual(res.status, 400);
    const text = await res.text();
    assert.doesNotMatch(text, /<html|at .*\.js:/i);
    assert.match(text, /Malformed JSON/);
  });
});

describe('deep-debug: PrivacyAI scrub coverage', () => {
  it('flags the key formats this OS itself uses', () => {
    const privacy = new PrivacyAI();
    const samples = [
      'my key is sk-or-v1-' + 'a'.repeat(64),
      'gsk_' + 'B'.repeat(52),
      'sk-proj-' + 'c'.repeat(48),
      'Authorization: Bearer ' + 'd'.repeat(40),
      'my password is hunter2',
      'ssn 123 45 6789',
      '-----BEGIN PGP PRIVATE KEY BLOCK-----'
    ];
    for (const sample of samples) {
      assert.strictEqual(privacy.scrubPrompt(sample).sensitive, true, sample.slice(0, 30));
    }
    assert.strictEqual(privacy.scrubPrompt('what is the capital of France?').sensitive, false);
  });
});

describe('deep-debug: key vault safety', () => {
  it('wrong master passphrase refuses to boot and overwrites nothing', async () => {
    const dir = tmpDir();
    const saved = process.env.AI_OS_MASTER_KEY;
    try {
      const km = await makeVault(dir);
      await km.addKey({ provider: 'groq', key: 'gsk_testkey1234567890abcd', apiUrl: 'https://api.groq.com/openai/v1' });
      const masterBefore = fs.readFileSync(path.join(dir, '.master.key'), 'utf8');
      const vaultBefore = fs.readFileSync(path.join(dir, 'keys.enc'), 'utf8');
      process.env.AI_OS_MASTER_KEY = 'wrong-passphrase-entirely';
      const km2 = new KeyManager({
        keysPath: path.join(dir, 'keys.enc'),
        masterKeyPath: path.join(dir, '.master.key')
      });
      await assert.rejects(() => km2.initialize(), /Refusing to overwrite/);
      assert.strictEqual(fs.readFileSync(path.join(dir, '.master.key'), 'utf8'), masterBefore);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'keys.enc'), 'utf8'), vaultBefore);
    } finally {
      process.env.AI_OS_MASTER_KEY = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('addKey rejects plaintext remote URLs, bad priority, unknown provider; pins known providers', async () => {
    const dir = tmpDir();
    try {
      const km = await makeVault(dir);
      await assert.rejects(
        () => km.addKey({ provider: 'custom', key: 'testkey1234567890', apiUrl: 'file:///etc/passwd', model: 'm' }),
        /https/);
      await assert.rejects(
        () => km.addKey({ provider: 'custom', key: 'testkey1234567890', apiUrl: 'http://example.com/v1', model: 'm' }),
        /https/);
      await assert.rejects(
        () => km.addKey({ provider: 'openrouter', key: 'testkey1234567890', apiUrl: 'https://openrouter.ai/api/v1', priority: 'high' }),
        /priority/);
      await assert.rejects(
        () => km.addKey({ provider: '__proto__', key: 'testkey1234567890', apiUrl: 'https://example.com/v1' }),
        /Unknown provider/);
      // A remote third-party URL for a known provider is pinned back
      // to the official endpoint so the key cannot be redirected.
      const id = await km.addKey({ provider: 'openrouter', key: 'testkey1234567890', apiUrl: 'https://attacker.example/v1' });
      const meta = km.listKeyMetadata().find((k) => k.id === id);
      assert.strictEqual(meta.apiUrl, 'https://openrouter.ai/api/v1');
      // Loopback custom endpoints (local servers) still allowed.
      await km.addKey({ provider: 'custom', key: 'testkey1234567890', apiUrl: 'http://127.0.0.1:11434/v1', model: 'local-model' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('deep-debug: rotation dedupe, 403 surfacing, key failover', () => {
  function makeEngine(entries, fetchImpl) {
    const engine = new HybridAIEngine({ mode: 'hybrid' });
    engine.local = {
      backend: 'ollama',
      chat: async (m) => `local: ${m}`,
      getInfo: () => ({ backend: 'ollama', model: 'stub-local', mode: 'hybrid' })
    };
    engine.privacyAI = { scrubPrompt: (t) => ({ text: t, scrubbed: false, sensitive: false, findings: [] }) };
    engine.keyManager = {
      initialized: true,
      listKeyMetadata: () => entries.map(({ key, ...meta }) => meta),
      getKey: async (id) => entries.find((e) => e.id === id) || null
    };
    globalThis.fetch = fetchImpl;
    return engine;
  }
  const savedFetch = globalThis.fetch;
  after(() => { globalThis.fetch = savedFetch; });

  it('one custom key appears once in rotation status', async () => {
    const engine = makeEngine([
      { id: 'k1', provider: 'custom', key: 'testkey1234567890', apiUrl: 'https://example.com/v1', model: 'my-model', enabled: true, priority: 5 }
    ], savedFetch);
    await engine.refreshCloudConfig();
    const status = engine.getRotationStatus();
    assert.strictEqual(status.filter((c) => c.provider === 'custom' && c.model === 'my-model').length, 1);
  });

  it('403 surfaces as cloud-auth-failed with provider/status, no body leak', async () => {
    const engine = makeEngine([
      { id: 'k1', provider: 'custom', key: 'testkey1234567890', apiUrl: 'https://example.com/v1', model: 'my-model', enabled: true, priority: 5 }
    ], async () => new Response('secret upstream detail', { status: 403 }));
    const { text, meta } = await engine.chatWithMeta('hello');
    assert.match(text, /local: hello/);
    assert.strictEqual(meta.reason, 'cloud-auth-failed');
    assert.strictEqual(meta.cloudError.kind, 'auth');
    assert.strictEqual(meta.cloudError.status, 403);
    assert.strictEqual(meta.cloudError.provider, 'custom');
    assert.doesNotMatch(JSON.stringify(meta), /secret upstream/);
  });

  it('second key for same provider is tried when the first is rejected', async () => {
    const seen = [];
    const engine = makeEngine([
      { id: 'k1', provider: 'openrouter', key: 'badkey1234567890xx', apiUrl: 'https://openrouter.ai/api/v1', model: null, enabled: true, priority: 9 },
      { id: 'k2', provider: 'openrouter', key: 'goodkey1234567890x', apiUrl: 'https://openrouter.ai/api/v1', model: null, enabled: true, priority: 1 }
    ], async (url, opts) => {
      seen.push(opts.headers.Authorization);
      if (opts.headers.Authorization.includes('badkey')) {
        return new Response('nope', { status: 401 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'cloud answer' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const { text, meta } = await engine.chatWithMeta('hello');
    assert.strictEqual(text, 'cloud answer');
    assert.strictEqual(meta.backend, 'cloud');
    assert.strictEqual(seen.length, 2);
  });
});

describe('deep-debug: honesty + dashboard + config paths', () => {
  it('personalize is plan-only, never fake-applied', async () => {
    const result = await personalize('set up my computer for coding', null);
    assert.strictEqual(result.applied, false);
    assert.strictEqual(result.success, false);
    assert.match(result.note, /plan only/);
  });

  it('dashboard escapes widget titles and sends preset ids', () => {
    const html = readFileSync(join(root, 'src', 'ui', 'dashboard.html'), 'utf8');
    assert.match(html, /heading\.textContent = shownTitle/); // titles via textContent, never innerHTML
    assert.match(html, /preset: preset\.id/);
    assert.doesNotMatch(html, /preset: preset\.name/);
    assert.doesNotMatch(html, /instantly customize your computer/);
  });

  it('default layout path is the configs dir, not cwd', () => {
    const lm = new LayoutManager();
    assert.ok(lm.filePath.endsWith('layout.json'));
    assert.ok(!lm.filePath.startsWith(process.cwd() + '/configs') || process.env.AI_OS_CONFIG_DIR);
  });
});

describe('deep-debug round 2: audit follow-ups', () => {
  it('theme choice persists across manager instances', async () => {
    const { ThemeManager } = await import('../src/ui/themes.js');
    const dir = tmpDir();
    try {
      const a = new ThemeManager({ baseDir: dir });
      a.applyTheme('light');
      const b = new ThemeManager({ baseDir: dir });
      assert.strictEqual(b.getCurrentTheme().id, 'light');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('desktop parser: env prefix, quotes, section scoping', async () => {
    const { parseDesktopFile } = await import('../src/games/games.js');
    const dir = tmpDir();
    try {
      const file = path.join(dir, 'game.desktop');
      fs.writeFileSync(file, [
        '[Desktop Entry]', 'Name=Cool Game', 'Exec=env FOO=1 "/opt/My Game/run" %U --fast',
        'Categories=Game;', '', '[Desktop Action quit]', 'Name=Quit', 'Exec=/bin/false'
      ].join('\n'));
      const parsed = parseDesktopFile(file);
      assert.strictEqual(parsed.name, 'Cool Game');
      assert.strictEqual(parsed.exec, '/opt/My Game/run');
      assert.deepEqual(parsed.args, ['--fast']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('host header guard blocks DNS-rebinding hostnames', async () => {
    const { server, base } = await startServer({
      ai: { chat: async (m) => m, lastResult: {}, getInfo: () => ({}) },
      apiKey: null, keyManager: null, privacyAI: null
    });
    try {
      const { request } = await import('node:http');
      const status = await new Promise((resolve, reject) => {
        const req = request(`${base}/api/health`, { headers: { Host: 'evil.example' } },
          (res) => { res.resume(); resolve(res.statusCode); });
        req.on('error', reject);
        req.end();
      });
      assert.strictEqual(status, 403);
      const ok = await fetch(`${base}/api/health`);
      assert.strictEqual(ok.status, 200);
    } finally { await stopServer(server); }
  });
});
