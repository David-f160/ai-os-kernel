/**
 * AI OS Boot Kernel - Bare Metal Bootstrap (LATENT MODULE)
 *
 * Not wired into the live server: only tests import this file
 * (verified 2026-12-14). Do not wire it into the live server without
 * review — it is a second, separate HTTP surface.
 *
 * Hardening applied 2026-12-14:
 * - Binds loopback by default (config.host, default '127.0.0.1')
 *   instead of all interfaces. Exposing it on a LAN requires an
 *   explicit host AND an apiKey.
 * - Auth is required by default whenever an apiKey is configured
 *   (config.requireAuth unset no longer means "open"); an explicit
 *   requireAuth:false is the only opt-out. /system/introspect always
 *   requires a valid key and fails closed (503) when no apiKey is
 *   configured. /health is minimal ({status:'ok'}) for unauthenticated
 *   callers; detail is only for authenticated ones.
 * - API keys are compared timing-safely (SHA-256 digests +
 *   timingSafeEqual) and accepted via x-api-key / Authorization:
 *   Bearer headers only — never from the request body.
 * - Request headers/secrets are never logged: access logging records
 *   timestamp, method, path, and whether auth passed. Nothing else.
 * - express.json() with a 64kb limit and JSON error handling (400 on
 *   malformed JSON, 413 on oversized bodies).
 * - Config is picked field-by-field; a spread of caller config can no
 *   longer silently override normalised values (bareMetal, host, ...).
 * - PrivacyAI privileges default to least-privilege (all false);
 *   grant explicitly via config.privacyPrivileges.
 * - checkSecureBoot reads the actual EFI SecureBoot variable and
 *   returns 'unknown' when it cannot tell, instead of claiming true
 *   because an efivars directory exists.
 * - shutdown() awaits server close (and is idempotent). It no longer
 *   triggers an "emergency lockdown" (firewall/process commands) on
 *   an ordinary shutdown.
 */

import { hardwareInfo, getRecommendedModel } from '../hardware/detector.js';
import { loadAIModel } from '../ai/loader.js';
import { PrivacyAI, SECURITY_LEVEL } from '../security/privacy-ai.js';
import express from 'express';
import * as fs from 'fs';
import { createHash, timingSafeEqual } from 'node:crypto';

const SECURE_BOOT_EFIVAR =
  '/sys/firmware/efi/efivars/SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c';

