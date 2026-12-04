/**
 * AI Model Loader
 *
 * Loads the appropriate AI model based on hardware capabilities
 */

import { getRecommendedModel } from '../hardware/detector.js';
import { createCloudModel } from './cloud.js';

export async function loadAIModel(hardware) {
  const modelSpec = getRecommendedModel(hardware);

  console.log(`   Recommended model: ${modelSpec.model} (${modelSpec.type})`);
  console.log(`   Size: ${modelSpec.size} MB`);

  // In a real implementation, this would:
  // 1. Download the model if not present
  // 2. Load it into memory
  // 3. Initialize inference engine

  // For now, returning a mock AI instance
  return {
    model: modelSpec.model,
    type: modelSpec.type,
    version: '1.0.0',
    size: modelSpec.size,
    description: modelSpec.description,

    // Mock chat function
    chat: async function(message) {
      // In production, this would run the actual model
      return `[AI:${this.model}] I received: "${message}" - responding based on my capabilities`;
    },

    // Cleanup function
    cleanup: function() {
      console.log(`   Unloading AI model ${this.model}`);
    },

    // Get model info
    getInfo: function() {
      return {
        model: this.model,
        type: this.type,
        size: this.size,
        hardwareScore: hardware.score
      };
    }
  };
}

/**
 * Load a remote (cloud) AI via an API key.
 *
 * Backwards-compatible wrapper around the OpenAI-compatible cloud
 * client in cloud.js: POSTs to <endpoint>/chat/completions and throws
 * on HTTP errors instead of returning "No response".
 *
 * @param {string} apiKey - the provider API key (never logged)
 * @param {string} endpoint - provider base URL, e.g. https://api.openai.com/v1
 * @param {object} [options] - { model, provider, timeoutMs }
 */
export async function loadRemoteAI(apiKey, endpoint = 'https://api.openai.com/v1', options = {}) {
  return createCloudModel(
    {
      provider: options.provider || 'openai',
      key: apiKey,
      apiUrl: endpoint,
      model: options.model || null
    },
    { timeoutMs: options.timeoutMs }
  );
}