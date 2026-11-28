import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hardwareInfo, getRecommendedModel } from '../src/hardware/detector.js';
import { loadAIModel } from '../src/ai/loader.js';
import { PrivacyAI, SECURITY_LEVEL } from '../src/security/privacy-ai.js';
import { BootKernel } from '../src/boot/boot-kernel.js';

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
      const model = getRecommendedModel(hw);
      assert.ok(model.type, 'Should have type');
      assert.ok(model.model, 'Should have model name');
      assert.ok(model.size, 'Should have size');
    });

    test('high-end hardware should get large model', () => {
      const model = getRecommendedModel({ score: 150 });
      assert.strictEqual(model.type, 'large', 'Should recommend large model');
    });

    test('low-end hardware should get tiny model', () => {
      const model = getRecommendedModel({ score: 20 });
      assert.strictEqual(model.type, 'tiny', 'Should recommend tiny model');
    });
  });

  describe('Privacy AI Security', () => {
    test('should evaluate privacy rules', async () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.BASIC });
      await privacy.initialize();

      const result = await privacy.evaluatePrivacy('read', 'C:\\Users\\Documents\\test.txt');
      assert.ok(typeof result.approved === 'boolean', 'Should return boolean approved');
    });
  });

  describe('Boot Kernel Structure', () => {
    test('should have correct boot stages', async () => {
      const bootKernel = new BootKernel({ securityLevel: SECURITY_LEVEL.BASIC });
      assert.strictEqual(bootKernel.bootState.initialized, false, 'initialized should be false');
      assert.strictEqual(bootKernel.bootState.aiReady, false, 'aiReady should be false');
      assert.strictEqual(bootKernel.bootState.systemAccess, 0, 'systemAccess should be 0');
    });

    test('should configure different access levels', async () => {
      // Test high-end system
      const highEnd = new BootKernel();
      highEnd.bootContext = { hardwareScore: 150 };
      await highEnd.configureSystemAccess();
      assert.strictEqual(highEnd.bootState.systemAccess, 100, 'High-end should get 100%');

      // Test low-end system
      const lowEnd = new BootKernel();
      lowEnd.bootContext = { hardwareScore: 30 };
      await lowEnd.configureSystemAccess();
      assert.strictEqual(lowEnd.bootState.systemAccess, 40, 'Low-end should get 40%');
    });
  });
});