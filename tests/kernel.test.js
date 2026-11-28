/**
 * Tests for AI OS Kernel
 */

import request from 'supertest';
import { hardwareInfo } from '../src/hardware/detector.js';

describe('AI OS Kernel Tests', () => {
  describe('Hardware Detection', () => {
    it('should detect hardware info', async () => {
      const hw = await hardwareInfo();
      expect(hw).toHaveProperty('cpu');
      expect(hw).toHaveProperty('ram');
      expect(hw).toHaveProperty('score');
    });

    it('hardware score should be a number', async () => {
      const hw = await hardwareInfo();
      expect(typeof hw.score).toBe('number');
    });
  });

  describe('AI Model Selection', () => {
    it('should recommend appropriate model', async () => {
      const hw = await hardwareInfo();
      const { getRecommendedModel } = await import('../src/hardware/detector.js');
      const model = getRecommendedModel(hw);

      expect(model).toHaveProperty('type');
      expect(model).toHaveProperty('model');
      expect(model).toHaveProperty('size');
    });
  });
});