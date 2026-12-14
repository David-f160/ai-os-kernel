/**
 * AI OS Boot Kernel - Bare Metal Bootstrap
 * Enables AI OS to boot without a traditional OS
 * With maximum system access and privacy protection
 */

import { hardwareInfo, getRecommendedModel } from '../hardware/detector.js';
import { loadAIModel } from '../ai/loader.js';
import { PrivacyAI, SECURITY_LEVEL } from '../security/privacy-ai.js';
import express from 'express';
import * as fs from 'fs';
import * as path from 'path';

export class BootKernel {
  constructor(config = {}) {
    this.config = {
      memoryReserved: config.memoryReserved || 512, // MB for AI
      securityLevel: config.securityLevel || SECURITY_LEVEL.ENHANCED,
      privacyMode: config.privacyMode || 'on',
      networkAccess: config.networkAccess || 'restricted',
      // Explicit flag set by the boot-image build. Never inferred from
      // the OS — the old heuristic (platform !== 'win32' || no C:\Windows)
      // was true on essentially every machine.
      bareMetal: config.bareMetal === true,
      port: config.port || 3000,
      ...config
    };
    // Normalise: only a literal `true` counts as bare metal.
    this.config.bareMetal = this.config.bareMetal === true;

    this.privacyAI = new PrivacyAI({
      level: this.config.securityLevel,
      apiKey: this.config.apiKey,
      localModel: this.config.offlineMode ? 'phi-2' : null
    });

    this.bootState = {
      initialized: false,
      aiReady: false,
      securityActive: false,
      privacyEngaged: false,
      aiModel: null,
      systemAccess: 0, // 0-100 scale
      bootTime: null
    };

    // Will be set during boot
    this.bootContext = null;
    this.accessConfig = null;
    this.app = null;
    this.server = null;
  }

  async boot() {
    console.log('[BootKernel] Initializing AI OS Boot Sequence...');
    this.bootState.bootTime = Date.now();

    // Stage 1: Hardware assessment
    const hwInfo = await this.detectHardware();

    // Stage 2: Load AI models (both main and privacy)
    await this.loadAIModels(hwInfo);

    // Stage 3: Configure system access
    await this.configureSystemAccess();

    // Stage 4: Start security layer
    await this.initializeSecurity();

    // Stage 5: Expose APIs
    await this.startAPIs();

    this.bootState.initialized = true;
    console.log('[BootKernel] Boot complete - AI OS is running with',
                this.bootState.systemAccess, '% system access');

    return this.bootState;
  }

  async detectHardware() {
    console.log('[BootKernel] Stage 1: Hardware Detection');

    // Get hardware info
    const info = await hardwareInfo();

    // Calculate AI model capacity
    const modelSpec = getRecommendedModel(info);

    // Assess boot environment — explicit config flag only (see constructor).
    const isBareMetal = this.config.bareMetal === true;

    this.bootContext = {
      bareMetal: isBareMetal,
      hardwareScore: info.score,
      cores: info.cores,
      ram: info.ram,
      model: modelSpec.model,
      secureBoot: this.checkSecureBoot()
    };

    console.log('[BootKernel] Hardware detected:', this.bootContext);
    return info;
  }

  checkSecureBoot() {
    try {
      // Check for secure boot indicators (Linux/Unix style)
      if (fs.existsSync('/sys/firmware/efi/efivars')) {
        return true;
      }
      // Windows UEFI check would go here
      return false;
    } catch {
      return false;
    }
  }

  async loadAIModels(hardwareInfo) {
    console.log('[BootKernel] Stage 2: Loading AI Models');

    // Load main AI model
    try {
      this.bootState.aiModel = await loadAIModel(hardwareInfo);
      this.bootState.aiReady = true;
      console.log('[BootKernel] Main AI loaded (mock — no real model in boot kernel):', this.bootState.aiModel.model);
    } catch (e) {
      console.error('[BootKernel] Failed to load main AI:', e);
      // Fallback to smaller model
      this.bootState.aiModel = await loadAIModel({
        score: 20,
        cores: 2,
        ram: 4
      });
    }

    // Initialize privacy AI with highest permission level
    this.privacyAI.setPrivileges({
      kernel: true,
      system: true,
      network: true,
      files: true,
      processes: true
    });

    this.bootState.privacyEngaged = true;
    console.log('[BootKernel] Privacy AI security layer engaged');
  }

