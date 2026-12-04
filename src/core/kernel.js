/**
 * AI OS Kernel - Main entry point
 *
 * This is the core of the AI-powered operating system that:
 * - Detects hardware capabilities
 * - Selects appropriate AI model
 * - Initializes networking (WiFi)
 * - Starts the AI controller
 */

import express from 'express';
import { hardwareInfo } from '../hardware/detector.js';
import { createAIEngine } from '../ai/inference.js';
import { initNetwork } from '../network/manager.js';
import { initAPI } from './api.js';
import { pluginManager } from '../plugins/index.js';

const app = express();
const PORT = process.env.AI_OS_PORT || 3000;

// System state
let systemState = {
  ai: null,
  network: null,
  hardware: null,
  apiKey: null
};

async function initialize() {
  console.log('🤖 AI OS Kernel Starting...');
  console.log('=============================');

  try {
    // 1. Detect hardware
    console.log('🔍 Detecting hardware...');
    systemState.hardware = await hardwareInfo();
    console.log(`   CPU: ${systemState.hardware.cpu}`);
    console.log(`   RAM: ${systemState.hardware.ram} GB`);
    console.log(`   Storage: ${systemState.hardware.storage} GB`);
    console.log(`   GPU: ${systemState.hardware.gpu || 'None'}`);

    // 2. Initialize local AI inference engine
    console.log('\n🧠 Initializing local AI inference engine...');
    systemState.ai = await createAIEngine();
    const aiInfo = systemState.ai.getInfo();
    console.log(`   Model: ${aiInfo.model}`);
    console.log(`   Type: ${aiInfo.type}`);
    console.log(`   Size: ${aiInfo.size} MB`);

    // 3. Initialize networking
    console.log('\n📶 Initializing network...');
    systemState.network = await initNetwork();

    // 4. Initialize plugins
    console.log('\n🔌 Initializing plugins...');
    const pluginResults = await pluginManager.initialize();
    const initializedPlugins = pluginResults.filter(r => r.success).map(r => r.name);
    console.log(`   ${initializedPlugins.length} plugin(s) initialized: ${initializedPlugins.join(', ')}`);

    // 5. Initialize API server
    console.log('\n🌐 Starting API server...');
    initAPI(app, systemState);

    // Start server
    app.listen(PORT, () => {
      console.log(`\n✅ AI OS Kernel running on port ${PORT}`);
      console.log('🚀 Ready to accept API key connections');
    });

  } catch (error) {
    console.error('❌ Failed to start AI OS Kernel:', error.message);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('\n🛑 Shutting down AI OS Kernel...');
  if (systemState.ai && systemState.ai.cleanup) {
    systemState.ai.cleanup();
  }
  pluginManager.cleanup();
  process.exit(0);
});

// Start the kernel
initialize();

export { systemState };