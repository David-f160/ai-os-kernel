/**
 * API Key Manager - Multi-Key Encryption and Failover
 *
 * Provides secure storage, encryption, and automatic failover for
 * multiple API keys from different providers (OpenAI, Anthropic, etc.)
 */

import crypto from 'crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, chmodSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Encryption algorithm: AES-256-GCM with PBKDF2 key derivation
const ALGORITHM = 'aes-256-gcm';
const KEY_DERIVATION_ITERATIONS = 100000;
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

// Resource cap: a personal vault never needs more keys than this, and
// an unbounded vault makes every auth check decrypt more entries.
export const MAX_VAULT_KEYS = 50;

// API Key providers with their endpoints and model mappings
export const PROVIDERS = {
  openai: {
    name: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    models: {
      'gpt-4.1': { maxTokens: 16000, score: 150 },
      'gpt-4': { maxTokens: 8000, score: 140 },
      'gpt-3.5-turbo': { maxTokens: 4000, score: 100 }
    }
  },
  openrouter: {
    name: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    models: {
      // NVIDIA Nemotron 3 Ultra — 550B total / 55B active, 1M-token
      // context. Free on OpenRouter (:free) with no subscription and
      // no card: 20 requests/minute, 50/day (1,000/day once the
      // account has bought $10 of lifetime credits, which is optional
      // and never required to use the OS). This is the default cloud
      // brain for the AI OS when an OpenRouter key is configured.
      'nvidia/nemotron-3-ultra-550b-a55b:free': { maxTokens: 1000000, score: 150 },
      // Free fallback models in the cloud rotation, all verified
      // against OpenRouter's own models API on 2026-12-05 ($0
      // pricing, /chat/completions endpoint). Honest limit: OpenRouter's
      // 50/day free cap is per account, shared across ALL :free models,
      // so these route around a saturated model but do not raise the
      // shared daily cap — that is what Groq (a separate provider) is for.
      'nvidia/nemotron-3.5-super-vl:free': { maxTokens: 1000000, score: 140 },
      'google/gemma-4-31b-it:free': { maxTokens: 262144, score: 130 },
      'recursive/flint-v1.1:free': { maxTokens: 262144, score: 120 }
    }
  },
  groq: {
    name: 'Groq',
    baseURL: 'https://api.groq.com/openai/v1',
    models: {
      // OpenAI gpt-oss-120b on Groq — free with no card, OpenAI-compatible.
      // Groq's own rate-limits docs (checked 2026-12-05): 30 requests/min,
      // 1,000 requests/day, 8,000 tokens/min, 200,000 tokens/day (the token
      // cap is the binding one in practice). Groq's quota is per Groq
      // organization, entirely separate from OpenRouter's 50/day, so it is
      // the rotation step that actually adds daily capacity.
      'openai/gpt-oss-120b': { maxTokens: 131072, score: 145 }
    }
  },
  anthropic: {
    name: 'Anthropic',
    baseURL: 'https://api.anthropic.com/v1',
    models: {
      'claude-3-opus-20240229': { maxTokens: 200000, score: 150 },
      'claude-3-sonnet-20240229': { maxTokens: 40000, score: 120 },
      'claude-3-haiku-20240307': { maxTokens: 100000, score: 80 }
    }
  },
  google: {
    name: 'Google',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    models: {
      'gemini-1.5-pro': { maxTokens: 1000000, score: 150 },
      'gemini-1.5-flash': { maxTokens: 1000000, score: 140 },
      'gemini-pro': { maxTokens: 32000, score: 130 }
    }
  },
  custom: {
    // Any other OpenAI-compatible endpoint. No fixed baseURL or model
    // list — the user supplies both when adding the key, and the
    // stored model is what cloud chat uses.
    name: 'Custom (OpenAI-compatible)',
    baseURL: '',
    models: {}
  },
  bedrock: {
    name: 'AWS Bedrock',
    baseURL: 'https://bedrock.amazonaws.com',
    models: {
      'us.anthropic.claude-3-opus-4-20250414': { maxTokens: 200000, score: 150 },
      'us.anthropic.claude-3-5-sonnet-20241022': { maxTokens: 200000, score: 145 },
      'us.meta.llama3-1-70b-instruct-v1:0': { maxTokens: 64000, score: 140 }
    }
  }
};

