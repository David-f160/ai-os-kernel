/**
 * Tests for the plugin lifecycle.
 *
 * Regression: the example plugin used to fail at boot with
 * "Plugin not setup. Call setup() first." because the plugin manager
 * called initialize() without ever calling setup() first.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PluginManager } from '../src/plugins/plugin-manager.js';
import { ExamplePlugin } from '../src/plugins/example-plugin.js';

describe('Plugin lifecycle', () => {
  test('manager calls setup() before initialize() — example plugin boots clean', async () => {
    const manager = new PluginManager();
    const plugin = new ExamplePlugin();
    manager.register('example', plugin);

    const kernelRef = { name: 'test-kernel' };
    const results = await manager.initialize(kernelRef);

    assert.equal(results.length, 1);
    assert.equal(results[0].success, true, 'example plugin must initialize without error');
    assert.equal(plugin.initialized, true);
    assert.equal(plugin.kernelRef, kernelRef, 'setup() must receive the kernel reference');
  });

  test('a plugin without setup() still initializes', async () => {
    const manager = new PluginManager();
    manager.register('simple', {
      async initialize() { return 'ok'; }
    });
    const results = await manager.initialize();
    assert.equal(results[0].success, true);
  });

  test('a plugin that is already set up is not set up twice', async () => {
    const manager = new PluginManager();
    let setupCalls = 0;
    manager.register('counted', {
      initialized: false,
      setup() { setupCalls += 1; this.initialized = true; },
      async initialize() {
        if (!this.initialized) throw new Error('Plugin not setup. Call setup() first.');
        return 'ok';
      }
    });
    const results = await manager.initialize();
    assert.equal(results[0].success, true);
    assert.equal(setupCalls, 1);
  });
});
