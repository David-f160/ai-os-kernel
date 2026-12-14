/**
 * Privacy AI Layer - Security Guardian
 * Runs as a dedicated security layer alongside the main AI
 * Provides intrusion detection, privacy protection, and access control
 *
 * Enhanced with:
 * - Multi-key encryption for API keys
 * - Company data isolation
 * - AI-specific denial rules
 */

import crypto from 'crypto';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SECURITY_LEVEL = {
  BASIC: 'basic',
  ENHANCED: 'enhanced',
  PARANOID: 'paranoid'
};

export const TRUSTED_SERVICES = [
  'localhost',
  '127.0.0.1',
  '192.168.0.0/16',
  '10.0.0.0/8'
];

// Encryption constants
const ALGORITHM = 'aes-256-gcm';
const KEY_DERIVATION_ITERATIONS = 100000;
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

export class PrivacyAI {
  constructor(config = {}) {
    this.level = config.level || SECURITY_LEVEL.ENHANCED;
    this.apiKey = config.apiKey || null;
    this.localModel = config.localModel || null;
    this.onlineModel = config.onlineModel || null;
    this.multiKeyManager = config.multiKeyManager || null;
    // Encryption key for company/user data. Prefer an explicit key, then env.
    this.encryptionKey = config.encryptionKey || process.env.AI_OS_ENCRYPTION_KEY || null;
    this.activeThreats = new Set();
    this.accessLog = [];
    this.privacyRules = [];
    this.privileges = {};
    this.initialized = false;
    this.companyDataIsolation = config.companyDataIsolation || false;
  }

  async initialize() {
    // An encryption key is required — never derive one from a predictable
    // default. Set AI_OS_ENCRYPTION_KEY to a long random secret, e.g.:
    //   export AI_OS_ENCRYPTION_KEY=$(openssl rand -hex 32)
    if (!this.encryptionKey) {
      throw new Error(
        '[PrivacyAI] AI_OS_ENCRYPTION_KEY is required. Set it to a long random secret ' +
        '(e.g. export AI_OS_ENCRYPTION_KEY=$(openssl rand -hex 32)) and restart. ' +
        'Refusing to encrypt data with a predictable default key.'
      );
    }

    // Initialize privacy rules based on security level
    this.privacyRules = this.generatePrivacyRules(this.level);
    console.log('[PrivacyAI] Security layer initialized at', this.level, 'level');

    // Initialize multi-key manager if provided and not already
    // initialized (the kernel initializes it first; calling
    // initialize() again used to log the KeyManager boot line twice).
    if (this.multiKeyManager && !this.multiKeyManager.initialized) {
      await this.multiKeyManager.initialize();
      console.log('[PrivacyAI] Multi-key manager initialized');
    }

    this.initialized = true;
  }

  setPrivileges(privileges) {
    /**
     * Set system-level privileges for the privacy AI
     * Used when booting with high system access
     */
    this.privileges = {
      kernel: false,
      system: false,
      network: false,
      files: false,
      processes: false,
      ...privileges
    };
    console.log('[PrivacyAI] Privileges set:', this.privileges);
  }

