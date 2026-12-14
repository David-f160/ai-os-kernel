#!/usr/bin/env node
/**
 * Create Bootable AI OS USB/ISO - Windows (via WSL2)
 *
 * This script does NOT contain its own build logic. It used to: a
 * second, stale copy of the whole build embedded as a bash string,
 * which had drifted far from the maintained builder (no OpenRC /
 * alpine-base, Alpine firmware package names that do not exist,
 * `limine deploy` which Limine v12 removed, an ISO with no root
 * filesystem on it, `need net` blocking the service, no tty1
 * auto-login, Windows paths handed to WSL). It could not produce a
 * booting image.
 *
 * Now it just: (1) checks WSL2, (2) installs the host build tools
 * inside WSL2, (3) runs the one maintained builder,
 * scripts/build-bootable-simple.js, inside WSL2 against this same
 * project folder. Output lands in output/ exactly as on Linux:
 * ai-os-kernel.img, ai-os-kernel.iso, ai-os-kernel.root-password.txt.
 *
 * Run from Windows:  npm run build:usb:windows
 * You will be asked for your WSL sudo password for the apt step.
 */
import { spawnSync } from 'child_process';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// WSL path of this project, derived from the real location
// (C:\Users\you\ai-os-kernel -> /mnt/c/Users/you/ai-os-kernel).
const WSL_PROJECT_ROOT = (() => {
  const winPath = PROJECT_ROOT.replace(/\\/g, '/');
  const m = winPath.match(/^([A-Za-z]):\/(.*)$/);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2]}` : winPath;
})();

function wsl(args) {
  return spawnSync('wsl.exe', args, { stdio: 'inherit' });
}

function main() {
  console.log('AI OS Kernel - Bootable USB/ISO Builder (Windows via WSL2)');
  if (process.platform !== 'win32') {
    console.error('This entry point is for Windows. On Linux/macOS run: npm run build:usb');
    process.exit(1);
  }
  const status = spawnSync('wsl.exe', ['--status'], { stdio: 'ignore' });
  if (status.status !== 0) {
    console.error('WSL2 not found. Install it first:');
    console.error('  1. Open PowerShell as Administrator');
    console.error('  2. Run: wsl --install');
    console.error('  3. Restart, open Ubuntu once to create your Linux user');
    console.error('  4. Re-run: npm run build:usb:windows');
    process.exit(1);
  }
  console.log('WSL2 available. Installing build tools inside WSL2 (sudo password may be asked)...');
  // Host tools the canonical builder needs. Ubuntu package names:
  // sgdisk=gdisk, mkfs.vfat=dosfstools, mkfs.ext4=e2fsprogs,
  // mcopy/mmd=mtools. No apt Limine package is usable for this build
  // — the builder downloads Limine itself and compiles it (gcc/make).
  const apt = wsl(['bash', '-lc',
    'sudo apt-get update -qq && sudo apt-get install -y -qq xorriso gdisk dosfstools e2fsprogs mtools gcc make openssl nodejs npm curl ca-certificates']);
  if (apt.status !== 0) {
    console.error('Failed to install build tools inside WSL2. Open Ubuntu and run the apt-get line above by hand to see the error.');
    process.exit(apt.status ?? 1);
  }
  console.log(`Building in WSL2 from ${WSL_PROJECT_ROOT} (downloads Alpine + packages; several minutes)...`);
  // sudo: the builder mounts proc/sys/dev in a chroot for mkinitfs
  // and chowns the ISO tree, which needs root inside WSL2.
  const build = wsl(['bash', '-lc',
    `cd "${WSL_PROJECT_ROOT}" && sudo node scripts/build-bootable-simple.js`]);
  if (build.status !== 0) {
    console.error('Build failed inside WSL2 - see the output above.');
    process.exit(build.status ?? 1);
  }
  console.log('\nBuild complete. Output files:');
  console.log(`  ${join(PROJECT_ROOT, 'output', 'ai-os-kernel.img')}  - raw USB disk image (flash this)`);
  console.log(`  ${join(PROJECT_ROOT, 'output', 'ai-os-kernel.iso')}  - bootable ISO (VM / DVD)`);
  console.log(`  ${join(PROJECT_ROOT, 'output', 'ai-os-kernel.root-password.txt')}  - this image's random root password`);
  console.log('Flashing steps (balenaEtcher / Rufus DD mode): see BOOT.md. The USB stick will be wiped.');
}

main();