/**
 * Write a file atomically with owner-only permissions: write a temp
 * file in the same directory, then rename over the target. A crash or
 * power loss mid-write can never leave a half-written vault behind,
 * and permissions are enforced even if the target already existed
 * with looser ones (writeFileSync mode only applies at creation).
 */
export function writeFileAtomic600(path, contents) {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, contents, { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows ACLs: best effort */ }
  renameSync(tmp, path);
  try { chmodSync(path, 0o600); } catch { /* Windows ACLs: best effort */ }
}

export class KeyManager {
  constructor(options = {}) {
    this.keysPath = options.keysPath || join(__dirname, '../..', 'configs', 'keys.enc');
    this.masterKeyPath = options.masterKeyPath || join(__dirname, '../..', 'configs', '.master.key');
    this.keys = [];
    this.masterKey = null;
    this.initialized = false;
    // Decrypted-entry cache, invalidated on every vault mutation.
    // Decrypting is PBKDF2-100k per entry (~30ms of blocked event
    // loop each); auth + chat would otherwise re-decrypt every key
    // on every request, which is exactly the lag this OS must not
    // add. The master key is already in memory, so cached plaintext
    // does not widen the exposure beyond process memory itself.
    this._decryptedCache = null;
  }

  /**
   * Initialize the key manager
   * Creates master key if it doesn't exist
   */
  async initialize() {
    // Idempotent: the kernel initializes the KeyManager once, and
    // PrivacyAI used to re-initialize the same instance, which logged
    // "[KeyManager] Initialized with N API keys" twice at boot.
    if (this.initialized) {
      return;
    }

    // A master passphrase is required — never fall back to a known default.
    // Set AI_OS_MASTER_KEY to a long random secret before starting, e.g.:
    //   export AI_OS_MASTER_KEY=$(openssl rand -hex 32)
    if (!process.env.AI_OS_MASTER_KEY) {
      throw new Error(
        '[KeyManager] AI_OS_MASTER_KEY is required. Set it to a long random secret ' +
        '(e.g. export AI_OS_MASTER_KEY=$(openssl rand -hex 32)) and restart. ' +
        'Refusing to use a built-in default key.'
      );
    }

    // Create config directory if needed
    const configDir = dirname(this.keysPath);
    if (!existsSync(configDir)) {
      mkdirSync(configDir, { recursive: true, mode: 0o700 });
    }

    // Load or generate master key
    this.masterKey = await this._loadOrGenerateMasterKey();

    // Load encrypted keys
    await this._loadKeys();

    this.initialized = true;
    console.log('[KeyManager] Initialized with', this.keys.length, 'API keys');
  }

  /**
   * Load or generate master encryption key
   */
  async _loadOrGenerateMasterKey() {
    const passphrase = process.env.AI_OS_MASTER_KEY;
    if (existsSync(this.masterKeyPath)) {
      // An existing master key file that will not decrypt almost
      // always means AI_OS_MASTER_KEY is wrong (or the file is from
      // an old format). NEVER generate a replacement over it: that
      // would orphan every key in keys.enc, and the next save would
      // destroy the vault permanently. Refuse to boot instead, so
      // the user can fix the passphrase and recover everything.
      try {
        const encrypted = readFileSync(this.masterKeyPath, 'utf8');
        return this._decrypt(encrypted.trim(), passphrase);
      } catch (e) {
        throw new Error(
          '[KeyManager] Could not decrypt configs/.master.key — AI_OS_MASTER_KEY is ' +
          'probably wrong, or the file is corrupt/from an old format. Refusing to ' +
          'overwrite it (that would permanently destroy your saved API keys). ' +
          'Fix AI_OS_MASTER_KEY and restart; if you truly want to start over, ' +
          'back up and delete configs/.master.key and configs/keys.enc yourself.'
        );
      }
    }

    // Generate new master key (first run only — no file existed)
    const newKey = crypto.randomBytes(32).toString('hex');
    const encrypted = this._encrypt(newKey, passphrase);
    writeFileAtomic600(this.masterKeyPath, encrypted);

    console.log('[KeyManager] Generated new master key (stored encrypted)');
    return newKey;
  }

