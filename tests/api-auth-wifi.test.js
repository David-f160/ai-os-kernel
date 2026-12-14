/**
 * Regression tests for the 2026-12-12 debug pass:
 * - Dashboard chat 401'd on a fresh install because it sent a
 *   hard-coded demo key and validateApiKey rejected unmatched keys
 *   even when no key was configured at all (bootstrap).
 * - /api/wifi/status did not exist (dashboard widget polled it).
 * - /api/wifi/connect was unauthenticated and faked success.
 *
 * WiFi is real now (nmcli/netsh via src/network/manager.js), so
 * these tests inject a stub manager: the suite must stay
 * deterministic on machines with or without WiFi hardware. Parser
 * and connect behaviour are covered in tests/wifi-music.test.js.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initAPI } from '../src/core/api.js';

function makeState(overrides = {}) {
  return {
    ai: {
      chat: async (msg) => `echo: ${msg}`,
      lastResult: { backend: 'mock' },
      getInfo: () => ({ backend: 'mock', mode: 'hybrid' })
    },
    apiKey: null,
    keyManager: null,
    privacyAI: null,
    network: {
      backend: 'nmcli',
      platform: 'linux',
      getStatus: async () => ({
        available: false, connected: false, ssid: null, signal: null,
        security: null, channel: null, ip: null, backend: 'nmcli',
        platform: 'linux', reason: 'No WiFi adapter found on this machine'
      }),
      scan: async () => ({
        available: false, backend: 'nmcli', platform: 'linux',
        networks: [], reason: 'No WiFi adapter found on this machine'
      }),
      connect: async (ssid) => ({
        success: false, connected: false, ssid, backend: 'nmcli',
        platform: 'linux', unavailable: true,
        message: 'No WiFi adapter found on this machine'
      })
    },
    ...overrides
  };
}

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

describe('Dashboard startup regression', () => {
  it('renders for immediate and deferred DOM states', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const html = readFileSync(join(root, 'src', 'ui', 'dashboard.html'), 'utf8');
    assert.match(html, /AI OS Workspace/);
    assert.match(html, /if \(document\.readyState === 'loading'\)/);
    assert.match(html, /startDashboard\(\)/);
    assert.match(html, /Loading workspace\.\.\./);
    // No PowerShell newline garbage in the CSS (it invalidated the
    // .grid rule that followed it), and the layout-load fallback
    // mirrors the full default layout, games/clock/music included.
    assert.doesNotMatch(html, /`r`n/);
    assert.match(html, /\.grid \{ display: grid;/);
    for (const id of ['games', 'clock', 'chat', 'stats', 'apps', 'wifi', 'music', 'apikeys', 'permissions']) {
      assert.match(html, new RegExp(`\\{ id: '${id}', size: '[a-z]+' \\}`));
    }
    // Visual-fix regressions (2026-12-14 screenshots): widgets must
    // not stretch to the tallest card in their row, status labels
    // must reflect the real backend (mock is labelled demo, never
    // "AI Ready"), and the add-widget select needs a placeholder.
    assert.match(html, /align-items: start;/);
    assert.doesNotMatch(html, /AI Ready/);
    assert.match(html, /Demo AI \(mock\)/);
    assert.match(html, /Choose a widget…/);
    assert.match(html, /--theme-inset/);
    assert.match(html, /--theme-border/);
    // Masonry packing (2026-12-14): tiny auto-rows + measured row
    // spans pack shorter widgets tightly, but rendering must stay
    // strictly in saved layout order so move up/down and reload
    // order are never scrambled by the packing.
    assert.match(html, /grid-auto-rows: 8px;/);
    assert.match(html, /grid-auto-flow: row dense;/);
    assert.match(html, /function packMasonry\(\)/);
    assert.match(html, /ResizeObserver/);
    assert.match(html, /for \(const w of layout\.widgets\) \{\s*grid\.appendChild\(buildWidget\(w\.id\)\);/);
    // Packing only sets row spans; it must not reorder DOM nodes.
    assert.doesNotMatch(html, /packMasonry[\s\S]{0,800}appendChild/);
  });
});

describe('API auth bootstrap + WiFi honesty', () => {
  let server, base;
  before(async () => { ({ server, base } = await startServer(makeState())); });
  after(async () => { await stopServer(server); });

  it('fresh install: chat with a stale/demo key is not locked out', async () => {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hello', apiKey: 'demo-api-key' })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.match(data.response.text, /echo: hello/);
  });

  it('wifi status exists and is honest when unavailable (no mock)', async () => {
    const res = await fetch(`${base}/api/wifi/status`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.connected, false);
    assert.equal(data.available, false);
    assert.notEqual(data.backend, 'mock');
    assert.match(data.reason, /No WiFi adapter/);
  });

  it('wifi scan never invents networks when unavailable', async () => {
    const res = await fetch(`${base}/api/wifi/scan`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.available, false);
    assert.deepEqual(data.networks, []);
  });

  it('wifi connect never fakes success', async () => {
    const app = express();
    initAPI(app, makeState());
    const localServer = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${localServer.address().port}/api/wifi/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'TestNet', password: 'long-enough' }),
        signal: AbortSignal.timeout(5000)
      });
      assert.equal(res.status, 501);
      const data = await res.json();
      assert.equal(data.connected, false);
      assert.equal(data.success, false);
    } finally {
      localServer.closeAllConnections?.();
      await new Promise((resolve) => localServer.close(resolve));
    }
  });
});

describe('API auth once a key is configured', () => {
  it('wrong key is rejected', async () => {
    const app = express();
    initAPI(app, makeState({ apiKey: 'real-configured-key-123' }));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'hello', apiKey: 'demo-api-key' }),
        signal: AbortSignal.timeout(5000)
      });
      assert.equal(res.status, 401);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('wifi connect requires auth', async () => {
    const app = express();
    initAPI(app, makeState({ apiKey: 'real-configured-key-123' }));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/wifi/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ssid: 'TestNet', password: 'x' }),
        signal: AbortSignal.timeout(5000)
      });
      assert.equal(res.status, 401);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});