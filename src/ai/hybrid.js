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
 * Cloud providers: OpenAI, OpenRouter — the free way in — and Groq.
 * An OpenRouter key uses NVIDIA Nemotron 3 Ultra (550B total / 55B
 * active, 1M context) with no subscription and no card: 20
 * requests/minute, 50/day free. A 429 from the cloud is a rate
 * limit, not a failure: hybrid mode falls back to local once and
 * says so (reason 'cloud-rate-limited'), never retries in a loop.
 * The OS works fully with no cloud key at all — cloud is optional.
 *
 * Free cloud rotation: cloud attempts walk an ordered list of free
 * provider/models (CLOUD_ROTATION below) instead of a single model.
 * On a 429 or 5xx from one, the next is tried once, in order, with
 * no retry loop on any single provider; a provider that just 429'd
 * is skipped for a short cooldown (in memory only, 60s). If every
 * cloud option is exhausted, local Ollama answers and the response
 * says honestly which backend answered and why. Honest limit, stated
 * in the README too: OpenRouter's 50/day free cap is per account,
 * shared across ALL its :free models, so rotating OpenRouter models
 * routes around a saturated model but does not raise the shared daily
 * cap. Groq carries its own separate quota (1,000 requests/day,
 * 200,000 tokens/day) and is the step that adds daily capacity.
 * Local Ollama is the only truly unlimited option.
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

/**
 * Free cloud rotation, biggest/smartest first. Every entry is a free
 * model verified against its provider's own source (OpenRouter models
 * API and Groq rate-limits docs, 2026-12-05). Groq sits second because
 * it carries its own separate daily quota — OpenRouter's 50/day cap is
 * shared across all its :free models, so the OpenRouter entries after
 * it route around a saturated model but do not add daily capacity.
 * Only entries the user actually configured a key for are ever tried.
 */
