/**
 * Hybrid engine tests (cloud + local Ollama).
 *
 * Two tiny local HTTP servers stand in for the real services — no real
 * model is downloaded and no real cloud account is ever called:
 *  - a stub Ollama (GET /api/tags, POST /api/chat, POST /api/pull)
 *  - a stub OpenAI-compatible cloud (POST /chat/completions) that
 *    records every request it receives, so tests can prove a sensitive
 *    prompt never reached it.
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
import { loadRemoteAI } from '../src/ai/loader.js';
import { isCloudCompatibleProvider, pickCloudModel } from '../src/ai/cloud.js';

const TEST_CLOUD_KEY = 'sk-test-cloud-key-abcdefghij1234567890';

// --- Stub Ollama -----------------------------------------------------------
let ollama;
let ollamaUrl;
let ollamaState;

function startOllamaStub() {
  ollamaState = { installed: ['llama3.2:3b'], chatCalls: 0, pullCalls: [] };
  ollama = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Connection', 'close');
      if (req.url === '/api/tags' && req.method === 'GET') {
        res.end(JSON.stringify({ models: ollamaState.installed.map((name) => ({ name })) }));
      } else if (req.url === '/api/chat' && req.method === 'POST') {
        ollamaState.chatCalls += 1;
        const parsed = JSON.parse(body || '{}');
        const last = parsed.messages?.at(-1)?.content || '';
        res.end(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: `stub-ollama says: ${last}` }, done: true }));
      } else if (req.url === '/api/pull' && req.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        ollamaState.pullCalls.push(parsed.name);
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

// --- Stub cloud (OpenAI-compatible) ----------------------------------------
let cloud;
let cloudUrl;
let cloudState;

function startCloudStub() {
  cloudState = { calls: [], failNext: false, failAll: false };
  cloud = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Connection', 'close');
      if (req.url === '/chat/completions' && req.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        cloudState.calls.push({
          auth: req.headers.authorization || '',
          model: parsed.model,
          content: parsed.messages?.at(-1)?.content || ''
        });
        if (cloudState.failAll || cloudState.failNext) {
          cloudState.failNext = false;
          res.statusCode = 500;
          res.end(JSON.stringify({ error: { message: 'stub cloud is down' } }));
          return;
        }
        const content = parsed.messages?.at(-1)?.content || '';
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `cloud says: ${content}` } }] }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      }
    });
  });
  return new Promise((resolve) => cloud.listen(0, '127.0.0.1', () => {
    cloudUrl = `http://127.0.0.1:${cloud.address().port}`;
    resolve();
  }));
}

// --- Helpers ---------------------------------------------------------------
async function makeKeyManager(withCloudKey = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-os-hybrid-test-'));
  const km = new KeyManager({
    keysPath: path.join(dir, 'keys.enc'),
    masterKeyPath: path.join(dir, '.master.key')
  });
  await km.initialize();
  if (withCloudKey) {
    await km.addKey({ provider: 'openai', key: TEST_CLOUD_KEY, apiUrl: cloudUrl, priority: 5 });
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
    timeoutMs: 15000,
    cloudTimeoutMs: 15000,
    mode,
    keyManager: km || null,
    privacyAI: privacy || null
  });
}

function resetStubs() {
  ollamaState.installed = ['llama3.2:3b'];
  ollamaState.chatCalls = 0;
  ollamaState.pullCalls = [];
  cloudState.calls = [];
  cloudState.failNext = false;
  cloudState.failAll = false;
}

before(async () => {
  await startOllamaStub();
  await startCloudStub();
});

after(async () => {
  ollama.closeAllConnections?.();
  await new Promise((resolve) => ollama.close(() => resolve()));
  cloud.closeAllConnections?.();
  await new Promise((resolve) => cloud.close(() => resolve()));
});

describe('PrivacyAI.scrubPrompt', () => {
  test('clean text passes through unchanged, not sensitive', async () => {
    const { km, dir } = await makeKeyManager();
    try {
      const privacy = await makePrivacy(km);
      const out = privacy.scrubPrompt('Write a haiku about rain');
      assert.strictEqual(out.text, 'Write a haiku about rain');
      assert.strictEqual(out.scrubbed, false);
      assert.strictEqual(out.sensitive, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('email is redacted, prompt is not sensitive', async () => {
    const { km, dir } = await makeKeyManager();
    try {
      const privacy = await makePrivacy(km);
      const out = privacy.scrubPrompt('Email me at david@example.com about the meeting');
      assert.match(out.text, /\[REDACTED:EMAIL\]/);
      assert.doesNotMatch(out.text, /david@example\.com/);
      assert.strictEqual(out.scrubbed, true);
      assert.strictEqual(out.sensitive, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a pasted API key makes the prompt sensitive', async () => {
    const { km, dir } = await makeKeyManager();
    try {
      const privacy = await makePrivacy(km);
      const out = privacy.scrubPrompt('Is this key still valid: sk-abcdefghij1234567890ABCD?');
      assert.strictEqual(out.sensitive, true);
      assert.ok(out.findings.includes('api-key'));
      assert.doesNotMatch(out.text, /sk-abcdefghij1234567890ABCD/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a password assignment makes the prompt sensitive', async () => {
    const { km, dir } = await makeKeyManager();
    try {
      const privacy = await makePrivacy(km);
      const out = privacy.scrubPrompt('my password: hunter2secret, can you remember it?');
      assert.strictEqual(out.sensitive, true);
      assert.ok(out.findings.includes('password'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('ordinary numbers are not treated as phone numbers', async () => {
    const { km, dir } = await makeKeyManager();
    try {
      const privacy = await makePrivacy(km);
      const out = privacy.scrubPrompt('I have 2 PCs and 16GB of RAM');
      assert.strictEqual(out.scrubbed, false);
      assert.strictEqual(out.sensitive, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Cloud provider compatibility', () => {
  test('OpenAI, OpenRouter and Groq are cloud-compatible', () => {
    assert.strictEqual(isCloudCompatibleProvider('openai'), true);
    assert.strictEqual(isCloudCompatibleProvider('openrouter'), true);
    assert.strictEqual(isCloudCompatibleProvider('groq'), true);
    assert.strictEqual(isCloudCompatibleProvider('anthropic'), false);
    assert.strictEqual(isCloudCompatibleProvider('google'), false);
    assert.strictEqual(isCloudCompatibleProvider('bedrock'), false);
  });

  test('pickCloudModel returns the highest-scored OpenAI model', () => {
    assert.strictEqual(pickCloudModel('openai'), 'gpt-4.1');
    assert.strictEqual(pickCloudModel('anthropic'), 'claude-3-opus-20240229');
  });

  test('loadRemoteAI wrapper chats via the cloud stub', async () => {
    const remote = await loadRemoteAI(TEST_CLOUD_KEY, cloudUrl, { model: 'gpt-4.1', timeoutMs: 5000 });
    assert.strictEqual(remote.backend, 'cloud');
    const reply = await remote.chat('hello remote');
    assert.match(reply, /cloud says: hello remote/);
    assert.strictEqual(cloudState.calls.length, 1);
    cloudState.calls = [];
  });
});

describe('Hybrid routing', { timeout: 300000 }, () => {
  test('hybrid + cloud key: cloud answers first, Ollama is never called', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      assert.strictEqual(engine.getInfo().cloudConfigured, true);
      assert.strictEqual(engine.getInfo().cloudProvider, 'openai');

      const reply = await engine.chat('What is 2 + 2?');
      assert.match(reply, /cloud says: What is 2 \+ 2\?/);
      assert.strictEqual(engine.lastResult.backend, 'cloud');
      assert.strictEqual(cloudState.calls.length, 1);
      assert.strictEqual(ollamaState.chatCalls, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('hybrid: cloud failure falls back to local Ollama', { timeout: 30000 }, async () => {
    resetStubs();
    cloudState.failNext = true;
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('fallback please');
      assert.match(reply, /stub-ollama says: fallback please/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(cloudState.calls.length, 1);
      assert.strictEqual(ollamaState.chatCalls, 1);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('sensitive prompt never reaches the cloud, even with a key configured', async () => {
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
      assert.strictEqual(cloudState.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('PII prompt goes to the cloud scrubbed, email never leaves the machine', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('Email me at david@example.com about the meeting');
      assert.match(reply, /cloud says:/);
      assert.strictEqual(engine.lastResult.backend, 'cloud');
      assert.strictEqual(engine.lastResult.scrubbed, true);
      assert.strictEqual(cloudState.calls.length, 1);
      assert.match(cloudState.calls[0].content, /\[REDACTED:EMAIL\]/);
      assert.doesNotMatch(cloudState.calls[0].content, /david@example\.com/);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('local mode never calls the cloud, even with a key configured', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'local' });
      await engine.initialize();

      const reply = await engine.chat('local only please');
      assert.match(reply, /stub-ollama says: local only please/);
      assert.strictEqual(engine.lastResult.backend, 'ollama');
      assert.strictEqual(cloudState.calls.length, 0);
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
      assert.strictEqual(cloudState.calls.length, 0);
      assert.strictEqual(ollamaState.chatCalls, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cloud mode with the cloud down fails clearly, no mock fallback', async () => {
    resetStubs();
    cloudState.failAll = true;
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'cloud' });
      await engine.initialize();

      await assert.rejects(
        () => engine.chat('cloud is down'),
        /Cloud request failed/
      );
      assert.strictEqual(ollamaState.chatCalls, 0);
      await engine.unload();
    } finally {
      cloudState.failAll = false;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('no key configured: hybrid uses Ollama, and mock when Ollama is down', async () => {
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
      await engine.unload();

      const downEngine = makeEngine({ km, privacy, mode: 'hybrid', ollamaHost: 'http://127.0.0.1:1' });
      await downEngine.initialize();
      const mockReply = await downEngine.chat('ollama down too');
      assert.match(mockReply, /mock/);
      assert.strictEqual(downEngine.lastResult.backend, 'mock');
      await downEngine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a key added after boot takes effect without a restart', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(false);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      assert.strictEqual(engine.getInfo().cloudConfigured, false);

      const first = await engine.chat('before the key');
      assert.match(first, /stub-ollama says: before the key/);

      await km.addKey({ provider: 'openai', key: TEST_CLOUD_KEY, apiUrl: cloudUrl, priority: 5 });
      const second = await engine.chat('after the key');
      assert.match(second, /cloud says: after the key/);
      assert.strictEqual(engine.lastResult.backend, 'cloud');
      assert.strictEqual(engine.getInfo().cloudConfigured, true);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('no privacy layer: hybrid never uses the cloud', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const engine = makeEngine({ km, privacy: null, mode: 'hybrid' });
      await engine.initialize();

      const reply = await engine.chat('no scrubber here');
      assert.match(reply, /stub-ollama says: no scrubber here/);
      assert.strictEqual(cloudState.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('non-OpenAI provider keys are never used for cloud chat', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(false);
    try {
      await km.addKey({ provider: 'anthropic', key: 'sk-ant-testkey1234567890', apiUrl: cloudUrl, priority: 9 });
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      assert.strictEqual(engine.getInfo().cloudConfigured, false);

      const reply = await engine.chat('anthropic cannot do chat-completions');
      assert.match(reply, /stub-ollama says:/);
      assert.strictEqual(cloudState.calls.length, 0);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('getInfo never exposes the key value', async () => {
    resetStubs();
    const { km, dir } = await makeKeyManager(true);
    try {
      const privacy = await makePrivacy(km);
      const engine = makeEngine({ km, privacy, mode: 'hybrid' });
      await engine.initialize();
      await engine.chat('check for leaks');
      const dumped = JSON.stringify(engine.getInfo()) + JSON.stringify(engine.lastResult);
      assert.doesNotMatch(dumped, /sk-test-cloud-key/);
      assert.strictEqual(engine.getInfo().cloudConfigured, true);
      await engine.unload();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('unknown AI_OS_MODE falls back to hybrid', async () => {
    resetStubs();
    const prev = process.env.AI_OS_MODE;
    process.env.AI_OS_MODE = 'banana';
    try {
      const { km, dir } = await makeKeyManager(false);
      try {
        const privacy = await makePrivacy(km);
        const engine = new HybridAIEngine({ mode: process.env.AI_OS_MODE, keyManager: km, privacyAI: privacy });
        assert.strictEqual(engine.mode, 'hybrid');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      if (prev === undefined) delete process.env.AI_OS_MODE;
      else process.env.AI_OS_MODE = prev;
    }
  });
});
