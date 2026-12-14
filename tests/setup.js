/**
 * Test setup — loaded via `node --test --import ./tests/setup.js`.
 * (Node's built-in test runner has no Jest-style setupFiles hook.)
 */

// Global test configuration
global.TIMEOUT = 10000;

// Security modules now REQUIRE real passphrases (see src/security/).
// Tests use clearly-labelled throwaway values — never real secrets.
// `??=` lets a caller override them, e.g. in CI.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Isolate all config writes (layout/themes/setup flag/vault defaults)
// in a throwaway dir so tests never touch the repo's real configs/.
process.env.AI_OS_CONFIG_DIR ??= mkdtempSync(join(tmpdir(), 'aios-test-config-'));
process.env.AI_OS_MASTER_KEY ??= 'test-only-master-key-do-not-use-in-production-0123456789abcdef';
process.env.AI_OS_ENCRYPTION_KEY ??= 'test-only-encryption-key-do-not-use-in-production-0123456789abcdef';