export class BootKernel {
  constructor(config = {}) {
    const cfg = config && typeof config === 'object' ? config : {};
    // Pick known fields explicitly — no `...config` spread that could
    // override the normalised values below.
    const port = Number.isInteger(cfg.port) && cfg.port >= 0 && cfg.port <= 65535
      ? cfg.port
      : 3000;
    this.config = {
      memoryReserved: cfg.memoryReserved || 512, // MB for AI
      securityLevel: cfg.securityLevel || SECURITY_LEVEL.ENHANCED,
      privacyMode: cfg.privacyMode || 'on',
      networkAccess: cfg.networkAccess || 'restricted',
      // Explicit flag set by the boot-image build. Never inferred from
      // the OS — only a literal `true` counts as bare metal.
      bareMetal: cfg.bareMetal === true,
      port, // 0 = ephemeral (tests)
      // Loopback by default; LAN exposure must be explicit.
      host: typeof cfg.host === 'string' && cfg.host ? cfg.host : '127.0.0.1',
      apiKey: typeof cfg.apiKey === 'string' && cfg.apiKey ? cfg.apiKey : null,
      // undefined = "required iff an apiKey is configured" (see
      // isAuthRequired). Only an explicit false opts out.
      requireAuth: cfg.requireAuth === true ? true : cfg.requireAuth === false ? false : undefined,
      offlineMode: cfg.offlineMode === true,
      allowRawDisk: cfg.allowRawDisk === true,
      privacyPrivileges: sanitizePrivileges(cfg.privacyPrivileges)
    };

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

  /** Auth is on by default when a key exists; explicit false opts out. */
  isAuthRequired() {
    if (this.config.requireAuth === true) return true;
    if (this.config.requireAuth === false) return false;
    return Boolean(this.config.apiKey);
  }

  /** Timing-safe check of the request's API key header. */
  isAuthorized(req) {
    if (!this.config.apiKey) return false;
    const headerKey = req.headers?.['x-api-key'];
    const authHeader = req.headers?.authorization;
    const bearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length)
      : null;
    const provided = typeof headerKey === 'string' && headerKey ? headerKey : bearer;
    if (!provided) return false;
    // Compare digests so timingSafeEqual always sees equal lengths
    // and the comparison leaks neither length nor prefix.
    const providedDigest = createHash('sha256').update(provided).digest();
    const expectedDigest = createHash('sha256').update(this.config.apiKey).digest();
    return timingSafeEqual(providedDigest, expectedDigest);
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

    const info = await hardwareInfo();
    const modelSpec = getRecommendedModel(info);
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

  /**
   * Honest secure-boot state: true/false only when the EFI SecureBoot
   * variable can actually be read (4 attribute bytes, then 1 = on,
   * 0 = off); 'unknown' everywhere else. The mere existence of an
   * efivars directory proves UEFI, not secure boot.
   */
  checkSecureBoot() {
    try {
      const data = fs.readFileSync(SECURE_BOOT_EFIVAR);
      if (data.length >= 5) {
        if (data[4] === 1) return true;
        if (data[4] === 0) return false;
      }
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async loadAIModels(hardwareInfo) {
    console.log('[BootKernel] Stage 2: Loading AI Models');

    try {
      this.bootState.aiModel = await loadAIModel(hardwareInfo);
      this.bootState.aiReady = true;
      console.log('[BootKernel] Main AI loaded (mock — no real model in boot kernel):', this.bootState.aiModel.model);
    } catch (e) {
      console.error('[BootKernel] Failed to load main AI:', e);
      this.bootState.aiModel = await loadAIModel({
        score: 20,
        cores: 2,
        ram: 4
      });
    }

    // Least privilege by default. The old code granted kernel/system/
    // network/files/processes all true unconditionally; nothing in
    // this module needs them. Grant explicitly via
    // config.privacyPrivileges if a future, reviewed path does.
    this.privacyAI.setPrivileges(this.config.privacyPrivileges);

    this.bootState.privacyEngaged = true;
    console.log('[BootKernel] Privacy AI security layer engaged');
  }

  async configureSystemAccess() {
    console.log('[BootKernel] Stage 3: Configuring System Access');

    const bareMetal = this.config.bareMetal === true || this.bootContext?.bareMetal === true;
    const accessConfig = {
      kernel: bareMetal,
      registry: bareMetal,
      // Descriptive only — this module does not actually grant OS
      // access. Default to no claimed access outside bare metal.
      processes: bareMetal,
      network: this.config.networkAccess === 'full',
      files: bareMetal,
      services: bareMetal,
      drivers: bareMetal,
      rawDisk: false, // Only if explicitly requested (and high-end, below)
      bootConfig: bareMetal,
      hiberfil: false, // Protected
      pagefile: false // Protected
    };

    const score = this.bootContext?.hardwareScore || 50;
    if (score >= 120) {
      this.bootState.systemAccess = 100;
      accessConfig.rawDisk = this.config.allowRawDisk === true;
    } else if (score >= 70) {
      this.bootState.systemAccess = 85;
    } else if (score >= 40) {
      this.bootState.systemAccess = 60;
    } else {
      this.bootState.systemAccess = 40;
    }

    this.accessConfig = accessConfig;
    console.log('[BootKernel] System access configured:', this.bootState.systemAccess, '%');
  }

  async initializeSecurity() {
    console.log('[BootKernel] Stage 4: Security Initialization');

    await this.privacyAI.initialize();
    this.bootState.securityActive = true;

    try {
      const scan = await this.privacyAI.scanProcesses();
      console.log('[BootKernel] Initial security scan:', scan);
    } catch (e) {
      console.log('[BootKernel] Security scan skipped (may not have OS access)');
    }

    try {
      const firewall = await this.privacyAI.configureFirewall({
        default: 'deny',
        allow: ['localhost', '127.0.0.1'],
        monitor: ['*.*.*.*']
      });
      if (firewall && firewall.applied === false) {
        console.log('[BootKernel] Firewall not applied:', firewall.message || 'not implemented');
      }
    } catch (e) {
      console.log('[BootKernel] Firewall configuration skipped (no OS firewall)');
    }

    console.log('[BootKernel] Security layer initialized');
  }

  async startAPIs() {
    console.log('[BootKernel] Stage 5: Starting APIs');
    if (this.server) return this.server;

    const { port, host } = this.config;
    if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost' && !this.config.apiKey) {
      // Fail closed: never expose this surface beyond loopback keyless.
      throw new Error(
        `[BootKernel] Refusing to bind non-loopback host ${host} without an apiKey`
      );
    }
    if (!this.isAuthRequired()) {
      console.warn(
        '[BootKernel] WARNING: API auth is OFF (no apiKey configured or ' +
        'requireAuth:false). Binding', host, 'only — do not expose this port.'
      );
    }

    this.app = express();
    this.app.disable('x-powered-by');

    // JSON bodies, bounded, with honest errors instead of HTML stack pages.
    this.app.use(express.json({ limit: '64kb' }));
    this.app.use((err, req, res, next) => {
      if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Request body too large' });
      }
      if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
        return res.status(400).json({ error: 'Invalid JSON body' });
      }
      return next(err);
    });

    // Register all routes BEFORE listening.
    this.app.use('/api', this.securityMiddleware());
    this.app.use('/api', this.routes());

    // Health: minimal for unauthenticated callers; detail only when
    // authenticated (or when auth is deliberately off on loopback).
    this.app.get('/health', (req, res) => {
      if (this.isAuthRequired() && !this.isAuthorized(req)) {
        return res.json({ status: 'ok' });
      }
      return res.json({
        status: 'running',
        bootTime: this.bootState.bootTime,
        systemAccess: this.bootState.systemAccess,
        aiReady: this.bootState.aiReady,
        security: this.bootState.securityActive
      });
    });

    // System introspection: always requires a valid API key (503 when
    // none is configured — fail closed), plus the privacy check.
    this.app.get('/system/introspect', this.authMiddleware({ always: true }), async (req, res) => {
      const privacyCheck = await this.privacyAI.evaluatePrivacy('introspection', 'system');
      if (!privacyCheck.approved) {
        return res.status(403).json({ error: 'Privacy violation' });
      }
      return res.json({
        hardware: this.bootContext,
        access: this.accessConfig,
        security: this.privacyAI.getStatus()
      });
    });

    this.server = await new Promise((resolvePromise, rejectPromise) => {
      const server = this.app.listen(port, host, () => {
        const address = server.address();
        console.log(
          `[BootKernel] API server started on http://${host}:${address.port} ` +
          `(auth ${this.isAuthRequired() ? 'required' : 'OFF'})`
        );
        resolvePromise(server);
      });
      server.once('error', rejectPromise);
    });
    return this.server;
  }

