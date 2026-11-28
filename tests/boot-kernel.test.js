/**
 * Tests for AI OS Boot Kernel
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { hardwareInfo } from '../src/hardware/detector.js';

describe('AI OS Boot Kernel Tests', () => {
  describe('Hardware Detection', () => {
    test('should detect hardware info', async () => {
      const hw = await hardwareInfo();
      assert.ok(hw.cpu, 'Should have cpu');
      assert.ok(hw.ram, 'Should have ram');
      assert.ok(typeof hw.score === 'number', 'Should have numeric score');
    });

    test('hardware score should be a number', async () => {
      const hw = await hardwareInfo();
      assert.ok(typeof hw.score === 'number', 'Score should be a number');
    });
  });

  describe('AI Model Selection', () => {
    test('should recommend appropriate model', async () => {
      const hw = await hardwareInfo();
      const { getRecommendedModel } = await import('../src/hardware/detector.js');
      const model = getRecommendedModel(hw);

      assert.ok(model.type, 'Should have type');
      assert.ok(model.model, 'Should have model name');
      assert.ok(model.size, 'Should have size');
    });

    test('high-end hardware should get large model', async () => {
      const { getRecommendedModel } = await import('../src/hardware/detector.js');
      const model = getRecommendedModel({ score: 150 });
      assert.strictEqual(model.type, 'large');
    });

    test('low-end hardware should get tiny model', async () => {
      const { getRecommendedModel } = await import('../src/hardware/detector.js');
      const model = getRecommendedModel({ score: 20 });
      assert.strictEqual(model.type, 'tiny');
    });
  });

  describe('Privacy AI Security', () => {
    test('should evaluate privacy rules', async () => {
      const { PrivacyAI, SECURITY_LEVEL } = await import('../src/security/privacy-ai.js');
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.BASIC });
      await privacy.initialize();

      // Test file access evaluation
      const result = await privacy.evaluatePrivacy('read', 'C:\\Users\\Documents\\test.txt');
      assert.ok(result.hasOwnProperty('approved'));
      assert.ok(typeof result.approved === 'boolean');
    });
  });

  describe('Boot Kernel Structure', () => {
    test('should have correct boot stages', async () => {
      const { BootKernel } = await import('../src/boot/boot-kernel.js');
      const bootKernel = new BootKernel({ securityLevel: 'basic' });

      assert.strictEqual(bootKernel.bootState.initialized, false);
      assert.strictEqual(bootKernel.bootState.aiReady, false);
      assert.strictEqual(bootKernel.bootState.systemAccess, 0);
    });

    test('should configure different access levels', async () => {
      const { BootKernel } = await import('../src/boot/boot-kernel.js');

      // Test high-end system
      const highEnd = new BootKernel();
      highEnd.bootContext = { hardwareScore: 150 };
      await highEnd.configureSystemAccess();
      assert.strictEqual(highEnd.bootState.systemAccess, 100);

      // Test low-end system
      const lowEnd = new BootKernel();
      lowEnd.bootContext = { hardwareScore: 30 };
      await lowEnd.configureSystemAccess();
      assert.strictEqual(lowEnd.bootState.systemAccess, 40);
    });
  });
});