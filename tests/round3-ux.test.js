/**
 * Round 3 UX: booted-image welcome banner, dashboard gzip/cache,
 * theme contrast, dashboard accessibility labels, and the vault
 * honouring AI_OS_CONFIG_DIR.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { get as httpGet } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initAPI } from '../src/core/api.js';
import { BUILTIN_THEMES, contrastRatio, themeToCssVars } from '../src/ui/themes.js';
import KeyManager from '../src/security/key-manager.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

function welcome(env) {
  return execFileSync('sh', [join(ROOT, 'src/boot/ai-os-welcome.sh')], {
    encoding: 'utf8',
    env: { ...process.env, AI_OS_PORT: '3000', ...env }
  });
}

describe('first-boot welcome banner', () => {
  it('prints the LAN dashboard URL, mock state, free-key steps, warning, shutdown', () => {
    const out = welcome({
      AI_OS_WELCOME_IPS: '192.168.1.42',
      AI_OS_WELCOME_HEALTH_JSON: '{"status":"healthy"}',
      AI_OS_WELCOME_STATUS_JSON: '{"backend":"mock","cloudConfigured":false,"cloudProvider":null}'
    });
    assert.match(out, /http:\/\/192\.168\.1\.42:3000\//);
    assert.match(out, /Demo AI \(mock\)/);
    assert.match(out, /openrouter\.ai\/keys/);
    assert.match(out, /encrypted on this PC only/);
    assert.match(out, /trusted networks only/i);
    assert.match(out, /passwd/);
    assert.match(out, /poweroff/);
    assert.match(out, /ai-os-welcome/);
  });

  it('reports cloud and local backends honestly', () => {
    const cloud = welcome({
      AI_OS_WELCOME_IPS: '10.0.0.5',
      AI_OS_WELCOME_HEALTH_JSON: '{"status":"healthy"}',
      AI_OS_WELCOME_STATUS_JSON: '{"backend":"mock","cloudConfigured":true,"cloudProvider":"openrouter"}'
    });
    assert.match(cloud, /cloud key saved \(openrouter\)/);
    const local = welcome({
      AI_OS_WELCOME_IPS: '10.0.0.5',
      AI_OS_WELCOME_HEALTH_JSON: '{"status":"healthy"}',
      AI_OS_WELCOME_STATUS_JSON: '{"backend":"ollama","cloudConfigured":false}'
    });
    assert.match(local, /local \(Ollama\)/);
  });

  it('degrades honestly with no IP and no service', () => {
    const out = welcome({
      AI_OS_WELCOME_IPS: '',
      AI_OS_WELCOME_HEALTH_JSON: '',
      AI_OS_WELCOME_STATUS_JSON: ''
    });
    assert.match(out, /No network address yet/);
    assert.match(out, /not answering yet/);
    assert.match(out, /rc-service ai-os-kernel restart/);
  });

  it('builder installs the banner on tty1 and BOOT.md documents the kiosk tradeoff', () => {
    const builder = read('scripts/build-bootable-simple.js');
    assert.match(builder, /ai-os-console/);
    assert.match(builder, /etc', 'motd'/);
    const boot = read('BOOT.md');
    assert.match(boot, /ai-os-welcome/);
    assert.match(boot, /kiosk browser/i);
    assert.match(boot, /must not lag weak PCs/);
  });
});

describe('dashboard serving + scan caches', () => {
  let server;
  let base;
  let wifiCalls = 0;

  before(async () => {
    const state = {
      ai: { getInfo: () => ({ backend: 'mock', mode: 'hybrid' }), chat: async () => 'ok' },
      apiKey: null,
      keyManager: null,
      privacyAI: null,
      network: {
        backend: 'stub',
        platform: 'linux',
        getStatus: async () => {
          wifiCalls += 1;
          return { available: true, connected: false, ssid: null, signal: null, security: null, ip: null };
        },
        scan: async () => ({ available: true, networks: [] }),
        connect: async () => ({ success: true, connected: true, message: 'ok' })
      },
      musicLibrary: { list: async () => ({ available: true, tracks: [] }) }
    };
    const app = express();
    initAPI(app, state);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  it('serves the dashboard gzipped when accepted, plain otherwise, 304 on revalidate', async () => {
    // Raw request with no Accept-Encoding (fetch() adds gzip itself).
    const plain = await new Promise((resolve, reject) => {
      httpGet(`${base}/`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    const plainBody = plain.body;
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.ok(plainBody.length > 50000, `dashboard should be the real file, got ${plainBody.length}`);

    // fetch() transparently decompresses; read raw via a manual request
    // by checking headers + that the body still equals the plain body.
    const gz = await fetch(`${base}/`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gz.headers.get('content-encoding'), 'gzip');
    assert.equal(gz.headers.get('cache-control'), 'no-cache');
    const gzBody = Buffer.from(await gz.arrayBuffer());
    assert.deepEqual(gzBody, plainBody, 'decompressed gzip must equal the plain dashboard');

    // Raw wire bytes: gzip must actually shrink the transfer.
    const wire = await new Promise((resolve, reject) => {
      httpGet(`${base}/`, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }).on('error', reject);
    });
    assert.ok(wire.length < plainBody.length / 2,
      `gzipped dashboard ${wire.length} should be under half of ${plainBody.length}`);
    assert.deepEqual(gunzipSync(wire), plainBody);

    const etag = gz.headers.get('etag');
    assert.ok(etag);
    const reval = await fetch(`${base}/`, { headers: { 'If-None-Match': etag } });
    assert.equal(reval.status, 304);
    assert.equal((await reval.arrayBuffer()).byteLength, 0);
  });

  it('caches wifi status briefly and bypasses on ?refresh=1', async () => {
    const first = await fetch(`${base}/api/wifi/status`);
    assert.equal(first.headers.get('x-ai-os-cache'), 'miss');
    await first.json();
    const second = await fetch(`${base}/api/wifi/status`);
    assert.equal(second.headers.get('x-ai-os-cache'), 'hit');
    await second.json();
    assert.equal(wifiCalls, 1, 'second status within 3s must not shell out again');
    const forced = await fetch(`${base}/api/wifi/status?refresh=1`);
    assert.equal(forced.headers.get('x-ai-os-cache'), 'miss');
    await forced.json();
    assert.equal(wifiCalls, 2);
  });

  it('caches the games scan briefly', async () => {
    const first = await fetch(`${base}/api/games`);
    assert.equal(first.headers.get('x-ai-os-cache'), 'miss');
    const body = await first.json();
    assert.ok(Array.isArray(body.games));
    const second = await fetch(`${base}/api/games`);
    assert.equal(second.headers.get('x-ai-os-cache'), 'hit');
    assert.deepEqual(await second.json(), body);
  });
});

describe('theme contrast (WCAG AA)', () => {
  it('builtin themes pass 4.5:1 for text, muted, on-accent and status colors', () => {
    for (const theme of BUILTIN_THEMES) {
      const vars = themeToCssVars(theme);
      const c = theme.colors;
      assert.ok(contrastRatio(c.text, c.surface) >= 4.5, `${theme.id} text/surface`);
      assert.ok(contrastRatio(c.muted, c.surface) >= 4.5, `${theme.id} muted/surface`);
      assert.ok(contrastRatio(c.muted, c.background) >= 4.5, `${theme.id} muted/background`);
      assert.ok(contrastRatio(vars['--theme-on-accent'], c.accent) >= 4.5, `${theme.id} on-accent/accent`);
      assert.ok(contrastRatio(vars['--theme-error'], c.surface) >= 4.5, `${theme.id} error/surface`);
      assert.ok(contrastRatio(vars['--theme-ok'], c.surface) >= 4.5, `${theme.id} ok/surface`);
    }
  });
});

describe('dashboard accessibility + first-run copy', () => {
  const html = read('src/ui/dashboard.html');

  it('has landmarks, skip link, labelled inputs and named widget controls', () => {
    assert.match(html, /<header class="header">/);
    assert.match(html, /<main class="grid" id="widgetGrid"/);
    assert.match(html, /class="skip-link" href="#widgetGrid"/);
    assert.match(html, /aria-label="Message the AI"/);
    assert.match(html, /aria-label="Paste one of your saved keys/);
    assert.match(html, /`Move \$\{shownTitle\} \$\{act\}`/); // named controls, title via textContent path
    assert.match(html, /btn\.setAttribute\('aria-label', label\)/);
    assert.match(html, /aria-label="Launch \$\{escapeHtml\(g\.name\)\}/);
    assert.match(html, /role="log" aria-live="polite"/);
    assert.match(html, /textarea:focus-visible, a:focus-visible/);
    assert.match(html, /prefers-reduced-motion/);
  });

  it('explains mock + first free key where a new user looks', () => {
    assert.match(html, /Demo AI \(mock\)/);
    assert.match(html, /First key\?/);
    assert.match(html, /no card, no subscription/);
    assert.match(html, /keep your own copy/);
  });

  it('status poll uses the profile interval and skips hidden tabs', () => {
    assert.match(html, /scheduleStatusPoll\(perf\.performance\?\.refreshIntervalMs\)/);
    assert.match(html, /if \(!document\.hidden\)/);
    assert.ok(!/setInterval\(tickClock, 1000\)/.test(html), 'clock must not wake every second');
  });
});

describe('vault config dir', () => {
  it('KeyManager defaults live under AI_OS_CONFIG_DIR', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aios-km-'));
    const prev = process.env.AI_OS_CONFIG_DIR;
    process.env.AI_OS_CONFIG_DIR = dir;
    try {
      const km = new KeyManager();
      assert.equal(km.keysPath, join(dir, 'keys.enc'));
      assert.equal(km.masterKeyPath, join(dir, '.master.key'));
    } finally {
      if (prev === undefined) delete process.env.AI_OS_CONFIG_DIR;
      else process.env.AI_OS_CONFIG_DIR = prev;
    }
  });
});
