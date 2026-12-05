/**
 * Hybrid AI Engine — cloud first when it is safe, local otherwise.
 *
 * Modes (env AI_OS_MODE, default 'hybrid'):
 *   'hybrid' — cloud first when a usable key is configured AND the
 *              prompt is not sensitive; otherwise local Ollama. A cloud
 *              failure falls back to local and is logged — never an
 *              empty response, never a silent mock presented as cloud.
 *   'local'  — Ollama only, the cloud is never called.
 *   'cloud'  — cloud only. Fails clearly (throws) when no key is
 *              configured, when the prompt is sensitive, or when the
 *              cloud is down. Never silently falls back to mock.
 *
 * Privacy rule (the whole point of this engine): before ANY prompt goes
 * to the cloud it passes through PrivacyAI.scrubPrompt(). Secrets
 * (API keys, passwords, private keys, card/SSN numbers) make a prompt
 * sensitive — it stays on the local model, full stop. Everyday PII
 * (emails, phone numbers) is redacted and only the scrubbed text goes
 * to the cloud. If no PrivacyAI layer is available, the cloud is never
 * used — local only — because there is nothing to scrub with.
 *
 * Keys: the cloud key is fetched fresh from the KeyManager (decrypted)
 * for each cloud attempt and lives only in the cloud client's closure.
 * It is never logged, never put in a URL, and never appears in
 * getInfo() or /api/ai/status — those only report whether a key is
 * configured (boolean) and the provider/model names.
 *
 * Cloud providers: OpenAI, and OpenRouter — the free way in. An
 * OpenRouter key uses NVIDIA Nemotron 3 Ultra (550B total / 55B
 * active, 1M context) with no subscription and no card: 20
 * requests/minute, 50/day free. A 429 from the cloud is a rate
 * limit, not a failure: hybrid mode falls back to local once and
 * says so (reason 'cloud-rate-limited'), never retries in a loop.
 * The OS works fully with no cloud key at all — cloud is optional.
 *
 * chat() keeps the LocalAIEngine contract: it returns a string. Routing
 * metadata for the last chat is on `this.lastResult`
 * ({ backend, mode, provider, model, scrubbed, sensitive, reason }).
 */

import { LocalAIEngine } from './inference.js';
import { createCloudModel, isCloudCompatibleProvider, pickCloudModel } from './cloud.js';

const MODES = ['local', 'hybrid', 'cloud'];

function normalizeMode(raw) {
  const mode = String(raw || 'hybrid').toLowerCase().trim();
  if (!MODES.includes(mode)) {
    console.warn(`[HybridAI] Unknown AI_OS_MODE '${raw}' — falling back to 'hybrid'`);
    return 'hybrid';
  }
  return mode;
}

export class HybridAIEngine {
  constructor(options = {}) {
    this.mode = normalizeMode(options.mode || process.env.AI_OS_MODE);
    this.local = new LocalAIEngine(options);
    this.keyManager = options.keyManager || null;
    this.privacyAI = options.privacyAI || null;
    this.cloudTimeoutMs = options.cloudTimeoutMs || Number(process.env.AI_OS_CLOUD_TIMEOUT_MS) || 60000;
    this.cloudModelOverride = options.cloudModel || process.env.AI_OS_CLOUD_MODEL || null;
    this.backend = 'mock';
    this.cloudConfigured = false;
    this.cloudProvider = null;
    this.cloudModel = null;
    this.lastResult = null;
    this.model = null;
    this.hardware = null;
    this.isModelLoaded = false;
  }

  async initialize() {
    await this.local.initialize();
    this.model = this.local.model;
    this.hardware = this.local.hardware;
    this.isModelLoaded = this.local.isModelLoaded;
    this.backend = this.local.backend;
    await this.refreshCloudConfig();
    console.log(
      `   Hybrid AI mode: ${this.mode}` +
      (this.cloudConfigured
        ? ` — cloud ready via ${this.cloudProvider} (${this.cloudModel})`
        : ' — no cloud key configured, local only until one is added')
    );
    return this.model;
  }

