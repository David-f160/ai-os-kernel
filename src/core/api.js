/**
 * AI OS API Endpoints
 *
 * Provides HTTP API for controlling the AI OS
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

  // AI chat endpoint with system customization
  app.post('/api/chat', async (req, res) => {
    const { message, apiKey, context } = req.body;

    // Validate API key
    if (!apiKey || apiKey !== systemState.apiKey) {
      return res.status(401).json({ error: 'Invalid API key' });
    }

    if (!systemState.ai || !systemState.ai.chat) {
      return res.status(503).json({ error: 'AI model not loaded' });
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
        // Handle personalization request
        const personalizationResult = await personalize(message, context);
        response = {
          text: `I've customized your computer based on your request: "${message}"`,
          personalization: personalizationResult,
          type: 'personalization'
        };
      } else {
        // Regular chat
        response = systemState.ai.chat(message);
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
    if (!apiKey || apiKey !== systemState.apiKey) {
      return res.status(401).json({ error: 'Invalid API key' });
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
    if (!apiKey || apiKey !== systemState.apiKey) {
      return res.status(401).json({ error: 'Invalid API key' });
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

  // API Key management (set key)
  app.post('/api/key', (req, res) => {
    const { apiKey } = req.body;
    if (apiKey && apiKey.length > 10) {
      systemState.apiKey = apiKey;
      res.json({ message: 'API key set successfully' });
    } else {
      res.status(400).json({ error: 'Invalid API key' });
    }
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