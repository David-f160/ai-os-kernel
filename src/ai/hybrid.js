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
    const rawCloudTimeout = options.cloudTimeoutMs || Number(process.env.AI_OS_CLOUD_TIMEOUT_MS) || 60000;
    this.cloudTimeoutMs = Math.max(1000, Math.min(300000, rawCloudTimeout));
    // Overall deadline for walking the whole rotation, so five
    // hanging providers cannot stall one chat for ~5 minutes.
    const rawDeadline = options.chatDeadlineMs || Number(process.env.AI_OS_CHAT_DEADLINE_MS) || 120000;
    this.chatDeadlineMs = Math.max(5000, Math.min(600000, rawDeadline));
    this.cloudModelOverride = options.cloudModel || process.env.AI_OS_CLOUD_MODEL || null;
    this.backend = 'mock';
    this.cloudConfigured = false;
    this.cloudProvider = null;
    this.cloudModel = null;
    // Configured rotation entries ({provider, model, keyIds}), in
    // CLOUD_ROTATION order — refreshed from key METADATA only. Key
    // values are decrypted one at a time at attempt time and never
    // retained on the engine.
    this.rotationCandidates = [];
    // In-memory only cooldowns, never persisted:
    //  - keyCooldowns: keyId -> until-ms. A 429 is per account/key
    //    (OpenRouter's cap is shared across its models), so cooling
    //    the KEY skips every model on that key at once, while a
    //    second key for the same provider stays usable.
    //  - modelCooldowns: `${provider}:${model}` -> until-ms, for
    //    provider-down (5xx) failures of one model.
    this.keyCooldowns = new Map();
    this.modelCooldowns = new Map();
    // Back-compat alias (older code/tests referenced .cooldowns).
    this.cooldowns = this.modelCooldowns;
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
        const first = this.rotationCandidates.find((c) => this.candidateAvailable(c))
          || this.rotationCandidates[0];
        this.cloudProvider = first.provider;
        this.cloudModel = first.model;
      }
    } catch (error) {
      console.warn(`[HybridAI] Could not read cloud keys: ${error.message}`);
    }
  }

  /**
   * Enabled, cloud-compatible key METADATA, highest priority first.
   * No decryption here — key values are fetched one at a time, by id,
   * only when that key is actually attempted.
   */
  async getCloudKeyEntries() {
    if (!this.keyManager?.initialized) return [];
    const keys = typeof this.keyManager.listKeyMetadata === 'function'
      ? this.keyManager.listKeyMetadata()
      : await this.keyManager.getAllKeys();
    return keys
      .filter((k) => k.enabled && isCloudCompatibleProvider(k.provider))
      .map((k, i) => ({ ...k, id: k.id || `${k.provider}-${i}` }))
      .sort((a, b) => (b.priority || 0) - (a.priority || 0));
  }

  /**
   * Ordered rotation candidates from CLOUD_ROTATION that the user
   * actually configured a key for. Each candidate carries the ids of
   * every key for that provider (priority order), so a dead or
   * rate-limited key fails over to the next key for the same model.
   * The AI_OS_CLOUD_MODEL override, if set, only replaces the model
   * of the first candidate (the primary brain).
   * Returns [{ provider, model, keyIds }] — no key values, ever.
   */
  buildRotationCandidates(keyEntries) {
    const idsByProvider = new Map();
    for (const entry of keyEntries) {
      if (!idsByProvider.has(entry.provider)) idsByProvider.set(entry.provider, []);
      idsByProvider.get(entry.provider).push(entry.id);
    }
    const candidates = [];
    const pushCandidate = (provider, model, keyIds) => {
      if (!model || !keyIds?.length) return;
      if (candidates.some((c) => c.provider === provider && c.model === model)) return;
      candidates.push({ provider, model, keyIds: [...keyIds] });
    };
    // A model the user explicitly stored on a key is honored first
    // for that provider, ahead of the free-rotation models.
    for (const entry of keyEntries) {
      if (!entry.model) continue;
      if (CLOUD_ROTATION.some((step) => step.provider === entry.provider && step.model === entry.model)) continue;
      pushCandidate(entry.provider, entry.model, [entry.id]);
    }
    for (const step of CLOUD_ROTATION) {
      pushCandidate(step.provider, step.model, idsByProvider.get(step.provider));
    }
    // Providers with a configured key that are not part of the free
    // rotation (e.g. a paid OpenAI key, or custom endpoints) still
    // work, appended after it. Custom entries each get their own
    // candidate (different endpoint/model per key); other providers
    // share one candidate with failover across their keys.
    for (const entry of keyEntries) {
      if (CLOUD_ROTATION.some((step) => step.provider === entry.provider)) continue;
      if (entry.provider === 'custom') {
        // pushCandidate dedupes provider+model, so a custom key with
        // a stored model (already added above) is listed only once.
        // Two custom keys for the same model merge their keyIds.
        const existing = candidates.find((c) => c.provider === 'custom' && c.model === entry.model);
        if (existing) {
          if (!existing.keyIds.includes(entry.id)) existing.keyIds.push(entry.id);
        } else if (entry.model) {
          candidates.push({ provider: 'custom', model: entry.model, keyIds: [entry.id] });
        }
        continue;
      }
      pushCandidate(entry.provider, entry.model || pickCloudModel(entry.provider), idsByProvider.get(entry.provider));
    }
    if (candidates.length > 0 && this.cloudModelOverride) {
      candidates[0] = { ...candidates[0], model: this.cloudModelOverride };
    }
    return candidates;
  }

  _cooling(map, key) {
    const until = map.get(key);
    if (!until) return false;
    if (Date.now() >= until) { map.delete(key); return false; }
    return true;
  }

  /** True while this model is cooling down after a provider failure. */
  isCoolingDown(provider, model) {
    return this._cooling(this.modelCooldowns, `${provider}:${model}`);
  }

  /** True while this specific key is cooling down (429 / bad key). */
  isKeyCoolingDown(keyId) {
    return this._cooling(this.keyCooldowns, keyId);
  }

  /** A candidate is usable if its model is up and at least one key is. */
  candidateAvailable(candidate) {
    if (this.isCoolingDown(candidate.provider, candidate.model)) return false;
    return (candidate.keyIds || []).some((id) => !this.isKeyCoolingDown(id));
  }

  /** Mark a model cooling down (provider-down failures). */
  markRateLimited(provider, model, retryAfterMs) {
    const wait = Math.max(1000, Math.min(3600000, retryAfterMs || ROTATION_COOLDOWN_MS));
    this.modelCooldowns.set(`${provider}:${model}`, Date.now() + wait);
  }

  /** Mark one key cooling down — skips every model on that key. */
  markKeyCoolingDown(keyId, retryAfterMs) {
    const wait = Math.max(1000, Math.min(3600000, retryAfterMs || ROTATION_COOLDOWN_MS));
    this.keyCooldowns.set(keyId, Date.now() + wait);
  }

  /** Rotation status for /api/ai/status — names + availability only, never keys. */
  getRotationStatus() {
    return this.rotationCandidates.map((c) => ({
      provider: c.provider,
      model: c.model,
      available: this.candidateAvailable(c)
    }));
  }

  /**
   * Chat — returns a string, exactly like LocalAIEngine.chat().
   * Routing metadata for this call is on `this.lastResult` (kept for
   * compatibility); concurrent callers should use chatWithMeta(),
   * whose metadata cannot be overwritten by another in-flight chat.
   */
  async chat(message) {
    const { text } = await this.chatWithMeta(message);
    return text;
  }

  /** Chat returning { text, meta } — meta is per-call, race-free. */
  async chatWithMeta(message) {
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

    const chatLocal = async (reason, extra = {}) => {
      const text = await this.local.chat(message);
      const info = this.local.getInfo();
      const meta = setResult(info.backend, { reason, ...extra });
      return { text, meta };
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
    let keyEntries;
    try {
      keyEntries = await this.getCloudKeyEntries();
    } catch (error) {
      // A vault read failure must not kill chat entirely: hybrid
      // mode answers locally and says why.
      if (this.mode === 'cloud') throw error;
      console.warn(`[HybridAI] Could not read cloud keys (${error.message}) — answering locally`);
      return chatLocal('cloud-failed');
    }
    this.rotationCandidates = this.buildRotationCandidates(keyEntries);
    const entryById = new Map(keyEntries.map((e) => [e.id, e]));
    const candidates = this.rotationCandidates.filter((c) => this.candidateAvailable(c));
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

    // Walk the rotation in order. Each candidate tries its keys in
    // priority order: a rate-limited (429) or rejected (401/403) key
    // cools down and the NEXT KEY for the same provider/model is
    // tried — a second account has its own free cap. A provider-down
    // (5xx/timeout) failure cools the model and moves on. Nothing is
    // retried in a loop, and an overall deadline bounds the walk.
    // Key values are decrypted one at a time, only when attempted.
    let lastError = null;
    let sawRateLimit = false;
    let sawAuthFailure = false;
    let lastAuthCandidate = null;
    const deadline = Date.now() + this.chatDeadlineMs;
    outer:
    for (const candidate of candidates) {
      for (const keyId of candidate.keyIds) {
        if (this.isKeyCoolingDown(keyId)) continue;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          console.log('[HybridAI] Cloud rotation deadline reached — stopping the walk');
          break outer;
        }
        let keyEntry;
        try {
          keyEntry = typeof this.keyManager.getKey === 'function'
            ? await this.keyManager.getKey(keyId)
            : entryById.get(keyId);
          // Metadata entries carry no key value; if getKey returned
          // nothing but the entry itself has one (test doubles), use it.
          if (!keyEntry?.key && entryById.get(keyId)?.key) keyEntry = entryById.get(keyId);
        } catch {
          console.warn(`[HybridAI] A ${candidate.provider} key entry would not decrypt — skipping it`);
          continue;
        }
        if (!keyEntry || typeof keyEntry.key !== 'string' || keyEntry.key.length < 10) continue;
        let cloud;
        try {
          cloud = createCloudModel(keyEntry, {
            model: candidate.model,
            timeoutMs: Math.min(this.cloudTimeoutMs, remaining)
          });
        } catch (error) {
          console.log(`[HybridAI] Cloud client for ${candidate.provider} (${candidate.model}) could not start (${error.message}) — trying next key/entry`);
          lastError = error;
          continue;
        }
        try {
          const text = await cloud.chat(scrub.text);
          this.cloudProvider = cloud.provider;
          this.cloudModel = cloud.model;
          const meta = setResult('cloud', {
            reason: scrub.scrubbed ? 'cloud-scrubbed' : 'cloud',
            provider: cloud.provider,
            model: cloud.model
          });
          return { text, meta };
        } catch (error) {
          lastError = error;
          if (error.status === 429 || error.rateLimited) {
            sawRateLimit = true;
            // Per-key cooldown (honoring Retry-After): every model on
            // this key is skipped, other keys stay usable.
            this.markKeyCoolingDown(keyId, error.retryAfterMs);
            console.log(`[HybridAI] ${candidate.provider} (${candidate.model}) rate-limited (HTTP 429) — trying next key/entry`);
          } else if (error.kind === 'auth' || error.status === 401 || error.status === 403) {
            sawAuthFailure = true;
            lastAuthCandidate = candidate;
            // Dead/rejected key: long cooldown so it is not retried
            // first on every message, then fail over to the next key.
            this.markKeyCoolingDown(keyId, 10 * 60 * 1000);
            console.log(`[HybridAI] ${candidate.provider} (${candidate.model}) rejected the API key (HTTP ${error.status}) — trying next key/entry`);
          } else if (error.kind === 'provider-down' ||
              ((error.status === 502 || error.status === 503) && error.kind !== 'response-too-large')) {
            // An oversized response (kind 'response-too-large', also
            // status 502) is NOT provider-down: another provider in
            // the rotation may answer normally, so it falls through
            // to the generic fail-over below instead of breaking.
            this.markRateLimited(candidate.provider, candidate.model, error.retryAfterMs);
            console.log(`[HybridAI] ${candidate.provider} (${candidate.model}) unavailable (${error.message}) — trying next rotation entry`);
            break; // other keys will hit the same down provider/model
          } else {
            console.log(`[HybridAI] ${candidate.provider} (${candidate.model}) failed (${error.message}) — trying next key/entry`);
          }
        }
      }
    }

    // Every cloud option in the rotation was tried and failed.
    if (this.mode === 'cloud') {
      // Cloud-only: fail clearly, never pretend a mock answer is cloud.
      const err = new Error(
        sawRateLimit
          ? `Cloud request failed: every configured cloud provider is rate-limited right now (${lastError?.message || 'HTTP 429'}) — try again later, or switch AI_OS_MODE to hybrid/local.`
          : sawAuthFailure
            ? `Cloud request failed: the provider rejected the API key (${lastError?.message || 'HTTP 401/403'}) — check or replace the key in the API Keys widget, or switch AI_OS_MODE to hybrid/local.`
            : `Cloud request failed: ${lastError?.message || 'all cloud providers failed'}`
      );
      err.status = sawRateLimit ? 429 : lastError?.status || 502;
      err.rateLimited = sawRateLimit;
      err.kind = sawAuthFailure ? 'auth' : lastError?.kind;
      throw err;
    }
    if (sawRateLimit) {
      console.log('[HybridAI] Every cloud provider rate-limited — falling back to local Ollama, try again later');
      return chatLocal('cloud-rate-limited');
    }
    if (sawAuthFailure) {
      // Surface auth failures honestly in the response metadata
      // (reason + provider/model + status) so the dashboard/user can
      // tell "key rejected" apart from a generic cloud failure —
      // without any upstream body or key material.
      console.log('[HybridAI] Cloud provider rejected the API key — falling back to local Ollama; check the key in the API Keys widget');
      return chatLocal('cloud-auth-failed', {
        cloudError: {
          kind: 'auth',
          status: lastError?.status || null,
          provider: lastAuthCandidate?.provider || this.cloudProvider,
          model: lastAuthCandidate?.model || this.cloudModel
        }
      });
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
    this.rotationCandidates = [];
    this.keyCooldowns.clear();
    this.modelCooldowns.clear();
    this.cloudConfigured = false;
    this.cloudProvider = null;
    this.cloudModel = null;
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
