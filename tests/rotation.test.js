/**
 * Free cloud rotation tests.
 *
 * Three tiny local HTTP servers stand in for the real services — no real
 * model is downloaded and no real OpenRouter or Groq account is ever called:
 *  - a stub Ollama (GET /api/tags, POST /api/chat, POST /api/pull)
 *  - a stub OpenRouter (POST /chat/completions) that records every
 *    request, so tests can prove which free model was tried and that a
 *    sensitive prompt never reached it
 *  - a stub Groq (POST /chat/completions, OpenAI-compatible at
 *    /openai/v1) that records every request the same way
 *
 * The rotation order is: OpenRouter Nemotron 3 Ultra -> Groq gpt-oss-120b
 * -> OpenRouter Nemotron 3.5 Super VL -> OpenRouter Gemma 4 31B ->
 * OpenRouter Flint 1.1 -> local Ollama -> mock. Groq sits second because
 * it carries its own separate daily quota; OpenRouter's 50/day free cap
 * is per account, shared across ALL its :free models.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

import { HybridAIEngine, CLOUD_ROTATION, ROTATION_COOLDOWN_MS } from '../src/ai/hybrid.js';
import { PrivacyAI, SECURITY_LEVEL } from '../src/security/privacy-ai.js';
import KeyManager from '../src/security/key-manager.js';
import { isCloudCompatibleProvider, pickCloudModel } from '../src/ai/cloud.js';

const NEMOTRON_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';
const GROQ_MODEL = 'openai/gpt-oss-120b';
const TEST_OPENROUTER_KEY = 'sk-or-test-rotation-key-1234567890';
const TEST_GROQ_KEY = 'gsk-test-rotation-key-1234567890';

// --- Stub Ollama -----------------------------------------------------------
let ollama;
let ollamaUrl;
let ollamaState;

function startOllamaStub() {
  ollamaState = { installed: ['llama3.2:3b'], chatCalls: 0 };
  ollama = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags' && req.method === 'GET') {
        res.end(JSON.stringify({ models: ollamaState.installed.map((name) => ({ name })) }));
      } else if (req.url === '/api/chat' && req.method === 'POST') {
        ollamaState.chatCalls += 1;
        const parsed = JSON.parse(body || '{}');
        const last = parsed.messages?.at(-1)?.content || '';
        res.end(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: `stub-ollama says: ${last}` }, done: true }));
      } else if (req.url === '/api/pull' && req.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        ollamaState.installed.push(parsed.name);
        res.end(JSON.stringify({ status: 'success' }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      }
    });
  });
  return new Promise((resolve) => ollama.listen(0, '127.0.0.1', () => {
    ollamaUrl = `http://127.0.0.1:${ollama.address().port}`;
    resolve();
  }));
}

// --- Generic stub cloud server (OpenRouter and Groq share the shape) -------
function startCloudStub(tag) {
  const state = { calls: [], failMode: 'none' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/chat/completions' && req.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        state.calls.push({
          auth: req.headers.authorization || '',
          model: parsed.model,
          content: parsed.messages?.at(-1)?.content || ''
        });
        if (state.failMode === '429') {
          res.statusCode = 429;
          res.end(JSON.stringify({ error: { message: 'Rate limit exceeded', code: 429 } }));
          return;
        }
        if (state.failMode === '500') {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: { message: `stub ${tag} is down` } }));
          return;
        }
        const content = parsed.messages?.at(-1)?.content || '';
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `${tag} says: ${content}` } }] }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    resolve({ server, url: `http://127.0.0.1:${server.address().port}`, state });
  }));
}

let openrouter;
let groq;

async function makeKeyManager({ openrouterKey = false, groqKey = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-os-rotation-test-'));
  const km = new KeyManager({
    keysPath: path.join(dir, 'keys.enc'),
    masterKeyPath: path.join(dir, '.master.key')
  });
  await km.initialize();
  if (openrouterKey) {
    await km.addKey({ provider: 'openrouter', key: TEST_OPENROUTER_KEY, apiUrl: openrouter.url, priority: 5 });
  }
  if (groqKey) {
    await km.addKey({ provider: 'groq', key: TEST_GROQ_KEY, apiUrl: groq.url, priority: 5 });
  }
  return { km, dir };
}

async function makePrivacy(km) {
  const privacy = new PrivacyAI({
    level: SECURITY_LEVEL.ENHANCED,
    encryptionKey: process.env.AI_OS_ENCRYPTION_KEY,
    multiKeyManager: km
  });
  await privacy.initialize();
  return privacy;
}

function makeEngine({ km, privacy, mode = 'hybrid' } = {}) {
  return new HybridAIEngine({
    host: ollamaUrl,
    model: 'llama3.2:3b',
    timeoutMs: 5000,
    cloudTimeoutMs: 5000,
    mode,
    keyManager: km || null,
    privacyAI: privacy || null
  });
}

function resetStubs() {
  ollamaState.installed = ['llama3.2:3b'];
  ollamaState.chatCalls = 0;
  openrouter.state.calls = [];
  openrouter.state.failMode = 'none';
  groq.state.calls = [];
  groq.state.failMode = 'none';
}

before(async () => {
  await startOllamaStub();
  openrouter = await startCloudStub('openrouter');
  groq = await startCloudStub('groq');
});

after(async () => {
  await new Promise((resolve) => ollama.close(() => resolve()));
  await new Promise((resolve) => openrouter.server.close(() => resolve()));
  await new Promise((resolve) => groq.server.close(() => resolve()));
});

describe('rotation setup', () => {
  test('groq is cloud-compatible, rotation order is Nemotron -> Groq -> OpenRouter fallbacks', () => {
    assert.strictEqual(isCloudCompatibleProvider('groq'), true);
    assert.strictEqual(pickCloudModel('groq'), GROQ_MODEL);
    assert.strictEqual(ROTATION_COOLDOWN_MS, 60000);
    assert.deepStrictEqual(
      CLOUD_ROTATION.map((c) => `${c.provider}:${c.model}`),
      [
        'openrouter:nvidia/nemotron-3-ultra-550b-a55b:free',
        'groq:openai/gpt-oss-120b',
        'openrouter:nvidia/nemotron-3.5-super-vl:free',
        'openrouter:google/gemma-4-31b-it:free',
        'openrouter:recursive/flint-v1.1:free'
      ]
    );
  });

  test('status lists the configured rotation with availability, never a key', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager({ openrouterKey: true, groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy });
      await engine.initialize();
      const info = engine.getInfo();
      assert.strictEqual(info.cloudConfigured, true);
      assert.strictEqual(info.cloudProvider, 'openrouter');
      assert.strictEqual(info.cloudModel, NEMOTRON_MODEL);
      assert.deepStrictEqual(info.cloudProviders, [
        { provider: 'openrouter', model: NEMOTRON_MODEL, available: true },
        { provider: 'groq', model: GROQ_MODEL, available: true },
        { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free', available: true },
        { provider: 'openrouter', model: 'google/gemma-4-31b-it:free', available: true },
        { provider: 'openrouter', model: 'recursive/flint-v1.1:free', available: true }
      ]);
      const dumped = JSON.stringify(info) + JSON.stringify(engine.lastResult);
      assert.doesNotMatch(dumped, /sk-or-test-rotation-key/);
      assert.doesNotMatch(dumped, /gsk-test-rotation-key/);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('rotation routing', () => {
  test('first provider 429s -> Groq answers, honestly labelled', async () => {
    resetStubs();
    openrouter.state.failMode = '429';
    const { km, dir } = await makeKeyManager({ openrouterKey: true, groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('rotate please');
      assert.match(reply, /groq says: rotate please/);
      assert.strictEqual(engine.lastResult.backend, 'cloud');
      assert.strictEqual(engine.lastResult.provider, 'groq');
      assert.strictEqual(engine.lastResult.model, GROQ_MODEL);
      // Nemotron tried once, then Groq — each exactly once, no loop.
      assert.strictEqual(openrouter.state.calls.length, 1);
      assert.strictEqual(openrouter.state.calls[0].model, NEMOTRON_MODEL);
      assert.strictEqual(groq.state.calls.length, 1);
      assert.strictEqual(groq.state.calls[0].model, GROQ_MODEL);
      assert.strictEqual(ollamaState.chatCalls, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('all cloud providers 429 -> local fallback with an honest reason', async () => {
    resetStubs();
    openrouter.state.failMode = '429';
    groq.state.failMode = '429';
    const { km, dir } = await makeKeyManager({ openrouterKey: true, groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('everything is rate-limited');
      assert.match(reply, /stub-ollama says: everything is rate-limited/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(engine.lastResult.reason, 'cloud-rate-limited');
      // One 429 cools the whole OpenRouter key (shared per-account
      // cap), so its other models are skipped: 1 OpenRouter + 1 Groq.
      assert.strictEqual(openrouter.state.calls.length, 1);
      assert.strictEqual(groq.state.calls.length, 1);
      assert.strictEqual(ollamaState.chatCalls, 1);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a provider that just 429d is skipped on the next chat within the cooldown', async () => {
    resetStubs();
    openrouter.state.failMode = '429';
    const { km, dir } = await makeKeyManager({ openrouterKey: true, groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      await engine.chat('first chat');
      assert.strictEqual(openrouter.state.calls.length, 1);
      assert.strictEqual(groq.state.calls.length, 1);
      // Nemotron Ultra is now cooling down — status says so.
      const status = engine.getInfo().cloudProviders;
      assert.strictEqual(status[0].model, NEMOTRON_MODEL);
      assert.strictEqual(status[0].available, false);
      assert.strictEqual(status[1].model, GROQ_MODEL);
      assert.strictEqual(status[1].available, true);

      await engine.chat('second chat');
      // Nemotron Ultra was never retried inside the cooldown, and
      // Groq (next in the rotation) answered before the later
      // OpenRouter entries were even reached — so the OpenRouter stub
      // saw no new calls at all on the second chat.
      const ultraCalls = openrouter.state.calls.filter((c) => c.model === NEMOTRON_MODEL);
      assert.strictEqual(ultraCalls.length, 1);
      assert.strictEqual(openrouter.state.calls.length, 1);
      assert.strictEqual(groq.state.calls.length, 2);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Groq-only key: rotation uses Groq alone, OpenRouter is never called', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager({ groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      assert.deepStrictEqual(engine.getInfo().cloudProviders, [
        { provider: 'groq', model: GROQ_MODEL, available: true }
      ]);

      const reply = await engine.chat('groq only please');
      assert.match(reply, /groq says: groq only please/);
      assert.strictEqual(engine.lastResult.provider, 'groq');
      assert.strictEqual(openrouter.state.calls.length, 0);
      assert.strictEqual(groq.state.calls.length, 1);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('sensitive prompt never reaches either cloud stub', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager({ openrouterKey: true, groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('Is this key valid: sk-abcdefghij1234567890ABCD?');
      assert.match(reply, /stub-ollama says:/);
      assert.strictEqual(engine.lastResult.sensitive, true);
      assert.strictEqual(openrouter.state.calls.length, 0);
      assert.strictEqual(groq.state.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('local mode never calls either cloud stub', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager({ openrouterKey: true, groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'local' });
      await engine.initialize();

      const reply = await engine.chat('local only please');
      assert.match(reply, /stub-ollama says: local only please/);
      assert.strictEqual(openrouter.state.calls.length, 0);
      assert.strictEqual(groq.state.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cloud mode with all providers 429 fails clearly instead of falling back to mock', async () => {
    resetStubs();
    openrouter.state.failMode = '429';
    groq.state.failMode = '429';
    const { km, dir } = await makeKeyManager({ openrouterKey: true, groqKey: true });
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'cloud' });
      await engine.initialize();

      await assert.rejects(
        () => engine.chat('cloud is rate-limited'),
        /rate-limited/
      );
      assert.strictEqual(ollamaState.chatCalls, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