  async configureSystemAccess() {
    console.log('[BootKernel] Stage 3: Configuring System Access');

    const accessConfig = {
      kernel: this.config.bareMetal || this.bootContext?.bareMetal,
      registry: this.config.bareMetal || this.bootContext?.bareMetal,
      processes: true,
      network: this.config.networkAccess === 'full',
      files: true,
      services: true,
      drivers: this.config.bareMetal || this.bootContext?.bareMetal,

      // Advanced access permissions
      rawDisk: false, // Only if explicitly requested
      bootConfig: this.config.bareMetal || this.bootContext?.bareMetal,
      hiberfil: false, // Protected
      pagefile: false, // Protected
    };

    // Set access level based on hardware
    const score = this.bootContext?.hardwareScore || 50;
    if (score >= 120) {
      // High-end system - full access
      this.bootState.systemAccess = 100;
      accessConfig.rawDisk = this.config.allowRawDisk || false;
    } else if (score >= 70) {
      // Mid-range system - high access
      this.bootState.systemAccess = 85;
    } else if (score >= 40) {
      // Low-end system - medium access
      this.bootState.systemAccess = 60;
    } else {
      // Minimal system - limited access for stability
      this.bootState.systemAccess = 40;
    }

    this.accessConfig = accessConfig;
    console.log('[BootKernel] System access configured:', this.bootState.systemAccess, '%');
  }

  async initializeSecurity() {
    console.log('[BootKernel] Stage 4: Security Initialization');

    // Start privacy monitoring
    await this.privacyAI.initialize();
    this.bootState.securityActive = true;

    // Run initial security scan (may fail in non-OS environment)
    try {
      const scan = await this.privacyAI.scanProcesses();
      console.log('[BootKernel] Initial security scan:', scan);
    } catch (e) {
      console.log('[BootKernel] Security scan skipped (may not have OS access)');
    }

    // Configure firewall (skip if no OS firewall available)
    try {
      await this.privacyAI.configureFirewall({
        default: 'deny',
        allow: ['localhost', '127.0.0.1'],
        monitor: ['*.*.*.*'] // Monitor all external
      });
    } catch (e) {
      console.log('[BootKernel] Firewall configuration skipped (no OS firewall)');
    }

    console.log('[BootKernel] Security layer initialized');
  }

  async startAPIs() {
    console.log('[BootKernel] Stage 5: Starting APIs');

    const port = this.config.port || 3000;
    this.app = express();

    // Register all routes BEFORE listening, so no request can arrive
    // before the handlers exist.
    this.app.use('/api', this.securityMiddleware());
    this.app.use('/api', this.routes());

    // Health check endpoint
    this.app.get('/health', (req, res) => {
      res.json({
        status: 'running',
        bootTime: this.bootState.bootTime,
        systemAccess: this.bootState.systemAccess,
        aiReady: this.bootState.aiReady,
        security: this.bootState.securityActive
      });
    });

    // System introspection endpoint (secured by Privacy AI)
    this.app.get('/system/introspect', async (req, res) => {
      const privacyCheck = await this.privacyAI.evaluatePrivacy('introspection', 'system');
      if (!privacyCheck.approved) {
        return res.status(403).json({ error: 'Privacy violation' });
      }

      res.json({
        hardware: this.bootContext,
        access: this.accessConfig,
        security: this.privacyAI.getStatus()
      });
    });

    this.server = this.app.listen(port, () => {
      console.log(`[BootKernel] API server started on port ${port}`);
    });
  }

  securityMiddleware() {
    return (req, res, next) => {
      // Apply privacy AI checks
      const apiKey = req.headers['x-api-key'] || req.body?.apiKey;

      if (this.config.requireAuth && apiKey !== this.config.apiKey) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Log access
      this.privacyAI.logAccess({
        timestamp: Date.now(),
        method: req.method,
        path: req.path,
        headers: req.headers
      });

      next();
    };
  }

  routes() {
    return (req, res, next) => {
      // Additional route-level security
      next();
    };
  }

  /**
   * Get current boot status
   */
  getStatus() {
    return {
      ...this.bootState,
      hardware: this.bootContext,
      accessLevel: this.bootState.systemAccess,
      privacyEngaged: this.bootState.privacyEngaged
    };
  }

  /**
   * Shutdown and cleanup
   */
  async shutdown() {
    console.log('[BootKernel] Shutting down...');

    if (this.server) {
      this.server.close();
    }

    await this.privacyAI.emergencyLockdown('Shutdown initiated');

    console.log('[BootKernel] Shutdown complete');
  }
}

/**
 * Main boot function - entry point for bare metal boot
 */
export async function bootAIOS(config = {}) {
  const bootKernel = new BootKernel(config);

  process.on('SIGTERM', async () => {
    await bootKernel.shutdown();
    process.exit(0);
  });

  process.on('SIGINT', async () => {
    await bootKernel.shutdown();
    process.exit(0);
  });

  return await bootKernel.boot();
}

export default BootKernel;