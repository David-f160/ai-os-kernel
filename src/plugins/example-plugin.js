/**
 * Example Plugin for AI OS Kernel
 *
 * Demonstrates how to create a plugin that extends the AI OS Kernel
 * with additional functionality.
 */

export class ExamplePlugin {
  constructor() {
    this.name = 'example';
    this.version = '1.0.0';
    this.initialized = false;
  }

  /**
   * Set up plugin hooks and extensions
   * @param {object} kernelRef - Reference to the AI OS Kernel
   */
  setup(kernelRef) {
    console.log(`   ExamplePlugin setup called`);
    // Example: hook into kernel events
    this.kernelRef = kernelRef;
    this.initialized = true;
  }

  /**
   * Plugin initialization
   * @returns {Promise<string>} Init result
   */
  async initialize() {
    if (!this.initialized) {
      throw new Error('Plugin not setup. Call setup() first.');
    }
    return `ExamplePlugin ${this.version} initialized`;
  }

  /**
   * Plugin cleanup
   * @returns {Promise<void>}
   */
  async cleanup() {
    this.initialized = false;
    console.log('   ExamplePlugin cleaned up');
  }
}