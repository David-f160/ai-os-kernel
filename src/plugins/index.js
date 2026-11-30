/**
 * Plugins Index
 *
 * Register all available plugins for the AI OS Kernel.
 * Import and register plugins here to make them available.
 */

import { pluginManager } from './plugin-manager.js';
import { ExamplePlugin } from './example-plugin.js';

// Register built-in plugins
pluginManager.register('example', new ExamplePlugin());

// Export for external use
export { pluginManager };