  /**
   * Auth + access logging. With { always: true } a valid key is
   * required even if requireAuth was explicitly disabled; without a
   * configured key that fails closed with 503.
   * Logs NEVER include headers, query strings, or bodies.
   */
  authMiddleware({ always = false } = {}) {
    return (req, res, next) => {
      const required = always || this.isAuthRequired();
      const authorized = this.isAuthorized(req);
      this.privacyAI.logAccess({
        timestamp: Date.now(),
        method: req.method,
        path: req.path,
        authenticated: authorized
      });
      if (!required) return next();
      if (!this.config.apiKey) {
        return res.status(503).json({
          error: 'Authentication is required but no apiKey is configured on the server'
        });
      }
      if (!authorized) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      return next();
    };
  }

  securityMiddleware() {
    return this.authMiddleware();
  }

  routes() {
    return (req, res, next) => {
      // No /api routes are implemented in the boot kernel yet; fall
      // through to Express's 404 rather than pretending otherwise.
      next();
    };
  }

  getStatus() {
    return {
      ...this.bootState,
      hardware: this.bootContext,
      accessLevel: this.bootState.systemAccess,
      privacyEngaged: this.bootState.privacyEngaged
    };
  }

  /**
   * Shutdown and cleanup. Awaits the HTTP server actually closing;
   * safe to call more than once. Ordinary shutdown does NOT run an
   * emergency lockdown (no firewall/process commands).
   */
  async shutdown() {
    console.log('[BootKernel] Shutting down...');
    if (this.server) {
      const server = this.server;
      this.server = null;
      await new Promise(resolvePromise => {
        server.close(() => resolvePromise());
        // Don't hang forever on idle keep-alive sockets.
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      });
    }
    this.bootState.initialized = false;
    this.bootState.securityActive = false;
    console.log('[BootKernel] Shutdown complete');
  }
}

function sanitizePrivileges(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    kernel: src.kernel === true,
    system: src.system === true,
    network: src.network === true,
    files: src.files === true,
    processes: src.processes === true
  };
}

/**
 * Main boot function - entry point for bare metal boot
 */
export async function bootAIOS(config = {}) {
  const bootKernel = new BootKernel(config);

  const onSignal = async () => {
    await bootKernel.shutdown();
    process.exit(0);
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);

  return await bootKernel.boot();
}

export default BootKernel;