  /** Switch the AI mode at runtime (local / hybrid / cloud). */
  setMode(mode) {
    if (!MODES.includes(String(mode || '').toLowerCase().trim())) {
      throw new Error(`Unknown AI mode: ${mode} (use local, hybrid, or cloud)`);
    }
    this.mode = normalizeMode(mode);
    return this.mode;
  }

  /** Re-read cloud availability from the KeyManager (names/boolean only). */
  async refreshCloudConfig() {
    this.cloudConfigured = false;
    this.cloudProvider = null;
    this.cloudModel = null;
    if (!this.keyManager?.initialized) return;
    try {
      const keys = await this.keyManager.getAllKeys();
      const eligible = keys
        .filter((k) => k.enabled && isCloudCompatibleProvider(k.provider))
        .sort((a, b) => (b.priority || 0) - (a.priority || 0));
      if (eligible.length > 0) {
        this.cloudConfigured = true;
        this.cloudProvider = eligible[0].provider;
        // Model name only — resolved again at chat time from the live key.
        this.cloudModel = this.cloudModelOverride || eligible[0].model || pickCloudModel(eligible[0].provider);
      }
    } catch (error) {
      console.warn(`[HybridAI] Could not read cloud keys: ${error.message}`);
    }
  }

  /** Fetch the best decrypted cloud key entry, or null. Key stays local to the caller. */
  async getCloudKeyEntry() {
    if (!this.keyManager?.initialized) return null;
    const keys = await this.keyManager.getAllKeys();
    const eligible = keys
      .filter((k) => k.enabled && isCloudCompatibleProvider(k.provider) && typeof k.key === 'string' && k.key.length >= 10)
      .sort((a, b) => (b.priority || 0) - (a.priority || 0));
    return eligible[0] || null;
  }

