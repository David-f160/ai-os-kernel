#!/usr/bin/env node
/**
 * One-command quickstart launcher (`npm start`).
 *
 * The kernel itself refuses to boot without AI_OS_MASTER_KEY and
 * AI_OS_ENCRYPTION_KEY and never uses built-in defaults. For a first
 * run on your own PC this launcher generates those two secrets once,
 * stores them in configs/secrets.env (mode 0600, gitignored, never
 * printed), and reuses them on later starts so your encrypted vault
 * keeps working. Environment variables you set yourself always win.
 * Delete configs/secrets.env only if you also delete the vault —
 * without the same master key, saved API keys cannot be decrypted.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const configDir = process.env.AI_OS_CONFIG_DIR || join(root, 'configs');
const secretsPath = join(configDir, 'secrets.env');
const KEYS = ['AI_OS_MASTER_KEY', 'AI_OS_ENCRYPTION_KEY'];

export function loadOrCreateSecrets(path = secretsPath, env = process.env) {
  const stored = {};
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^(AI_OS_MASTER_KEY|AI_OS_ENCRYPTION_KEY)=([A-Za-z0-9+/=_-]{32,})$/);
      if (m) stored[m[1]] = m[2];
    }
  }
  let created = false;
  for (const key of KEYS) {
    if (!env[key] && !stored[key]) {
      stored[key] = randomBytes(32).toString('hex');
      created = true;
    }
  }
  if (created) {
    mkdirSync(dirname(path), { recursive: true });
    const body = KEYS.map((k) => `${k}=${stored[k]}`).join('\n') + '\n';
    writeFileSync(path, body, { mode: 0o600 });
    try { chmodSync(path, 0o600); } catch { /* Windows ACLs differ */ }
  }
  return { values: stored, created };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values, created } = loadOrCreateSecrets();
  if (created) {
    // Print the real path: with AI_OS_CONFIG_DIR set it is not
    // configs/secrets.env, and telling the user the wrong place to
    // keep safe is a first-run trap.
    console.log(`First run: generated local secrets in ${secretsPath} (private, never printed).`);
    console.log('Keep that file — it unlocks your encrypted API-key vault.');
  }
  const env = { ...process.env };
  for (const key of KEYS) if (!env[key]) env[key] = values[key];
  const child = spawn(process.execPath, [join(root, 'src/core/kernel.js')], {
    cwd: root, env, stdio: 'inherit'
  });
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => child.kill(sig));
  }
}
