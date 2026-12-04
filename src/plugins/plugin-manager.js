/**
 * Plugin Manager for AI OS Kernel
 *
 * Manages extensible plugins that can add functionality to the AI OS Kernel.
 * Plugins can hook into the kernel's lifecycle events and extend capabilities.
 */

import { EventEmitter } from 'events';

export class PluginManager extends EventEmitter {
  constructor() {
    super();
    this.plugins = new Map();
  }

  /**
   * Register a plugin
   * @param {string} name - Plugin name
   * @param {object} plugin - Plugin instance with setup(), initialize(), cleanup() methods
   */
  register(name, plugin) {
    if (this.plugins.has(name)) {
      console.warn(`⚠️  Plugin”${name}“ is already registered`);
      return false;
    }
    this.plugins.set(name, plugin);
    console.log(`🔌 Plugin registered: ${name}`);
    return true;
  }

  /**
   * Initialize all registered plugins
   * @param {object} [kernelRef] - Reference to the kernel, passed to each
   *   plugin's setup() before initialize() is called. Plugins require
   *   setup() to run first (they throw "Plugin not setup" otherwise),
   *   so the manager owns that lifecycle step instead of leaving it
   *   to every caller.
   * @returns {Promise<Array>} Results from each plugin's initialize()
   */
  async initialize(kernelRef) {
    const results = [];
    for (const [name, plugin] of this.plugins) {
      try {
        if (typeof plugin.setup === 'function' && !plugin.initialized) {
          await plugin.setup(kernelRef);
        }
        if (typeof plugin.initialize === 'function') {
          const result = await plugin.initialize();
          results.push({ name, success: true, result });
          console.log(`✅ Plugin initialized: ${name}`);
        } else {
          results.push({ name, success: true, result: 'no initialize method' });
          console.log(`ℹ️  Plugin ${name}: no initialize method`);
        }
      } catch (error) {
        results.push({ name, success: false, error: error.message });
        console.error(`❌ Plugin initialize failed: ${name} - ${error.message}`);
      }
    }
    return results;
  }

  /**
   * Cleanup all registered plugins
   */
  async cleanup() {
    for (const [name, plugin] of this.plugins) {
      try {
        if (typeof plugin.cleanup === 'function') {
          await plugin.cleanup();
          console.log(`🧹 Plugin cleaned up: ${name}`);
        }
      } catch (error) {
        console.error(`❌ Plugin cleanup failed: ${name} - ${error.message}`);
      }
    }
    this.plugins.clear();
  }

  /**
   * Get a plugin by name
   * @param {string} name - Plugin name
   * @returns {object|null} Plugin instance or null
   */
  get(name) {
    return this.plugins.get(name) || null;
  }

  /**
   * List all registered plugin names
   * @returns {string[]} Plugin names
   */
  list() {
    return Array.from(this.plugins.keys());
  }

  /**
   * Check if a plugin is registered
   * @param {string} name - Plugin name
   * @returns {boolean}
   */
  has(name) {
    return this.plugins.has(name);
  }
}

export const pluginManager = new PluginManager();