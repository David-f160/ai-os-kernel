/**
 * Tests for the latent (not wired into the live server) modules:
 * src/execution/command-runner.js and src/boot/boot-kernel.js.
 * Hardening pass 2026-12-14. All keys here are obviously fake.
 *
 * HOME is redirected to a temp dir for the whole file so file-op,
 * wallpaper, cron and desktop-setup tests can never touch the real
 * home directory; the crontab binary is faked via PATH.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as commandRunner from '../src/execution/command-runner.js';
import { BootKernel } from '../src/boot/boot-kernel.js';

const FAKE_KEY = 'fake-test-key-do-not-use-0000';

let fakeHome;
let outsideDir;
let originalHome;
let originalPath;

before(() => {
  originalHome = process.env.HOME;
  originalPath = process.env.PATH;
  fakeHome = mkdtempSync(join(tmpdir(), 'aios-latent-home-'));
  outsideDir = mkdtempSync(join(tmpdir(), 'aios-latent-outside-'));
  process.env.HOME = fakeHome;
});

after(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  process.env.PATH = originalPath;
  rmSync(fakeHome, { recursive: true, force: true });
  rmSync(outsideDir, { recursive: true, force: true });
});

describe('command-runner: generic execution surface is gone', () => {
  test('runCommand / runCommandArgs / executeCommand are not exported', () => {
    assert.equal('runCommand' in commandRunner, false);
    assert.equal('runCommandArgs' in commandRunner, false);
    assert.equal('executeCommand' in commandRunner, false);
    assert.equal('runCommand' in commandRunner.EXECUTABLE_COMMANDS, false);
    assert.equal('executeCommand' in commandRunner.EXECUTABLE_COMMANDS, false);
  });

  test('module carries the not-wired warning header', () => {
    const source = readFileSync(new URL('../src/execution/command-runner.js', import.meta.url), 'utf8');
    assert.match(source, /NOT WIRED INTO THE LIVE SERVER/);
    assert.match(source, /must NOT be exposed/i);
  });
});

describe('command-runner: file ops confined to home', () => {
  test('create/copy/move/delete inside home works; overwrite refused', async () => {
    assert.equal((await commandRunner.createFile(join(fakeHome, 'a.txt'))).success, true);
    assert.equal((await commandRunner.createFile(join(fakeHome, 'a.txt'))).success, false);
    assert.equal((await commandRunner.copyFile(join(fakeHome, 'a.txt'), join(fakeHome, 'b.txt'))).success, true);
    assert.equal((await commandRunner.copyFile(join(fakeHome, 'a.txt'), join(fakeHome, 'b.txt'))).success, false);
    assert.equal((await commandRunner.moveFile(join(fakeHome, 'b.txt'), join(fakeHome, 'c.txt'))).success, true);
    assert.equal(existsSync(join(fakeHome, 'c.txt')), true);
    assert.equal((await commandRunner.deletePath(join(fakeHome, 'c.txt'))).success, true);
    assert.equal(existsSync(join(fakeHome, 'c.txt')), false);
  });

  test('path traversal outside home is refused and the file survives', async () => {
    const victim = join(outsideDir, 'victim.txt');
    writeFileSync(victim, 'keep me');
    const traversal = join(fakeHome, '..', victim.split('/').slice(-2).join('/'));
    for (const attempt of [victim, traversal, '/etc/hostname']) {
      const result = await commandRunner.deletePath(attempt);
      assert.equal(result.success, false, `deletePath(${attempt}) must be refused`);
    }
    assert.equal(readFileSync(victim, 'utf8'), 'keep me');

    assert.equal((await commandRunner.createFile(join(outsideDir, 'new.txt'))).success, false);
    assert.equal(existsSync(join(outsideDir, 'new.txt')), false);
    assert.equal(
      (await commandRunner.copyFile(join(fakeHome, 'a.txt'), join(outsideDir, 'copy.txt'))).success,
      false
    );
    assert.equal(existsSync(join(outsideDir, 'copy.txt')), false);
  });

  test('home root and well-known top-level dirs cannot be deleted', async () => {
    assert.equal((await commandRunner.deletePath(fakeHome)).success, false);
    mkdirSync(join(fakeHome, 'Documents'), { recursive: true });
    writeFileSync(join(fakeHome, 'Documents', 'keep.txt'), 'x');
    assert.equal((await commandRunner.deletePath(join(fakeHome, 'Documents'))).success, false);
    assert.equal(existsSync(join(fakeHome, 'Documents', 'keep.txt')), true);
  });

  test('symlink escape is refused', async (t) => {
    if (process.platform === 'win32') return t.skip('symlink semantics differ on win32');
    const secret = join(outsideDir, 'secret.txt');
    writeFileSync(secret, 'secret');
    symlinkSync(outsideDir, join(fakeHome, 'escape-link'));
    // Deleting/copying through a symlinked dir that leaves home:
    assert.equal((await commandRunner.deletePath(join(fakeHome, 'escape-link', 'secret.txt'))).success, false);
    assert.equal(
      (await commandRunner.copyFile(join(fakeHome, 'escape-link', 'secret.txt'), join(fakeHome, 'stolen.txt'))).success,
      false
    );
    assert.equal(readFileSync(secret, 'utf8'), 'secret');
    assert.equal(existsSync(join(fakeHome, 'stolen.txt')), false);
    // Creating through the escape link is refused too.
    assert.equal((await commandRunner.createFile(join(fakeHome, 'escape-link', 'planted.txt'))).success, false);
    assert.equal(existsSync(join(outsideDir, 'planted.txt')), false);
  });

  test('credential dirs inside home are refused', async () => {
    mkdirSync(join(fakeHome, '.ssh'), { recursive: true });
    writeFileSync(join(fakeHome, '.ssh', 'id_fake'), 'fake');
    assert.equal((await commandRunner.deletePath(join(fakeHome, '.ssh', 'id_fake'))).success, false);
    assert.equal(existsSync(join(fakeHome, '.ssh', 'id_fake')), true);
  });
});

describe('command-runner: sudo never happens by surprise', () => {
  test('installPackage on linux refuses without allowSudo', async () => {
    const result = await commandRunner.installPackage('git', 'linux');
    assert.equal(result.success, false);
    assert.match(result.error, /sudo/i);
  });

  test('unknown platform is refused, not defaulted to linux/sudo', async () => {
    const result = await commandRunner.installPackage('git', 'plan9');
    assert.equal(result.success, false);
    assert.match(result.error, /Unknown platform/);
  });

  test('invalid package names still throw', async () => {
    await assert.rejects(() => commandRunner.installPackage('git; rm -rf /', 'linux', { allowSudo: true }));
  });

  test('configureServices refuses sudo and unknown services', async (t) => {
    if (process.platform !== 'linux') return t.skip('systemctl path is linux-only');
    const [allowed, unknown] = await commandRunner.configureServices(['enable-ssh', 'enable-evil-service']);
    assert.equal(allowed.success, false);
    assert.match(allowed.error, /sudo/i);
    assert.equal(unknown.success, false);
    assert.match(unknown.error, /not allowed/i);
  });
});

describe('command-runner: setupDesktopEnvironment is honest', () => {
  test('theme/layout are labelled not-implemented, never success', async () => {
    const results = await commandRunner.setupDesktopEnvironment({
      theme: { mode: 'dark' },
      layout: 'console'
    });
    const theme = results.find(r => r.theme);
    const layout = results.find(r => r.layout);
    assert.ok(theme && layout);
    for (const entry of [theme, layout]) {
      assert.equal(entry.success, false);
      assert.equal(entry.implemented, false);
      assert.equal(entry.status, 'not-implemented');
      assert.match(entry.message, /not (applied|configured)/i);
      assert.doesNotMatch(entry.message, /^(Theme|Layout) .* (applied|configured)$/i);
    }
    // Directories really were created inside the (fake) home.
    assert.equal(existsSync(join(fakeHome, 'Desktop')), true);
  });

  test('missing config does not throw', async () => {
    const results = await commandRunner.setupDesktopEnvironment();
    assert.ok(Array.isArray(results));
  });
});

describe('command-runner: setWallpaper', () => {
  test('quote-injection filename is refused before any command runs', async () => {
    const evil = join(fakeHome, 'x"; do shell script "id".png');
    writeFileSync(evil, 'not really a png');
    const result = await commandRunner.setWallpaper(evil);
    assert.equal(result.success, false);
    assert.match(result.error, /disallowed characters/);
  });

  test('wallpaper outside home / via symlink escape / non-image is refused', async (t) => {
    const outside = join(outsideDir, 'pic.png');
    writeFileSync(outside, 'x');
    assert.equal((await commandRunner.setWallpaper(outside)).success, false);

    if (process.platform !== 'win32') {
      symlinkSync(outside, join(fakeHome, 'linked.png'));
      assert.equal((await commandRunner.setWallpaper(join(fakeHome, 'linked.png'))).success, false);
    } else {
      t.diagnostic('symlink case skipped on win32');
    }

    const notImage = join(fakeHome, 'notes.txt');
    writeFileSync(notImage, 'x');
    assert.equal((await commandRunner.setWallpaper(notImage)).success, false);
    assert.equal((await commandRunner.setWallpaper(join(fakeHome, 'missing.png'))).success, false);
  });
});

describe('command-runner: createScheduledTask merges, never clobbers', () => {
  test('mergeCrontab preserves unrelated entries and replaces only its own', () => {
    const existing = [
      '# my jobs',
      '0 9 * * * /usr/bin/backup # keep me',
      '30 8 * * * /bin/old # ai-os:daily',
      ''
    ].join('\n');
    const merged = commandRunner.mergeCrontab(existing, 'daily', '15 7 * * * /bin/new # ai-os:daily');
    assert.match(merged, /# my jobs/);
    assert.match(merged, /\/usr\/bin\/backup # keep me/);
    assert.doesNotMatch(merged, /\/bin\/old/);
    assert.match(merged, /15 7 \* \* \* \/bin\/new # ai-os:daily/);
    assert.equal(merged.match(/ai-os:daily/g).length, 1);
  });

  test('invalid schedule / task name / % command are refused', async () => {
    assert.equal((await commandRunner.createScheduledTask('ok', 'not a schedule', '/bin/true')).success, false);
    assert.equal((await commandRunner.createScheduledTask('bad;name', '0 9 * * *', '/bin/true')).success, false);
    assert.equal((await commandRunner.createScheduledTask('ok', '0 9 * * *', '/bin/echo % /bin/evil')).success, false);
  });

  test('installing via a fake crontab preserves existing entries', async (t) => {
    if (process.platform === 'win32') return t.skip('crontab path is unix-only');
    const binDir = join(fakeHome, 'fake-bin');
    mkdirSync(binDir, { recursive: true });
    const store = join(fakeHome, 'fake-crontab-store.txt');
    writeFileSync(store, '0 9 * * * /usr/bin/backup # keep me\n');
    // Fake `crontab`: `-l` prints the store, `<file>` replaces the store.
    writeFileSync(join(binDir, 'crontab'), [
      '#!/bin/sh',
      `STORE="${store}"`,
      'if [ "$1" = "-l" ]; then cat "$STORE"; exit 0; fi',
      'cat "$1" > "$STORE"',
      ''
    ].join('\n'), { mode: 0o755 });

    process.env.PATH = `${binDir}:${originalPath}`;
    try {
      const result = await commandRunner.createScheduledTask('daily', '15 7 * * *', '/bin/echo hi');
      assert.equal(result.success, true, result.error);
    } finally {
      process.env.PATH = originalPath;
    }
    const installed = readFileSync(store, 'utf8');
    assert.match(installed, /\/usr\/bin\/backup # keep me/, 'existing job must survive');
    assert.match(installed, /15 7 \* \* \* \/bin\/echo hi # ai-os:daily/);
  });
});

describe('boot-kernel: defaults are loopback + auth-on-with-key', () => {
  test('config defaults: host 127.0.0.1, auth required when apiKey set', () => {
    const kernel = new BootKernel({ apiKey: FAKE_KEY });
    assert.equal(kernel.config.host, '127.0.0.1');
    assert.equal(kernel.isAuthRequired(), true);

    const keyless = new BootKernel({});
    assert.equal(keyless.config.host, '127.0.0.1');
    assert.equal(keyless.isAuthRequired(), false);

    const explicitOff = new BootKernel({ apiKey: FAKE_KEY, requireAuth: false });
    assert.equal(explicitOff.isAuthRequired(), false);

    // Config spread can no longer smuggle overrides past normalisation.
    const smuggled = new BootKernel({ bareMetal: 'yes', port: 'evil', host: '' });
    assert.equal(smuggled.config.bareMetal, false);
    assert.equal(smuggled.config.port, 3000);
    assert.equal(smuggled.config.host, '127.0.0.1');
  });

  test('secure boot is honest: unknown unless the EFI variable says so', () => {
    const kernel = new BootKernel({});
    const value = kernel.checkSecureBoot();
    assert.ok([true, false, 'unknown'].includes(value));
    if (!existsSync('/sys/firmware/efi/efivars')) {
      assert.equal(value, 'unknown');
    }
  });

  test('privacy privileges default to least-privilege', async () => {
    const kernel = new BootKernel({ apiKey: FAKE_KEY });
    await kernel.loadAIModels({ score: 20, cores: 2, ram: 4 });
    assert.deepEqual(kernel.privacyAI.privileges, {
      kernel: false, system: false, network: false, files: false, processes: false
    });
  });

  test('refuses non-loopback bind without an apiKey', async () => {
    const kernel = new BootKernel({ host: '0.0.0.0', port: 0 });
    await assert.rejects(() => kernel.startAPIs(), /without an apiKey/);
    assert.equal(kernel.server, null);
  });
});

describe('boot-kernel: HTTP surface', () => {
  let kernel;
  let base;

  before(async () => {
    kernel = new BootKernel({ apiKey: FAKE_KEY, port: 0 });
    kernel.bootContext = { bareMetal: false, hardwareScore: 50 };
    kernel.accessConfig = { kernel: false };
    await kernel.startAPIs();
    const address = kernel.server.address();
    assert.equal(address.address, '127.0.0.1', 'must bind loopback only');
    base = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await kernel.shutdown();
  });

  test('unauthenticated /health is minimal; authenticated is detailed', async () => {
    const anon = await (await fetch(`${base}/health`)).json();
    assert.deepEqual(anon, { status: 'ok' });

    const authed = await (await fetch(`${base}/health`, {
      headers: { 'x-api-key': FAKE_KEY }
    })).json();
    assert.equal(authed.status, 'running');
    assert.ok('systemAccess' in authed);
  });

  test('/system/introspect requires the key (401 anon / wrong key, 200 right key)', async () => {
    assert.equal((await fetch(`${base}/system/introspect`)).status, 401);
    assert.equal((await fetch(`${base}/system/introspect`, {
      headers: { 'x-api-key': 'wrong-fake-key' }
    })).status, 401);
    const ok = await fetch(`${base}/system/introspect`, {
      headers: { authorization: `Bearer ${FAKE_KEY}` }
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.hardware.hardwareScore, 50);
  });

  test('/api requires auth by default because an apiKey is configured', async () => {
    assert.equal((await fetch(`${base}/api/anything`)).status, 401);
    // Authenticated but unimplemented route: honest 404, not fake success.
    assert.equal((await fetch(`${base}/api/anything`, {
      headers: { 'x-api-key': FAKE_KEY }
    })).status, 404);
  });

  test('malformed JSON gets a 400 JSON error, oversized gets 413', async () => {
    const bad = await fetch(`${base}/api/anything`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': FAKE_KEY },
      body: '{not json'
    });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /Invalid JSON/);

    const big = await fetch(`${base}/api/anything`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': FAKE_KEY },
      body: JSON.stringify({ blob: 'x'.repeat(200 * 1024) })
    });
    assert.equal(big.status, 413);
  });

  test('access log never contains headers or the api key', async () => {
    await fetch(`${base}/api/anything`, { headers: { 'x-api-key': FAKE_KEY } });
    const log = kernel.privacyAI.accessLog;
    assert.ok(log.length > 0);
    for (const entry of log) {
      assert.equal('headers' in entry, false);
      assert.equal(JSON.stringify(entry).includes(FAKE_KEY), false);
    }
  });

  test('shutdown awaits close and is idempotent', async () => {
    const k = new BootKernel({ apiKey: FAKE_KEY, port: 0 });
    await k.startAPIs();
    const { port } = k.server.address();
    await k.shutdown();
    assert.equal(k.server, null);
    await k.shutdown(); // second call must not throw/hang
    await assert.rejects(() => fetch(`http://127.0.0.1:${port}/health`));
  });

  test('introspect fails closed (503) when no apiKey is configured', async () => {
    const k = new BootKernel({ port: 0 });
    await k.startAPIs();
    try {
      const { port } = k.server.address();
      const res = await fetch(`http://127.0.0.1:${port}/system/introspect`);
      assert.equal(res.status, 503);
    } finally {
      await k.shutdown();
    }
  });
});
