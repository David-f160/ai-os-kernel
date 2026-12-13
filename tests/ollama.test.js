/**
 * Ollama engine tests.
 *
 * Uses a tiny local HTTP server pretending to be Ollama (implements
 * /api/tags, /api/chat, /api/pull) — no real model is ever downloaded.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { getOllamaModel, getRecommendedModel } from '../src/hardware/detector.js';
import { LocalAIEngine } from '../src/ai/inference.js';

// --- Stub Ollama -----------------------------------------------------------
let stub;
let stubUrl;
let stubState;

function startStub({ installed = ['llama3.2:3b'], chatReply = null } = {}) {
  stubState = { installed: [...installed], pullCalls: [], chatCalls: 0, chatReply };
  stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Connection', 'close');
      if (req.url === '/api/tags' && req.method === 'GET') {
        res.end(JSON.stringify({ models: stubState.installed.map((name) => ({ name })) }));
      } else if (req.url === '/api/chat' && req.method === 'POST') {
        stubState.chatCalls += 1;
        const parsed = JSON.parse(body || '{}');
        const lastMessage = parsed.messages?.at(-1)?.content || '';
        const reply = stubState.chatReply ?? `stub-ollama says: ${lastMessage}`;
        res.end(JSON.stringify({ model: parsed.model, message: { role: 'assistant', content: reply }, done: true }));
      } else if (req.url === '/api/pull' && req.method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        stubState.pullCalls.push(parsed.name);
        stubState.installed.push(parsed.name);
        res.end(JSON.stringify({ status: 'success' }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      }
    });
  });
  return new Promise((resolve) => {
    stub.listen(0, '127.0.0.1', () => {
      stubUrl = `http://127.0.0.1:${stub.address().port}`;
      resolve();
    });
  });
}

function stopStub() {
  return new Promise((resolve) => stub.close(() => resolve()));
}

// Pick a fixed hardware profile so tests don't depend on this machine.
// The engine reads hardware via hardwareInfo(); tests that need a
// specific RAM override it by stubbing the engine's hardware after
// construction is not possible, so picker tests use the pure function
// and engine tests accept whatever this machine reports.

describe('Ollama model picker (RAM-aware)', () => {
  test('under 8GB RAM picks the 1B model', () => {
    assert.strictEqual(getOllamaModel({ ram: 4, score: 30 }).model, 'llama3.2:1b');
  });

  test('8GB RAM picks the 3B model', () => {
    assert.strictEqual(getOllamaModel({ ram: 8, score: 50 }).model, 'llama3.2:3b');
  });

  test('16GB RAM picks the 8B model', () => {
    assert.strictEqual(getOllamaModel({ ram: 16, score: 80 }).model, 'llama3.1:8b');
  });

  test('64GB RAM picks the 70B model', () => {
    assert.strictEqual(getOllamaModel({ ram: 64, score: 150 }).model, 'llama3.3:70b');
  });

  test('32GB RAM does NOT pick the 70B model', () => {
    assert.notStrictEqual(getOllamaModel({ ram: 32, score: 150 }).model, 'llama3.3:70b');
  });

  test('unknown RAM defaults to the safe 3B model', () => {
    assert.strictEqual(getOllamaModel({ score: 50 }).model, 'llama3.2:3b');
  });
});

describe('Legacy picker RAM guard', () => {
  test('high score with only 8GB RAM does not pick the 70B model', () => {
    const model = getRecommendedModel({ score: 150, ram: 8 });
    assert.notStrictEqual(model.type, 'large');
  });

  test('high score with unknown RAM keeps legacy large pick', () => {
    assert.strictEqual(getRecommendedModel({ score: 150 }).type, 'large');
  });

  test('high score with 64GB RAM still picks the large model', () => {
    assert.strictEqual(getRecommendedModel({ score: 150, ram: 64 }).type, 'large');
  });
});

describe('Ollama engine (stub server)', { timeout: 120000 }, () => {
  before(async () => { await startStub(); });
  after(async () => { await stopStub(); });

  test('uses Ollama when the model is installed, chat returns real text', async () => {
    const engine = new LocalAIEngine({ host: stubUrl, model: 'llama3.2:3b', timeoutMs: 15000 });
    await engine.initialize();
    const info = engine.getInfo();
    assert.strictEqual(info.backend, 'ollama');
    assert.strictEqual(info.ollamaReachable, true);
    assert.strictEqual(info.model, 'llama3.2:3b');

    const reply = await engine.chat('hello stub');
    assert.match(reply, /stub-ollama says: hello stub/);
    assert.strictEqual(stubState.chatCalls, 1);
    await engine.unload();
  });

  test('missing model triggers a pull, then chats via Ollama', { timeout: 30000 }, async () => {
    stubState.installed = [];
    const engine = new LocalAIEngine({ host: stubUrl, model: 'llama3.2:1b', timeoutMs: 15000 });
    await engine.initialize();
    assert.strictEqual(engine.getInfo().backend, 'ollama');
    assert.deepStrictEqual(stubState.pullCalls, ['llama3.2:1b']);
    const reply = await engine.chat('after pull');
    assert.match(reply, /stub-ollama says: after pull/);
    await engine.unload();
  });

  test('auto-pull off: missing model falls back to mock, no pull call', async () => {
    stubState.installed = [];
    stubState.pullCalls = [];
    const engine = new LocalAIEngine({ host: stubUrl, model: 'llama3.2:1b', autoPull: false, timeoutMs: 15000 });
    await engine.initialize();
    assert.strictEqual(engine.getInfo().backend, 'mock');
    assert.strictEqual(engine.getInfo().ollamaReachable, true);
    assert.deepStrictEqual(stubState.pullCalls, []);
    const reply = await engine.chat('fallback check');
    assert.match(reply, /mock/);
    await engine.unload();
  });

  test('Ollama down: falls back to mock and says so in getInfo', async () => {
    const engine = new LocalAIEngine({ host: 'http://127.0.0.1:1', timeoutMs: 15000 });
    await engine.initialize();
    const info = engine.getInfo();
    assert.strictEqual(info.backend, 'mock');
    assert.strictEqual(info.ollamaReachable, false);
    const reply = await engine.chat('still works?');
    assert.match(reply, /mock/);
    await engine.unload();
  });

  test('OLLAMA_MODEL env override is honoured', async () => {
    const prev = process.env.OLLAMA_MODEL;
    process.env.OLLAMA_MODEL = 'llama3.2:3b';
    try {
      const engine = new LocalAIEngine({ host: stubUrl, timeoutMs: 15000 });
      await engine.initialize();
      assert.strictEqual(engine.getInfo().model, 'llama3.2:3b');
      assert.strictEqual(engine.getInfo().backend, 'ollama');
      await engine.unload();
    } finally {
      if (prev === undefined) delete process.env.OLLAMA_MODEL;
      else process.env.OLLAMA_MODEL = prev;
    }
  });
});
