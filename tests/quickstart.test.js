import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOrCreateSecrets } from '../scripts/start.js';

test('quickstart generates private secrets once and reuses them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aios-quick-'));
  const path = join(dir, 'secrets.env');
  const first = loadOrCreateSecrets(path, {});
  assert.equal(first.created, true);
  assert.match(first.values.AI_OS_MASTER_KEY, /^[0-9a-f]{64}$/);
  assert.match(first.values.AI_OS_ENCRYPTION_KEY, /^[0-9a-f]{64}$/);
  assert.notEqual(first.values.AI_OS_MASTER_KEY, first.values.AI_OS_ENCRYPTION_KEY);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
  const second = loadOrCreateSecrets(path, {});
  assert.equal(second.created, false);
  assert.deepEqual(second.values, first.values);
  assert.ok(readFileSync(path, 'utf8').includes('AI_OS_MASTER_KEY='));
});
