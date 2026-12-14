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
import { discardBodyCapped, readJsonCapped } from '../core/http-body.js';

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
  // Known providers talk to their official endpoint: a stored apiUrl
  // must never redirect a real provider key (plus the prompt) to
  // some other remote host. Two exceptions use the stored URL:
  // 'custom' endpoints (that is what custom is for) and loopback
  // URLs (a local proxy/test server on this same PC — the key never
  // leaves the machine).
  let storedIsLoopback = false;
  try {
    storedIsLoopback = ['localhost', '127.0.0.1', '::1'].includes(new URL(keyEntry.apiUrl).hostname);
  } catch { /* invalid stored URL: fall through to official */ }
  const apiUrl = (keyEntry.provider === 'custom' || storedIsLoopback
    ? (keyEntry.apiUrl || '')
    : (PROVIDERS[keyEntry.provider]?.baseURL || '')
  ).replace(/\/+$/, '');
  if (!apiUrl) {
    throw new Error(`No apiUrl configured for provider '${keyEntry.provider}'`);
  }
  const model = options.model || process.env.AI_OS_CLOUD_MODEL || keyEntry.model || pickCloudModel(keyEntry.provider);
  if (!model) {
    throw new Error(`No cloud model known for provider '${keyEntry.provider}'`);
  }
  const rawTimeout = options.timeoutMs || Number(process.env.AI_OS_CLOUD_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.max(1000, Math.min(300000, rawTimeout));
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
          // Never follow a redirect with the Authorization header.
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        const err = new Error(`Cloud request failed: ${error.message}`);
        err.status = 503;
        throw err;
      }
      if (!res.ok) {
        // Discard the body with a size cap: upstream error text can
        // echo request data, so it never goes into logs or API
        // responses, and an oversized error page is cancelled
        // instead of buffered.
        await discardBodyCapped(res);
        const rateLimited = res.status === 429;
        const err = new Error(
          rateLimited
            ? `Cloud provider rate-limited the request (HTTP 429) — free-tier limit reached, try again later`
            : res.status === 401 || res.status === 403
              ? `Cloud provider rejected the API key (HTTP ${res.status}) — check the key in the API Keys widget`
              : `Cloud provider returned HTTP ${res.status}`
        );
        // Preserve the real status + a kind, so the hybrid engine can
        // tell rate-limit / bad-key / bad-request / provider-down apart
        // instead of treating everything as a generic 502.
        err.status = res.status;
        err.kind = rateLimited ? 'rate-limited'
          : res.status === 401 || res.status === 403 ? 'auth'
          : res.status >= 500 ? 'provider-down' : 'bad-request';
        err.rateLimited = rateLimited;
        const retryAfter = Number(res.headers.get('retry-after'));
        if (Number.isFinite(retryAfter) && retryAfter > 0) err.retryAfterMs = retryAfter * 1000;
        throw err;
      }
      let data;
      try {
        // Streamed with a 2 MiB cap: a provider (or custom endpoint)
        // streaming an unbounded body gets cancelled, not buffered.
        // The too-large error carries kind 'response-too-large' and
        // no upstream text.
        data = await readJsonCapped(res);
      } catch (error) {
        if (error.kind === 'response-too-large') throw error;
        throw new Error('Cloud provider returned a non-JSON response');
      }
      const content = data?.choices?.[0]?.message?.content;
      // Some OpenAI-compatible providers return content as an array
      // of parts instead of a plain string.
      const text = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
          : '';
      if (!text) {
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
