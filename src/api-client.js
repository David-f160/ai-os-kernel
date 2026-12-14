/**
 * AI OS API Client Library
 *
 * Client-side library for interacting with AI OS API
 * Supports both browser and Node.js environments
 */

class AIOSClient {
  constructor(baseUrl = 'http://localhost:3000/api', apiKey = null) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.headers = {
      'Content-Type': 'application/json'
    };
  }

  setApiKey(key) {
    this.apiKey = key;
  }

  getHeaders() {
    const headers = { ...this.headers };
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
    }
    return headers;
  }

  async request(endpoint, options = {}) {
    const url = `${this.baseUrl}${endpoint}`;
    const { headers: extraHeaders, ...rest } = options;
    const config = {
      ...rest,
      headers: { ...this.getHeaders(), ...(extraHeaders || {}) },
      signal: rest.signal || AbortSignal.timeout(30000)
    };
    const response = await fetch(url, config);
    const text = await response.text().catch(() => '');
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    if (!response.ok) {
      const err = new Error(data.error || `API request failed: HTTP ${response.status}`);
      err.status = response.status;
      throw err;
    }
    return data;
  }

  // Hardware methods
  async getHardwareInfo() {
    return this.request('/hardware');
  }

  // AI methods
  async getAIStatus() {
    return this.request('/ai/status');
  }

  async chat(message, context = {}) {
    return this.request('/chat', {
      method: 'POST',
      body: JSON.stringify({ message, context })
    });
  }

  // WiFi methods
  async scanNetworks() {
    return this.request('/wifi/scan');
  }

  async connectToWiFi(ssid, password) {
    return this.request('/wifi/connect', {
      method: 'POST',
      body: JSON.stringify({ ssid, password })
    });
  }

  // Personalization methods
  async getPresets() {
    return this.request('/presets');
  }

  async applyPreset(preset) {
    return this.request('/preset/apply', {
      method: 'POST',
      body: JSON.stringify({ preset })
    });
  }

  async customizeDesktop(options) {
    return this.request('/desktop/customize', {
      method: 'POST',
      body: JSON.stringify({ ...options })
    });
  }

  // System methods
  async getHealth() {
    return this.request('/health');
  }

  /**
   * Set the server's single API key (POST /api/key). Distinct from
   * setApiKey(key) above, which only sets this client's local
   * credential for the X-API-Key header. (These used to share one
   * name, so the local setter was dead code.)
   */
  async pushApiKeyToServer(key, currentApiKey) {
    const result = await this.request('/key', {
      method: 'POST',
      body: JSON.stringify({ apiKey: key, currentApiKey })
    });
    this.apiKey = key;
    return result;
  }
}

// Preset configurations
export const PRESETS = {
  CODING: 'coding',
  GAMING: 'gaming',
  MEDIA: 'media',
  EDUCATION: 'education',
  CREATIVE: 'creative',
  PRODUCTIVITY: 'productivity'
};

// Desktop layout templates
export const DESKTOP_LAYOUTS = {
  SINGLE_MONITOR: 'single-monitor',
  DUAL_MONITOR: 'dual-monitor',
  THREE_MONITOR: 'three-monitor',
  FULL_SCREEN: 'full-screen',
  SPLIT_SCREEN: 'split-screen',
  TV_MODE: 'tv-mode'
};

// Theme presets
export const THEMES = {
  DARK: { mode: 'dark', accentColor: '#10b981', font: 'JetBrains Mono', animation: false },
  LIGHT: { mode: 'light', accentColor: '#3b82f6', font: 'Arial', animation: true },
  GAMING: { mode: 'light', accentColor: '#f59e0b', font: 'Impact', animation: false },
  CREATIVE: { mode: 'dark', accentColor: '#ec4899', font: 'Comic Sans MS', animation: true }
};

export { AIOSClient };