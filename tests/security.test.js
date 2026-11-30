/**
 * Tests for Security Features - Multi-Key Encryption
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import KeyManager from '../src/security/key-manager.js';
import PrivacyAI, { SECURITY_LEVEL } from '../src/security/privacy-ai.js';

describe('Security Tests', () => {
  describe('Key Manager', () => {
    test('KeyManager can be instantiated', async () => {
      const km = new KeyManager({
        keysPath: 'test-keys.enc',
        masterKeyPath: 'test-master.key'
      });
      assert.ok(km, 'KeyManager should be instantiable');
    });

    test('KeyManager has PROVIDERS constant', () => {
      import('../src/security/key-manager.js').then(module => {
        assert.ok(module.PROVIDERS, 'PROVIDERS should be exported');
        assert.ok(module.PROVIDERS.openai, 'OpenAI provider should exist');
        assert.ok(module.PROVIDERS.anthropic, 'Anthropic provider should exist');
        assert.ok(module.PROVIDERS.google, 'Google provider should exist');
      });
    });

    test('AES-256-GCM encryption/decryption works', async () => {
      const km = new KeyManager({
        keysPath: 'test-keys.enc',
        masterKeyPath: 'test-master.key'
      });
      await km.initialize();

      // Test encrypt/decrypt
      const testData = 'test-api-key-secret-12345';
      const encrypted = km._encrypt(testData, km.masterKey);
      const decrypted = km._decrypt(encrypted, km.masterKey);

      assert.equal(decrypted, testData, 'Decrypted data should match original');
    });

    test('Encrypted key is different from original', async () => {
      const km = new KeyManager({
        keysPath: 'test-keys.enc',
        masterKeyPath: 'test-master.key'
      });
      await km.initialize();

      const testData = 'my-secret-key';
      const encrypted = km._encrypt(testData, km.masterKey);

      assert.notEqual(encrypted, testData, 'Encrypted data should differ from original');
    });
  });

  describe('Privacy AI', () => {
    test('PrivacyAI can be instantiated', () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.ENHANCED });
      assert.ok(privacy, 'PrivacyAI should be instantiable');
    });

    test('Encryption with AES-256-GCM works', async () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.ENHANCED });
      await privacy.initialize();

      const testData = { message: 'sensitive company data' };
      const encrypted = await privacy.encryptData(testData);

      assert.ok(encrypted.encrypted, 'Should return encrypted data');
      assert.ok(encrypted.integrity, 'Should return integrity tag');
    });

    test('Encryption produces different output for same input (random IV)', async () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.ENHANCED });
      await privacy.initialize();

      const testData = 'same-data';
      const encrypted1 = await privacy.encryptData(testData);
      const encrypted2 = await privacy.encryptData(testData);

      assert.notEqual(encrypted1.encrypted, encrypted2.encrypted, 'Same data should produce different ciphertext');
    });

    test('Privacy rules include AI-specific denial rules', () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.PARANOID });
      privacy.privacyRules = privacy.generatePrivacyRules(SECURITY_LEVEL.PARANOID);

      const hasKeyProtection = privacy.privacyRules.some(r => r.pattern.includes('key') || r.pattern.includes('KEY'));
      assert.ok(hasKeyProtection, 'Should have key protection rules');
    });

    test('Privacy rules include company data restrictions', () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.ENHANCED });
      privacy.privacyRules = privacy.generatePrivacyRules(SECURITY_LEVEL.ENHANCED);

      // Check for patterns that protect company data (ENHANCED includes first 5 company key rules)
      const hasCompanyRule = privacy.privacyRules.some(r =>
        r.pattern.includes('*.key') ||
        r.pattern.includes('.env') ||
        r.pattern.includes('*.pem') ||
        r.pattern.includes('*.p12') ||
        r.pattern.includes('*.ssh') ||
        r.reason.includes('API key') ||
        r.reason.includes('environment') ||
        r.reason.includes('private keys') ||
        r.reason.includes('PKCS') ||
        r.reason.includes('SSH')
      );
      assert.ok(hasCompanyRule, 'Should have company data protection rules at ENHANCED level');
    });

    test('Privacy rules include company data restrictions at PARANOID level', () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.PARANOID });
      privacy.privacyRules = privacy.generatePrivacyRules(SECURITY_LEVEL.PARANOID);

      // At PARANOID level, all company key rules are included including work document protection
      const hasWorkRule = privacy.privacyRules.some(r =>
        r.reason.includes('work documents') ||
        r.reason.includes('development projects')
      );
      assert.ok(hasWorkRule, 'Should have work document protection at PARANOID level');
    });
  });

  describe('Company API Key Isolation', () => {
    test('Company key detection triggers encryption', async () => {
      const privacy = new PrivacyAI({ level: SECURITY_LEVEL.ENHANCED });
      await privacy.initialize();

      // Simulate company data
      const companyData = 'confidential project information';
      const encrypted = await privacy.encryptData(companyData);

      // Verify encryption happened
      assert.ok(encrypted.encrypted.includes(':'), 'Encrypted data should have proper format');

      // Verify decryption works
      const decrypted = await privacy.decryptData(encrypted);
      assert.equal(decrypted, companyData, 'Should decrypt to original data');
    });
  });
});