#!/usr/bin/env node
/**
 * Plain copy build: src/ + configs/default.json -> dist/.
 * (Not the bootable-image build — that is `npm run build:usb`.)
 *
 * The old version crashed immediately (existsSync/execSync were used
 * but never imported), "minified" JS with regexes that corrupt string
 * literals (e.g. stripping // inside URLs), wrote into build/ — the
 * boot builder's work directory — and claimed output in dist/ while
 * dist/ stayed empty. It also copied all of configs/, which can hold
 * keys.enc / .master.key / the user's layout; only the shipped
 * default.json is copied now.
 */
import { mkdirSync, readdirSync, statSync, copyFileSync, existsSync, rmSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(ROOT, 'dist');

function copyTree(src, dest) {
  mkdirSync(dest, { recursive: true });
  let n = 0;
  for (const entry of readdirSync(src)) {
    if (entry === 'node_modules') continue;
    const s = join(src, entry), d = join(dest, entry);
    if (statSync(s).isDirectory()) n += copyTree(s, d);
    else { copyFileSync(s, d); n++; }
  }
  return n;
}

rmSync(distDir, { recursive: true, force: true });
const files = copyTree(join(ROOT, 'src'), join(distDir, 'src'));
mkdirSync(join(distDir, 'configs'), { recursive: true });
if (existsSync(join(ROOT, 'configs', 'default.json'))) {
  copyFileSync(join(ROOT, 'configs', 'default.json'), join(distDir, 'configs', 'default.json'));
}
copyFileSync(join(ROOT, 'package.json'), join(distDir, 'package.json'));
console.log(`Build complete: ${files} source files copied to dist/ (run: cd dist && npm install --omit=dev && npm start)`);
