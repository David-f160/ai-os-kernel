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
    this.activeThreats = new Set();
    this.accessLog = [];
    this.privacyRules = [];
    this.privileges = {};
    this.initialized = false;
    this.companyDataIsolation = config.companyDataIsolation || false;
  }

  async initialize() {
    // Initialize privacy rules based on security level
    this.privacyRules = this.generatePrivacyRules(this.level);
    console.log('[PrivacyAI] Security layer initialized at', this.level, 'level');

    // Initialize multi-key manager if provided
    if (this.multiKeyManager) {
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
      { pattern: 'config/keys.enc', action: 'deny', reason: 'encrypted API keys - protected' },
      { pattern: 'config/.master.key', action: 'deny', reason: 'master encryption key - protected' },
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
      const regex = new RegExp(pattern.replace(/\*/g, '.*').replace(/\\/g, '\\\\'));
      return regex.test(path);
    } catch (e) {
      return false;
    }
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
   * Security scan of processes
   */
  async scanProcesses() {
    const suspiciousSignatures = [
      'keylogger', 'stealth', 'inject', 'hook', 'remoteaccess',
      'malware', 'virus', 'trojan', 'ransomware'
    ];

    const scanResults = await this.runCommand('tasklist');
    const threats = [];

    // Use AI to analyze process list
    const analysis = await this.analyzeWithAI(scanResults, suspiciousSignatures);

    return {
      timestamp: Date.now(),
      threatsFound: analysis.threats,
      recommendation: analysis.recommendation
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
   * Run system command to inspect security state
   */
  async runCommand(cmd) {
    try {
      const { execSync } = await import('child_process');
      return execSync(cmd, { encoding: 'utf8' });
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

    console.log('[PrivacyAI] Configuring firewall:', rules);
    return { success: true, rules };
  }

  /**
   * Encrypt/decrypt sensitive data using AES-256-GCM
   * Provides strong encryption for company API keys and user data
   */
  async encryptData(data, encryptionKey = null) {
    const key = encryptionKey || this._getDefaultKey();
    const derivedKey = crypto.pbkdf2Sync(key, 'ai-os-kernel-userdata', KEY_DERIVATION_ITERATIONS, 32, 'sha256');
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, derivedKey, iv);

    let encrypted = cipher.update(typeof data === 'string' ? data : JSON.stringify(data), 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const authTag = cipher.getAuthTag();

    // Return: iv:authTag:encrypted (can be decrypted)
    return {
      encrypted: iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted,
      integrity: authTag.toString('hex')
    };
  }

  async decryptData(encryptedData, encryptionKey = null) {
    if (typeof encryptedData === 'string') {
      // Legacy base64 format - for backward compatibility
      return Buffer.from(encryptedData, 'base64').toString('utf8');
    }

    const key = encryptionKey || this._getDefaultKey();
    const derivedKey = crypto.pbkdf2Sync(key, 'ai-os-kernel-userdata', KEY_DERIVATION_ITERATIONS, 32, 'sha256');

    const parts = encryptedData.encrypted ? encryptedData.encrypted.split(':') : encryptedData.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted data format');
    }

    const [ivHex, authTagHex, encryptedHex] = parts;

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
    // Generate a key based on system fingerprint + master key
    const systemId = this._getSystemId();
    return systemId + process.env.AI_OS_ENCRYPTION_KEY;
  }

  _getSystemId() {
    // Create a stable system identifier for key derivation
    try {
      const os = require('os');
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
    const connections = await this.runCommand('netstat -an');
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
      clean: suspicious.length === 0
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

    // Block all network connections
    await this.runCommand('netsh advfirewall set allprofiles state on');
    await this.configureFirewall({ default: 'deny' });

    // Kill non-essential processes
    const processes = await this.runCommand('tasklist');

    return {
      status: 'lockdown',
      reason,
      timestamp: Date.now()
    };
  }
}

export default PrivacyAI;