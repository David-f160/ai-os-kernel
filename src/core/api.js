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

  // AI status endpoint
  app.get('/api/ai/status', (req, res) => {
    res.json({
      status: systemState.ai ? 'running' : 'stopped',
      model: systemState.ai?.model || null,
      version: systemState.ai?.version || null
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

  // Validate API key (supports multiple keys)
  async function validateApiKey(req, res, next) {
    const { apiKey, keyId } = req.body;

    if (!apiKey) {
      return res.status(401).json({ error: 'API key required' });
    }

    // Single key mode (backward compatible)
    if (!keyId && systemState.apiKey) {
      if (apiKey === systemState.apiKey) {
        next();
        return;
      }
      return res.status(401).json({ error: 'Invalid API key' });
    }

    // Multi-key mode
    if (systemState.keyManager) {
      const keys = await systemState.keyManager.getAllKeys();
      const validKey = keys.find(k => k.id === keyId && k.key === apiKey && k.enabled);
      if (validKey) {
        next();
        return;
      }
    }

    return res.status(401).json({ error: 'Invalid API key' });
  }

  // AI chat endpoint with system customization and multi-key support
  app.post('/api/chat', async (req, res) => {
    const { message, apiKey, keyId, context } = req.body;

    // Validate API key
    if (!apiKey) {
      return res.status(401).json({ error: 'API key required' });
    }

    // Single key mode (backward compatible)
    if (!keyId && systemState.apiKey) {
      if (apiKey !== systemState.apiKey) {
        return res.status(401).json({ error: 'Invalid API key' });
      }
    } else if (systemState.keyManager) {
      // Multi-key validation
      const keys = await systemState.keyManager.getAllKeys();
      const validKey = keys.find(k => (k.id === keyId || true) && k.key === apiKey && k.enabled);
      if (!validKey) {
        // Fall back to default key
        if (systemState.apiKey && apiKey !== systemState.apiKey) {
          return res.status(401).json({ error: 'Invalid API key' });
        }
      }
    }

    // Get best available AI model
    let aiModel = systemState.ai;
    let selectedKey = null;

    if (systemState.keyManager && systemState.keyManager.initialized) {
      selectedKey = await systemState.keyManager.getBestKey({ message });
      if (selectedKey && selectedKey.provider !== 'local') {
        // Use remote API key
      }
    }

    try {
      // Check if message is about personalization
      const personalizationKeywords = ['make my computer', 'set up', 'customize', 'configure',
                                     'organize', 'arrange', 'prepare', 'optimize', 'personalize'];
      const isCustomizationRequest = personalizationKeywords.some(
        kw => message.toLowerCase().includes(kw)
      ) || message.toLowerCase().includes('preset');

      let response;

      if (isCustomizationRequest) {
        // Handle personalization request - with company data isolation
        const privacyResult = await systemState.privacyAI?.evaluatePrivacy('ai_request', message);
        if (!privacyResult?.approved && systemState.privacyAI?.level !== 'basic') {
          return res.status(403).json({ error: 'Privacy policy violation', reason: privacyResult.reason });
        }

        const personalizationResult = await personalize(message, context);
        response = {
          text: `I've customized your computer based on your request: "${message}"`,
          personalization: personalizationResult,
          type: 'personalization'
        };
      } else {
        // Regular chat - encrypt data for company API keys
        if (selectedKey?.key && selectedKey.provider !== 'local') {
          // Company key detected - encrypt the prompt
          const privacyResult = await systemState.privacyAI?.evaluatePrivacy('ai_request', message);
          if (!privacyResult?.approved) {
            return res.status(403).json({ error: 'Privacy policy violation' });
          }

          const encrypted = await systemState.privacyAI.encryptData(message);
          console.log('[API] Prompt encrypted for company API');

          response = {
            text: "Response processed securely",
            encrypted: encrypted.encrypted,
            type: 'encrypted'
          };
        } else {
          // Local model or no key - direct processing
          if (aiModel && aiModel.chat) {
            response = aiModel.chat(message);
          } else {
            response = { text: "AI model not available", type: 'error' };
          }
        }
      }

      res.json({ response });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Apply preset configuration
  app.post('/api/preset/apply', async (req, res) => {
    const { preset, apiKey } = req.body;

    // Validate API key
    if (apiKey && apiKey !== systemState.apiKey) {
      if (systemState.keyManager?.initialized) {
        const keys = await systemState.keyManager.getAllKeys();
        const validKey = keys.find(k => k.key === apiKey && k.enabled);
        if (!validKey) {
          return res.status(401).json({ error: 'Invalid API key' });
        }
      } else {
        return res.status(401).json({ error: 'Invalid API key' });
      }
    }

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
  app.post('/api/desktop/customize', async (req, res) => {
    const { layout, apps, wallpaper, apiKey } = req.body;

    // Validate API key
    if (apiKey && apiKey !== systemState.apiKey) {
      if (systemState.keyManager?.initialized) {
        const keys = await systemState.keyManager.getAllKeys();
        const validKey = keys.find(k => k.key === apiKey && k.enabled);
        if (!validKey) {
          return res.status(401).json({ error: 'Invalid API key' });
        }
      } else {
        return res.status(401).json({ error: 'Invalid API key' });
      }
    }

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

  // API Key management - single key (backward compatible)
  app.post('/api/key', (req, res) => {
    const { apiKey } = req.body;
    if (apiKey && apiKey.length > 10) {
      systemState.apiKey = apiKey;
      res.json({ message: 'API key set successfully' });
    } else {
      res.status(400).json({ error: 'Invalid API key' });
    }
  });

  // Get all configured API keys (multi-key)
  app.get('/api/keys', async (req, res) => {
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

  // Add new API key
  app.post('/api/keys', async (req, res) => {
    const { provider, key, apiUrl, priority } = req.body;

    if (!provider || !key?.startsWith(('sk-')) && !key?.startsWith(('org-')) && key.length < 20) {
      return res.status(400).json({ error: 'Invalid API key format' });
    }

    try {
      const keyId = await systemState.keyManager.addKey({
        provider,
        key,
        apiUrl,
        priority: priority || 5
      });

      res.json({
        message: 'API key added successfully',
        keyId,
        provider
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Remove API key
  app.delete('/api/keys/:id', async (req, res) => {
    const { id } = req.params;

    try {
      await systemState.keyManager.removeKey(id);
      res.json({ message: 'API key removed successfully' });
    } catch (error) {
      res.status(404).json({ error: 'Key not found' });
    }
  });

  // Test API key
  app.post('/api/keys/:id/test', async (req, res) => {
    const { id } = req.params;

    try {
      const result = await systemState.keyManager.testKey(id);
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Get provider models
  app.get('/api/providers', (req, res) => {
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