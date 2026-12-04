# Privacy Policy

**AI OS Kernel** - AI-Powered Operating System

**Last Updated:** November 28, 2026

## 1. Introduction

This Privacy Policy describes how the AI OS Kernel ("we", "us", "our") collects, uses, and protects your information when you use our software. This policy explains your privacy rights and how we protect your personal data.

## 2. Information We Collect

### 2.1 Information You Provide

**API Keys:** When you configure API keys for external AI services, you provide:
- API key credentials
- Provider selection (OpenAI, Anthropic, Google, etc.)
- Optional priority settings

**Note:** We do not collect, store, or have access to your API keys. All keys are encrypted locally on your device.

### 2.2 Information Collected Automatically

**System Settings:** To provide optimal AI model selection, we may access:
- Hardware specifications (CPU, RAM, storage)
- Operating system information
- AI model preferences

**Usage Data:** We may collect anonymized usage statistics:
- Number of AI queries
- Feature usage patterns
- Performance metrics

**Note:** Usage data is collected only with your consent and is fully anonymized.

### 2.3 Information from Company API Keys

When using Company API Keys:
- Prompts may be encrypted before transmission to the API provider
- The API provider may have its own privacy policy
- We cannot control how the API provider handles your data
- You are responsible for complying with your company's policies

## 3. How We Use Information

### 3.1 Software Functionality
- Hardware detection for optimal AI model selection
- Performance optimization based on your system
- Security features to protect your data

### 3.2 Multi-Key Management
- Failover logic to select the best available API key
- Priority-based key selection
- Health monitoring of API keys

### 3.3 Analytics and Improvement
- Anonymized usage statistics (opt-in only)
- Performance optimization
- Bug fixing and improvements

## 4. Data Security

### 4.1 Encryption

#### API Keys
All API keys are protected using industry-standard encryption:
- **Algorithm**: AES-256-GCM
- **Key Derivation**: PBKDF2 with 100,000 iterations
- **Storage**: Encrypted locally in `configs/keys.enc`
- **Master Key**: Stored separately in `configs/.master.key`

#### User Data
- User prompts sent to external APIs are encrypted before transmission
- Decryption only occurs on your local device
- Integrity verification using GCM authentication tags

### 4.2 Access Controls
- Access keys encrypted at rest
- Master key stored separately
- No plaintext keys ever written to disk
- Process isolation for sensitive operations

### 4.3 Security Features

**Privacy AI Security Layer:**
- **Basic**: Essential privacy protection
- **Enhanced**: Balanced security (default)
- **Paranoid**: Maximum protection with user approval required

**Threat Detection:**
- Real-time monitoring of system access
- Anomaly detection for unusual patterns
- Automatic blocking of suspicious activities

## 5. Data Sharing and Disclosure

### 5.1 What We DO NOT Share
- Your personal API keys
- Your encrypted user data
- Your system configuration details
- Your usage patterns (unless explicitly consented)

### 5.2 What We MAY Share (Anonymized)
- Aggregated, anonymized performance metrics
- Bug reports (stripped of personal information)
- Usage statistics (with your consent)

### 5.3 Company API Keys
When using Company API Keys:
- Data is transmitted to your company's AI service provider
- We cannot control how the provider handles your data
- Review your company's policies for data handling

### 5.4 Legal Compliance
We may be required to disclose information by law, regulation, or valid government order. We will notify you of any such request when legally permissible.

## 6. Third-Party Services

### 6.1 External AI Providers
When you configure external AI services:

| Provider | Privacy Policy |
|----------|----------------|
| OpenAI | https://openai.com/policy |
| Anthropic | https://www.anthropic.com/privacy |
| Google | https://policies.google.com/privacy |
| AWS Bedrock | https://aws.amazon.com/privacy/ |

**Important:** Data sent to these providers is subject to their privacy policies. We recommend reviewing their policies before use.

### 6.2 No Control
We do not control and are not responsible for:
- Third-party service providers' data practices
- Changes to third-party privacy policies
- Security measures at third-party services

## 7. Your Privacy Rights

### 7.1 Access and Control
You have the right to:
- Access your personal information
- Correct inaccurate information
- Delete your data
- Export your data
- Object to processing

### 7.2 Data Portability
You can export your:
- API key configurations
- System preferences
- Privacy settings

### 7.3 Deletion
To delete your locally stored data:
```bash
# Delete encrypted keys
rm /path/to/configs/keys.enc
rm /path/to/configs/.master.key

# Reset to factory settings
# Uninstall and reinstall the software
```

### 7.4 Opt-Out
You can opt-out of:
- Usage statistics collection
- Crash report submissions
- Performance monitoring

## 8. Company API Keys and Corporate Data

### 8.1 Corporate Policies Override
When using Company API Keys:
- Your company's acceptable use policies apply
- Company may monitor or restrict access
- Company may have its own data retention policies
- You must have authorization from your company

### 8.2 Data Protection
- Your company's data is isolated from the main operating system
- Access to development environments is logged
- Work documents and projects are protected by privacy rules
- Source code remains your intellectual property

### 8.3 No Company Ownership
- We do not claim ownership of your company's data
- Company API keys do not grant special privileges
- Company may terminate or restrict your access at any time

## 9. Children's Privacy

The Software is not intended for use by children under 13. We do not knowingly collect personal information from children under 13. If we become aware that we have collected personal information from a child under 13, we will promptly delete such information.

## 10. International Data Transfers

If you access the Software outside the United States:
- You consent to transfer of your information to the United States
- U.S. laws may not provide the same level of data protection
- You acknowledge that your information may be accessed by U.S. authorities

## 11. Data Retention

### 11.1 Local Data
- Your encrypted API keys are retained until deleted
- Usage statistics are kept for 90 days
- Audit logs are kept for 30 days

### 11.2 Third-Party Data
We have no control over:
- How long external providers retain your data
- Data retention policies of third-party services

## 12. Security Incident Notification

If a security incident affecting your privacy occurs:
- We will notify you promptly
- We will provide details of the incident
- We will provide remediation steps
- We will cooperate with any required investigations

## 13. Changes to This Privacy Policy

We may update this Privacy Policy from time to time. We will:
- Post any changes on this page
- Update the "Last Updated" date
- Provide notice of significant changes

**Your continued use of the Software after changes constitutes acceptance of the updated policy.**

## 14. Contact Us

If you have questions about this Privacy Policy or your privacy rights:

**GitHub:** https://github.com/David-f160/ai-os-kernel  
**Issues:** https://github.com/David-f160/ai-os-kernel/issues  
**Email:** Through GitHub Issues

## 15. Effective Date

This Privacy Policy is effective as of November 28, 2026.

---

**Your Privacy is Your Priority**

We are committed to protecting your privacy and giving you full control over your data. The AI OS Kernel uses cutting-edge encryption and privacy-preserving technologies to ensure your information remains secure and private.