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
import { initNetwork } from '../network/manager.js';
import { loadAIModel } from '../ai/loader.js';
import { initAPI } from './api.js';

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

    // 2. Load appropriate AI model
    console.log('\n🧠 Loading AI model...');
    systemState.ai = await loadAIModel(systemState.hardware);
    console.log(`   Model: ${systemState.ai.model}`);
    console.log(`   Size: ${systemState.ai.size} MB`);

    // 3. Initialize networking
    console.log('\n📶 Initializing network...');
    systemState.network = await initNetwork();

    // 4. Initialize API server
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
  process.exit(0);
});

// Start the kernel
initialize();

export { systemState };