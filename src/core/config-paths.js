/**
 * Shared config locations + atomic JSON writes.
 *
 * All user config (key vault, layout, themes, panels, performance)
 * lives in the repo's configs/ directory — resolved from this file's
 * location, NOT process.cwd(). Launching the kernel from another
 * directory must not silently reset the dashboard or scatter config
 * files across the filesystem.
 */

import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function configsDir() {
  // AI_OS_CONFIG_DIR lets tests (and portable installs) keep config
  // somewhere else; default is the repo's configs/ directory.
  return process.env.AI_OS_CONFIG_DIR || join(repoRoot, 'configs');
}

/**
 * Write JSON atomically (temp file in same dir + rename) with
 * owner-only permissions, so a crash mid-write cannot corrupt the
 * previous good config.
 */
export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows ACLs: best effort */ }
  renameSync(tmp, path);
  try { chmodSync(path, 0o600); } catch { /* Windows ACLs: best effort */ }
}
