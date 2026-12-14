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
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { configsDir, writeJsonAtomic } from './config-paths.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { personalize, PRESETS } from '../personalization/personalizer.js';
import { hardwareInfo } from '../hardware/detector.js';
import { PROVIDERS } from '../security/key-manager.js';
import { ThemeManager, themeContrastWarnings, themeToCssVars } from '../ui/themes.js';
import { WallpaperManager } from '../ui/wallpaper.js';
import { LayoutManager, WIDGETS } from '../ui/layout.js';
import { parseRestyle, applyRestyle } from '../ui/restyle.js';
import { parsePanelRequest, buildPanelFromRequest } from '../ui/panel-intent.js';
import { PanelManager, runPanelAction } from '../ui/panels.js';
import { PerformanceManager } from '../ui/performance.js';
import { scanGames, launchGame } from '../games/games.js';
import { createNetworkManager, validateSsid, validateWifiPassword } from '../network/manager.js';
import { createMusicLibrary, streamTrack } from '../music/library.js';
import { createCommandService, listCommands, getCommand, commandRequiresConfirmation } from '../commands/registry.js';
import { parseCommandIntent } from '../commands/intent.js';
import { RemindersStore } from '../reminders/store.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function secretEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a); const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Rate limits (per remote address, fixed window, in-memory).
 *
 * This is a loopback-first local OS, so limits are sized for one
 * person at a dashboard, not a public API: key management and chat
 * are strict (they guard credentials and spend cloud/local-model
 * quota), other mutations are moderate, and dashboard reads are
 * generous so polling/refresh bursts never break normal use.
 * Failed auth is counted separately: after `authFailMax` failures
 * in `authFailWindowMs`, state-changing requests (and key-list
 * reads, the other key-guessing oracle) get 429 until the window
 * resets — plain dashboard reads stay up. A successful auth clears
 * the failure count, so the owner's own typos don't lock them out.
 *
 * Overrides (read once per initAPI call):
 *   AI_OS_RATE_LIMIT=off                 disable all rate limiting
 *   AI_OS_RATE_LIMIT_WINDOW_MS           window for the buckets below
 *   AI_OS_RATE_LIMIT_SENSITIVE_MAX       POST /api/key, /api/keys*
 *   AI_OS_RATE_LIMIT_CHAT_MAX            POST /api/chat
 *   AI_OS_RATE_LIMIT_MUTATION_MAX        other mutations + game/wifi scans
 *   AI_OS_RATE_LIMIT_READ_MAX            other GETs
 *   AI_OS_RATE_LIMIT_AUTH_FAIL_MAX       failed-auth lockout threshold
 *   AI_OS_RATE_LIMIT_AUTH_FAIL_WINDOW_MS failed-auth window
 * A bucket max of 0 disables that bucket.
 */
export const RATE_LIMIT_DEFAULTS = {
  windowMs: 60_000,
  sensitiveMax: 20,
  chatMax: 30,
  mutationMax: 120,
  readMax: 1200,
  authFailMax: 20,
  authFailWindowMs: 5 * 60_000
};

/** Generous chat cap: long pastes work, quota-burning blobs don't. */
export const MAX_CHAT_MESSAGE_CHARS = 16_000;

function envNonNegativeInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function initAPI(app, systemState) {
  app.disable('x-powered-by');
  // DNS-rebinding guard: a website whose domain rebinds to 127.0.0.1
  // arrives with its own hostname in Host. Only localhost / IP-literal
  // hosts are accepted (LAN access by IP still works when opted in).
  app.use((req, res, next) => {
    const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
    if (host && host !== 'localhost' && !isIp) {
      return res.status(403).json({ error: 'Forbidden host' });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Rate limiting — see RATE_LIMIT_DEFAULTS. State is per initAPI
  // call (the kernel calls it once); static dashboard files are
  // exempt, only /api/ traffic is counted.
  const rateLimitOff = /^(off|0|false|disabled)$/i.test(process.env.AI_OS_RATE_LIMIT || '');
  const rl = {
    windowMs: Math.max(1, envNonNegativeInt('AI_OS_RATE_LIMIT_WINDOW_MS', RATE_LIMIT_DEFAULTS.windowMs)),
    sensitiveMax: envNonNegativeInt('AI_OS_RATE_LIMIT_SENSITIVE_MAX', RATE_LIMIT_DEFAULTS.sensitiveMax),
    chatMax: envNonNegativeInt('AI_OS_RATE_LIMIT_CHAT_MAX', RATE_LIMIT_DEFAULTS.chatMax),
    mutationMax: envNonNegativeInt('AI_OS_RATE_LIMIT_MUTATION_MAX', RATE_LIMIT_DEFAULTS.mutationMax),
    readMax: envNonNegativeInt('AI_OS_RATE_LIMIT_READ_MAX', RATE_LIMIT_DEFAULTS.readMax),
    authFailMax: envNonNegativeInt('AI_OS_RATE_LIMIT_AUTH_FAIL_MAX', RATE_LIMIT_DEFAULTS.authFailMax),
    authFailWindowMs: Math.max(1, envNonNegativeInt('AI_OS_RATE_LIMIT_AUTH_FAIL_WINDOW_MS', RATE_LIMIT_DEFAULTS.authFailWindowMs))
  };
  const buckets = new Map();
  function clientKey(req) {
    return String(req.socket?.remoteAddress || req.ip || 'unknown').replace(/^::ffff:/, '');
  }
  // Count one hit; returns retry-after seconds when over the limit.
  function bucketHit(name, ip, max, windowMs) {
    if (rateLimitOff || max === 0) return 0;
    const now = Date.now();
    const key = `${name}:${ip}`;
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
      // Bound memory if many distinct addresses show up (LAN mode).
      if (buckets.size > 4096) {
        for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
      }
    }
    entry.count += 1;
    return entry.count > max ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0;
  }
  // Retry-after seconds if this bucket is already at its limit.
  function bucketPeek(name, ip, max) {
    if (rateLimitOff || max === 0) return 0;
    const entry = buckets.get(`${name}:${ip}`);
    if (!entry) return 0;
    const now = Date.now();
    if (entry.resetAt <= now) {
      buckets.delete(`${name}:${ip}`);
      return 0;
    }
    return entry.count >= max ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0;
  }
  function recordAuthFailure(req) {
    bucketHit('auth-fail', clientKey(req), rl.authFailMax, rl.authFailWindowMs);
  }
  function clearAuthFailures(req) {
    buckets.delete(`auth-fail:${clientKey(req)}`);
  }
  function send429(res, retryAfterSeconds) {
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      error: `Too many requests — try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}`,
      retryAfterSeconds
    });
  }
  // GETs that reveal this PC (hardware, WiFi networks/IP, music
  // library, installed games, custom panels) require auth once a
  // key exists — see the inventory comment at the routes below.
  // They also count against the stricter mutation bucket and the
  // failed-auth lockout, like key-list reads: each is a
  // key-guessing oracle once auth is on.
  const SENSITIVE_GET_PATHS = new Set([
    '/api/hardware', '/api/wifi/status', '/api/wifi/scan',
    '/api/music', '/api/games', '/api/panels',
    // Permission switches + recent command activity reveal what
    // the AI may do and has done on this PC.
    '/api/permissions', '/api/reminders'
  ]);
  app.use((req, res, next) => {
    if (rateLimitOff || !req.path.startsWith('/api/')) return next();
    const ip = clientKey(req);
    const isRead = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
    const isKeyPath = req.path === '/api/key' || req.path === '/api/keys' ||
      req.path.startsWith('/api/keys/') || req.path === '/api/providers' ||
      (isRead && SENSITIVE_GET_PATHS.has(req.path));
    // Failed-auth lockout: blocks mutations and key-list reads (the
    // key-guessing oracles) but leaves dashboard polling reads up.
    if (!isRead || isKeyPath) {
      const retry = bucketPeek('auth-fail', ip, rl.authFailMax);
      if (retry) return send429(res, retry);
    }
    let bucket;
    let max;
    if (isKeyPath && !isRead) {
      bucket = 'sensitive'; max = rl.sensitiveMax;
    } else if (req.path === '/api/chat' && req.method === 'POST') {
      bucket = 'chat'; max = rl.chatMax;
    } else if (isRead && !isKeyPath && req.path !== '/api/games' && req.path !== '/api/wifi/scan' && req.path !== '/api/music') {
      bucket = 'read'; max = rl.readMax;
    } else {
      // Other mutations, key-list reads (the dashboard loads them on
      // refresh, so they can't be as strict as key writes), and the
      // filesystem-scanning GETs.
      bucket = 'mutation'; max = rl.mutationMax;
    }
    const retry = bucketHit(bucket, ip, max, rl.windowMs);
    if (retry) return send429(res, retry);
    return next();
  });

  const jsonBody = express.json({ limit: '256kb' });
  app.use((req, res, next) => {
    // The wallpaper upload route parses its own, larger body (see
    // POST /api/wallpaper); every other route keeps the small cap.
    if (req.method === 'POST' && req.path === '/api/wallpaper') return next();
    return jsonBody(req, res, next);
  });
  // Body-parser failures (malformed JSON, oversized payload) must be
  // clean JSON errors — never Express's HTML stack-trace page, which
  // leaks local file paths.
  app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large' || err instanceof SyntaxError)) {
      const status = err.type === 'entity.too.large' ? 413 : 400;
      return res.status(status).json({ error: status === 413 ? 'Request body too large' : 'Malformed JSON body' });
    }
    return next(err);
  });

  // Customization managers — the kernel creates them; if this API is
  // started standalone, fall back to fresh instances so the endpoints
  // still work instead of crashing.
  const themeManager = systemState.themeManager || (systemState.themeManager = new ThemeManager());
  const layoutManager = systemState.layoutManager || (systemState.layoutManager = new LayoutManager());
  const panelManager = systemState.panelManager || (systemState.panelManager = new PanelManager());
  const performanceManager = systemState.performanceManager || (systemState.performanceManager = new PerformanceManager());
  const wallpaperManager = systemState.wallpaperManager ||
    (systemState.wallpaperManager = new WallpaperManager({ baseDir: themeManager.baseDir }));

  // Bootstrap (open API before first key) must happen only once,
  // ever: deleting the last key or restarting must not reopen it.
  // A persisted flag + a hashed copy of the single key (never the
  // key itself) live in configs/.
  const setupFlagPath = join(configsDir(), '.setup-complete.json');
  const singleKeyHashPath = join(configsDir(), '.single-key.json');
  function setupCompleted() {
    return existsSync(setupFlagPath);
  }
  function markSetupCompleted() {
    try { writeJsonAtomic(setupFlagPath, { completedAt: new Date().toISOString() }); } catch { /* best effort */ }
  }
  function singleKeyHash() {
    try {
      // Read on auth checks — never parse an unbounded file per request.
      if (statSync(singleKeyHashPath).size > 4096) return null;
      return JSON.parse(readFileSync(singleKeyHashPath, 'utf8'))?.sha256 || null;
    } catch { return null; }
  }
  function matchesSingleKey(presented) {
    if (typeof presented !== 'string' || !presented) return false;
    if (systemState.apiKey && secretEquals(presented, systemState.apiKey)) return true;
    const hash = singleKeyHash();
    if (!hash) return false;
    return secretEquals(createHash('sha256').update(presented).digest('hex'), hash);
  }

  // Command-service test hooks (execFile/platform/clock/file paths/
  // launch+scan stubs). Production leaves this unset; the kernel
  // does not need to pass anything.
  const commandOptions = systemState.commandOptions || {};
  const scanGamesFn = commandOptions.scanGames || scanGames;

  /** The live OS pieces a panel button's action needs. */
  function panelContext() {
    return {
      themeManager,
      layoutManager,
      ai: systemState.ai,
      performance: performanceManager,
      refreshGames: () => {
        const result = scanGamesFn();
        systemState.games = result.games;
        return result;
      }
    };
  }

  /**
   * Build+store a panel from a plain-words request. Shared by the
   * chat pipeline and the dashboard-create-panel command so panel
   * creation has exactly one implementation. Returns
   * { ok, message, panel? } — message is safe to audit (it never
   * echoes the request text).
   */
  function createPanelFromRequest(message) {
    const existingIds = panelManager.listPanels().map((p) => p.id);
    const { panel, skipped } = buildPanelFromRequest(message, existingIds);
    const skippedNote = skipped.length > 0
      ? ` I could not add buttons for: ${skipped.join(', ')} — panel buttons can only do the listed safe actions.`
      : '';
    if (panel.buttons.length === 0) {
      return {
        ok: false,
        message: `I could not make a panel from that — I did not recognise any buttons I am allowed to make.${skippedNote} Try "make me a panel with buttons for dark mode and games first".`
      };
    }
    let created;
    try {
      created = panelManager.createPanel(panel);
    } catch (error) {
      // e.g. the panel count cap — say so plainly, don't 500.
      return { ok: false, message: `I could not make that panel: ${error.message}` };
    }
    try { layoutManager.addPanelWidget(created.id); } catch { /* already on screen */ }
    const buttonList = created.buttons.map((b) => b.label).join(', ');
    return {
      ok: true,
      message: `Made a panel "${created.title}" with ${created.buttons.length} button(s): ${buttonList}.${skippedNote}`,
      panel: created
    };
  }

  // Serve the widget dashboard from the kernel itself, so the look
  // you pick is the look you get at http://localhost:3000/.
  // The dashboard is one ~76 KB HTML file; gzipped it is ~17 KB.
  // Compress once and cache in memory (keyed by mtime+size, so an
  // edited dashboard is picked up) instead of adding a compression
  // dependency or re-compressing per request on a weak PC. API JSON
  // is tiny and stays uncompressed — CPU there buys nothing.
  // Cache-Control: no-cache + ETag means reloads revalidate cheaply
  // (304, no body) but never serve a stale dashboard after an update.
  const dashboardPath = join(__dirname, '..', 'ui', 'dashboard.html');
  let dashboardCache = null;
  function dashboardPayload() {
    const stat = statSync(dashboardPath);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (!dashboardCache || dashboardCache.stamp !== stamp) {
      const body = readFileSync(dashboardPath);
      dashboardCache = {
        stamp,
        body,
        gzipped: gzipSync(body, { level: 6 }),
        etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"`
      };
    }
    return dashboardCache;
  }
  function serveDashboard(req, res) {
    let payload;
    try {
      payload = dashboardPayload();
    } catch {
      return res.status(500).json({ error: 'Dashboard file is missing' });
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', payload.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === payload.etag) {
      return res.status(304).end();
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.end(req.method === 'HEAD' ? undefined : payload.gzipped);
    }
    return res.end(req.method === 'HEAD' ? undefined : payload.body);
  }
  app.get(['/', '/dashboard.html'], serveDashboard);
  app.use(express.static(join(__dirname, '..', 'ui')));

  // ---- Unauthenticated GET inventory (reviewed 2026-12-14) ----
  // Auth here means validateApiKey: open during first-run bootstrap
  // (no key configured yet), required once any key exists. The
  // dashboard sends its stored/unlocked key as x-api-key on every
  // API call, so normal unlocked use is unaffected; before unlock
  // the shell still renders from the open reads below and the
  // sensitive widgets simply show as unavailable. The Host guard
  // above mitigates DNS rebinding for everything that stays open.
  //
  // Require auth (reveal this PC / the user's stuff):
  //   /api/hardware       CPU/GPU/RAM/OS fingerprint
  //   /api/wifi/status    connected SSID + LAN IP
  //   /api/wifi/scan      nearby SSIDs (location-revealing)
  //   /api/music          track titles + folder names
  //   /api/games          installed game names
  //   /api/panels         panel titles/descriptions (user's words)
  //   /api/keys, /api/providers (already authenticated)
  // Stay open (needed to render the dashboard before unlock, and
  // reveal nothing beyond the look/settings names):
  //   / + static UI files, /api/themes, /api/themes/:id,
  //   /api/themes/:id/export, /api/layout, /api/presets,
  //   /api/performance, /api/wallpaper (metadata only, no path),
  //   /api/wallpaper/image/:id (random unguessable id, like the
  //   music stream — a CSS background cannot send an auth header;
  //   uploading/deleting the wallpaper requires auth)
  // Stay open, stripped to the minimum:
  //   /api/health         status + timestamp only (no uptime)
  //   /api/ai/status      backend/model/provider names only — the
  //                       Ollama host URL is config detail and is
  //                       no longer exposed
  //   /api/music/:id/stream
  //                       an <audio> element cannot send an auth
  //                       header, and putting the key in the URL
  //                       would leak it into history/logs. Instead
  //                       track ids are salted with a per-install
  //                       secret (see src/music/library.js), so an
  //                       id is an unguessable capability that only
  //                       the authenticated list endpoint reveals.

  // Hardware info endpoint (authenticated: machine fingerprint)
  app.get('/api/hardware', validateApiKey, (req, res) => {
    res.json({
      status: 'ok',
      hardware: systemState.hardware,
      timestamp: new Date().toISOString()
    });
  });

  // AI status endpoint — includes which backend is actually answering:
  // 'cloud' for a cloud provider, 'ollama' for a real local model,
  // 'mock' when Ollama is not running. cloudConfigured is a boolean
  // only — the key value (or any prefix of it) is never exposed.
  app.get('/api/ai/status', (req, res) => {
    const info = systemState.ai?.getInfo?.() || null;
    res.json({
      status: systemState.ai ? 'running' : 'stopped',
      model: info?.model || null,
      type: info?.type || null,
      size: info?.size ?? null,
      version: systemState.ai?.version || null,
      mode: info?.mode || 'hybrid',
      backend: info?.backend || 'mock',
      // ollamaHost deliberately not exposed: the configured host
      // URL is config detail the pre-unlock dashboard never needs.
      ollamaReachable: info?.ollamaReachable ?? false,
      cloudConfigured: info?.cloudConfigured ?? false,
      cloudProvider: info?.cloudProvider || null,
      cloudModel: info?.cloudModel || null,
      cloudProviders: info?.cloudProviders || []
    });
  });

  // ---- WiFi: real scan/status/connect via nmcli (Linux) or netsh
  // (Windows). No mock networks: when the tool or hardware is
  // missing, responses say available:false with a plain reason.
  // The kernel injects systemState.network; standalone API use gets
  // a real manager for this platform. Tests inject a stub.
  const network = systemState.network || (systemState.network = createNetworkManager());

  // WiFi status shells out to nmcli/netsh (~10-30 ms, more on a weak
  // PC) and the dashboard re-asks on every refresh (theme change,
  // widget move, ...). Cache for 3 s — the default widget refresh
  // interval — so refresh bursts don't spawn a subprocess each time.
  // A connect attempt clears the cache, so the post-connect status
  // the dashboard asks for is always fresh. ?refresh=1 bypasses.
  let wifiStatusCache = null;
  app.get('/api/wifi/status', validateApiKey, async (req, res) => {
    if (req.query.refresh !== '1' && wifiStatusCache &&
        Date.now() - wifiStatusCache.at < 3000) {
      res.setHeader('X-AI-OS-Cache', 'hit');
      return res.json(wifiStatusCache.body);
    }
    try {
      const body = await network.getStatus();
      wifiStatusCache = { at: Date.now(), body };
      res.setHeader('X-AI-OS-Cache', 'miss');
      res.json(body);
    } catch {
      res.json({
        available: false, connected: false, ssid: null, signal: null,
        security: null, channel: null, ip: null,
        backend: network.backend || 'none', platform: network.platform || process.platform,
        reason: 'WiFi status check failed on this machine'
      });
    }
  });

  app.get('/api/wifi/scan', validateApiKey, async (req, res) => {
    try {
      res.json(await network.scan());
    } catch {
      res.json({
        available: false, backend: network.backend || 'none',
        platform: network.platform || process.platform, networks: [],
        reason: 'WiFi scan failed on this machine'
      });
    }
  });

  // WiFi connect. Authenticated like every other state-changing
  // POST. The password is passed straight to the platform tool
  // (stdin on Linux, a deleted-after-use profile file on Windows) —
  // never logged, never echoed back. Success is only reported after
  // the manager verified the connection; unavailable hardware or an
  // unimplemented platform is a 501, a failed attempt a 502.
  app.post('/api/wifi/connect', validateApiKey, async (req, res) => {
    const { ssid, password } = req.body || {};
    const ssidError = validateSsid(ssid);
    if (ssidError) return res.status(400).json({ error: ssidError });
    const passwordError = validateWifiPassword(password);
    if (passwordError) return res.status(400).json({ error: passwordError });

    let result;
    wifiStatusCache = null; // status must be fresh after a connect
    try {
      result = await network.connect(ssid, password || '');
    } catch {
      return res.status(502).json({
        success: false, connected: false, ssid,
        error: `Could not connect to "${ssid}" — the WiFi tool failed on this machine`
      });
    }
    if (result.success) return res.json(result);
    return res.status(result.unavailable ? 501 : 502).json({
      ...result,
      error: result.message
    });
  });

  // ---- Music: real local files from AI_OS_MUSIC_DIR (default
  // ~/Music), listed by scanned track id and streamed with Range
  // support so the dashboard player can seek. Absolute paths never
  // leave the server; a stream request names an id, never a path.
  const musicLibrary = systemState.musicLibrary ||
    (systemState.musicLibrary = createMusicLibrary());

  // Reminders: local-only text + due time in configs/reminders.json.
  // Manual dashboard controls use the endpoints below; AI/voice
  // creation goes through the allowlisted reminder commands and
  // the 'reminders' permission category.
  const remindersStore = systemState.remindersStore ||
    (systemState.remindersStore = new RemindersStore(
      commandOptions.remindersPath ? { filePath: commandOptions.remindersPath } : {}
    ));

  app.get('/api/music', validateApiKey, async (req, res) => {
    try {
      res.json(await musicLibrary.list(req.query.refresh === '1'));
    } catch {
      res.json({
        available: false, folderName: 'Music', source: 'default',
        tracks: [], truncated: false,
        reason: 'Could not scan the music folder on this machine', note: null
      });
    }
  });

  // Stream stays unauthenticated by design (see inventory above):
  // ids are salted capabilities, only revealed by the authenticated
  // list endpoint, and an <audio> element cannot send a header.
  app.get('/api/music/:id/stream', async (req, res) => {
    const track = await musicLibrary.resolveTrack(req.params.id).catch(() => null);
    if (!track) return res.status(404).json({ error: 'Unknown track' });
    return streamTrack(req, res, track);
  });

  // ---- Voice/chat/button commands + permissions ----
  // The AI may only run the fixed allowlist in
  // src/commands/registry.js, gated per category by
  // configs/permissions.json, with single-use confirmation tokens
  // for network-connect / system-actions / power. The context
  // closure hands the service the live OS pieces per call; tests
  // stub effects via systemState.commandOptions (execFile,
  // platform, now, confirmationTtlMs, permissionsPath, auditPath,
  // launchGame, scanGames) or inject systemState.commandService.
  const commandService = systemState.commandService ||
    (systemState.commandService = createCommandService({
      now: commandOptions.now,
      confirmationTtlMs: commandOptions.confirmationTtlMs,
      execFile: commandOptions.execFile,
      platform: commandOptions.platform,
      permissionsOptions: commandOptions.permissionsPath
        ? { filePath: commandOptions.permissionsPath } : undefined,
      auditOptions: {
        ...(commandOptions.auditPath ? { filePath: commandOptions.auditPath } : {}),
        ...(commandOptions.now ? { now: commandOptions.now } : {})
      },
      context: () => ({
        themeManager,
        layoutManager,
        network,
        reminders: remindersStore,
        hardware: systemState.hardware || null,
        aiInfo: systemState.ai?.getInfo?.() || null,
        homeDir: commandOptions.homeDir,
        refreshGames: () => {
          const result = scanGamesFn();
          systemState.games = result.games;
          return result;
        },
        launchGame: commandOptions.launchGame ||
          ((id) => launchGame(systemState.games || [], id)),
        createPanelFromRequest
      })
    }));

  // True when any credential exists at all (single key or multi-key).
  // Used for the first-run bootstrap: with no key configured yet, the
  // key-management endpoints stay open so the first key can be created.
  // Once any key exists, auth is required everywhere below.
  async function hasAnyKey() {
    if (systemState.apiKey || singleKeyHash()) return true;
    if (systemState.keyManager?.initialized) {
      // Metadata count only — no need to decrypt every key per request.
      if (typeof systemState.keyManager.hasKeys === 'function') {
        return systemState.keyManager.hasKeys();
      }
      const keys = await systemState.keyManager.getAllKeys();
      return keys.length > 0;
    }
    return false;
  }

  // Validate API key (supports multiple keys). Accepts the key in the JSON
  // body, the query string, or the x-api-key header (GETs have no body).
  // On a fresh install with no key configured yet, requests pass through
  // so the first key can be set; see hasAnyKey().
  async function validateApiKey(req, res, next) {
    try {
      return await validateApiKeyInner(req, res, next);
    } catch (error) {
      return res.status(500).json({ error: 'Auth check failed' });
    }
  }

  async function validateApiKeyInner(req, res, next) {
    const apiKey = req.body?.apiKey || req.query?.apiKey || req.headers['x-api-key'];
    const keyId = req.body?.keyId || req.query?.keyId;

    if (!apiKey) {
      if ((await hasAnyKey()) || setupCompleted()) {
        // No credential presented is not a guess — don't count it
        // toward the failed-auth lockout (a dashboard that simply
        // hasn't had a key typed in yet must not lock itself out).
        return res.status(401).json({ error: 'API key required' });
      }
      return next();
    }

    // Fresh install, nothing configured yet: the API is in first-run
    // bootstrap and open anyway, so an unmatched presented key (e.g.
    // a stale/demo key in a client) must not lock the user out. Once
    // any real key exists, the checks below apply in full.
    if (!(await hasAnyKey()) && !setupCompleted()) {
      return next();
    }

    // Single key mode (backward compatible) — a match passes; otherwise
    // fall through to the multi-key check instead of rejecting outright,
    // so a valid multi-key still works when a single key is also set.
    if (!keyId && matchesSingleKey(apiKey)) {
      clearAuthFailures(req);
      return next();
    }

    // Multi-key mode
    if (systemState.keyManager?.initialized) {
      const keys = await systemState.keyManager.getAllKeys();
      const validKey = keys.find(k => k.id === keyId && secretEquals(k.key, apiKey) && k.enabled);
      if (validKey) {
        clearAuthFailures(req);
        return next();
      }
      // A key with no keyId matches any enabled key with that value
      if (!keyId) {
        const anyMatch = keys.find(k => secretEquals(k.key, apiKey) && k.enabled);
        if (anyMatch) {
          clearAuthFailures(req);
          return next();
        }
      }
    }

    recordAuthFailure(req);
    return res.status(401).json({ error: 'Invalid API key' });
  }

  // Auth is required once any key exists; on a fresh install (no keys yet)
  // the request passes through so the first key can be created.
  async function requireAuthOnceConfigured(req, res, next) {
    try {
      if ((await hasAnyKey()) || setupCompleted()) {
        return validateApiKey(req, res, next);
      }
      return next();
    } catch (error) {
      return res.status(500).json({ error: 'Auth check failed' });
    }
  }

  // First-run bootstrap is open so the owner can set a first key,
  // but that window must not let a local/LAN caller enable power
  // or run confirmation-required commands before any credential
  // exists. Those stay locked until setup completes.
  async function isBootstrap() {
    return !(await hasAnyKey()) && !setupCompleted();
  }
  async function bootstrapCommandRefusal(commandId, source) {
    const command = typeof commandId === 'string' ? getCommand(commandId) : null;
    if (!command || !commandRequiresConfirmation(command)) return null;
    if (!(await isBootstrap())) return null;
    return commandService.recordRefusal(
      command.id,
      source,
      'That kind of command stays locked until first-run setup is finished and a key is set — nothing was run.',
      'Bootstrap-locked command refused.'
    );
  }

  // AI chat endpoint with system customization and multi-key support
  app.post('/api/chat', validateApiKey, async (req, res) => {
    const { message, apiKey, keyId, context, source: rawSource } = req.body || {};

    // Voice transcripts arrive through this same pipeline with
    // source:'voice' so command audit entries say where the words
    // came from. Anything else is a client bug, not a command.
    if (rawSource !== undefined && rawSource !== 'voice' && rawSource !== 'chat') {
      return res.status(400).json({ error: "source must be 'voice' or 'chat'" });
    }
    const source = rawSource || 'chat';

    // A message is required — never call .toLowerCase() on undefined.
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'message is required' });
    }
    if (message.length > MAX_CHAT_MESSAGE_CHARS) {
      return res.status(400).json({
        error: `message is too long (max ${MAX_CHAT_MESSAGE_CHARS} characters)`
      });
    }
    if (context !== undefined && JSON.stringify(context)?.length > MAX_CHAT_MESSAGE_CHARS) {
      return res.status(400).json({
        error: `context is too large (max ${MAX_CHAT_MESSAGE_CHARS} characters)`
      });
    }

    // Get the AI engine — the hybrid engine decides cloud vs local.
    const aiModel = systemState.ai;

    try {
      // Panel requests ("make me a panel with buttons for …") are
      // answered locally by a small intent parser — they never go to
      // the cloud and never need a model. The parser only ever builds
      // panels out of allowlisted actions; anything it cannot do is
      // reported in plain words instead of being invented. Panel
      // creation is a dashboard-category command: with that category
      // off in Permissions, the AI must not do it (the owner's own
      // manual controls are unaffected).
      // Multi-clause messages must not silently partially execute:
      // "make it dark and shut down" used to apply the theme and
      // drop the power clause without a word.
      const panelReq = parsePanelRequest(message);
      const restylePeek = panelReq ? null : parseRestyle(message);
      if ((panelReq || restylePeek) &&
          (/\b(?:and|then)\b[^.!?]*\b(?:shut ?down|restart|reboot|lock|open (?:the )?calculator|open (?:the )?terminal|play music|pause|scan wifi|connect to)\b/i.test(message) ||
           /^\s*(?:please )?(?:shut ?down|restart|reboot|lock)\b[^.!?]*\b(?:and|then)\b/i.test(message))) {
        const command = commandService.recordRefusal(
          'dashboard-apply-theme', source,
          'That message asks for two things at once, so I did neither — ask for one at a time and I will do each properly.',
          'Multi-clause command refused.'
        );
        return res.json({
          response: {
            text: command.message,
            type: 'command',
            applied: false,
            command,
            backend: 'local',
            mode: aiModel?.getInfo?.().mode || 'hybrid',
            scrubbed: false
          }
        });
      }
      if (panelReq) {
        const gate = commandService.dashboardGate('dashboard-create-panel', source);
        if (gate) {
          return res.json({
            response: {
              text: gate.message,
              type: 'command',
              applied: false,
              command: gate,
              backend: 'local',
              mode: aiModel?.getInfo?.().mode || 'hybrid',
              scrubbed: false
            }
          });
        }
        const outcome = createPanelFromRequest(message);
        const command = outcome.ok
          ? commandService.recordExecuted('dashboard-create-panel', source, outcome.message)
          : commandService.recordRefusal('dashboard-create-panel', source, outcome.message);
        return res.json({
          response: {
            text: outcome.message,
            type: 'panel',
            applied: outcome.ok,
            ...(outcome.ok ? { panel: outcome.panel } : {}),
            command,
            themeId: themeManager.getCurrentTheme().id,
            layout: layoutManager.getLayout(),
            backend: 'local',
            mode: aiModel?.getInfo?.().mode || 'hybrid',
            scrubbed: false
          }
        });
      }

      // Restyle requests ("make it dark", "put my games on the front
      // screen") are answered locally by a small intent parser — they
      // never go to the cloud and never need a model. This runs before
      // the personalization / hybrid paths so a restyle is applied
      // immediately and the reply can say what changed. Also a
      // dashboard-category command (see panel note above).
      const restyle = parseRestyle(message);
      if (restyle) {
        const restyleCommandId = {
          'apply-theme': 'dashboard-apply-theme',
          'reset': 'dashboard-reset-layout',
          'games-front': 'dashboard-games-first',
          'hide-widget': 'dashboard-hide-widget',
          'show-widget': 'dashboard-show-widget',
          'customize-theme': 'dashboard-apply-theme',
          'layout-settings': 'dashboard-apply-theme',
          'widget-size': 'dashboard-games-first'
        }[restyle.action.type] || 'dashboard-apply-theme';
        const gate = commandService.dashboardGate(restyleCommandId, source);
        if (gate) {
          return res.json({
            response: {
              text: gate.message,
              type: 'command',
              applied: false,
              command: gate,
              themeId: themeManager.getCurrentTheme().id,
              layout: layoutManager.getLayout(),
              backend: 'local',
              mode: aiModel?.getInfo?.().mode || 'hybrid',
              scrubbed: false
            }
          });
        }
        const result = applyRestyle(restyle, { themeManager, layoutManager });
        const text = result.applied
          ? result.summary
          : `I could not do that: ${result.reason}`;
        const command = result.applied
          ? commandService.recordExecuted(restyleCommandId, source, text)
          : commandService.recordRefusal(restyleCommandId, source, text);
        return res.json({
          response: {
            text,
            type: 'restyle',
            applied: result.applied,
            command,
            themeId: themeManager.getCurrentTheme().id,
            layout: layoutManager.getLayout(),
            backend: 'local',
            mode: aiModel?.getInfo?.().mode || 'hybrid',
            scrubbed: false
          }
        });
      }

      // Command requests ("open calculator", "lock my computer",
      // "play music", "scan wifi", "launch <scanned game>",
      // "shut down my computer") map deterministically from the
      // user's own words to the allowlist in src/commands/ — model
      // output never selects commands. Reported speech, negations
      // and info questions fall through to normal chat inside the
      // parser. Confirmation-required commands come back with a
      // token for the dashboard Confirm button; nothing runs yet.
      let gamesForIntent = systemState.games || [];
      if (/\b(?:open|launch|start|play)\b/i.test(message)) {
        // Launch resolution needs a fresh scan, not a stale list.
        try {
          const scan = scanGamesFn();
          systemState.games = scan.games;
          gamesForIntent = scan.games;
        } catch { /* keep the last scan */ }
      }
      let tracksForIntent = [];
      if (/^\s*(?:hey[,! ]+)?(?:please )?(?:can you )?play\b/i.test(message)) {
        try { tracksForIntent = (await musicLibrary.list(false)).tracks || []; } catch { /* no tracks */ }
      }
      const intent = parseCommandIntent(message, {
        games: gamesForIntent,
        tracks: tracksForIntent,
        reminders: remindersStore.list()
      });
      if (intent) {
        const bootstrapRefusal = intent.refused
          ? null
          : await bootstrapCommandRefusal(intent.commandId, source);
        const outcome = bootstrapRefusal || (intent.refused
          ? commandService.recordRefusal(intent.commandId || 'launch-game', source, intent.refused)
          : await commandService.execute({
            commandId: intent.commandId,
            args: intent.args,
            source
          }));
        const text = outcome.status === 'confirmation-required'
          ? `${outcome.message} (The confirmation expires in about 2 minutes — ignoring it does nothing.)`
          : outcome.message;
        return res.json({
          response: {
            text,
            type: 'command',
            applied: outcome.status === 'executed',
            command: outcome,
            themeId: themeManager.getCurrentTheme().id,
            layout: layoutManager.getLayout(),
            backend: 'local',
            mode: aiModel?.getInfo?.().mode || 'hybrid',
            scrubbed: false
          }
        });
      }

      // Check if message is about personalization
      const personalizationKeywords = ['make my computer', 'set up', 'customize', 'configure',
                                     'organize', 'arrange', 'prepare', 'optimize', 'personalize'];
      const isCustomizationRequest = personalizationKeywords.some(
        kw => message.toLowerCase().includes(kw)
      ) || message.toLowerCase().includes('preset');

      let response;

      if (isCustomizationRequest) {
        // Personalization planning is local-only (no cloud, no OS
        // changes), so no privacy gate applies here. (Path-based
        // privacy rules must never run over chat text — they blocked
        // innocent messages and logged them.)
        const personalizationResult = await personalize(message, context);
        response = {
          text: 'Here is a customization plan for that — heads up, it is a plan only and nothing on your computer was changed yet. For changes that apply right now, try "make it dark", "put my games on the front screen", or the theme/layout controls.',
          personalization: personalizationResult,
          type: 'personalization',
          applied: false,
          backend: 'local',
          mode: aiModel?.getInfo?.().mode || 'hybrid',
          scrubbed: false
        };
      } else {
        // Regular chat goes through the hybrid engine. It routes
        // cloud-vs-local itself (scrubbing sensitive prompts and keeping
        // them local), so this handler must not second-guess it — and
        // must never send a prompt to the cloud directly.
        if (aiModel && aiModel.chat) {
          // chatWithMeta keeps metadata per-call, so two overlapping
          // chats cannot label each other's answers.
          const { text, meta } = typeof aiModel.chatWithMeta === 'function'
            ? await aiModel.chatWithMeta(message)
            : { text: await aiModel.chat(message), meta: aiModel.lastResult || {} };
          response = {
            text,
            type: 'chat',
            backend: meta.backend || aiModel.getInfo?.().backend || 'mock',
            mode: meta.mode || aiModel.getInfo?.().mode || 'hybrid',
            // Which cloud provider/model actually answered (null when
            // local/mock) — so a fallback answer is never mistaken
            // for the primary cloud brain.
            provider: meta.provider || null,
            model: meta.model || null,
            scrubbed: meta.scrubbed ?? false,
            // Routing reason, e.g. 'cloud-rate-limited' when the cloud
            // hit its free-tier limit and the answer came from local.
            reason: meta.reason || null,
            // Honest auth-failure detail (kind/status/provider/model
            // only — never upstream body or key material), e.g. when
            // a provider answered 403 and local answered instead.
            cloudError: meta.cloudError || null
          };
        } else {
          response = { text: 'AI model not available', type: 'error' };
        }
      }

      res.json({ response });
    } catch (error) {
      // Hybrid engine errors carry a status (403 sensitive, 503 no cloud
      // key / cloud down in cloud mode); anything else is a 500.
      res.status(error.status || 500).json({ error: error.message });
    }
  });

  // Apply preset configuration
  app.post('/api/preset/apply', validateApiKey, async (req, res) => {
    const { preset } = req.body || {};

    if (typeof preset !== 'string' || !Object.hasOwn(PRESETS, preset)) {
      return res.status(400).json({
        error: 'Invalid preset',
        availablePresets: Object.keys(PRESETS)
      });
    }

    try {
      const config = PRESETS[preset];
      const result = await personalize(`Set up ${preset} environment`, config);
      // The one part that can really apply today: the dashboard theme
      // matching the preset. The rest stays an honest plan.
      const themeId = preset === 'gaming' ? 'console'
        : config.theme?.mode === 'light' ? 'light' : 'minimal-dark';
      let appliedTheme = null;
      try { appliedTheme = themeManager.applyTheme(themeId); } catch { /* theme optional */ }
      res.json({
        message: appliedTheme
          ? `Applied the ${appliedTheme.name} dashboard theme for the ${config.name} preset. The rest is a plan only — apps/services were not changed.`
          : `${config.name} preset is a plan only — nothing was changed.`,
        preset,
        applied: Boolean(appliedTheme),
        themeId: appliedTheme ? themeId : null,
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
        ...PRESETS[key],
        id: key
      }))
    });
  });

  // Direct desktop customization
  app.post('/api/desktop/customize', validateApiKey, async (req, res) => {
    const { layout, apps, wallpaper } = req.body || {};
    if (layout !== undefined && (typeof layout !== 'string' || layout.length > 500)) {
      return res.status(400).json({ error: 'layout must be a string (max 500 chars)' });
    }
    if (apps !== undefined && (!Array.isArray(apps) || apps.length > 100 ||
        apps.some((a) => typeof a !== 'string' || a.length > 200))) {
      return res.status(400).json({ error: 'apps must be an array of at most 100 strings (max 200 chars each)' });
    }
    if (wallpaper !== undefined && (typeof wallpaper !== 'string' || wallpaper.length > 500)) {
      return res.status(400).json({ error: 'wallpaper must be a string (max 500 chars)' });
    }
    try {
      const result = await personalize(
        `Configure desktop with layout: ${layout || ''}, apps: ${(apps || []).join(',')} background: ${wallpaper || ''}`
      );
      res.json({
        message: 'Desktop customization plan generated — nothing was changed yet (plan only)',
        applied: false,
        layout: layout || null,
        apps: apps || [],
        wallpaper: wallpaper || null,
        configuration: result
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // ---- Customization: themes, layout, games ----
  // Theme/layout reads stay open so the dashboard renders its look
  // before unlock (see the GET inventory above); the games list,
  // and anything that changes the look or launches a game, requires
  // auth once a key exists.

  // List themes, with the current one in full (including its CSS vars,
  // so the dashboard can apply it without a second call).
  app.get('/api/themes', (req, res) => {
    const current = themeManager.getCurrentTheme();
    res.json({
      themes: themeManager.listThemes(),
      current: {
        ...current,
        cssVars: themeToCssVars(current),
        contrastWarnings: themeContrastWarnings(current)
      }
    });
  });

  // One theme in full (canonical fields + CSS vars + readability
  // warnings) — what the customize editor loads to edit a theme.
  app.get('/api/themes/:id', (req, res) => {
    const theme = themeManager.getTheme(req.params.id);
    if (!theme) return res.status(404).json({ error: `Unknown theme: ${req.params.id}` });
    return res.json({
      theme,
      cssVars: themeToCssVars(theme),
      contrastWarnings: themeContrastWarnings(theme),
      builtin: themeManager.listThemes().some((t) => t.id === theme.id && t.builtin),
      current: theme.id === themeManager.getCurrentTheme().id
    });
  });

  // Export one theme as JSON — the shareable file. The body stays a
  // plain theme (so it re-imports as-is); when the wallpaper image
  // had to be left out, that is said in a header instead.
  app.get('/api/themes/:id/export', (req, res) => {
    try {
      const { theme, warnings } = themeManager.exportThemeWithNotes(req.params.id);
      if (warnings.length) res.setHeader('X-AI-OS-Warning', warnings.join(' '));
      res.json(theme);
    } catch (error) {
      res.status(404).json({ error: error.message });
    }
  });

  // Create or update a user theme (the editor's save). Same strict
  // validation + canonical storage as import; unknown fields,
  // backgroundImage, and any customCss are stripped, never stored.
  app.post('/api/themes', validateApiKey, (req, res) => {
    const theme = req.body?.theme || req.body;
    try {
      const saved = themeManager.importTheme(theme);
      const warnings = [];
      if (theme?.background?.type === 'image') {
        warnings.push('The wallpaper image itself is stored only on this PC and is not part of the theme.');
      }
      res.json({
        message: `Theme '${saved.name}' saved`,
        theme: saved,
        cssVars: themeToCssVars(saved),
        contrastWarnings: themeContrastWarnings(saved),
        warnings
      });
    } catch (error) {
      res.status(400).json({ error: error.message, details: error.details || undefined });
    }
  });

  // Import a theme from a JSON object (the exported file's contents).
  app.post('/api/themes/import', validateApiKey, (req, res) => {
    const theme = req.body?.theme || req.body;
    try {
      if (theme && typeof theme.id === 'string' && themeManager.getTheme(theme.id) &&
          !themeManager.listThemes().find((t) => t.id === theme.id)?.builtin) {
        return res.status(409).json({ error: `A theme with id '${theme.id}' already exists — rename it in the file or delete the existing theme first. Nothing was overwritten.` });
      }
      const imported = themeManager.importTheme(theme);
      res.json({ message: `Theme '${imported.name}' imported`, theme: { id: imported.id, name: imported.name } });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  // Duplicate any theme (built-in or user) into a new user theme.
  app.post('/api/themes/:id/duplicate', validateApiKey, (req, res) => {
    const newId = req.body?.id || req.body?.newId;
    const newName = req.body?.name || req.body?.newName;
    if (typeof newId !== 'string' || !newId) {
      return res.status(400).json({ error: 'id for the new theme is required' });
    }
    try {
      const copy = themeManager.duplicateTheme(req.params.id, newId, newName);
      return res.json({ message: `Theme '${copy.name}' created`, theme: copy });
    } catch (error) {
      const status = /^Unknown theme/.test(error.message) ? 404 : 400;
      return res.status(status).json({ error: error.message, details: error.details || undefined });
    }
  });

  // Delete a user theme. Built-ins cannot be deleted; deleting the
  // theme in use falls back to the default look.
  app.delete('/api/themes/:id', validateApiKey, (req, res) => {
    try {
      const result = themeManager.deleteTheme(req.params.id);
      const current = themeManager.getCurrentTheme();
      res.json({
        message: 'Theme deleted',
        ...result,
        current: { ...current, cssVars: themeToCssVars(current) }
      });
    } catch (error) {
      const status = /^Unknown theme/.test(error.message) ? 404 : 400;
      res.status(status).json({ error: error.message });
    }
  });

  // Apply a theme by id — live, no restart.
  app.post('/api/themes/apply', validateApiKey, (req, res) => {
    const { themeId } = req.body || {};
    if (typeof themeId !== 'string' || !themeId) {
      return res.status(400).json({ error: 'themeId is required' });
    }
    try {
      const theme = themeManager.applyTheme(themeId);
      res.json({ message: `Applied theme '${theme.name}'`, theme: { id: theme.id, name: theme.name }, cssVars: themeToCssVars(theme) });
    } catch (error) {
      res.status(404).json({ error: error.message });
    }
  });

  // Current layout (ordered widgets + sizes).
  app.get('/api/layout', (req, res) => {
    res.json({ layout: layoutManager.getLayout(), widgets: WIDGETS });
  });

  // Save a whole layout (validated: known widgets, no duplicates).
  app.post('/api/layout', validateApiKey, (req, res) => {
    const layout = req.body?.layout || req.body;
    try {
      const saved = layoutManager.save(layout);
      res.json({ message: 'Layout saved', layout: saved });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  // Reset the dashboard to the shipped default look and layout.
  app.post('/api/layout/reset', validateApiKey, (req, res) => {
    themeManager.applyTheme('minimal-dark');
    const panelWidgets = layoutManager.getLayout().widgets.filter((w) => w.id.startsWith('panel-'));
    let layout = layoutManager.reset();
    if (panelWidgets.length) {
      layout = layoutManager.save({ ...layout, widgets: [...layout.widgets, ...panelWidgets.slice(0, Math.max(0, 20 - layout.widgets.length))] });
    }
    res.json({ message: 'Layout reset to default (your panels stayed)', layout });
  });

  // ---- Wallpaper: one local background image ----
  // Metadata + image reads stay open so the dashboard can render its
  // background before unlock (image id is random/unguessable, like
  // the music stream capability); upload/delete require auth. The
  // image is never part of a theme export.

  app.get('/api/wallpaper', validateApiKey, (req, res) => {
    res.json({ wallpaper: wallpaperManager.getMetadata() });
  });

  app.get('/api/wallpaper/image/:id', (req, res) => {
    const image = wallpaperManager.resolveImage(req.params.id);
    if (!image) return res.status(404).json({ error: 'Unknown wallpaper' });
    res.setHeader('Content-Type', image.mime);
    res.setHeader('Content-Length', String(image.bytes));
    // The id changes on every upload, so this URL's bytes never do.
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'HEAD') return res.end();
    return createReadStream(image.path).pipe(res);
  });

  // Upload: JSON { imageBase64, mime? } — the dashboard downscales
  // in the browser first; the server caps the decoded image at
  // 5 MB and checks magic bytes (PNG/JPEG/WebP/GIF only, no SVG).
  // This is the one route with a large body limit (~7 MB of base64
  // for a 5 MB image); the global 256kb cap skips it.
  const wallpaperJsonBody = express.json({ limit: '8mb' });
  app.post('/api/wallpaper', (req, res, next) => {
    wallpaperJsonBody(req, res, (err) => {
      if (err) {
        const status = err.type === 'entity.too.large' ? 413 : 400;
        return res.status(status).json({
          error: status === 413 ? 'Wallpaper upload too large' : 'Malformed JSON body'
        });
      }
      return next();
    });
  }, validateApiKey, (req, res) => {
    try {
      const wallpaper = wallpaperManager.save(req.body || {});
      res.json({ message: 'Wallpaper saved', wallpaper });
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  app.delete('/api/wallpaper', validateApiKey, (req, res) => {
    const removed = wallpaperManager.remove();
    res.json({ message: removed ? 'Wallpaper removed' : 'No wallpaper was set', removed });
  });

  // Games actually installed on this machine (Steam + .desktop files).
  // Authenticated: the installed-games list is the user's.
  // Scanning walks Steam folders + .desktop dirs synchronously
  // (~10 ms here, worse with many games / a slow disk) and the
  // dashboard re-asks on every refresh, so cache the scan for 15 s.
  // Installing a game and reloading still picks it up within 15 s,
  // and ?refresh=1 forces a rescan. Launch uses the last scan either
  // way, exactly as before.
  let gamesCache = null;
  app.get('/api/games', validateApiKey, (req, res) => {
    if (req.query.refresh !== '1' && gamesCache &&
        Date.now() - gamesCache.at < 15000) {
      res.setHeader('X-AI-OS-Cache', 'hit');
      return res.json(gamesCache.body);
    }
    const result = scanGames();
    systemState.games = result.games;
    gamesCache = {
      at: Date.now(),
      body: {
        ...result,
        games: result.games.map(({ id, name, source }) => ({ id, name, source }))
      }
    };
    res.setHeader('X-AI-OS-Cache', 'miss');
    // Absolute paths stay server-side (launch needs them); the API
    // only exposes id/name/source.
    res.json(gamesCache.body);
  });

  // Launch a game by id — only ids from the last scan are accepted,
  // never a raw path from the caller.
  app.post('/api/games/launch', validateApiKey, async (req, res) => {
    const { id } = req.body || {};
    const result = await launchGame(systemState.games || [], id);
    if (!result.success) return res.status(400).json({ error: result.error });
    res.json(result);
  });

  // ---- Custom panels: AI-made cards with buttons that flip settings ----
  // A panel is a definition, not code: buttons may only name actions
  // from the allowlist in src/ui/panels.js. Definitions are validated
  // server-side — an unknown action is a 400 and is never stored.

  // List custom panels. Authenticated: titles/descriptions carry
  // the user's own words from their panel requests.
  app.get('/api/panels', validateApiKey, (req, res) => {
    res.json({ panels: panelManager.listPanels() });
  });

  // Create a panel from a definition (validated against the allowlist).
  app.post('/api/panels', validateApiKey, (req, res) => {
    const panel = req.body?.panel || req.body;
    try {
      const created = panelManager.createPanel(panel);
      try { layoutManager.addPanelWidget(created.id); } catch { /* already on screen */ }
      res.json({ message: `Panel '${created.title}' created`, panel: created });
    } catch (error) {
      res.status(400).json({ error: error.message, details: error.details || undefined });
    }
  });

  // Delete a panel — it also leaves the layout.
  app.delete('/api/panels/:id', validateApiKey, (req, res) => {
    const { id } = req.params;
    if (!panelManager.deletePanel(id)) {
      return res.status(404).json({ error: `Unknown panel: ${id}` });
    }
    try { layoutManager.removeWidget(`panel-${id}`); } catch { /* not on screen */ }
    res.json({ message: `Panel '${id}' deleted` });
  });

  // Run one button of a panel, by button id only.
  app.post('/api/panels/:id/action', validateApiKey, (req, res) => {
    const { buttonId } = req.body || {};
    if (typeof buttonId !== 'string' || !buttonId) {
      return res.status(400).json({ error: 'buttonId is required' });
    }
    const result = panelManager.runButton(req.params.id, buttonId, panelContext());
    if (!result.success) return res.status(400).json({ error: result.message });
    res.json(result);
  });

  // ---- Performance profile: the "don't lag my PC" settings ----

  app.get('/api/performance', (req, res) => {
    res.json({ performance: performanceManager.getProfile() });
  });

  app.post('/api/performance', validateApiKey, (req, res) => {
    try {
      const profile = performanceManager.setProfile(req.body || {});
      res.json({ message: 'Performance profile updated', performance: profile });
    } catch (error) {
      res.status(400).json({ error: error.message, details: error.details || undefined });
    }
  });

  // ---- Permissions + commands (voice / chat / buttons) ----
  // Authenticated like every other state-changing surface; the
  // permission check itself is server-side on every execute and
  // again on confirm (see src/commands/registry.js). Refusals are
  // domain results (200 + status:'refused'), not HTTP errors, so
  // the dashboard/voice layer can speak the message as-is.

  app.get('/api/permissions', validateApiKey, (req, res) => {
    res.json({
      categories: commandService.permissions.listCategories(),
      commands: listCommands(),
      recentActivity: commandService.audit.recent(20)
    });
  });

  app.post('/api/permissions', validateApiKey, async (req, res) => {
    const { category, enabled } = req.body || {};
    if (typeof category !== 'string' || typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'category (string) and enabled (boolean) are required' });
    }
    if (category === 'power' && enabled === true && await isBootstrap()) {
      return res.status(403).json({
        error: 'Power stays off until first-run setup is finished and a key is set'
      });
    }
    let categories;
    try {
      categories = commandService.setPermissionEnabled(category, enabled);
    } catch {
      return res.status(500).json({ error: 'Could not save permissions on this machine' });
    }
    if (!categories) {
      return res.status(400).json({ error: `Unknown permission category: ${category}` });
    }
    return res.json({ categories });
  });

  app.post('/api/commands/execute', validateApiKey, async (req, res) => {
    const { commandId, args, source } = req.body || {};
    const bootstrapRefusal = await bootstrapCommandRefusal(
      commandId,
      source === undefined ? 'button' : source
    );
    if (bootstrapRefusal) return res.json(bootstrapRefusal);
    // A direct API call with no source is a dashboard button; an
    // explicitly wrong source is refused by the service.
    const outcome = await commandService.execute({
      commandId,
      args,
      source: source === undefined ? 'button' : source
    });
    res.json(outcome);
  });

  app.post('/api/commands/confirm', validateApiKey, async (req, res) => {
    const { confirmationToken, commandId } = req.body || {};
    if (await isBootstrap()) {
      return res.json(commandService.recordRefusal(
        typeof commandId === 'string' && getCommand(commandId) ? commandId : 'unknown',
        'button',
        'Confirmations stay locked until first-run setup is finished and a key is set — nothing was run.',
        'Bootstrap-locked confirmation refused.'
      ));
    }
    const outcome = await commandService.confirm({ confirmationToken, commandId });
    res.json(outcome);
  });

  // ---- Reminders (manual dashboard controls) ----
  // Authenticated; reminder text is personal data, so the list is
  // a sensitive read. These are the owner's own controls, so the
  // AI 'reminders' permission category does not gate them (same
  // rule as manual theme/WiFi/game controls).
  app.get('/api/reminders', validateApiKey, (req, res) => {
    res.json({ reminders: remindersStore.list() });
  });

  app.post('/api/reminders', validateApiKey, (req, res) => {
    const { text, delayMs, dueAt } = req.body || {};
    const outcome = remindersStore.create({ text, delayMs, dueAt });
    if (outcome.error) return res.status(400).json({ error: outcome.error });
    return res.status(201).json({ reminder: outcome.reminder });
  });

  app.post('/api/reminders/:id/done', validateApiKey, (req, res) => {
    const done = req.body?.done;
    if (typeof done !== 'boolean') {
      return res.status(400).json({ error: 'done (boolean) is required' });
    }
    const reminder = remindersStore.setDone(req.params.id, done);
    if (!reminder) return res.status(404).json({ error: 'Reminder not found' });
    return res.json({ reminder });
  });

  app.delete('/api/reminders/:id', validateApiKey, (req, res) => {
    if (!remindersStore.remove(req.params.id)) {
      return res.status(404).json({ error: 'Reminder not found' });
    }
    return res.json({ message: 'Reminder deleted' });
  });

  // Health check — open, minimal: no uptime/process detail.
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString()
    });
  });

  // API Key management - single key (backward compatible).
  // Open only until the first key is set. Once a key exists, changing it
  // requires proving the existing key — send it as `currentApiKey` (or the
  // x-api-key header) alongside the new key in `apiKey`.
  app.post('/api/key', async (req, res) => {
    const { apiKey, currentApiKey } = req.body || {};
    // Proof of an existing credential is required whenever ANY key
    // exists — single-key OR multi-key vault. (Previously only the
    // single key was checked, so with only vault keys configured an
    // unauthenticated caller could set their own single key and take
    // over the API.)
    if ((await hasAnyKey()) || setupCompleted()) {
      const presented = currentApiKey || req.headers['x-api-key'];
      let proven = matchesSingleKey(presented);
      if (!proven && systemState.keyManager?.initialized) {
        const keys = await systemState.keyManager.getAllKeys();
        proven = keys.some(k => secretEquals(k.key, presented) && k.enabled);
      }
      if (!proven) {
        if (presented) recordAuthFailure(req);
        return res.status(401).json({ error: 'Current API key required to change the key' });
      }
    }
    if (typeof apiKey === 'string' && apiKey.length > 10 && apiKey.length <= 512) {
      clearAuthFailures(req);
      systemState.apiKey = apiKey;
      try {
        writeJsonAtomic(singleKeyHashPath, { sha256: createHash('sha256').update(apiKey).digest('hex') });
      } catch { /* in-memory key still works this run */ }
      markSetupCompleted();
      res.json({ message: 'API key set successfully' });
    } else {
      res.status(400).json({ error: 'Invalid API key' });
    }
  });

  // Get all configured API keys (multi-key)
  app.get('/api/keys', validateApiKey, async (req, res) => {
    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    const keys = typeof systemState.keyManager.listKeyMetadata === 'function'
      ? systemState.keyManager.listKeyMetadata()
      : await systemState.keyManager.getAllKeys();
    res.json({
      keys: keys.map(k => ({
        id: k.id,
        provider: k.provider,
        apiUrl: k.apiUrl,
        createdAt: k.createdAt,
        lastUsed: k.lastUsed,
        enabled: k.enabled,
        priority: k.priority,
        model: k.model || null
        // Note: key is NOT returned - encrypted storage only
      }))
    });
  });

  // Add new API key. Open only until the first key exists; after that
  // the caller must authenticate (the auth key goes in `apiKey`, the new
  // key being added goes in `key`).
  app.post('/api/keys', requireAuthOnceConfigured, async (req, res) => {
    const { provider, key, apiUrl, priority, model } = req.body || {};

    if (!provider || !Object.keys(PROVIDERS).includes(provider)) {
      return res.status(400).json({ error: 'Invalid provider', providers: Object.keys(PROVIDERS) });
    }
    if (typeof key !== 'string' || key.length < 10 || key.length > 512) {
      return res.status(400).json({ error: 'Invalid API key: key must be a string of 10-512 characters' });
    }
    if (typeof apiUrl !== 'string' || !apiUrl.trim() || apiUrl.length > 2048) {
      return res.status(400).json({ error: 'apiUrl is required (max 2048 chars)' });
    }
    if (model !== undefined && (typeof model !== 'string' || model.length > 200)) {
      return res.status(400).json({ error: 'model must be a string (max 200 chars)' });
    }
    try {
      new URL(apiUrl);
    } catch {
      return res.status(400).json({ error: 'apiUrl must be a valid URL' });
    }
    if (provider === 'custom' && (typeof model !== 'string' || !model.trim())) {
      return res.status(400).json({ error: 'Custom providers need a model name (the model id your endpoint serves)' });
    }

    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    try {
      const keyId = await systemState.keyManager.addKey({
        provider,
        key,
        apiUrl,
        priority: priority === undefined ? 5 : priority,
        model: typeof model === 'string' ? model : undefined
      });

      markSetupCompleted();
      // A newly added key takes effect immediately — refresh the hybrid
      // engine's cloud config so the next chat can use it without a restart.
      try { await systemState.ai?.refreshCloudConfig?.(); } catch { /* status only */ }

      res.json({
        message: 'API key added successfully',
        keyId,
        provider
      });
    } catch (error) {
      const isValidation = /must|Unknown provider|priority|apiUrl/i.test(error.message);
      res.status(isValidation ? 400 : 500).json({ error: error.message });
    }
  });

  // Remove API key — only a missing key is a 404; other failures are 500s.
  app.delete('/api/keys/:id', validateApiKey, async (req, res) => {
    const { id } = req.params;

    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    try {
      const existing = await systemState.keyManager.getKey(id);
      if (!existing) {
        return res.status(404).json({ error: 'Key not found' });
      }
      await systemState.keyManager.removeKey(id);
      try { await systemState.ai?.refreshCloudConfig?.(); } catch { /* status only */ }
      res.json({ message: 'API key removed successfully' });
    } catch (error) {
      if (error.message === 'Key not found') {
        return res.status(404).json({ error: 'Key not found' });
      }
      res.status(500).json({ error: error.message });
    }
  });

  // Test API key
  app.post('/api/keys/:id/test', validateApiKey, async (req, res) => {
    const { id } = req.params;

    if (!systemState.keyManager?.initialized) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    try {
      const result = await systemState.keyManager.testKey(id);
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  // Get provider models
  app.get('/api/providers', validateApiKey, (req, res) => {
    if (!systemState.keyManager) {
      return res.status(404).json({ error: 'Multi-key manager not available' });
    }

    res.json(systemState.keyManager.getProviderModels());
  });
}

