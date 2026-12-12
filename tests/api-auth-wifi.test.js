/**
 * Regression tests for the 2026-12-12 debug pass:
 * - Dashboard chat 401'd on a fresh install because it sent a
 *   hard-coded demo key and validateApiKey rejected unmatched keys
 *   even when no key was configured at all (bootstrap).
 * - /api/wifi/status did not exist (dashboard widget polled it).
 * - /api/wifi/connect was unauthenticated and faked success.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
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

describe('API auth bootstrap + WiFi honesty', () => {
  let server, base;
  before(async () => { ({ server, base } = await startServer(makeState())); });
  after(() => server.close());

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

  it('wifi status exists and is honest about mock backend', async () => {
    const res = await fetch(`${base}/api/wifi/status`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.connected, false);
    assert.equal(data.backend, 'mock');
  });

  it('wifi connect never fakes success', async () => {
    const res = await fetch(`${base}/api/wifi/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ssid: 'TestNet', password: 'x' })
    });
    assert.equal(res.status, 501);
    const data = await res.json();
    assert.equal(data.connected, false);
    assert.equal(data.success, false);
  });
});

describe('API auth once a key is configured', () => {
  let server, base;
  before(async () => {
    ({ server, base } = await startServer(makeState({ apiKey: 'real-configured-key-123' })));
  });
  after(() => server.close());

  it('wrong key is rejected', async () => {
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'hello', apiKey: 'demo-api-key' })
    });
    assert.equal(res.status, 401);
  });

  it('wifi connect requires auth', async () => {
    const res = await fetch(`${base}/api/wifi/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ssid: 'TestNet', password: 'x' })
    });
    assert.equal(res.status, 401);
  });
});
