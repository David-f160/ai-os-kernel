/**
 * Local AI Inference Engine
 *
 * Runs AI model inference locally via Ollama (https://ollama.com).
 * Picks a model that fits the machine's RAM, talks to Ollama's HTTP API,
 * and falls back to a clearly-labelled mock model when Ollama is not
 * reachable — it never pretends the mock is a real model.
 *
 * Env vars:
 *   OLLAMA_HOST       Ollama server URL (default http://localhost:11434)
 *   OLLAMA_MODEL      Override the auto-picked model tag (e.g. qwen2.5:7b)
 *   OLLAMA_AUTO_PULL  Set to '0' to skip auto-downloading a missing model
 *   OLLAMA_TIMEOUT_MS Chat request timeout in ms (default 120000)
 */

import { hardwareInfo, getOllamaModel } from '../hardware/detector.js';
import { discardBodyCapped, readBodyCapped, readJsonCapped } from '../core/http-body.js';

const DEFAULT_OLLAMA_HOST = 'http://localhost:11434';
const DEFAULT_TIMEOUT_MS = 120000;
const PULL_TIMEOUT_MS = 30 * 60 * 1000; // model downloads can be slow

export class LocalAIEngine {
  constructor(options = {}) {
    this.model = null;
    this.hardware = null;
    this.isModelLoaded = false;
    this.backend = 'mock';
    this.ollamaReachable = false;
    this.ollamaHost = (options.host || process.env.OLLAMA_HOST || DEFAULT_OLLAMA_HOST).replace(/\/$/, '');
    this.modelOverride = options.model || process.env.OLLAMA_MODEL || null;
    this.autoPull = options.autoPull ?? process.env.OLLAMA_AUTO_PULL !== '0';
    const rawTimeout = options.timeoutMs || Number(process.env.OLLAMA_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
    this.timeoutMs = Math.max(1000, Math.min(600000, rawTimeout));
    this._lastOllamaProbe = 0;
  }

  /**
   * Initialize the inference engine - detect hardware and load appropriate model
   */
  async initialize() {
    console.log('🔍 Initializing Local AI Engine...');
    try {
      const host = new URL(this.ollamaHost).hostname;
      if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
        console.warn(`   ⚠️  OLLAMA_HOST points at ${host}, not this PC — "local" prompts (including sensitive ones kept off the cloud) will be sent to that machine.`);
      }
    } catch { /* invalid host surfaces in checkOllama */ }

    // Detect hardware
    this.hardware = await hardwareInfo();
    console.log('📊 Hardware detected:', {
      cpu: this.hardware.cpu,
      cores: this.hardware.cores,
      ram: `${this.hardware.ram}GB`,
      storage: `${this.hardware.storage}GB`,
      gpu: this.hardware.gpu
    });

    // Load appropriate model based on hardware
    return this.loadModel();
  }

  /**
   * Load the appropriate AI model based on hardware capabilities.
   * Tries Ollama first; falls back to the mock model when Ollama is
   * unreachable or the model cannot be obtained.
   */
  async loadModel() {
    const picked = getOllamaModel(this.hardware);
    const modelSpec = this.modelOverride
      ? { type: 'custom', model: this.modelOverride, size: null, description: `Model selected via OLLAMA_MODEL (${this.modelOverride})` }
      : picked;

    console.log(`   Picked model: ${modelSpec.model} (${modelSpec.type}) for ${this.hardware.ram}GB RAM`);
    if (modelSpec.size) console.log(`   Size: ~${Math.round(modelSpec.size / 1024 * 10) / 10} GB - ${modelSpec.description}`);

    try {
      const available = await this.checkOllama(modelSpec.model);
      if (available) {
        this.model = this.createOllamaModel(modelSpec);
        this.backend = 'ollama';
        this.isModelLoaded = true;
        console.log(`   ✅ Real AI ready via Ollama (${modelSpec.model})`);
        return this.model;
      }
    } catch (error) {
      console.error(`   ⚠️  Ollama check failed: ${error.message}`);
    }

    // Fallback: mock model, labelled as such.
    if (!this.ollamaReachable) {
      console.log(`   Ollama not reachable at ${this.ollamaHost} — using mock AI, start Ollama to get real answers`);
    } else {
      console.log(`   Using mock AI model (Ollama reachable, model ${modelSpec.model} unavailable)`);
    }
    this.model = this.createMockModel(modelSpec);
    this.backend = 'mock';
    this.isModelLoaded = true;
    return this.model;
  }

