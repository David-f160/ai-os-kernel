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
import { createHybridEngine } from '../ai/hybrid.js';
import { initNetwork } from '../network/manager.js';
import { createMusicLibrary, musicDirFromEnv } from '../music/library.js';
import { initAPI } from './api.js';
import { pluginManager } from '../plugins/index.js';
import KeyManager from '../security/key-manager.js';
import { PrivacyAI, SECURITY_LEVEL } from '../security/privacy-ai.js';
import { ThemeManager } from '../ui/themes.js';
import { LayoutManager } from '../ui/layout.js';
import { PanelManager } from '../ui/panels.js';
import { PerformanceManager } from '../ui/performance.js';

const app = express();
const PORT = process.env.AI_OS_PORT || 3000;
// Loopback only by default: first-run bootstrap leaves key endpoints
// open until a key is set, so the API must not be LAN-visible unless
// the user explicitly opts in with AI_OS_HOST=0.0.0.0.
const HOST = process.env.AI_OS_HOST || '127.0.0.1';

// System state
let systemState = {
  ai: null,
  network: null,
  hardware: null,
  apiKey: null,
  keyManager: null,
  privacyAI: null,
  themeManager: null,
  layoutManager: null,
  panelManager: null,
  performanceManager: null,
  musicLibrary: null,
  games: []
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

    // 2. Initialize API key manager — required; fail loudly if the
    // master passphrase (AI_OS_MASTER_KEY) is not configured, instead of
    // booting with key management silently disabled. Keys and privacy
    // come up BEFORE the AI engine, because the hybrid engine needs
    // both to decide whether a prompt may go to the cloud.
    console.log('\n🔑 Initializing API key manager...');
    systemState.keyManager = new KeyManager();
    await systemState.keyManager.initialize();

    // 2.5 Initialize privacy AI security layer
    console.log('\n🛡️ Initializing privacy AI...');
    systemState.privacyAI = new PrivacyAI({
      level: SECURITY_LEVEL.ENHANCED,
      encryptionKey: process.env.AI_OS_ENCRYPTION_KEY || null,
      multiKeyManager: systemState.keyManager
    });
    await systemState.privacyAI.initialize();

    // 3. Initialize hybrid AI engine (local Ollama + cloud when safe).
    // Mode from AI_OS_MODE: 'hybrid' (default), 'local', or 'cloud'.
    console.log('\n🧠 Initializing hybrid AI engine...');
    systemState.ai = await createHybridEngine({
      keyManager: systemState.keyManager,
      privacyAI: systemState.privacyAI
    });
    const aiInfo = systemState.ai.getInfo();
    console.log(`   Model: ${aiInfo.model}`);
    console.log(`   Type: ${aiInfo.type}`);
    console.log(`   Size: ${aiInfo.size ? aiInfo.size + ' MB' : 'n/a'}`);
    console.log(`   Backend: ${aiInfo.backend}${aiInfo.backend === 'ollama' ? ` (${aiInfo.host})` : aiInfo.backend === 'cloud' ? '' : ' — start Ollama for real local answers'}`);
    console.log(`   Mode: ${aiInfo.mode}${aiInfo.cloudConfigured ? ` — cloud ready via ${aiInfo.cloudProvider} (${aiInfo.cloudModel})` : ' — no cloud key configured'}`);

    // 4. Initialize networking
    console.log('\n📶 Initializing network...');
    systemState.network = await initNetwork();
    // Music is scanned lazily when the widget asks (no boot lag);
    // AI_OS_MUSIC_DIR overrides the default ~/Music folder.
    systemState.musicLibrary = createMusicLibrary();
    console.log(`   Music folder: ${musicDirFromEnv().source === 'AI_OS_MUSIC_DIR' ? 'from AI_OS_MUSIC_DIR' : '~/Music (default)'} — scanned when the Music widget loads`);

    // 4.5 Customization — themes + layout, restored from the user's
    // saved choices (or the shipped defaults on a first boot).
    console.log('\n🎨 Loading themes and layout...');
    systemState.themeManager = new ThemeManager();
    systemState.layoutManager = new LayoutManager();
    const currentTheme = systemState.themeManager.getCurrentTheme();
    const layout = systemState.layoutManager.getLayout();
    console.log(`   Theme: ${currentTheme.name} (${currentTheme.id})`);
    console.log(`   Layout: ${layout.widgets.length} widget(s) on screen`);

    // 4.6 Custom panels + performance profile, restored from the user's
    // saved panels (or none on a first boot).
    console.log('\n🧩 Loading custom panels and performance profile...');
    systemState.panelManager = new PanelManager();
    systemState.performanceManager = new PerformanceManager();
    const panels = systemState.panelManager.listPanels();
    const profile = systemState.performanceManager.getProfile();
    console.log(`   Panels: ${panels.length} custom panel(s)`);
    console.log(`   Performance: lightweight ${profile.lightweight ? 'on' : 'off'}`);

    // 5. Initialize plugins (manager calls setup() before initialize())
    console.log('\n🔌 Initializing plugins...');
    const pluginResults = await pluginManager.initialize(systemState);
    const initializedPlugins = pluginResults.filter(r => r.success).map(r => r.name);
    console.log(`   ${initializedPlugins.length} plugin(s) initialized: ${initializedPlugins.join(', ')}`);

    // 6. Initialize API server
    console.log('\n🌐 Starting API server...');
    initAPI(app, systemState);

    // Start server. The ready banner is the first-run UX on a normal
    // install: where the dashboard is, whether the AI is real or the
    // labelled demo, and how to stop — not just "server running".
    app.listen(PORT, HOST, () => {
      const info = systemState.ai.getInfo();
      console.log('\n==============================================================');
      console.log('✅ AI OS is ready.');
      if (HOST === '0.0.0.0') {
        console.log(`   Dashboard: http://<this-PC's-LAN-IP>:${PORT}/  (from your phone/laptop)`);
        console.log(`              http://127.0.0.1:${PORT}/  (on this PC)`);
        console.log('   ⚠️  Reachable from your whole network — trusted networks only,');
        console.log('      and add your API key promptly (see BOOT.md).');
      } else {
        console.log(`   Dashboard: http://${HOST}:${PORT}/  — open it in your browser`);
      }
      if (info.cloudConfigured) {
        console.log(`   AI: cloud key saved (${info.cloudProvider}) — rotation, then local fallback.`);
      } else if (info.backend === 'ollama') {
        console.log('   AI: local (Ollama) — real answers, on this PC.');
      } else if (info.backend === 'cloud') {
        console.log('   AI: cloud — real answers via your saved key.');
      } else {
        console.log('   AI: Demo AI (mock) — no real model yet, replies say so.');
        console.log('       For real answers add a free key in the dashboard API Keys');
        console.log('       widget (OpenRouter/Groq, no card), or start Ollama.');
      }
      console.log('   Stop: Ctrl+C');
      console.log('==============================================================');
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