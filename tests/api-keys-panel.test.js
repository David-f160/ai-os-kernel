/**
 * API Keys dashboard panel (2026-12-14): the dashboard gains a proper
 * widget for adding cloud keys instead of curl-only. The backend
 * vault/rotation already existed; these tests pin the panel's
 * security shape and the add/list/test/remove flow it drives:
 * - password field, key never rendered back or put in localStorage
 * - GET /api/keys never returns a raw key value
 * - first key can be added on a fresh install (bootstrap), after
 *   that key management requires auth (401 without it)
 * - custom OpenAI-compatible providers need + store a model name
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initAPI } from '../src/core/api.js';
import KeyManager from '../src/security/key-manager.js';
import { LayoutManager, defaultLayout, validateLayout, WIDGETS } from '../src/ui/layout.js';
import { isCloudCompatibleProvider } from '../src/ai/cloud.js';

const FAKE_KEY = 'sk-test-fake-key-1234567890';

describe('API Keys widget registration + panel markup', () => {
  it('is a registered widget, second-last in the default layout (Permissions last), removable/re-addable', () => {
    assert.ok(WIDGETS.apikeys, 'apikeys widget registered');
    assert.deepEqual(validateLayout(defaultLayout()), []);
    assert.equal(defaultLayout().widgets.at(-2).id, 'apikeys');
    assert.equal(defaultLayout().widgets.at(-1).id, 'permissions');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-os-apikeys-layout-'));
    const manager = new LayoutManager({ filePath: join(dir, 'layout.json') });
    manager.removeWidget('apikeys');
    assert.ok(manager.availableWidgets().some((w) => w.id === 'apikeys'));
    manager.addWidget('apikeys');
    assert.equal(manager.getLayout().widgets.at(-1).id, 'apikeys');
  });

  it('panel uses a password field and never stores/renders the key', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const html = readFileSync(join(root, 'src', 'ui', 'dashboard.html'), 'utf8');
    assert.match(html, /case 'apikeys':/);
    assert.match(html, /<input type="password" id="keysKey"/);
    assert.match(html, /id="keysProvider"/);
    for (const provider of ['openrouter', 'groq', 'openai', 'custom']) {
      assert.match(html, new RegExp(`value="${provider}"`));
    }
    assert.match(html, /encrypted on this PC only/);
    assert.match(html, /Rotation — tried in this order/);
    // The submitted key is cleared from the field and the unlock key
    // is in-memory only — no localStorage write anywhere in the
    // keys widget code.
    assert.match(html, /keyInput\.value = '';/);
    const keysCode = html.slice(html.indexOf('--- API Keys widget'), html.indexOf('--- WiFi widget'));
    assert.doesNotMatch(keysCode, /localStorage\./);
    // Rendered provider/model strings go through textContent.
    assert.match(keysCode, /title\.textContent = k\.provider/);
    assert.match(keysCode, /li\.textContent = `\$\{i \+ 1\}\. \$\{p\.provider\}/);
  });

  it('custom providers are cloud-compatible', () => {
    assert.equal(isCloudCompatibleProvider('custom'), true);
    assert.equal(isCloudCompatibleProvider('anthropic'), false);
  });
});

describe('API Keys panel backend flow (stub provider)', () => {
  let server, base, stub, stubUrl, keyId;

  before(async () => {
    // Stub OpenAI-compatible provider: answers OK to any request.
    stub = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
    stubUrl = `http://127.0.0.1:${stub.address().port}/v1`;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-os-apikeys-'));
    const km = new KeyManager({
      keysPath: join(dir, 'keys.enc'),
      masterKeyPath: join(dir, '.master.key')
    });
    await km.initialize();
    const state = {
      ai: {
        chat: async (msg) => `echo: ${msg}`,
        lastResult: { backend: 'mock' },
        getInfo: () => ({ backend: 'mock', mode: 'hybrid', cloudProviders: [] }),
        refreshCloudConfig: async () => {}
      },
      apiKey: null,
      keyManager: km,
      privacyAI: null
    };
    const app = express();
    initAPI(app, state);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server.closeAllConnections?.();
    stub.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => stub.close(resolve))
    ]);
  });

  const post = (pathName, body, auth) => fetch(`${base}${pathName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { 'x-api-key': auth } : {}) },
    body: JSON.stringify(body)
  });

  it('fresh install: list is open and empty, custom key needs a model', async () => {
    const list = await fetch(`${base}/api/keys`);
    assert.equal(list.status, 200);
    assert.deepEqual((await list.json()).keys, []);

    const noModel = await post('/api/keys', { provider: 'custom', key: FAKE_KEY, apiUrl: stubUrl });
    assert.equal(noModel.status, 400);
    assert.match((await noModel.json()).error, /model name/);
  });

  it('first key can be added without auth (bootstrap)', async () => {
    const res = await post('/api/keys', {
      provider: 'custom', key: FAKE_KEY, apiUrl: stubUrl, priority: 7, model: 'stub-model-1'
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.keyId);
    assert.doesNotMatch(JSON.stringify(data), new RegExp(FAKE_KEY));
    keyId = data.keyId;
  });

  it('after that, key management requires auth and never leaks the raw key', async () => {
    const unauthList = await fetch(`${base}/api/keys`);
    assert.equal(unauthList.status, 401);

    const unauthAdd = await post('/api/keys', { provider: 'groq', key: 'gsk-fake-1234567890', apiUrl: stubUrl });
    assert.equal(unauthAdd.status, 401);

    const list = await fetch(`${base}/api/keys`, { headers: { 'x-api-key': FAKE_KEY } });
    assert.equal(list.status, 200);
    const text = await list.text();
    assert.doesNotMatch(text, new RegExp(FAKE_KEY));
    const { keys } = JSON.parse(text);
    assert.equal(keys.length, 1);
    assert.equal(keys[0].provider, 'custom');
    assert.equal(keys[0].model, 'stub-model-1');
    assert.equal(keys[0].priority, 7);
    assert.equal(keys[0].key, undefined);
  });

  it('test + remove work with auth, fail without it', async () => {
    const unauthTest = await post(`/api/keys/${keyId}/test`, {});
    assert.equal(unauthTest.status, 401);

    const test = await post(`/api/keys/${keyId}/test`, {}, FAKE_KEY);
    assert.equal(test.status, 200);
    const result = await test.json();
    assert.equal(result.success, true);
    assert.equal(result.provider, 'custom');

    const unauthDelete = await fetch(`${base}/api/keys/${keyId}`, { method: 'DELETE' });
    assert.equal(unauthDelete.status, 401);

    const del = await fetch(`${base}/api/keys/${keyId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', 'x-api-key': FAKE_KEY },
      body: JSON.stringify({})
    });
    assert.equal(del.status, 200);
  });
});