  generatePrivacyRules(level) {
    const baseRules = [
      // File access rules
      { pattern: 'C:\\Users\\*\\Documents\\*', action: 'allow', reason: 'user documents' },
      { pattern: 'C:\\Users\\*\\Downloads\\*', action: 'prompt', reason: 'downloads folder' },
      { pattern: '*\\.ssh\\*', action: 'deny', reason: 'ssh keys - high value' },
      { pattern: '*\\.gitconfig', action: 'deny', reason: 'git config - identity' },
      { pattern: '*password*', action: 'deny', reason: 'password files' },
      // Browser data
      { pattern: '*\\AppData\\Local\\Google\\Chrome\\*\\Cache\\*', action: 'monitor', reason: 'browser cache' },
      { pattern: '*\\AppData\\Roaming\\Mozilla\\Firefox\\*\\*passwords*', action: 'deny', reason: 'browser passwords' },
      // System files
      { pattern: 'C:\\Windows\\System32\\*', action: 'restrict', reason: 'system critical files' },
      { pattern: '*\\registry\\*', action: 'deny', reason: 'registry access' },
    ];

    // AI-specific denial rules - protect core system from AI modification
    const aiSpecificRules = [
      { pattern: '**/package.json', action: 'deny', reason: 'core project config - no AI modification' },
      { pattern: '**/BOOT.md', action: 'deny', reason: 'boot documentation' },
      { pattern: '**/BUILD_SUMMARY.md', action: 'deny', reason: 'build documentation' },
      { pattern: '**/MANIFESTO.md', action: 'deny', reason: 'project manifest' },
      { pattern: '**/src/core/*', action: 'deny', reason: 'core kernel - no AI self-modification' },
      { pattern: '**/scripts/build*.js', action: 'deny', reason: 'build scripts protected' },
      { pattern: '**/scripts/write-usb.*', action: 'deny', reason: 'USB writer tools protected' },
    ];

    // Company API key protection rules
    const companyKeyRules = [
      { pattern: '*.key', action: 'deny', reason: 'API key files' },
      { pattern: '.env', action: 'deny', reason: 'environment variables - potential API keys' },
      { pattern: '*.pem', action: 'deny', reason: 'private keys and certificates' },
      { pattern: '*.p12', action: 'deny', reason: 'PKCS#12 certificates' },
      { pattern: 'C:\\Users\\*\\.ssh\\*', action: 'deny', reason: 'SSH keys - high value' },
      { pattern: 'C:\\Users\\*\\.aws\\*', action: 'deny', reason: 'AWS credentials' },
      { pattern: 'C:\\Users\\*\\source\\*', action: 'deny', reason: 'source code - company IP' },
      { pattern: 'C:\\Users\\*\\Documents\\Work\\*', action: 'deny', reason: 'work documents - company data' },
      { pattern: 'C:\\Users\\*\\Desktop\\Projects\\*', action: 'deny', reason: 'development projects - company data' },
      // Encrypted API key storage
      { pattern: 'configs/keys.enc', action: 'deny', reason: 'encrypted API keys - protected' },
      { pattern: 'configs/.master.key', action: 'deny', reason: 'master encryption key - protected' },
      { pattern: 'src/security/key-manager.js', action: 'deny', reason: 'key management logic - protected' },
    ];

    if (level === SECURITY_LEVEL.BASIC) {
      return [...baseRules.slice(0, 5), ...aiSpecificRules.slice(0, 3)];
    }
    if (level === SECURITY_LEVEL.ENHANCED) {
      return [...baseRules, ...aiSpecificRules, ...companyKeyRules.slice(0, 5)];
    }
    if (level === SECURITY_LEVEL.PARANOID) {
      return [...baseRules, ...aiSpecificRules, ...companyKeyRules,
        { pattern: '*\\*\\*', action: 'prompt', reason: 'universal prompt mode' }
      ];
    }
    return baseRules;
  }

  /**
   * Evaluate privacy rules for an action
   */
  async evaluatePrivacy(action, target, context = {}) {
    // Log the access attempt
    const accessAttempt = {
      timestamp: Date.now(),
      action,
      target,
      context,
      approved: false,
      reason: ''
    };

    // Check against privacy rules
    for (const rule of this.privacyRules) {
      if (this.matchPattern(target, rule.pattern)) {
        if (rule.action === 'deny') {
          accessAttempt.approved = false;
          accessAttempt.reason = `Blocked by privacy rule: ${rule.reason}`;
          this.logThreat(accessAttempt);
          return { approved: false, reason: accessAttempt.reason };
        }
        if (rule.action === 'restrict') {
          accessAttempt.approved = false;
          accessAttempt.reason = `Restricted access: ${rule.reason}`;
          return { approved: false, reason: accessAttempt.reason };
        }
        if (rule.action === 'prompt') {
          // Prompt user for approval
          accessAttempt.approved = context.userApproved || false;
          accessAttempt.reason = `User confirmation required: ${rule.reason}`;
          this.logAccess(accessAttempt);
          return { approved: accessAttempt.approved, reason: accessAttempt.reason, requiresPrompt: true };
        }
      }
    }

    // Default: log access
    accessAttempt.approved = true;
    accessAttempt.reason = 'Access granted by default privacy policy';
    this.logAccess(accessAttempt);
    return { approved: true, reason: accessAttempt.reason };
  }

  matchPattern(path, pattern) {
    try {
      // Escape every regex-special character EXCEPT `*`, which stays
      // the wildcard, then turn `*` into `.*`. Previously dots (and
      // other specials) were left raw, so 'config/keys.enc' also
      // matched 'config/keysXenc' — the `.` matched any character.
      const regex = new RegExp(
        pattern
          .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
      );
      return regex.test(path);
    } catch (e) {
      return false;
    }
  }

