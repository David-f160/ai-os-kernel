/**
 * Nemotron (OpenRouter) cloud tests.
 *
 * Two tiny local HTTP servers stand in for the real services — no real
 * model is downloaded and no real OpenRouter account is ever called:
 *  - a stub Ollama (GET /api/tags, POST /api/chat, POST /api/pull)
 *  - a stub OpenRouter (POST /chat/completions) that records every
 *    request, headers included, so tests can prove a sensitive prompt
 *    never reached it and that a 429 falls back to local honestly.
 *
 * The OS must work fully with no cloud key at all — cloud is optional
 * and there is no subscription anywhere in this flow.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

import { HybridAIEngine } from '../src/ai/hybrid.js';
import { PrivacyAI, SECURITY_LEVEL } from '../src/security/privacy-ai.js';
import KeyManager from '../src/security/key-manager.js';
import { isCloudCompatibleProvider, pickCloudModel, createCloudModel } from '../src/ai/cloud.js';

const NEMOTRON_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';
const TEST_OPENROUTER_KEY = 'sk-or-test-nemotron-key-1234567890';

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

// --- Stub OpenRouter (OpenAI-compatible /chat/completions) ------------------
let openrouter;
let openrouterUrl;
let openrouterState;

function startOpenRouterStub() {
  openrouterState = { calls: [], failMode: 'none' };
  openrouter = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/chat/completions' && req.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        openrouterState.calls.push({
          auth: req.headers.authorization || '',
          referer: req.headers['http-referer'] || '',
          title: req.headers['x-title'] || '',
          model: parsed.model,
          content: parsed.messages?.at(-1)?.content || ''
        });
        if (openrouterState.failMode === '429') {
          res.statusCode = 429;
          res.end(JSON.stringify({ error: { message: 'Rate limit exceeded: free tier 50/day', code: 429 } }));
          return;
        }
        if (openrouterState.failMode === '500') {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: { message: 'stub openrouter is down' } }));
          return;
        }
        const content = parsed.messages?.at(-1)?.content || '';
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `nemotron says: ${content}` } }] }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      }
    });
  });
  return new Promise((resolve) => openrouter.listen(0, '127.0.0.1', () => {
    openrouterUrl = `http://127.0.0.1:${openrouter.address().port}`;
    resolve();
  }));
}

// --- Helpers ---------------------------------------------------------------
async function makeKeyManager(withOpenRouterKey = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-os-nemotron-test-'));
  const km = new KeyManager({
    keysPath: path.join(dir, 'keys.enc'),
    masterKeyPath: path.join(dir, '.master.key')
  });
  await km.initialize();
  if (withOpenRouterKey) {
    await km.addKey({ provider: 'openrouter', key: TEST_OPENROUTER_KEY, apiUrl: openrouterUrl, priority: 5 });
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

function makeEngine({ km, privacy, mode = 'hybrid', ollamaHost = ollamaUrl } = {}) {
  return new HybridAIEngine({
    host: ollamaHost,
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
  openrouterState.calls = [];
  openrouterState.failMode = 'none';
}

before(async () => {
  await startOllamaStub();
  await startOpenRouterStub();
});

after(async () => {
  await new Promise((resolve) => ollama.close(() => resolve()));
  await new Promise((resolve) => openrouter.close(() => resolve()));
});

describe('OpenRouter provider', () => {
  test('openrouter is cloud-compatible, anthropic still is not', () => {
    assert.strictEqual(isCloudCompatibleProvider('openrouter'), true);
    assert.strictEqual(isCloudCompatibleProvider('openai'), true);
    assert.strictEqual(isCloudCompatibleProvider('anthropic'), false);
  });

  test('pickCloudModel returns Nemotron for openrouter', () => {
    assert.strictEqual(pickCloudModel('openrouter'), NEMOTRON_MODEL);
  });

  test('createCloudModel sends OpenRouter identification headers, key only as Bearer', async () => {
    const model = createCloudModel(
      { provider: 'openrouter', key: TEST_OPENROUTER_KEY, apiUrl: openrouterUrl },
      { timeoutMs: 5000 }
    );
    assert.strictEqual(model.model, NEMOTRON_MODEL);
    assert.strictEqual(model.provider, 'openrouter');
    const reply = await model.chat('hello nemotron');
    assert.match(reply, /nemotron says: hello nemotron/);
    assert.strictEqual(openrouterState.calls.length, 1);
    const call = openrouterState.calls[0];
    assert.strictEqual(call.model, NEMOTRON_MODEL);
    assert.strictEqual(call.auth, `Bearer ${TEST_OPENROUTER_KEY}`);
    assert.strictEqual(call.referer, 'https://github.com/David-f160/ai-os-kernel');
    assert.strictEqual(call.title, 'AI OS Kernel');
    openrouterState.calls = [];
  });
});

describe('Nemotron hybrid routing', () => {
  test('hybrid + openrouter key: Nemotron answers first, Ollama is never called', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      assert.strictEqual(engine.getInfo().cloudConfigured, true);
      assert.strictEqual(engine.getInfo().cloudProvider, 'openrouter');
      assert.strictEqual(engine.getInfo().cloudModel, NEMOTRON_MODEL);

      const reply = await engine.chat('What is 2 + 2?');
      assert.match(reply, /nemotron says: What is 2 \+ 2\?/);
      assert.strictEqual(engine.lastResult.backend, 'cloud');
      assert.strictEqual(openrouterState.calls.length, 1);
      assert.strictEqual(openrouterState.calls[0].model, NEMOTRON_MODEL);
      assert.strictEqual(ollamaState.chatCalls, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('hybrid: a 429 rate limit falls back to local and says so honestly', async () => {
    resetStubs();
    openrouterState.failMode = '429';
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('rate limit please');
      assert.match(reply, /stub-ollama says: rate limit please/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(engine.lastResult.reason, 'cloud-rate-limited');
      // OpenRouter's free cap is per account/key, shared across its
      // models — so one 429 cools the KEY and the remaining
      // OpenRouter models are skipped instead of burning three more
      // doomed requests. Exactly one cloud attempt, no retry loop.
      assert.strictEqual(openrouterState.calls.length, 1);
      assert.strictEqual(ollamaState.chatCalls, 1);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('hybrid: a 500 from OpenRouter falls back to local as a plain failure', async () => {
    resetStubs();
    openrouterState.failMode = '500';
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('server error please');
      assert.match(reply, /stub-ollama says: server error please/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(engine.lastResult.reason, 'cloud-failed');
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('sensitive prompt never reaches OpenRouter, even with a key configured', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('Is this key valid: sk-abcdefghij1234567890ABCD?');
      assert.match(reply, /stub-ollama says:/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(engine.lastResult.sensitive, true);
      assert.strictEqual(openrouterState.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('local mode never calls OpenRouter, even with a key configured', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'local' });
      await engine.initialize();

      const reply = await engine.chat('local only please');
      assert.match(reply, /stub-ollama says: local only please/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(openrouterState.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cloud mode with a 429 fails clearly with the rate-limit message', async () => {
    resetStubs();
    openrouterState.failMode = '429';
    const { km, dir } = await makeKeyManager(true);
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

  test('cloud mode with no key fails clearly instead of falling back to mock', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(false);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'cloud' });
      await engine.initialize();
      assert.strictEqual(engine.getInfo().cloudConfigured, false);

      await assert.rejects(
        () => engine.chat('should fail, not mock'),
        /no cloud API key is configured/
      );
      assert.strictEqual(openrouterState.calls.length, 0);
      assert.strictEqual(ollamaState.chatCalls, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('getInfo never exposes the OpenRouter key value', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      await engine.chat('check for leaks');
      const dumped = JSON.stringify(engine.getInfo()) + JSON.stringify(engine.lastResult);
      assert.doesNotMatch(dumped, /sk-or-test-nemotron-key/);
      assert.strictEqual(engine.getInfo().cloudConfigured, true);
      assert.strictEqual(engine.getInfo().cloudProvider, 'openrouter');
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('no key configured: hybrid works fully on local, cloud never called', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(false);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      assert.strictEqual(engine.getInfo().cloudConfigured, false);

      const reply = await engine.chat('no key here');
      assert.match(reply, /stub-ollama says: no key here/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(openrouterState.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