  /**
   * Chat — returns a string, exactly like LocalAIEngine.chat().
   * Routing metadata for this call is on `this.lastResult`.
   */
  async chat(message) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new Error('message is required');
    }

    // Privacy gate first: scrub, and decide whether the cloud may see it.
    const scrub = this.privacyAI
      ? this.privacyAI.scrubPrompt(message)
      : { text: message, scrubbed: false, sensitive: true, findings: ['no-privacy-layer'] };

    const setResult = (backend, extra = {}) => {
      const info = this.local.getInfo();
      this.lastResult = {
        backend,
        mode: this.mode,
        provider: backend === 'cloud' ? this.cloudProvider : null,
        model: backend === 'cloud' ? this.cloudModel : info.model,
        scrubbed: scrub.scrubbed,
        sensitive: scrub.sensitive,
        ...extra
      };
      this.backend = backend;
      return this.lastResult;
    };

    const chatLocal = async (reason) => {
      const text = await this.local.chat(message);
      const info = this.local.getInfo();
      setResult(info.backend, { reason });
      return text;
    };

    // Local-only mode: the cloud is never called.
    if (this.mode === 'local') {
      return chatLocal('mode=local');
    }

    // No privacy layer means no scrubbing means no cloud, in any mode.
    if (!this.privacyAI) {
      if (this.mode === 'cloud') {
        const err = new Error(
          'Cloud mode requires the PrivacyAI layer to scrub prompts, and it is unavailable — refusing to send an unscrubbed prompt to the cloud'
        );
        err.status = 503;
        throw err;
      }
      console.log('[HybridAI] No PrivacyAI layer — staying local (cloud needs a scrubber)');
      return chatLocal('no-privacy-layer');
    }

    // Sensitive content never leaves this machine.
    if (scrub.sensitive) {
      if (this.mode === 'cloud') {
        const err = new Error(
          `Refusing to send this prompt to the cloud: it looks sensitive (${scrub.findings.join(', ')}). ` +
          'Use hybrid or local mode, or remove the sensitive content.'
        );
        err.status = 403;
        throw err;
      }
      console.log(`[HybridAI] Sensitive prompt (${scrub.findings.join(', ')}) — answering locally, cloud not used`);
      return chatLocal('sensitive');
    }

    // Cloud is allowed from here on (hybrid or cloud mode, scrubbed text).
    // Refresh the live config from the key just fetched, so a key added
    // while the kernel is running (POST /api/keys) takes effect without
    // a restart. Only names/booleans are stored — never the key itself.
    const keyEntry = await this.getCloudKeyEntry();
    this.cloudConfigured = !!keyEntry;
    if (keyEntry) {
      this.cloudProvider = keyEntry.provider;
      this.cloudModel = this.cloudModelOverride || keyEntry.model || pickCloudModel(keyEntry.provider);
    } else {
      this.cloudProvider = null;
      this.cloudModel = null;
    }
    if (!keyEntry) {
      if (this.mode === 'cloud') {
        const err = new Error(
          'Cloud mode is on but no cloud API key is configured. Add one with POST /api/keys ' +
          '(provider "openai" or "openrouter" — OpenRouter with the free Nemotron model needs no subscription), ' +
          'or switch AI_OS_MODE to hybrid/local.'
        );
        err.status = 503;
        throw err;
      }
      return chatLocal('no-cloud-key');
    }

    // Build the cloud client fresh per attempt so a rotated/removed key
    // is picked up immediately; the key lives only in its closure.
    let cloud;
    try {
      cloud = createCloudModel(keyEntry, {
        model: this.cloudModelOverride || keyEntry.model || undefined,
        timeoutMs: this.cloudTimeoutMs
      });
    } catch (error) {
      if (this.mode === 'cloud') throw error;
      console.log(`[HybridAI] Cloud client could not start (${error.message}) — answering locally`);
      return chatLocal('cloud-unavailable');
    }
    this.cloudProvider = cloud.provider;
    this.cloudModel = cloud.model;

    try {
      const text = await cloud.chat(scrub.text);
      setResult('cloud', { reason: scrub.scrubbed ? 'cloud-scrubbed' : 'cloud' });
      return text;
    } catch (error) {
      if (this.mode === 'cloud') {
        // Cloud-only: fail clearly, never pretend a mock answer is cloud.
        const err = new Error(`Cloud request failed: ${error.message}`);
        err.status = error.status || 502;
        err.rateLimited = !!error.rateLimited;
        throw err;
      }
      // A 429 is a rate limit, not a broken provider: fall back to
      // local once and say so — never retry the cloud in a loop.
      if (error.status === 429 || error.rateLimited) {
        console.log('[HybridAI] Cloud rate-limited (HTTP 429, free-tier limit) — falling back to local Ollama, try again later');
        return chatLocal('cloud-rate-limited');
      }
      console.log(`[HybridAI] Cloud failed (${error.message}) — falling back to local Ollama`);
      return chatLocal('cloud-failed');
    }
  }

  getInfo() {
    const info = this.local.getInfo();
    return {
      ...info,
      mode: this.mode,
      backend: this.backend,
      // Boolean + names only — never a key, never a key prefix.
      cloudConfigured: this.cloudConfigured,
      cloudProvider: this.cloudConfigured ? this.cloudProvider : null,
      cloudModel: this.cloudConfigured ? this.cloudModel : null,
      lastBackend: this.lastResult?.backend || null,
      lastScrubbed: this.lastResult?.scrubbed ?? false
    };
  }

  async unload() {
    await this.local.unload();
    this.model = null;
    this.isModelLoaded = false;
    this.backend = 'mock';
    console.log('🧹 Hybrid AI engine unloaded');
  }

  cleanup() {
    if (this.local && this.local.cleanup) this.local.cleanup();
  }
}

/** Factory — mirrors createAIEngine in inference.js. */
export async function createHybridEngine(options = {}) {
  const engine = new HybridAIEngine(options);
  await engine.initialize();
  return engine;
}

export default HybridAIEngine;