  /**
   * Load encrypted keys from disk
   */
  async _loadKeys() {
    if (!existsSync(this.keysPath)) {
      this.keys = [];
      return;
    }

    let parsed;
    try {
      const encrypted = readFileSync(this.keysPath, 'utf8');
      const decrypted = this._decrypt(encrypted.trim(), this.masterKey);
      parsed = JSON.parse(decrypted);
    } catch (e) {
      // Same rule as the master key: a vault that will not decrypt
      // must never be silently treated as empty, because the next
      // save would overwrite the recoverable original.
      throw new Error(
        '[KeyManager] Could not decrypt configs/keys.enc — wrong AI_OS_MASTER_KEY, ' +
        'or the file is corrupt/from an old format. Refusing to start with an ' +
        'empty vault and overwrite it. Fix AI_OS_MASTER_KEY and restart; if you ' +
        'truly want to start over, back up and delete configs/keys.enc yourself.'
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error('[KeyManager] configs/keys.enc did not contain a key list — refusing to overwrite it.');
    }
    this.keys = parsed;
  }

  /**
   * Save keys to disk (encrypted)
   */
  async _saveKeys() {
    this._decryptedCache = null;
    const encrypted = this._encrypt(JSON.stringify(this.keys), this.masterKey);
    writeFileAtomic600(this.keysPath, encrypted);
  }

  /** Number of stored keys, without decrypting any of them. */
  hasKeys() {
    return this.keys.length > 0;
  }

  /** Key metadata only (id/provider/priority/model) — no decryption. */
  listKeyMetadata() {
    return this.keys.map((k) => ({
      id: k.id,
      provider: k.provider,
      apiUrl: k.apiUrl,
      createdAt: k.createdAt,
      lastUsed: k.lastUsed,
      enabled: k.enabled,
      priority: k.priority,
      model: k.model || null
    }));
  }

  /**
   * Add a new API key
   */
  async addKey(keyData) {
    if (!keyData || typeof keyData.provider !== 'string' || !Object.hasOwn(PROVIDERS, keyData.provider)) {
      throw new Error(`Unknown provider: ${keyData?.provider}`);
    }
    if (typeof keyData.key !== 'string' || keyData.key.length < 10) {
      throw new Error('Key data must include a key string of at least 10 characters');
    }
    if (typeof keyData.apiUrl !== 'string' || !keyData.apiUrl.trim()) {
      throw new Error('Key data must include apiUrl');
    }
    let parsedUrl;
    try { parsedUrl = new URL(keyData.apiUrl); } catch { throw new Error('apiUrl must be a valid URL'); }
    const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(parsedUrl.hostname);
    if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLoopback)) {
      // A provider key must never travel over plaintext HTTP to a
      // remote host, and non-HTTP schemes (file:, etc.) are nonsense
      // for a chat endpoint. Local endpoints (Ollama-style custom
      // servers on this PC) may use http on loopback.
      throw new Error('apiUrl must use https (http is only allowed for localhost endpoints)');
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new Error('apiUrl must not contain embedded credentials');
    }
    // Known providers are pinned to their official endpoint (a
    // loopback URL is allowed for a local proxy/test server). A
    // remote third-party URL for e.g. an OpenRouter key would send
    // that key + prompts to whoever runs that host — use 'custom'
    // for genuinely different endpoints.
    const effectiveApiUrl = keyData.provider !== 'custom' && !isLoopback
      ? PROVIDERS[keyData.provider].baseURL
      : keyData.apiUrl;
    const priority = keyData.priority === undefined || keyData.priority === null
      ? 5
      : Number(keyData.priority);
    if (!Number.isFinite(priority)) {
      throw new Error('priority must be a number');
    }
    if (this.keys.length >= MAX_VAULT_KEYS) {
      throw new Error(`Key vault is full (${MAX_VAULT_KEYS} keys max) — remove a key before adding another`);
    }

