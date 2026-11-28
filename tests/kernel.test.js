/**
 * Tests for AI OS Kernel
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { hardwareInfo, getRecommendedModel } from '../src/hardware/detector.js';

describe('AI OS Kernel Tests', () => {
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
  });
});