/**
 * Shared config locations + atomic JSON writes.
 *
 * All user config (key vault, layout, themes, panels, performance)
 * lives in the repo's configs/ directory — resolved from this file's
 * location, NOT process.cwd(). Launching the kernel from another
 * directory must not silently reset the dashboard or scatter config
 * files across the filesystem.
 *
 * Multi-process honesty: every write is atomic (temp + rename), so
 * a crash or a second process can never leave a corrupt/half-written
 * config. The key vault additionally serializes its
 * read-modify-write under a lockfile and reloads inside the lock
 * (see KeyManager), so two processes cannot clobber each other's
 * saved keys. Layout/theme/panel/performance managers keep their
 * state in memory and write whole files, so if two kernels run at
 * once those settings are last-writer-wins (never corrupt, but one
 * copy's change can overwrite the other's). Running a single kernel
 * is the supported setup for customization state.
 */

import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/**
 * Cross-process lock via mkdir, which is atomic on Linux, macOS and
 * Windows: exactly one process creates the lock directory, everyone
 * else gets EEXIST. Used to serialize read-modify-write cycles on
 * the key vault so two AI OS processes cannot clobber each other's
 * saved keys (atomic rename alone prevents corruption, but the
 * last writer still wins and silently drops the other's change).
 *
 * The locked section MUST be synchronous: waiting processes sleep
 * with Atomics.wait, which blocks their event loop, so a holder
 * that awaited inside the lock could deadlock a waiter in the same
 * process. Holders here only do sync file/crypto work (~100ms).
 *
 * Stale locks: a crashed holder leaves the directory behind. If its
 * mtime is older than staleMs (default 30s — far longer than any
 * legitimate hold), a waiter removes and retakes it. If a live
 * holder keeps it past timeoutMs (default 10s), the waiter throws
 * an honest error instead of writing unlocked.
 *
 * Returns fn()'s value; the lock is always released.
 */
export function withFileLockSync(lockDir, fn, options = {}) {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const staleMs = options.staleMs ?? 30_000;
  const label = options.label || 'config';
  mkdirSync(dirname(lockDir), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      mkdirSync(lockDir);
      break; // lock acquired
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let ageMs = null;
      try {
        ageMs = Date.now() - statSync(lockDir).mtimeMs;
      } catch { /* vanished between mkdir and stat — retry */ }
      if (ageMs !== null && ageMs > staleMs) {
        // Holder crashed (or is stuck far beyond any real hold):
        // steal the stale lock and retry acquisition.
        try { rmSync(lockDir, { recursive: true, force: true }); } catch { /* raced */ }
        continue;
      }
      if (Date.now() >= deadline) {
        const err = new Error(
          `The ${label} is locked by another AI OS process — close the other copy and try again`
        );
        err.kind = 'config-locked';
        throw err;
      }
      // Short sleep without burning CPU on a weak PC. Node allows
      // Atomics.wait on the main thread (browsers do not).
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    // Owner note for debugging a stuck lock (pid + time, no secrets).
    try {
      writeFileSync(join(lockDir, 'owner.json'),
        JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }) + '\n',
        { mode: 0o600 });
    } catch { /* best effort */ }
    return fn();
  } finally {
    try { rmSync(lockDir, { recursive: true, force: true }); } catch { /* stale-steal will clear it */ }
  }
}
