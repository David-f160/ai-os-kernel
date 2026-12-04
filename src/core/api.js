/**
 * AI OS API Endpoints
 *
 * Provides HTTP API for controlling the AI OS
 * Enhanced with:
 * - Multi-key encryption support
 * - API key failover logic
 * - Company data isolation
 */

import express from 'express';
import { personalize, PRESETS } from '../personalization/personalizer.js';
import { hardwareInfo } from '../hardware/detector.js';
import { PROVIDERS } from '../security/key-manager.js';

export function initAPI(app, systemState) {
  app.use(express.json());

  // Hardware info endpoint
  app.get('/api/hardware', (req, res) => {
    res.json({
      status: 'ok',
      hardware: systemState.hardware,
      timestamp: new Date().toISOString()
    });
  });

  // AI status endpoint — includes which backend is actually answering:
  // 'cloud' for a cloud provider, 'ollama' for a real local model,
  // 'mock' when Ollama is not running. cloudConfigured is a boolean
  // only — the key value (or any prefix of it) is never exposed.
  app.get('/api/ai/status', (req, res) => {
    const info = systemState.ai?.getInfo?.() || null;
    res.json({
      status: systemState.ai ? 'running' : 'stopped',
      model: info?.model || null,
      type: info?.type || null,
      size: info?.size ?? null,
      version: systemState.ai?.version || null,
      mode: info?.mode || 'hybrid',
      backend: info?.backend || 'mock',
      ollamaHost: info?.host || null,
      ollamaReachable: info?.ollamaReachable ?? false,
      cloudConfigured: info?.cloudConfigured ?? false,
      cloudProvider: info?.cloudProvider || null,
      cloudModel: info?.cloudModel || null
    });
  });

  // WiFi scan endpoint
  app.get('/api/wifi/scan', async (req, res) => {
    try {
      const networks = await scanWiFiNetworks();
      res.json({ networks });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // WiFi connect endpoint
  app.post('/api/wifi/connect', async (req, res) => {
    const { ssid, password } = req.body;

    if (!ssid) {
      return res.status(400).json({ error: 'SSID is required' });
    }

    try {
      const result = await connectToWiFi(ssid, password);
      res.json({ ...result, connected: true });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // True when any credential exists at all (single key or multi-key).
  // Used for the first-run bootstrap: with no key configured yet, the
  // key-management endpoints stay open so the first key can be created.
  // Once any key exists, auth is required everywhere below.
  async function hasAnyKey() {
    if (systemState.apiKey) return true;
    if (systemState.keyManager?.initialized) {
      const keys = await systemState.keyManager.getAllKeys();
      return keys.length > 0;
    }
    return false;
  }

  // Validate API key (supports multiple keys). Accepts the key in the JSON
  // body, the query string, or the x-api-key header (GETs have no body).
  // On a fresh install with no key configured yet, requests pass through
  // so the first key can be set; see hasAnyKey().
  async function validateApiKey(req, res, next) {
    const apiKey = req.body?.apiKey || req.query?.apiKey || req.headers['x-api-key'];
    const keyId = req.body?.keyId || req.query?.keyId;

    if (!apiKey) {
      if (await hasAnyKey()) {
        return res.status(401).json({ error: 'API key required' });
      }
      return next();
    }

    // Single key mode (backward compatible) — a match passes; otherwise
    // fall through to the multi-key check instead of rejecting outright,
    // so a valid multi-key still works when a single key is also set.
    if (!keyId && systemState.apiKey && apiKey === systemState.apiKey) {
      return next();
    }

    // Multi-key mode
    if (systemState.keyManager?.initialized) {
      const keys = await systemState.keyManager.getAllKeys();
      const validKey = keys.find(k => k.id === keyId && k.key === apiKey && k.enabled);
      if (validKey) {
        return next();
      }
      // A key with no keyId matches any enabled key with that value
      if (!keyId) {
        const anyMatch = keys.find(k => k.key === apiKey && k.enabled);
        if (anyMatch) {
          return next();
        }
      }
    }

    return res.status(401).json({ error: 'Invalid API key' });
  }

  // Auth is required once any key exists; on a fresh install (no keys yet)
  // the request passes through so the first key can be created.
  async function requireAuthOnceConfigured(req, res, next) {
    if (await hasAnyKey()) {
      return validateApiKey(req, res, next);
    }
    return next();
  }

  // AI chat endpoint with system customization and multi-key support
  app.post('/api/chat', validateApiKey, async (req, res) => {
    const { message, apiKey, keyId, context } = req.body;

    // A message is required — never call .toLowerCase() on undefined.
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'message is required' });
    }

    // Get the AI engine — the hybrid engine decides cloud vs local.
    const aiModel = systemState.ai;

    try {
      // Check if message is about personalization
      const personalizationKeywords = ['make my computer', 'set up', 'customize', 'configure',
                                     'organize', 'arrange', 'prepare', 'optimize', 'personalize'];
      const isCustomizationRequest = personalizationKeywords.some(
        kw => message.toLowerCase().includes(kw)
      ) || message.toLowerCase().includes('preset');

      let response;

      if (isCustomizationRequest) {
        // Handle personalization request - with company data isolation.
        // Only enforced when the privacy layer is actually running.
        if (systemState.privacyAI) {
          const privacyResult = await systemState.privacyAI.evaluatePrivacy('ai_request', message);
          if (!privacyResult?.approved && systemState.privacyAI.level !== 'basic') {
            return res.status(403).json({ error: 'Privacy policy violation', reason: privacyResult.reason });
          }
        }

        const personalizationResult = await personalize(message, context);
        response = {
          text: `I've customized your computer based on your request: "${message}"`,
          personalization: personalizationResult,
          type: 'personalization'
        };
      } else {
        // Regular chat goes through the hybrid engine. It routes
        // cloud-vs-local itself (scrubbing sensitive prompts and keeping
        // them local), so this handler must not second-guess it — and
        // must never send a prompt to the cloud directly.
        if (aiModel && aiModel.chat) {
          const text = await aiModel.chat(message);
          const meta = aiModel.lastResult || {};
          response = {
            text,
            type: 'chat',
            backend: meta.backend || aiModel.getInfo?.().backend || 'mock',
            mode: meta.mode || aiModel.getInfo?.().mode || 'hybrid',
            scrubbed: meta.scrubbed ?? false
          };
        } else {
          response = { text: 'AI model not available', type: 'error' };
        }
      }

      res.json({ response });
    } catch (error) {
      // Hybrid engine errors carry a status (403 sensitive, 503 no cloud
      // key / cloud down in cloud mode); anything else is a 500.
      res.status(error.status || 500).json({ error: error.message });
    }
  });

  // Apply preset configuration
  app.post('/api/preset/apply', validateApiKey, async (req, res) => {
    const { preset } = req.body;

    if (!PRESETS[preset]) {
      return res.status(400).json({
        error: 'Invalid preset',
        availablePresets: Object.keys(PRESETS)
      });
    }

    try {
      const config = PRESETS[preset];
      const result = await personalize(`Set up ${preset} environment`, config);

      res.json({
        message: `Applied ${config.name} preset`,
        preset: preset,
        configuration: result
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Get available presets
  app.get('/api/presets', (req, res) => {
    res.json({
      presets: Object.keys(PRESETS).map(key => ({
        name: key,
        ...PRESETS[key]
      }))
    });
  });

  // Direct desktop customization
  app.post('/api/desktop/customize', validateApiKey, async (req, res) => {
    const { layout, apps, wallpaper } = req.body;

    try {
      const result = await personalize(
        `Configure desktop with layout: ${layout}, apps: ${apps?.join(',')} background: ${wallpaper}`
      );

      res.json({
        message: 'Desktop customized',
        layout,
        apps,
        wallpaper
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'healthy',
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });
  });

  // API Key management - single key (backward compatible).
  // Open only until the first key is set. Once a key exists, changing it
  // requires proving the existing key — send it as `currentApiKey` (or the
  // x-api-key header) alongside the new key in `apiKey`.
  app.post('/api/key', async (req, res) => {
    const { apiKey, currentApiKey } = req.body;
    if (systemState.apiKey) {
      const presented = currentApiKey || req.headers['x-api-key'];
      let proven = presented === systemState.apiKey;
      if (!proven && systemState.keyManager?.initialized) {
        const keys = await systemState.keyManager.getAllKeys();
        proven = keys.some(k => k.key === presented && k.enabled);
      }
      if (!proven) {
        return res.status(401).json({ error: 'Current API key required to change the key' });
      }
    }
    if (apiKey && apiKey.length > 10) {
      systemState.apiKey = apiKey;
      res.json({ message: 'API key set successfully' });
    } else {
      res.status(400).json({ error: 'Invalid API key' });
    }
  });

  // Get all configured API keys (multi-key)
  app.get('/api/keys', validateApiKey, async (req, res) => {
    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    const keys = await systemState.keyManager.getAllKeys();
    res.json({
      keys: keys.map(k => ({
        id: k.id,
        provider: k.provider,
        apiUrl: k.apiUrl,
        createdAt: k.createdAt,
        lastUsed: k.lastUsed,
        enabled: k.enabled,
        priority: k.priority
        // Note: key is NOT returned - encrypted storage only
      }))
    });
  });

  // Add new API key. Open only until the first key exists; after that
  // the caller must authenticate (the auth key goes in `apiKey`, the new
  // key being added goes in `key`).
  app.post('/api/keys', requireAuthOnceConfigured, async (req, res) => {
    const { provider, key, apiUrl, priority } = req.body;

    if (!provider || !Object.keys(PROVIDERS).includes(provider)) {
      return res.status(400).json({ error: 'Invalid provider', providers: Object.keys(PROVIDERS) });
    }
    if (typeof key !== 'string' || key.length < 10) {
      return res.status(400).json({ error: 'Invalid API key: key must be a string of at least 10 characters' });
    }
    if (typeof apiUrl !== 'string' || !apiUrl.trim()) {
      return res.status(400).json({ error: 'apiUrl is required' });
    }
    try {
      new URL(apiUrl);
    } catch {
      return res.status(400).json({ error: 'apiUrl must be a valid URL' });
    }

    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    try {
      const keyId = await systemState.keyManager.addKey({
        provider,
        key,
        apiUrl,
        priority: priority || 5
      });

      // A newly added key takes effect immediately — refresh the hybrid
      // engine's cloud config so the next chat can use it without a restart.
      try { await systemState.ai?.refreshCloudConfig?.(); } catch { /* status only */ }

      res.json({
        message: 'API key added successfully',
        keyId,
        provider
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Remove API key — only a missing key is a 404; other failures are 500s.
  app.delete('/api/keys/:id', validateApiKey, async (req, res) => {
    const { id } = req.params;

    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    try {
      const existing = await systemState.keyManager.getKey(id);
      if (!existing) {
        return res.status(404).json({ error: 'Key not found' });
      }
      await systemState.keyManager.removeKey(id);
      try { await systemState.ai?.refreshCloudConfig?.(); } catch { /* status only */ }
      res.json({ message: 'API key removed successfully' });
    } catch (error) {
      if (error.message === 'Key not found') {
        return res.status(404).json({ error: 'Key not found' });
      }
      res.status(500).json({ error: error.message });
    }
  });

  // Test API key
  app.post('/api/keys/:id/test', validateApiKey, async (req, res) => {
    const { id } = req.params;

    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    try {
      const result = await systemState.keyManager.testKey(id);
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Get provider models
  app.get('/api/providers', validateApiKey, (req, res) => {
    if (!systemState.keyManager) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    res.json(systemState.keyManager.getProviderModels());
  });
}

// Helper functions (would be implemented with actual WiFi libraries)
async function scanWiFiNetworks() {
  return [
    { ssid: 'Home WiFi', signal: -50, secured: true, channel: 6 },
    { ssid: 'Neighbor Network', signal: -70, secured: false, channel: 11 }
  ];
}

async function connectToWiFi(ssid, password) {
  return {
    success: true,
    ssid,
    ip: '192.168.1.100',
    message: `Connected to ${ssid}`
  };
}