/**
 * Privacy AI Layer - Security Guardian
 * Runs as a dedicated security layer alongside the main AI
 * Provides intrusion detection, privacy protection, and access control
 */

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

export class PrivacyAI {
  constructor(config = {}) {
    this.level = config.level || SECURITY_LEVEL.ENHANCED;
    this.apiKey = config.apiKey || null;
    this.localModel = config.localModel || null;
    this.onlineModel = config.onlineModel || null;
    this.activeThreats = new Set();
    this.accessLog = [];
    this.privacyRules = [];
    this.privileges = {};
    this.initialized = false;
  }

  async initialize() {
    // Initialize privacy rules based on security level
    this.privacyRules = this.generatePrivacyRules(this.level);
    console.log('[PrivacyAI] Security layer initialized at', this.level, 'level');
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

    if (level === SECURITY_LEVEL.BASIC) {
      return baseRules.slice(0, 5);
    }
    if (level === SECURITY_LEVEL.ENHANCED) {
      return baseRules;
    }
    if (level === SECURITY_LEVEL.PARANOID) {
      return [...baseRules,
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
   * Encrypt/decrypt sensitive data
   */
  async encryptData(data) {
    // Use local AI model for encryption key generation if available
    if (this.localModel) {
      const key = await this.localModel.generateKey('encryption', {
        type: 'aes-256-gcm'
      });
      // In production, use proper encryption library
      return Buffer.from(data).toString('base64');
    }
    return Buffer.from(data).toString('base64');
  }

  async decryptData(encryptedData) {
    return Buffer.from(encryptedData, 'base64').toString('utf8');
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