/**
 * Cloud AI client — OpenAI-compatible chat completions.
 *
 * Talks to a cloud provider (OpenAI, or any OpenAI-compatible endpoint)
 * using a key that lives encrypted in the KeyManager. The key value is
 * never logged, never put in a URL, and never returned from any API —
 * it is only ever sent as a Bearer header over HTTPS to the provider
 * itself.
 *
 * Honest limit: the provider whose model answers a prompt must see the
 * prompt it processes. This client never sends a prompt on its own —
 * the hybrid engine scrubs it through PrivacyAI first, and routes
 * sensitive prompts to the local model instead.
 *
 * Only OpenAI-compatible providers are supported here. Anthropic
 * (/v1/messages), Google Gemini and Bedrock use different request
 * shapes and are not chat-completions endpoints, so keys for those
 * providers are never picked for cloud chat.
 *
 * OpenRouter is also OpenAI-compatible — it speaks the same
 * /chat/completions shape at https://openrouter.ai/api/v1 — and is
 * how the free Nemotron 3 Ultra model is reached. For OpenRouter the
 * client also sends the documented identification headers
 * (HTTP-Referer + X-Title, generic app name only, no user data).
 */

import { PROVIDERS } from '../security/key-manager.js';

const DEFAULT_TIMEOUT_MS = 60000;

// OpenRouter's documented app-identification headers. Generic values
// only — the public repo URL and the app name, never user data.
const OPENROUTER_REFERER = 'https://github.com/David-f160/ai-os-kernel';
const OPENROUTER_TITLE = 'AI OS Kernel';

export function isCloudCompatibleProvider(provider) {
  // Among the providers in PROVIDERS, only OpenAI, OpenRouter, Groq
  // and user-defined custom endpoints speak the /chat/completions
  // protocol this client implements.
  return provider === 'openai' || provider === 'openrouter' || provider === 'groq' || provider === 'custom';
}

/** Highest-scored model for a provider (used when no model is stored). */
export function pickCloudModel(provider) {
  const models = PROVIDERS[provider]?.models;
  if (!models) return null;
  let best = null;
  for (const [name, info] of Object.entries(models)) {
    if (!best || (info.score || 0) > (best.score || 0)) best = { name, ...info };
  }
  return best?.name || null;
}

/**
 * Build a cloud model from a decrypted KeyManager entry.
 * keyEntry: { provider, key, apiUrl, model? } — the key is the decrypted
 * value; callers must get it from KeyManager.getBestKey()/getAllKeys()
 * and must never log or store it elsewhere.
 */
export function createCloudModel(keyEntry, options = {}) {
  if (!keyEntry || !keyEntry.key) {
    throw new Error('Cloud model needs a decrypted API key entry');
  }
  if (!isCloudCompatibleProvider(keyEntry.provider)) {
    throw new Error(
      `Provider '${keyEntry.provider}' is not OpenAI-compatible, so it cannot be used for cloud chat`
    );
  }
  const apiUrl = (keyEntry.apiUrl || PROVIDERS[keyEntry.provider]?.baseURL || '').replace(/\/$/, '');
  if (!apiUrl) {
    throw new Error(`No apiUrl configured for provider '${keyEntry.provider}'`);
  }
  const model = options.model || process.env.AI_OS_CLOUD_MODEL || keyEntry.model || pickCloudModel(keyEntry.provider);
  if (!model) {
    throw new Error(`No cloud model known for provider '${keyEntry.provider}'`);
  }
  const timeoutMs = options.timeoutMs || Number(process.env.AI_OS_CLOUD_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const provider = keyEntry.provider;
  // The key lives only in this closure — never attached to the returned
  // object, so getInfo()/logs can never leak it.
  const apiKey = keyEntry.key;

  return {
    model,
    type: 'cloud',
    provider,
    apiUrl,
    backend: 'cloud',
    loaded: true,

    chat: async function (message) {
      const url = apiUrl.endsWith('/chat/completions') ? apiUrl : `${apiUrl}/chat/completions`;
      const headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      };
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = OPENROUTER_REFERER;
        headers['X-Title'] = OPENROUTER_TITLE;
      }
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: message }]
          }),
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        const err = new Error(`Cloud request failed: ${error.message}`);
        err.status = 503;
        throw err;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const rateLimited = res.status === 429;
        const err = new Error(
          rateLimited
            ? `Cloud provider rate-limited the request (HTTP 429) — free-tier limit reached, try again later`
            : `Cloud provider returned HTTP ${res.status}${body ? ` — ${body.slice(0, 200)}` : ''}`
        );
        // Keep the real status so the hybrid engine can tell a rate
        // limit apart from a plain failure: 429 falls back to local
        // and is reported honestly instead of being retried in a loop.
        err.status = rateLimited ? 429 : res.status === 401 || res.status === 403 ? 401 : 502;
        err.rateLimited = rateLimited;
        throw err;
      }
      const data = await res.json();
      const text = data.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text) {
        throw new Error('Cloud provider returned an empty response');
      }
      return text;
    },

    cleanup: function () {
      console.log(`   Unloading cloud model ${model} (${provider})`);
      this.loaded = false;
    },

    getInfo: function () {
      // apiUrl only — never the key, never a key prefix.
      return {
        model: this.model,
        type: 'cloud',
        provider: this.provider,
        apiUrl: this.apiUrl,
        backend: 'cloud',
        loaded: this.loaded
      };
    }
  };
}

export default createCloudModel;
