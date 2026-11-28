/**
 * Tests for AI OS Boot Kernel
 */

import request from 'supertest';
import { hardwareInfo } from '../src/hardware/detector.js';

describe('AI OS Boot Kernel Tests', () => {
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

    it('high-end hardware should get large model', async () => {
      const { getRecommendedModel } = await import('../src/hardware/detector.js');
      const model = getRecommendedModel({ score: 150 });
      expect(model.type).toBe('large');
    });

    it('low-end hardware should get tiny model', async () => {
      const { getRecommendedModel } = await import('../src/hardware/detector.js');
      const model = getRecommendedModel({ score: 20 });
      expect(model.type).toBe('tiny');
    });
  });

  describe('Privacy AI Security', () => {
    it('should evaluate privacy rules', async () => {
      const { PrivacyAI, SECURITY_LEVEL } = await import('../src/security/privacy-ai.js');
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.BASIC });
      await privacy.initialize();

      // Test file access evaluation
      const result = await privacy.evaluatePrivacy('read', 'C:\\Users\\Documents\\test.txt');
      expect(result).toHaveProperty('approved');
      expect(typeof result.approved).toBe('boolean');
    });
  });

  describe('Boot Kernel Structure', () => {
    it('should have correct boot stages', async () => {
      const { BootKernel } = await import('../src/boot/boot-kernel.js');
      const bootKernel = new BootKernel({ securityLevel: 'basic' });

      expect(bootKernel.bootState.initialized).toBe(false);
      expect(bootKernel.bootState.aiReady).toBe(false);
      expect(bootKernel.bootState.systemAccess).toBe(0);
    });

    it('should configure different access levels', async () => {
      const { BootKernel } = await import('../src/boot/boot-kernel.js');

      // Test high-end system
      const highEnd = new BootKernel();
      highEnd.bootContext = { hardwareScore: 150 };
      await highEnd.configureSystemAccess();
      expect(highEnd.bootState.systemAccess).toBe(100);

      // Test low-end system
      const lowEnd = new BootKernel();
      lowEnd.bootContext = { hardwareScore: 30 };
      await lowEnd.configureSystemAccess();
      expect(lowEnd.bootState.systemAccess).toBe(40);
    });
  });
});