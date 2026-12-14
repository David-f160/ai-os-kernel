#!/usr/bin/env node
/**
 * Cross-platform entry point for the bootable USB/ISO build.
 * There is exactly one maintained builder
 * (scripts/build-bootable-simple.js); on Windows it runs inside WSL2
 * via scripts/create-bootable-usb-windows.js. This file used to
 * delegate Linux/macOS to stale shell copies of the build and tried
 * to run a .js file through wsl.exe on Windows — neither could work.
 * `npm run build:usb` already points at the canonical builder; this
 * alias exists for anyone running the file directly.
 */
import { spawnSync } from 'child_process';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.platform === 'win32'
  ? 'create-bootable-usb-windows.js'
  : 'build-bootable-simple.js';
console.log(`Platform ${process.platform} -> scripts/${target}`);
const r = spawnSync(process.execPath, [join(root, 'scripts', target), ...process.argv.slice(2)], { stdio: 'inherit', cwd: root });
process.exit(r.status ?? 1);