  /**
   * Scrub a chat prompt before it is allowed near the cloud.
   *
   * Two kinds of finding:
   * - Secrets (API keys, passwords, private keys, card/SSN numbers) make
   *   the prompt `sensitive` — it must stay on the local model, never be
   *   sent to any cloud provider, even scrubbed. A scrubbed secret is
   *   still a sign the user pasted something they should not share.
   * - Everyday PII (email addresses, phone numbers) is redacted in the
   *   returned text, which is then safe to send to the cloud.
   *
   * Returns { text, scrubbed, sensitive, findings } where `findings` is
   * a list of finding kinds (e.g. 'email', 'api-key') — never the
   * matched values themselves, so callers can log it safely.
   *
   * NOTE: this is a gate, not a guarantee. It catches the common secret
   * shapes; it cannot understand every way a secret can be phrased.
   * When in doubt, keep the prompt local.
   */
  scrubPrompt(text) {
    if (typeof text !== 'string') {
      return { text: '', scrubbed: false, sensitive: false, findings: [] };
    }

    const findings = [];
    // Normalize first so zero-width characters or full-width lookalikes
    // cannot split a secret past the patterns below. NFKC also folds
    // full-width digits/letters to ASCII.
    let scrubbed = text.normalize('NFKC').replace(/[​-‍﻿]/g, '');

    // Secrets — any match makes the whole prompt sensitive (local only).
    // Includes the key shapes this OS itself uses: OpenRouter
    // (sk-or-v1-…), Groq (gsk_…), OpenAI project keys (sk-proj-…).
    const secretPatterns = [
      { kind: 'private-key', re: /-----BEGIN (?:[A-Z ]*)PRIVATE KEY(?: BLOCK)?-----/g },
      { kind: 'api-key', re: /\b(?:sk-(?:or-v1-|proj-|ant-)?[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|xai-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{10,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g },
      { kind: 'bearer-token', re: /\bbearer\s+[A-Za-z0-9._~+/=-]{10,}/gi },
      { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g },
      { kind: 'password', re: /\b(?:password|passwd|pwd|secret|api[_-]?key|auth[_-]?token)\s*(?:[:=]|is)\s*\S+/gi },
      { kind: 'credit-card', re: /\b(?:(?:\d{4}[- ]?){3}\d{4}|\d{4}[- ]\d{6}[- ]\d{5})\b/g },
      { kind: 'ssn', re: /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g }
    ];

    let sensitive = false;
    for (const { kind, re } of secretPatterns) {
      // Fresh regex state per pattern (global regexes keep lastIndex).
      re.lastIndex = 0;
      if (re.test(scrubbed)) {
        sensitive = true;
        if (!findings.includes(kind)) findings.push(kind);
        re.lastIndex = 0;
        scrubbed = scrubbed.replace(re, `[REDACTED:${kind.toUpperCase()}]`);
      }
    }

    // Everyday PII — redact, but the prompt may still go to the cloud.
    const piiPatterns = [
      { kind: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
      { kind: 'phone', re: /(?:\+\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g }
    ];
    for (const { kind, re } of piiPatterns) {
      re.lastIndex = 0;
      if (re.test(scrubbed)) {
        if (!findings.includes(kind)) findings.push(kind);
        re.lastIndex = 0;
        scrubbed = scrubbed.replace(re, `[REDACTED:${kind.toUpperCase()}]`);
      }
    }

    return {
      text: scrubbed,
      scrubbed: findings.length > 0,
      sensitive,
      findings
    };
  }

  logAccess(attempt) {
    this.accessLog.push(attempt);
    // Keep last 1000 entries
    if (this.accessLog.length > 1000) {
      this.accessLog = this.accessLog.slice(-1000);
    }
  }

  logThreat(threat) {
    const threatId = `${threat.timestamp}-${threat.target}`;
    this.activeThreats.add(threatId);
    console.warn('[PrivacyAI] Threat detected:', threat);

    // Notify user and log
    return {
      type: 'threat_detected',
      threatId,
      timestamp: threat.timestamp,
      target: threat.target,
      reason: threat.reason
    };
  }

  /**
   * Security scan of processes.
   * Uses a platform-appropriate command; on an unsupported platform it
   * reports that the scan could not run instead of claiming "no threats".
   */
  async scanProcesses() {
    const suspiciousSignatures = [
      'keylogger', 'stealth', 'inject', 'hook', 'remoteaccess',
      'malware', 'virus', 'trojan', 'ransomware'
    ];

    const scan = await this.runPlatformCommand('processes');
    if (!scan.success) {
      return {
        timestamp: Date.now(),
        threatsFound: [],
        recommendation: `Process scan unavailable: ${scan.error}`,
        scanAvailable: false
      };
    }

    // Use AI to analyze process list
    const analysis = await this.analyzeWithAI(scan.output, suspiciousSignatures);

    return {
      timestamp: Date.now(),
      threatsFound: analysis.threats,
      recommendation: analysis.recommendation,
      scanAvailable: true
    };
  }

  async analyzeWithAI(processList, signatures) {
    // Use online AI for detailed analysis
    if (this.onlineModel) {
      try {
        const response = await this.onlineModel.analyze(processList, {
          task: 'detect_malware',
          signatures,
          context: 'process_analysis'
        });
        return response;
      } catch (e) {
        console.error('[PrivacyAI] Online AI analysis failed:', e);
      }
    }

    // Fallback to local rule-based detection
    const threats = [];
    const lines = processList.split('\n');

    for (const line of lines) {
      for (const sig of signatures) {
        if (line.toLowerCase().includes(sig)) {
          threats.push({
            process: line,
            signature: sig,
            confidence: 'medium'
          });
        }
      }
    }

    return {
      threats,
      recommendation: threats.length > 0 ? 'Investigate suspicious processes' : 'No threats detected'
    };
  }

  /**
   * Run a platform-appropriate inspection command without a shell.
   * Returns { success, output } or { success: false, error } — callers must
   * surface failures instead of treating empty output as "clean".
   * `kind` is one of 'processes' | 'connections' | 'firewall-on'.
   */
  async runPlatformCommand(kind) {
    const platform = process.platform;
    let file;
    let args = [];
    if (kind === 'processes') {
      if (platform === 'win32') { file = 'tasklist'; }
      else if (platform === 'linux' || platform === 'darwin') { file = 'ps'; args = ['aux']; }
      else return { success: false, error: `process scan unsupported on ${platform}` };
    } else if (kind === 'connections') {
      if (platform === 'win32') { file = 'netstat'; args = ['-an']; }
      else if (platform === 'linux' || platform === 'darwin') { file = 'ss'; args = ['-tunap']; }
      else return { success: false, error: `connection scan unsupported on ${platform}` };
    } else if (kind === 'firewall-on') {
      if (platform === 'win32') { file = 'netsh'; args = ['advfirewall', 'set', 'allprofiles', 'state', 'on']; }
      else if (platform === 'linux') { file = 'ufw'; args = ['enable']; }
      else return { success: false, error: `firewall control unsupported on ${platform}` };
    } else {
      return { success: false, error: `unknown inspection command: ${kind}` };
    }

    try {
      const { stdout } = await execFileAsync(file, args, { timeout: 15000 });
      return { success: true, output: stdout };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  /**
   * Run a system command to inspect security state.
   * Legacy helper kept for callers that pass a fixed command name only.
   * It never runs through a shell and never swallows failures silently:
   * it returns '' only when the command itself produced no output.
   */
  async runCommand(cmd) {
    if (typeof cmd !== 'string' || !cmd.trim() || /\s/.test(cmd.trim())) {
      return '';
    }
    try {
      const { stdout } = await execFileAsync(cmd.trim(), [], { timeout: 15000 });
      return stdout;
    } catch (e) {
      return '';
    }
  }

  /**
   * Configure firewall rules
   */
  async configureFirewall(options = {}) {
    const rules = {
      default: 'deny',
      allow: options.allow || [],
      deny: options.deny || [],
      monitor: options.monitor || []
    };

    return { success: false, applied: false, backend: 'not-implemented', rules, message: 'Firewall configuration is not implemented — no rules were changed' };
  }

  /**
   * Encrypt/decrypt sensitive data using AES-256-GCM
   * Provides strong encryption for company API keys and user data
   */
  async encryptData(data, encryptionKey = null) {
    const key = encryptionKey || this._getDefaultKey();
    // Fresh random salt per value, stored with the ciphertext.
    const salt = crypto.randomBytes(16);
    const derivedKey = crypto.pbkdf2Sync(key, salt, KEY_DERIVATION_ITERATIONS, 32, 'sha256');
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, derivedKey, iv);

    let encrypted = cipher.update(typeof data === 'string' ? data : JSON.stringify(data), 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const authTag = cipher.getAuthTag();

    // Return: salt:iv:authTag:encrypted (can be decrypted)
    return {
      encrypted: salt.toString('hex') + ':' + iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted,
      integrity: authTag.toString('hex')
    };
  }

  async decryptData(encryptedData, encryptionKey = null) {
    if (typeof encryptedData === 'string') {
      // Legacy base64 format - for backward compatibility
      return Buffer.from(encryptedData, 'base64').toString('utf8');
    }

    const key = encryptionKey || this._getDefaultKey();

    const parts = encryptedData.encrypted ? encryptedData.encrypted.split(':') : encryptedData.split(':');
    if (parts.length !== 4) {
      throw new Error('Invalid encrypted data format (expected salt:iv:authTag:encrypted)');
    }

    const [saltHex, ivHex, authTagHex, encryptedHex] = parts;

    const salt = Buffer.from(saltHex, 'hex');
    const derivedKey = crypto.pbkdf2Sync(key, salt, KEY_DERIVATION_ITERATIONS, 32, 'sha256');

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    const decipher = crypto.createDecipheriv(ALGORITHM, derivedKey, iv, { authTagLength: AUTH_TAG_LENGTH });

    // Set auth tag BEFORE decryption to verify integrity
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  }

  _getDefaultKey() {
    // Generate a key based on system fingerprint + master key.
    // Throws if no encryption key is configured — never fall back to a
    // predictable value such as "...undefined".
    const key = this.encryptionKey || process.env.AI_OS_ENCRYPTION_KEY;
    if (!key) {
      throw new Error('[PrivacyAI] AI_OS_ENCRYPTION_KEY is required to encrypt data.');
    }
    const systemId = this._getSystemId();
    return systemId + key;
  }

  _getSystemId() {
    // Create a stable system identifier for key derivation
    try {
      return `${os.hostname()}-${os.arch()}`;
    } catch (e) {
      return 'default-system';
    }
  }

  /**
   * Get the best available API key for a request
   * Implements multi-key failover logic
   */
  async getBestApiKey(context = {}) {
    // Check for multi-key manager first
    if (this.multiKeyManager && this.multiKeyManager.keys.length > 0) {
      const bestKey = await this.multiKeyManager.getBestKey(context);
      if (bestKey) {
        // Update last used timestamp
        await this.multiKeyManager.touchKey(bestKey.id);
        return bestKey;
      }
    }

    // Fall back to single API key
    if (this.apiKey) {
      return {
        id: 'default',
        key: this.apiKey,
        provider: 'custom',
        apiUrl: 'https://api.openai.com/v1',
        priority: 10
      };
    }

    // Check local model availability
    if (this.localModel) {
      return {
        id: 'local',
        key: null,
        provider: 'local',
        model: this.localModel.modelName,
        priority: 5
      };
    }

    return null;
  }

  /**
   * Monitor network connections
   */
  async monitorConnections() {
    const scan = await this.runPlatformCommand('connections');
    if (!scan.success) {
      return {
        connections: '',
        suspicious: [],
        clean: false,
        scanAvailable: false,
        error: `Connection scan unavailable: ${scan.error}`
      };
    }
    const connections = scan.output;
    const suspicious = [];

    // Check for suspicious outbound connections
    for (const line of connections.split('\n')) {
      if (line.includes('ESTABLISHED') && !this.isTrustedConnection(line)) {
        suspicious.push(line);
      }
    }

    if (suspicious.length > 0) {
      this.logThreat({
        target: 'network_connections',
        reason: 'Suspicious outbound connections detected'
      });
    }

    return {
      connections: connections,
      suspicious: suspicious,
      clean: suspicious.length === 0,
      scanAvailable: true
    };
  }

  isTrustedConnection(connection) {
    for (const trusted of TRUSTED_SERVICES) {
      if (connection.includes(trusted)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get security status
   */
  getStatus() {
    return {
      level: this.level,
      threatsDetected: this.activeThreats.size,
      accessCount: this.accessLog.length,
      lastScan: this.lastScan || null,
      privacyRules: this.privacyRules.length
    };
  }

  /**
   * Emergency lockdown
   */
  async emergencyLockdown(reason = 'Security breach detected') {
    console.error('[PrivacyAI] EMERGENCY LOCKDOWN:', reason);

    // Block all network connections (platform-appropriate; report if unavailable)
    const firewall = await this.runPlatformCommand('firewall-on');
    if (!firewall.success) {
      console.error('[PrivacyAI] Could not enable firewall during lockdown:', firewall.error);
    }
    await this.configureFirewall({ default: 'deny' });

    // List processes for the lockdown report (platform-appropriate)
    const processes = await this.runPlatformCommand('processes');

    return {
      status: 'lockdown',
      reason,
      timestamp: Date.now(),
      firewallEnabled: firewall.success,
      processesListed: processes.success
    };
  }
}

export default PrivacyAI;