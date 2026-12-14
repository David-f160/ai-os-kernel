/**
 * Rate limiting + resource caps.
 *
 * Tiny limits are injected via the AI_OS_RATE_LIMIT_* env vars (read
 * once per initAPI call) so the 429 paths run in milliseconds with
 * the real defaults untouched. All keys here are obviously fake.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initAPI, MAX_CHAT_MESSAGE_CHARS } from '../src/core/api.js';
import {
  ThemeManager, BUILTIN_THEMES, MAX_CUSTOM_THEMES, MAX_THEME_FILES_SCANNED
} from '../src/ui/themes.js';
import { PanelManager, MAX_PANELS } from '../src/ui/panels.js';
import { LayoutManager, defaultLayout, MAX_WIDGETS } from '../src/ui/layout.js';
import { KeyManager, MAX_VAULT_KEYS } from '../src/security/key-manager.js';

const FAKE_KEY = 'fake-test-key-1234567890';

function makeState(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-os-ratelimit-'));
  return {
    ai: {
      chat: async (msg) => `echo: ${msg}`,
      lastResult: { backend: 'mock' },
      getInfo: () => ({ backend: 'mock', mode: 'hybrid' })
    },
    apiKey: null,
    keyManager: null,
    privacyAI: null,
    themeManager: new ThemeManager({ baseDir: dir }),
    layoutManager: new LayoutManager({ filePath: join(dir, 'layout.json') }),
    panelManager: new PanelManager({ baseDir: dir }),
    performanceManager: {
      getProfile: () => ({ lightweight: false }),
      setProfile: (p) => p
    },
    ...overrides
  };
}

// Env is read at initAPI time, so set it just for construction and
// restore it immediately — the running server keeps its own config.
async function startServer(state, env = {}) {
  const saved = {};
  for (const [name, value] of Object.entries(env)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  let server;
  try {
    const app = express();
    initAPI(app, state);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

function post(base, path, body, headers = {}) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  });
}

function validTheme(id) {
  return {
    id, name: `Theme ${id}`, description: 'test theme',
    colors: { background: '#000000', surface: '#111111', text: '#ffffff', muted: '#888888', accent: '#ff00ff' },
    font: 'monospace', spacing: 8, tileShape: 'pill', layout: 'grid'
  };
}

function validPanel(id) {
  return {
    id, title: `Panel ${id}`,
    buttons: [{ id: 'dark', label: 'Dark', action: { type: 'apply-theme', themeId: 'minimal-dark' } }]
  };
}

describe('rate limiting', () => {
  it('429s a sensitive endpoint after its limit; dashboard GET polling is unaffected', async () => {
    const { server, base } = await startServer(makeState(), {
      AI_OS_RATE_LIMIT_SENSITIVE_MAX: '3'
    });
    try {
      // Short key: a plain 400 each time, but it counts as sensitive.
      for (let i = 0; i < 3; i++) {
        const res = await post(base, '/api/key', { apiKey: 'short' });
        assert.equal(res.status, 400, `attempt ${i + 1} should pass the limiter`);
      }
      const limited = await post(base, '/api/key', { apiKey: 'short' });
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers.get('retry-after')) >= 1, 'Retry-After header set');
      const body = await limited.json();
      assert.match(body.error, /Too many requests/);
      assert.ok(body.retryAfterSeconds >= 1);

      // Dashboard reads keep working well past the sensitive limit.
      for (const path of ['/api/wifi/status', '/api/layout', '/api/themes', '/api/panels', '/api/performance']) {
        for (let i = 0; i < 6; i++) {
          const res = await fetch(`${base}${path}`);
          assert.equal(res.status, 200, `${path} poll ${i + 1}`);
        }
      }
      // Chat has its own bucket too.
      const chat = await post(base, '/api/chat', { message: 'hello' });
      assert.equal(chat.status, 200);
    } finally {
      await stopServer(server);
    }
  });

  it('429s chat after its own limit', async () => {
    const { server, base } = await startServer(makeState(), {
      AI_OS_RATE_LIMIT_CHAT_MAX: '2'
    });
    try {
      for (let i = 0; i < 2; i++) {
        const res = await post(base, '/api/chat', { message: 'hello' });
        assert.equal(res.status, 200);
      }
      const limited = await post(base, '/api/chat', { message: 'hello' });
      assert.equal(limited.status, 429);
      assert.ok((await limited.json()).retryAfterSeconds >= 1);
    } finally {
      await stopServer(server);
    }
  });

  it('AI_OS_RATE_LIMIT=off disables limiting', async () => {
    const { server, base } = await startServer(makeState(), {
      AI_OS_RATE_LIMIT: 'off',
      AI_OS_RATE_LIMIT_SENSITIVE_MAX: '1'
    });
    try {
      for (let i = 0; i < 4; i++) {
        const res = await post(base, '/api/key', { apiKey: 'short' });
        assert.equal(res.status, 400, 'never 429 when off');
      }
    } finally {
      await stopServer(server);
    }
  });

  it('repeated wrong keys lock out mutations (even with the right key) but not open reads', async () => {
    const { server, base } = await startServer(makeState({ apiKey: FAKE_KEY }), {
      AI_OS_RATE_LIMIT_AUTH_FAIL_MAX: '3'
    });
    try {
      for (let i = 0; i < 3; i++) {
        const res = await post(base, '/api/chat', { message: 'hello', apiKey: 'wrong-fake-key-0000' });
        assert.equal(res.status, 401);
      }
      const locked = await post(base, '/api/chat', { message: 'hello', apiKey: FAKE_KEY });
      assert.equal(locked.status, 429);
      assert.ok((await locked.json()).retryAfterSeconds >= 1);
      // Key-list reads are a guessing oracle, so they lock too...
      const keys = await fetch(`${base}/api/keys`, { headers: { 'x-api-key': FAKE_KEY } });
      assert.equal(keys.status, 429);
      // ...and so do the authenticated sensitive reads (WiFi status
      // reveals SSID/IP and is the same guessing oracle)...
      const status = await fetch(`${base}/api/wifi/status`, { headers: { 'x-api-key': FAKE_KEY } });
      assert.equal(status.status, 429);
      // ...but plain open dashboard polling stays up.
      const layout = await fetch(`${base}/api/layout`);
      assert.equal(layout.status, 200);
    } finally {
      await stopServer(server);
    }
  });

  it('missing key does not count toward the failed-auth lockout', async () => {
    const { server, base } = await startServer(makeState({ apiKey: FAKE_KEY }), {
      AI_OS_RATE_LIMIT_AUTH_FAIL_MAX: '2'
    });
    try {
      for (let i = 0; i < 4; i++) {
        const res = await post(base, '/api/chat', { message: 'hello' });
        assert.equal(res.status, 401);
      }
      const ok = await post(base, '/api/chat', { message: 'hello', apiKey: FAKE_KEY });
      assert.equal(ok.status, 200, 'owner is not locked out for having no key typed in');
    } finally {
      await stopServer(server);
    }
  });
});

describe('chat length cap', () => {
  it('rejects an over-long message with a plain 400, accepts one at the cap', async () => {
    const { server, base } = await startServer(makeState());
    try {
      const tooLong = await post(base, '/api/chat', { message: 'a'.repeat(MAX_CHAT_MESSAGE_CHARS + 1) });
      assert.equal(tooLong.status, 400);
      assert.match((await tooLong.json()).error, /too long/);

      const atCap = await post(base, '/api/chat', { message: 'a'.repeat(MAX_CHAT_MESSAGE_CHARS) });
      assert.equal(atCap.status, 200);
    } finally {
      await stopServer(server);
    }
  });
});

describe('theme caps', () => {
  it('refuses a new theme past the cap, still allows updating an existing one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-theme-cap-'));
    const manager = new ThemeManager({ baseDir: dir });
    for (let i = 0; i < MAX_CUSTOM_THEMES; i++) manager.importTheme(validTheme(`theme-${i}`));
    assert.throws(() => manager.importTheme(validTheme('one-too-many')), /Theme limit reached \(max 50/);
    const updated = manager.importTheme({ ...validTheme('theme-0'), name: 'Renamed' });
    assert.equal(updated.name, 'Renamed', 're-importing an existing id is an update, not a new theme');
  });

  it('loading an over-cap directory loads what is there and deletes nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-theme-overcap-'));
    const themesDir = join(dir, 'themes');
    mkdirSync(themesDir, { recursive: true });
    const total = MAX_CUSTOM_THEMES + 5;
    for (let i = 0; i < total; i++) {
      writeFileSync(join(themesDir, `theme-${i}.json`), JSON.stringify(validTheme(`theme-${i}`)));
    }
    const manager = new ThemeManager({ baseDir: dir });
    assert.equal(manager.listThemes().length, BUILTIN_THEMES.length + total);
    assert.throws(() => manager.importTheme(validTheme('brand-new')), /Theme limit reached/);
    assert.equal(readdirSync(themesDir).length, total, 'no user files deleted');
  });

  it('skips oversized theme files on load and refuses oversized imports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-theme-oversized-'));
    const themesDir = join(dir, 'themes');
    mkdirSync(themesDir, { recursive: true });
    writeFileSync(join(themesDir, 'good.json'), JSON.stringify(validTheme('good')));
    writeFileSync(
      join(themesDir, 'huge.json'),
      JSON.stringify({ ...validTheme('huge'), pad: 'x'.repeat(70 * 1024) })
    );
    const manager = new ThemeManager({ baseDir: dir });
    const ids = manager.listThemes().map((t) => t.id);
    assert.ok(ids.includes('good'));
    assert.ok(!ids.includes('huge'), 'oversized file skipped, not parsed');
    assert.throws(
      () => manager.importTheme({ ...validTheme('huge'), pad: 'x'.repeat(70 * 1024) }),
      /too large/
    );
  });

  it('caps how many theme files are scanned', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-theme-scan-'));
    const themesDir = join(dir, 'themes');
    mkdirSync(themesDir, { recursive: true });
    for (let i = 0; i < MAX_THEME_FILES_SCANNED; i++) {
      const name = `a${String(i).padStart(4, '0')}`;
      writeFileSync(join(themesDir, `${name}.json`), JSON.stringify(validTheme(name)));
    }
    // Sorted last, so it falls beyond the scan cap.
    writeFileSync(join(themesDir, 'zzz-valid.json'), JSON.stringify(validTheme('zzz-valid')));
    const manager = new ThemeManager({ baseDir: dir });
    assert.ok(!manager.listThemes().some((t) => t.id === 'zzz-valid'));
  });
});

describe('panel caps', () => {
  it('refuses a new panel past the cap (manager and HTTP 400)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-panel-cap-'));
    const manager = new PanelManager({ baseDir: dir });
    for (let i = 0; i < MAX_PANELS; i++) manager.createPanel(validPanel(`panel-${i}`));
    assert.throws(() => manager.createPanel(validPanel('one-too-many')), /Panel limit reached \(max 50/);

    const { server, base } = await startServer(makeState({ apiKey: FAKE_KEY, panelManager: manager }));
    try {
      const res = await post(base, '/api/panels', { panel: validPanel('via-http'), apiKey: FAKE_KEY });
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /Panel limit reached/);
    } finally {
      await stopServer(server);
    }
  });

  it('loading an over-cap directory loads what is there and deletes nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-panel-overcap-'));
    const panelsDir = join(dir, 'panels');
    mkdirSync(panelsDir, { recursive: true });
    const total = MAX_PANELS + 5;
    for (let i = 0; i < total; i++) {
      writeFileSync(join(panelsDir, `panel-${i}.json`), JSON.stringify(validPanel(`panel-${i}`)));
    }
    const manager = new PanelManager({ baseDir: dir });
    assert.equal(manager.listPanels().length, total);
    assert.throws(() => manager.createPanel(validPanel('brand-new')), /Panel limit reached/);
    assert.equal(readdirSync(panelsDir).length, total, 'no user files deleted');
  });

  it('skips oversized panel files on load and refuses oversized creates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-panel-oversized-'));
    const panelsDir = join(dir, 'panels');
    mkdirSync(panelsDir, { recursive: true });
    writeFileSync(join(panelsDir, 'good.json'), JSON.stringify(validPanel('good')));
    writeFileSync(
      join(panelsDir, 'huge.json'),
      JSON.stringify({ ...validPanel('huge'), pad: 'x'.repeat(70 * 1024) })
    );
    const manager = new PanelManager({ baseDir: dir });
    const ids = manager.listPanels().map((p) => p.id);
    assert.deepEqual(ids, ['good']);
    assert.throws(
      () => manager.createPanel({ ...validPanel('huge'), pad: 'x'.repeat(70 * 1024) }),
      /too large/
    );
  });
});

describe('layout caps', () => {
  it('salvage of an over-long saved layout honours the widget cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-layout-cap-'));
    const filePath = join(dir, 'layout.json');
    const widgets = Array.from({ length: MAX_WIDGETS + 10 }, (_, i) => (
      { id: `panel-p${i}`, size: 'medium' }
    ));
    writeFileSync(filePath, JSON.stringify({ version: 1, widgets }));
    const manager = new LayoutManager({ filePath });
    assert.equal(manager.getLayout().widgets.length, MAX_WIDGETS);
  });

  it('an oversized layout file falls back to the default instead of being parsed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-layout-oversized-'));
    const filePath = join(dir, 'layout.json');
    writeFileSync(filePath, JSON.stringify({ version: 1, widgets: [], pad: 'x'.repeat(300 * 1024) }));
    const manager = new LayoutManager({ filePath });
    assert.deepEqual(manager.getLayout(), defaultLayout());
  });
});

describe('vault key cap', () => {
  it('refuses to add beyond MAX_VAULT_KEYS without touching existing keys', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-os-vault-cap-'));
    const km = new KeyManager({
      keysPath: join(dir, 'keys.enc'),
      masterKeyPath: join(dir, '.master.key')
    });
    await km.initialize();
    // Seed the vault to the cap (entries are never decrypted on the
    // refusal path, so placeholders are enough). The seed goes on
    // disk as well as in memory: vault mutations reload from disk
    // under the cross-process lock, so disk is the source of truth.
    km.keys = Array.from({ length: MAX_VAULT_KEYS }, (_, i) => ({ id: `seed-${i}` }));
    writeFileSync(join(dir, 'keys.enc'), km._encrypt(JSON.stringify(km.keys), km.masterKey));
    await assert.rejects(
      km.addKey({
        provider: 'custom',
        key: 'fake-test-key-1234567890',
        apiUrl: 'https://example.invalid/v1',
        model: 'fake-model'
      }),
      /vault is full/
    );
    assert.equal(km.keys.length, MAX_VAULT_KEYS);
  });
});