export const CLOUD_ROTATION = [
  { provider: 'openrouter', model: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
  { provider: 'groq', model: 'openai/gpt-oss-120b' },
  { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' },
  { provider: 'openrouter', model: 'google/gemma-4-31b-it:free' },
  { provider: 'openrouter', model: 'recursive/flint-v1.1:free' }
];

/** How long a rate-limited rotation entry is skipped (in memory only). */
export const ROTATION_COOLDOWN_MS = 60000;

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
    // Configured rotation entries ({provider, model}), in CLOUD_ROTATION
    // order — refreshed from the KeyManager, never holds key values.
    this.rotationCandidates = [];
    // In-memory only: `${provider}:${model}` -> timestamp (ms) until
    // which a rate-limited entry is skipped. Never persisted.
    this.cooldowns = new Map();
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
    this.rotationCandidates = [];
    if (!this.keyManager?.initialized) return;
    try {
      const entries = await this.getCloudKeyEntries();
      this.rotationCandidates = this.buildRotationCandidates(entries);
      if (this.rotationCandidates.length > 0) {
        this.cloudConfigured = true;
        // First entry that is not cooling down, else the first entry.
        const first = this.rotationCandidates.find((c) => !this.isCoolingDown(c.provider, c.model))
          || this.rotationCandidates[0];
        this.cloudProvider = first.provider;
        this.cloudModel = first.model;
      }
    } catch (error) {
      console.warn(`[HybridAI] Could not read cloud keys: ${error.message}`);
    }
  }

  /** All enabled, decrypted, cloud-compatible key entries, highest priority first. */
  async getCloudKeyEntries() {
    if (!this.keyManager?.initialized) return [];
    const keys = await this.keyManager.getAllKeys();
    return keys
      .filter((k) => k.enabled && isCloudCompatibleProvider(k.provider) && typeof k.key === 'string' && k.key.length >= 10)
      .sort((a, b) => (b.priority || 0) - (a.priority || 0));
  }

  /** Fetch the best decrypted cloud key entry, or null. Key stays local to the caller. */
  async getCloudKeyEntry() {
    const entries = await this.getCloudKeyEntries();
    return entries[0] || null;
  }

  /**
   * Ordered rotation candidates from CLOUD_ROTATION that the user
   * actually configured a key for. All models on one provider share
   * that provider's key. The AI_OS_CLOUD_MODEL override, if set, only
   * replaces the model of the first candidate (the primary brain).
   * Returns [{ provider, model, keyEntry }] — key values stay in the
   * entries, never in logs or status output.
   */
  buildRotationCandidates(keyEntries) {
    const byProvider = new Map();
    for (const entry of keyEntries) {
      if (!byProvider.has(entry.provider)) byProvider.set(entry.provider, entry);
    }
    const candidates = [];
    for (const step of CLOUD_ROTATION) {
      const keyEntry = byProvider.get(step.provider);
      if (!keyEntry) continue;
      if (candidates.some((c) => c.provider === step.provider && c.model === step.model)) continue;
      candidates.push({ provider: step.provider, model: step.model, keyEntry });
    }
    // Providers with a configured key that are not part of the free
    // rotation (e.g. a paid OpenAI key) still work, appended after it,
    // using the stored model or that provider's best model.
    for (const entry of keyEntries) {
      if (CLOUD_ROTATION.some((s) => s.provider === entry.provider)) continue;
      if (candidates.some((c) => c.provider === entry.provider)) continue;
      const model = entry.model || pickCloudModel(entry.provider);
      if (!model) continue;
      candidates.push({ provider: entry.provider, model, keyEntry: entry });
    }
    if (candidates.length > 0 && this.cloudModelOverride) {
      candidates[0] = { ...candidates[0], model: this.cloudModelOverride };
    }
    return candidates;
  }

  /** True while a rate-limited rotation entry is still in its cooldown. */
  isCoolingDown(provider, model) {
    const until = this.cooldowns.get(`${provider}:${model}`);
    if (!until) return false;
    if (Date.now() >= until) {
      this.cooldowns.delete(`${provider}:${model}`);
      return false;
    }
    return true;
  }

  /** Mark a rotation entry rate-limited: skip it until the cooldown ends. */
  markRateLimited(provider, model) {
    this.cooldowns.set(`${provider}:${model}`, Date.now() + ROTATION_COOLDOWN_MS);
  }

  /** Rotation status for /api/ai/status — names + availability only, never keys. */
  getRotationStatus() {
    return this.rotationCandidates.map((c) => ({
      provider: c.provider,
      model: c.model,
      available: !this.isCoolingDown(c.provider, c.model)
    }));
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
        provider: backend === 'cloud' ? (extra.provider || this.cloudProvider) : null,
        model: backend === 'cloud' ? (extra.model || this.cloudModel) : info.model,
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
    // Refresh the live config from the keys just fetched, so a key added
    // while the kernel is running (POST /api/keys) takes effect without
    // a restart. Only names/booleans are stored — never the key itself.
    // The rotation only ever tries providers the user configured a key for.
    const keyEntries = await this.getCloudKeyEntries();
    this.rotationCandidates = this.buildRotationCandidates(keyEntries);
    const candidates = this.rotationCandidates.filter((c) => !this.isCoolingDown(c.provider, c.model));
    this.cloudConfigured = this.rotationCandidates.length > 0;
    if (this.rotationCandidates.length > 0) {
      const first = candidates[0] || this.rotationCandidates[0];
      this.cloudProvider = first.provider;
      this.cloudModel = first.model;
    } else {
      this.cloudProvider = null;
      this.cloudModel = null;
    }
    if (candidates.length === 0) {
      if (this.mode === 'cloud') {
        const err = new Error(
          this.rotationCandidates.length > 0
            ? 'Cloud mode is on but every configured cloud provider is cooling down after a rate limit — wait a minute and try again, or switch AI_OS_MODE to hybrid/local.'
            : 'Cloud mode is on but no cloud API key is configured. Add one with POST /api/keys ' +
              '(provider "openrouter" for the free Nemotron model or "groq" for the free gpt-oss-120b model — ' +
              'both need no subscription), or switch AI_OS_MODE to hybrid/local.'
        );
        err.status = 503;
        throw err;
      }
      return chatLocal(this.rotationCandidates.length > 0 ? 'cloud-cooling-down' : 'no-cloud-key');
    }

    // Walk the rotation in order: each candidate is tried ONCE, in order.
    // A 429 or 5xx marks that entry rate-limited (60s in-memory cooldown)
    // and moves on to the next — never a retry loop on one provider.
    // The key lives only in each client's closure.
    let lastError = null;
    let sawRateLimit = false;
    for (const candidate of candidates) {
      let cloud;
      try {
        cloud = createCloudModel(candidate.keyEntry, {
          model: candidate.model,
          timeoutMs: this.cloudTimeoutMs
        });
      } catch (error) {
        console.log(`[HybridAI] Cloud client for ${candidate.provider} (${candidate.model}) could not start (${error.message}) — trying next rotation entry`);
        lastError = error;
        continue;
      }
      try {
        const text = await cloud.chat(scrub.text);
        this.cloudProvider = cloud.provider;
        this.cloudModel = cloud.model;
        setResult('cloud', {
          reason: scrub.scrubbed ? 'cloud-scrubbed' : 'cloud',
          provider: cloud.provider,
          model: cloud.model
        });
        return text;
      } catch (error) {
        lastError = error;
        if (error.status === 429 || error.rateLimited || error.status === 502) {
          if (error.status === 429 || error.rateLimited) sawRateLimit = true;
          this.markRateLimited(candidate.provider, candidate.model);
          console.log(`[HybridAI] ${candidate.provider} (${candidate.model}) ${error.status === 429 || error.rateLimited ? 'rate-limited (HTTP 429)' : 'failed'} — trying next rotation entry`);
        } else {
          console.log(`[HybridAI] ${candidate.provider} (${candidate.model}) failed (${error.message}) — trying next rotation entry`);
        }
      }
    }

    // Every cloud option in the rotation was tried once and failed.
    if (this.mode === 'cloud') {
      // Cloud-only: fail clearly, never pretend a mock answer is cloud.
      const err = new Error(
        sawRateLimit
          ? `Cloud request failed: every configured cloud provider is rate-limited right now (${lastError?.message || 'HTTP 429'}) — try again later, or switch AI_OS_MODE to hybrid/local.`
          : `Cloud request failed: ${lastError?.message || 'all cloud providers failed'}`
      );
      err.status = sawRateLimit ? 429 : lastError?.status || 502;
      err.rateLimited = sawRateLimit;
      throw err;
    }
    if (sawRateLimit) {
      console.log('[HybridAI] Every cloud provider rate-limited — falling back to local Ollama, try again later');
      return chatLocal('cloud-rate-limited');
    }
    console.log(`[HybridAI] Every cloud provider failed (${lastError?.message || 'unknown error'}) — falling back to local Ollama`);
    return chatLocal('cloud-failed');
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
      cloudProviders: this.getRotationStatus(),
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
