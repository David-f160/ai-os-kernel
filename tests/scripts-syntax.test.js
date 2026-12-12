/**
 * Every shipped JS file must at least parse.
 * Regression guard: scripts/create-bootable-usb.js once contained
 * unescaped PowerShell/Bash `${...}` and backtick-n sequences inside
 * JS template literals, so `node --check` failed and the builder
 * could not run at all — while the test suite stayed green.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function jsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...jsFiles(full));
    else if (entry.endsWith('.js')) out.push(full);
  }
  return out;
}

describe('shipped JS parses', () => {
  it('node --check passes for every file in src/ and scripts/', () => {
    const files = [...jsFiles(join(ROOT, 'src')), ...jsFiles(join(ROOT, 'scripts'))];
    assert.ok(files.length > 20, `expected many files, found ${files.length}`);
    const failures = [];
    for (const file of files) {
      try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
      } catch (err) {
        failures.push(`${file}: ${err.stderr?.toString().split('\n')[0] ?? err.message}`);
      }
    }
    assert.deepEqual(failures, []);
  });
});
