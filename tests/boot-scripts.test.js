/**
 * Regression guards for the boot/USB build scripts (Phase 2 audit).
 * The canonical builder is scripts/build-bootable-simple.js; every
 * other builder entry point must delegate to it instead of carrying
 * a second copy of the build that drifts and breaks (that is exactly
 * how the Windows/Linux/macOS builders ended up unable to boot).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
// Code only (comments legitimately mention the old bugs by name).
const code = (p) => read(p).split('\n').filter(l => !/^\s*(\/\/|\*|#)/.test(l)).join('\n');

describe('boot build scripts', () => {
  it('package.json build:usb points at the canonical builder', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.scripts['build:usb'], 'node scripts/build-bootable-simple.js');
    assert.ok(existsSync(join(ROOT, 'scripts/build-bootable-simple.js')));
  });

  it('legacy builders delegate instead of duplicating the build', () => {
    for (const f of ['scripts/create-bootable-usb.js', 'scripts/build-usb.js',
                     'scripts/create-bootable-usb-linux.sh', 'scripts/create-bootable-usb-macos.sh']) {
      assert.match(read(f), /build-bootable-simple\.js/, `${f} must delegate to the canonical builder`);
    }
    const win = code('scripts/create-bootable-usb-windows.js');
    assert.match(win, /build-bootable-simple\.js/, 'windows builder must run the canonical builder in WSL2');
    // Stale-build markers that made images unbootable:
    for (const bad of ['limine deploy', 'linux-firmware-atheros', 'linux-firmware-realtek', 'need net']) {
      assert.ok(!win.includes(bad), `windows builder still contains stale build step: ${bad}`);
    }
  });

  it('no hard-coded root password or default secrets in build scripts', () => {
    for (const f of ['scripts/build-bootable-simple.js', 'scripts/create-bootable-usb-windows.js',
                     'scripts/create-bootable-usb.js', 'scripts/build-usb.js']) {
      const src = code(f);
      assert.ok(!/root:[A-Za-z0-9]/.test(src.replace(/root:\$\{/g, '')), `${f} sets a literal root password`);
      assert.ok(!/AI_OS_(MASTER|ENCRYPTION)_KEY=[0-9a-f]{16}/.test(src), `${f} hard-codes a secret key`);
    }
    // Canonical builder: random per image, saved next to the image.
    const canon = read('scripts/build-bootable-simple.js');
    assert.match(canon, /randomBytes\(12\)/);
    assert.match(canon, /ai-os-kernel\.root-password\.txt/);
    assert.match(canon, /getty -n -l \/usr\/local\/bin\/ai-os-console/, 'tty1 auto-login stays as documented (banner, then shell)');
    // First-boot banner is installed by the builder, not just shipped.
    assert.match(canon, /ai-os-welcome\.sh/);
    assert.match(canon, /usr', 'local', 'bin', 'ai-os-welcome'/);
  });

  it('image start.sh binds LAN so the dashboard is reachable', () => {
    // Kernel default is loopback-only; without AI_OS_HOST in the
    // image's start.sh the dashboard is unreachable from any other
    // device and the booted PC has no browser — verified in QEMU.
    assert.match(read('scripts/build-bootable-simple.js'), /AI_OS_HOST="0\.0\.0\.0"/);
  });

  it('canonical builder does not bake configs/ secrets into the image', () => {
    const canon = read('scripts/build-bootable-simple.js');
    assert.ok(!/cp -r .*configs/.test(canon), 'must not copy all of configs/ (keys.enc, .master.key, layout)');
    assert.match(canon, /default\.json/);
  });

  it('USB writers default to output/ai-os-kernel.img and check size', () => {
    const sh = read('scripts/write-usb.sh');
    assert.match(sh, /output\/ai-os-kernel\.img/);
    assert.match(sh, /blockdev --getsize64/);
    const ps1 = read('scripts/write-usb.ps1');
    assert.match(ps1, /output\\ai-os-kernel\.img/);
    assert.match(ps1, /Get-Partition -DriveLetter/, 'ps1 must resolve a drive letter to its disk');
    assert.ok(!/DevicePath -like/.test(ps1), 'ps1 must not match -Device against DevicePath');
  });

  it('image outputs and root-password file are gitignored', () => {
    const gi = read('.gitignore');
    assert.match(gi, /^output\/$/m);
    assert.match(gi, /root-password/);
  });

  it('BOOT.md has no fake npm scripts or stale writer instructions', () => {
    const boot = read('BOOT.md');
    const pkg = JSON.parse(read('package.json'));
    for (const m of boot.matchAll(/npm run ([a-z0-9:_-]+)/g)) {
      assert.ok(pkg.scripts[m[1]], `BOOT.md mentions nonexistent npm script: ${m[1]}`);
    }
    assert.ok(!boot.includes('create-usb.sh'), 'BOOT.md mentions nonexistent create-usb.sh');
    assert.ok(!boot.includes('-Device X:'), 'BOOT.md must not tell users to pass a placeholder drive letter');
  });
});