  /**
   * Check Ollama is reachable and whether the model is already installed.
   * Downloads the model first (unless auto-pull is off) when it is missing.
   * Returns true when the model is ready to chat with.
   */
  async checkOllama(modelTag) {
    let tags;
    try {
      const res = await fetch(`${this.ollamaHost}/api/tags`, {
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) {
        await discardBodyCapped(res);
        throw new Error(`Ollama returned HTTP ${res.status}`);
      }
      // Capped read: OLLAMA_HOST can point at another machine, and
      // even a local server must not buffer unbounded bodies here.
      tags = await readJsonCapped(res);
    } catch (error) {
      // Distinguish "server is down" from other failures for the log line.
      this.ollamaReachable = false;
      if (error.name === 'TimeoutError' || error.cause?.code === 'ECONNREFUSED' || error.message.includes('fetch failed')) {
        return false;
      }
      throw error;
    }

    this.ollamaReachable = true;
    const installed = (tags.models || []).map(m => m.name);
    if (installed.includes(modelTag) || installed.includes(`${modelTag}:latest`)) {
      console.log(`   Ollama reachable at ${this.ollamaHost}, model ${modelTag} installed`);
      return true;
    }

    console.log(`   Ollama reachable, but model ${modelTag} is not installed`);
    if (!this.autoPull) {
      console.log(`   Auto-pull is off (OLLAMA_AUTO_PULL=0) — run: ollama pull ${modelTag}`);
      return false;
    }

    console.log(`   📥 Downloading ${modelTag} via Ollama (this can take a few minutes, ~${this.estimateDownloadSize(modelTag)})...`);
    const pullRes = await fetch(`${this.ollamaHost}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelTag, stream: false }),
      signal: AbortSignal.timeout(PULL_TIMEOUT_MS)
    });
    if (!pullRes.ok) {
      // Capped read of the local error body (only a short slice is
      // ever shown); an oversized body is cancelled, not buffered.
      const body = await readBodyCapped(pullRes, 64 * 1024).catch(() => '');
      throw new Error(`Ollama pull failed: HTTP ${pullRes.status}${body ? ` — ${body.slice(0, 200)}` : ''}`);
    }
    await discardBodyCapped(pullRes);
    console.log(`   ✅ Downloaded ${modelTag}`);
    return true;
  }

  estimateDownloadSize(modelTag) {
    if (modelTag.includes('70b')) return '43GB';
    if (modelTag.includes(':8b') || modelTag.includes('8b')) return '5GB';
    if (modelTag.includes(':3b') || modelTag.includes('3b')) return '2GB';
    if (modelTag.includes(':1b') || modelTag.includes('1b')) return '1.3GB';
    return 'a few GB';
  }

  /**
   * Create a model backed by a real Ollama server.
   */
  createOllamaModel(modelSpec) {
    const host = this.ollamaHost;
    const timeoutMs = this.timeoutMs;
    const hardwareScore = this.hardware?.score || 0;

    return {
      model: modelSpec.model,
      type: modelSpec.type,
      size: modelSpec.size,
      description: modelSpec.description,
      backend: 'ollama',
      host,
      loaded: true,

      chat: async function(message) {
        const res = await fetch(`${host}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: modelSpec.model,
            messages: [{ role: 'user', content: message }],
            stream: false
          }),
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!res.ok) {
          await discardBodyCapped(res);
          throw new Error(`Ollama chat failed: HTTP ${res.status}`);
        }
        let data;
        try {
          data = await readJsonCapped(res);
        } catch (error) {
          if (error.kind === 'response-too-large') throw error;
          throw new Error('Ollama returned a non-JSON response');
        }
        const text = data?.message?.content;
        if (typeof text !== 'string' || !text) {
          throw new Error('Ollama returned an empty response');
        }
        return text;
      },

      cleanup: function() {
        console.log(`   Unloading Ollama model ${this.model}`);
        this.loaded = false;
        this.model = null;
      },

      getInfo: function() {
        return {
          model: this.model,
          type: this.type,
          size: this.size,
          hardwareScore,
          loaded: this.loaded,
          backend: 'ollama',
          host,
          ollamaReachable: true
        };
      }
    };
  }

  /**
   * Load a GGUF model (legacy Electron path — kept for compatibility).
   * The Ollama engine above is the real local-inference path now.
   */
  async loadGGUFModel(modelPath, modelSpec) {
    // Capture the hardware score in a closure: inside the returned
    // object, `this` is the model object, not the engine, so
    // `this.hardware` would always be undefined (score 0).
    const hardwareScore = this.hardware?.score || 0;

    // For now, return a functional model instance
    return {
      model: modelSpec.model,
      type: modelSpec.type,
      size: modelSpec.size,
      path: modelPath,
      loaded: true,
      backend: 'mock',

      chat: async function(message) {
        // Mock response based on model type
        const prefixes = {
          'llama-3-70b': 'Llama-3-70B: ',
          'llama-3-8b': 'Llama-3-8B: ',
          'llama-3-1b': 'Llama-3-1B: ',
          'phi-2': 'Phi-2: '
        };

        const prefix = prefixes[this.model] || 'AI: ';
        // Simulate thinking time
        await new Promise(resolve => setTimeout(resolve, 500));
        return `${prefix}Received: "${message}" - This is a local inference response.`;
      },

      cleanup: function() {
        console.log(`   Unloading AI model ${this.model}`);
        this.loaded = false;
        this.model = null;
      },

      getInfo: function() {
        return {
          model: this.model,
          type: this.type,
          size: this.size,
          hardwareScore,
          loaded: this.loaded,
          backend: 'mock',
          ollamaReachable: false
        };
      }
    };
  }

  /**
   * Create a mock AI model for demonstration/fallback.
   * Clearly labelled mock — never presented as a real model.
   */
  createMockModel(modelSpec) {
    const modelName = modelSpec.model.replace(/-\d+b/gi, '').replace(/:.*$/, '');
    // See loadGGUFModel: capture the score in a closure, not via `this`.
    const hardwareScore = this.hardware?.score || 0;
    const host = this.ollamaHost;
    const ollamaReachable = this.ollamaReachable;

    return {
      model: modelSpec.model,
      type: modelSpec.type,
      size: modelSpec.size,
      description: modelSpec.description,
      backend: 'mock',
      host,
      loaded: true,

      chat: async function(message) {
        // Simulate realistic response time based on model size
        const baseTime = Math.max(100, ((this.size || 1000) / 1000) * 100);
        await new Promise(resolve => setTimeout(resolve, baseTime + Math.random() * 500));

        return `[${modelName} — mock] I received: "${message}" - Responding locally with ${modelName} (${this.size ? Math.round(this.size / 1024) : '?'}GB model). Start Ollama for real answers.`;
      },

      cleanup: function() {
        console.log(`   Unloading mock AI model ${this.model}`);
      },

      getInfo: function() {
        return {
          model: this.model,
          type: this.type,
          size: this.size,
          hardwareScore,
          loaded: true,
          backend: 'mock',
          host,
          ollamaReachable
        };
      }
    };
  }

  /**
   * Chat with the local AI model
   */
  async chat(message) {
    if (!this.model) {
      throw new Error('No AI model loaded. Call initialize() first.');
    }
    // Ollama started after boot? Re-probe (at most every 30s) while
    // on the mock, and upgrade to the real model when it appears.
    if (this.backend === 'mock' && Date.now() - this._lastOllamaProbe > 30000) {
      this._lastOllamaProbe = Date.now();
      try { await this.loadModel(); } catch { /* stay mock */ }
    }
    try {
      return await this.model.chat(message);
    } catch (error) {
      if (this.backend !== 'ollama') throw error;
      // Ollama died mid-session: re-probe once; if it is gone,
      // degrade to the labelled mock instead of failing every chat.
      this._lastOllamaProbe = Date.now();
      try { await this.loadModel(); } catch { /* fall through */ }
      if (this.backend === 'mock') {
        console.warn(`   ⚠️  Ollama unreachable (${error.message}) — answering with the labelled mock until it returns`);
        return this.model.chat(message);
      }
      throw error;
    }
  }

  /**
   * Get model information, including which backend is actually in use.
   */
  getInfo() {
    if (!this.model) {
      return {
        model: 'none', type: 'none', size: 0,
        hardwareScore: this.hardware?.score || 0,
        backend: 'mock', host: this.ollamaHost, ollamaReachable: false
      };
    }
    const info = this.model.getInfo();
    return {
      ...info,
      backend: this.backend,
      host: this.ollamaHost,
      ollamaReachable: this.ollamaReachable
    };
  }

  /**
   * Unload the current model
   */
  async unload() {
    if (this.model && this.model.cleanup) {
      this.model.cleanup();
    }
    this.model = null;
    this.isModelLoaded = false;
    this.backend = 'mock';
    console.log('🧹 AI model unloaded');
  }
}

/**
 * Factory function to create and initialize the AI engine
 */
export async function createAIEngine(options = {}) {
  const engine = new LocalAIEngine(options);
  await engine.initialize();
  return engine;
}

// Re-export for tests / callers that only need the picker.
export { getOllamaModel } from '../hardware/detector.js';
