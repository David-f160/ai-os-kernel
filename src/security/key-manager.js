/**
 * API Key Manager - Multi-Key Encryption and Failover
 *
 * Provides secure storage, encryption, and automatic failover for
 * multiple API keys from different providers (OpenAI, Anthropic, etc.)
 */

import crypto from 'crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Encryption algorithm: AES-256-GCM with PBKDF2 key derivation
const ALGORITHM = 'aes-256-gcm';
const KEY_DERIVATION_ITERATIONS = 100000;
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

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

export class KeyManager {
  constructor(options = {}) {
    this.keysPath = options.keysPath || join(__dirname, '../..', 'configs', 'keys.enc');
    this.masterKeyPath = options.masterKeyPath || join(__dirname, '../..', 'configs', '.master.key');
    this.keys = [];
    this.masterKey = null;
    this.initialized = false;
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
      mkdirSync(configDir, { recursive: true });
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
      try {
        const encrypted = readFileSync(this.masterKeyPath, 'utf8');
        return this._decrypt(encrypted, passphrase);
      } catch (e) {
        console.error('[KeyManager] Failed to load master key (wrong AI_OS_MASTER_KEY or old format), generating new one');
      }
    }

    // Generate new master key
    const newKey = crypto.randomBytes(32).toString('hex');
    const encrypted = this._encrypt(newKey, passphrase);
    writeFileSync(this.masterKeyPath, encrypted);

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

    try {
      const encrypted = readFileSync(this.keysPath, 'utf8');
      const decrypted = this._decrypt(encrypted, this.masterKey);
      this.keys = JSON.parse(decrypted);
    } catch (e) {
      console.error('[KeyManager] Failed to load keys:', e.message);
      this.keys = [];
    }
  }

  /**
   * Save keys to disk (encrypted)
   */
  async _saveKeys() {
    const encrypted = this._encrypt(JSON.stringify(this.keys), this.masterKey);
    // Restrict permissions on key file
    writeFileSync(this.keysPath, encrypted, { mode: 0o600 });
  }

  /**
   * Add a new API key
   */
  async addKey(keyData) {
    if (!keyData.provider || !keyData.key || !keyData.apiUrl) {
      throw new Error('Key data must include provider, key, and apiUrl');
    }

    const keyEntry = {
      id: crypto.randomUUID(),
      provider: keyData.provider,
      key: await this._encrypt(keyData.key, this.masterKey),
      apiUrl: keyData.apiUrl,
      createdAt: new Date().toISOString(),
      lastUsed: null,
      enabled: true,
      priority: keyData.priority || 5,
      // Optional model override (required for custom providers,
      // whose model list is empty). Not a secret.
      model: typeof keyData.model === 'string' && keyData.model.trim() ? keyData.model.trim() : null
    };

    this.keys.push(keyEntry);
    // Sort by priority (highest first)
    this.keys.sort((a, b) => b.priority - a.priority);

    await this._saveKeys();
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

    const removed = this.keys.splice(index, 1)[0];
    await this._saveKeys();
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
    return Promise.all(this.keys.map(async (k) => ({
      ...k,
      key: await this._decrypt(k.key, this.masterKey)
    })));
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
      const response = await fetch(keyData.apiUrl, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${keyData.key}`,
          'Content-Type': 'application/json'
        }
      });

      return {
        success: response.ok,
        provider: keyData.provider,
        status: response.status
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
    this.keys = [];
    await this._saveKeys();
    console.log('[KeyManager] All keys cleared');
  }
}

export default KeyManager;