    const keyEntry = {
      id: crypto.randomUUID(),
      provider: keyData.provider,
      key: await this._encrypt(keyData.key, this.masterKey),
      apiUrl: effectiveApiUrl,
      createdAt: new Date().toISOString(),
      lastUsed: null,
      enabled: true,
      priority: Math.max(-100, Math.min(100, Math.round(priority))),
      // Optional model override (required for custom providers,
      // whose model list is empty). Not a secret.
      model: typeof keyData.model === 'string' && keyData.model.trim() ? keyData.model.trim() : null
    };

    const before = this.keys;
    this.keys = [...before, keyEntry].sort((a, b) => b.priority - a.priority);
    try {
      await this._saveKeys();
    } catch (e) {
      this.keys = before; // memory must match disk if the save failed
      throw e;
    }
    console.log('[KeyManager] Added key for provider:', keyData.provider);
    return keyEntry.id;
  }

  /**
   * Remove an API key by ID
   */
  async removeKey(id) {
    const index = this.keys.findIndex(k => k.id === id);
    if (index === -1) {
      throw new Error('Key not found');
    }

    const removed = this.keys[index];
    const before = this.keys;
    this.keys = before.filter((_, i) => i !== index);
    try {
      await this._saveKeys();
    } catch (e) {
      this.keys = before;
      throw e;
    }
    console.log('[KeyManager] Removed key for provider:', removed.provider);
    return true;
  }

  /**
   * Get decrypted key by ID
   */
  async getKey(id) {
    const keyEntry = this.keys.find(k => k.id === id);
    if (!keyEntry) return null;

    return {
      ...keyEntry,
      key: await this._decrypt(keyEntry.key, this.masterKey)
    };
  }

  /**
   * Get all keys (with decrypted values)
   */
  async getAllKeys() {
    if (this._decryptedCache) return this._decryptedCache.map((k) => ({ ...k }));
    // One tampered/legacy entry must not poison every caller (chat,
    // auth): skip entries that will not decrypt, log provider/id only.
    const out = [];
    for (const k of this.keys) {
      try {
        out.push({ ...k, key: this._decrypt(k.key, this.masterKey) });
      } catch {
        console.warn(`[KeyManager] Skipping key entry ${k.id} (${k.provider}) — it will not decrypt`);
      }
    }
    this._decryptedCache = out;
    return out.map((k) => ({ ...k }));
  }

  /**
   * Get the best available key for a given model/scenario
   * Checks key validity and selects based on priority
   */
  async getBestKey(context = {}) {
    if (!this.initialized) {
      await this.initialize();
    }

    // Filter enabled keys
    const availableKeys = this.keys.filter(k => k.enabled);

    if (availableKeys.length === 0) {
      return null;
    }

    // Get decrypted keys with health checks
    const healthyKeys = [];
    for (const keyEntry of availableKeys) {
      const health = await this._checkKeyHealth(keyEntry);
      if (health.healthy) {
        healthyKeys.push({
          ...keyEntry,
          key: await this._decrypt(keyEntry.key, this.masterKey),
          health
        });
      }
    }

    if (healthyKeys.length === 0) {
      // Fall back to any key, even unhealthy — highest priority first
      const fallbackKeys = await Promise.all(availableKeys.map(async (k) => ({
        ...k,
        key: await this._decrypt(k.key, this.masterKey)
      })));
      fallbackKeys.sort((a, b) => b.priority - a.priority);
      return fallbackKeys[0] || null;
    }

    // Sort by priority (highest first)
    healthyKeys.sort((a, b) => b.priority - a.priority);
    return healthyKeys[0];
  }

  /**
   * Check if a key is valid and not rate-limited
   */
  async _checkKeyHealth(keyEntry) {
    try {
      const provider = PROVIDERS[keyEntry.provider];
      if (!provider) {
        return { healthy: false, reason: 'Unknown provider' };
      }

      // Simple health check - in production, make actual API call
      const lastUsed = keyEntry.lastUsed ? new Date(keyEntry.lastUsed) : new Date(0);
      const age = Date.now() - lastUsed.getTime();

      // If key was used in last 10 minutes, consider it might be rate-limited
      if (age < 600000) {
        return { healthy: true, recentlyUsed: true };
      }

      return { healthy: true };
    } catch (e) {
      return { healthy: false, error: e.message };
    }
  }

  /**
   * Encrypt data using AES-256-GCM.
   * A fresh random salt is generated per value and stored with the
   * ciphertext, so identical plaintexts never produce identical output.
   * Format: salt:iv:authTag:encrypted (all hex)
   */
  _encrypt(text, key) {
    const salt = crypto.randomBytes(16);
    const derivedKey = crypto.pbkdf2Sync(key, salt, KEY_DERIVATION_ITERATIONS, 32, 'sha256');
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, derivedKey, iv);

    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const authTag = cipher.getAuthTag();

    // Store: salt:iv:authTag:encrypted
    return salt.toString('hex') + ':' + iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted;
  }

  /**
   * Decrypt data using AES-256-GCM.
   * Reads the salt from the stored value. Values encrypted with the old
   * fixed-salt 3-part format cannot be decrypted and must be re-created.
   */
  _decrypt(encrypted, key) {
    const parts = encrypted.split(':');
    if (parts.length !== 4) {
      throw new Error('Invalid encrypted data format (expected salt:iv:authTag:encrypted)');
    }

    const [saltHex, ivHex, authTagHex, encryptedHex] = parts;

    const salt = Buffer.from(saltHex, 'hex');
    const derivedKey = crypto.pbkdf2Sync(key, salt, KEY_DERIVATION_ITERATIONS, 32, 'sha256');

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    const decipher = crypto.createDecipheriv(ALGORITHM, derivedKey, iv, { authTagLength: AUTH_TAG_LENGTH });

    // Set auth tag BEFORE decryption to verify integrity
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  }

  /**
   * Update last used timestamp for a key
   */
  async touchKey(id) {
    const key = this.keys.find(k => k.id === id);
    if (key) {
      key.lastUsed = new Date().toISOString();
      await this._saveKeys();
    }
  }

  /**
   * Test a key by making a simple API call
   */
  async testKey(id) {
    const keyData = await this.getKey(id);
    if (!keyData) {
      return { success: false, error: 'Key not found' };
    }

    try {
      // OpenAI-compatible providers expose GET <apiUrl>/models; the
      // bare apiUrl root 404s on most of them even with a valid key,
      // which made Test report failure for good keys. Timeout +
      // redirect:'error' so a black-holed or redirecting endpoint
      // cannot hang the request or carry the key elsewhere.
      const base = String(keyData.apiUrl || '').replace(/\/+$/, '');
      const url = base.endsWith('/models') ? base : `${base}/models`;
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${keyData.key}`,
          'Content-Type': 'application/json'
        },
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });
      // Consume the body so the connection can close cleanly.
      await response.text().catch(() => '');

      return {
        success: response.ok,
        provider: keyData.provider,
        status: response.status,
        ...(response.ok ? {} : { error: `Provider answered HTTP ${response.status} — key may be invalid, or this endpoint has no /models route` })
      };
    } catch (e) {
      return {
        success: false,
        provider: keyData.provider,
        error: e.message
      };
    }
  }

  /**
   * Get list of all providers and their models
   */
  getProviderModels() {
    return Object.entries(PROVIDERS).map(([id, config]) => ({
      id,
      name: config.name,
      models: Object.entries(config.models).map(([model, info]) => ({
        name: model,
        ...info
      }))
    }));
  }

  /**
   * Wipe all keys (for cleanup)
   */
  async clear() {
    const before = this.keys;
    this.keys = [];
    try {
      await this._saveKeys();
    } catch (e) {
      this.keys = before;
      throw e;
    }
    console.log('[KeyManager] All keys cleared');
  }
}

export default KeyManager;