#!/usr/bin/env node
/**
 * Legacy entry point — delegates to the one maintained builder.
 *
 * This file used to contain a second, stale copy of the whole build
 * (wrong Alpine firmware package names, an /etc/inittab overwrite that
 * stopped OpenRC from ever starting, `need net` blocking the service,
 * an ISO with no root filesystem on it). Keeping two builders meant
 * fixes landed in one and not the other. There is now exactly one
 * builder: scripts/build-bootable-simple.js (`npm run build:usb`).
 */
import { spawnSync } from 'child_process';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
console.log('create-bootable-usb.js is a legacy alias — running scripts/build-bootable-simple.js');
const r = spawnSync(process.execPath, [join(root, 'scripts', 'build-bootable-simple.js'), ...process.argv.slice(2)], { stdio: 'inherit', cwd: root });
process.exit(r.status ?? 1);
