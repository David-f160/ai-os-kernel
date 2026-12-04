/**
 * AI Model Loader
 *
 * Loads the appropriate AI model based on hardware capabilities
 */

import { getRecommendedModel } from '../hardware/detector.js';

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

export async function loadRemoteAI(apiKey, endpoint = 'https://api.openai.com/v1') {
  // Load a remote AI via API key
  // This would be used when WiFi is connected and user provides API key

  return {
    model: 'gpt-4',
    type: 'remote',
    provider: 'openai',

    chat: async function(message) {
      // Call the chat-completions endpoint (not the API root), and fail
      // loudly on HTTP errors instead of returning "No response".
      const base = endpoint.replace(/\/$/, '');
      const url = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'gpt-4',
          messages: [{ role: 'user', content: message }]
        })
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(`Remote AI request failed: ${response.status} ${response.statusText}${body ? ` — ${body.slice(0, 200)}` : ''}`);
      }

      const data = await response.json();
      return data.choices[0]?.message?.content || 'No response';
    }
  };
}