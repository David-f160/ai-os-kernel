# Terms of Service

**AI OS Kernel** - AI-Powered Operating System

**Last Updated:** November 28, 2026

## 1. Acceptance of Terms

By accessing or using the AI OS Kernel (the "Software"), you agree to be bound by these Terms of Service ("Terms"). If you do not agree to all the terms and conditions, you may not access or use the Software.

These Terms constitute a legally binding agreement between you and the AI OS Kernel project ("we", "us", or "our") governing your access to and use of the Software.

## 2. Definitions

- **"Software"** means the AI OS Kernel operating system, including all related code, binaries, documentation, and derivative works.
- **"User"** or **"you"** means an individual or entity using the Software.
- **"API Keys"** means authentication credentials for external AI service providers.
- **"Company API Keys"** means API keys provided by your employer or organization.

## 3. License Grant

Subject to your compliance with these Terms, we grant you a limited, non-exclusive, non-transferable, revocable license to:

- Install and run the Software on compatible hardware
- Use the Software for personal, educational, or internal business purposes
- Modify the Software for personal use
- Redistribute derivative works with proper attribution

### 3.1 Restrictions

You may NOT:
- Use the Software for illegal purposes
- Reverse engineer, decompile, or disassemble the Software (except as permitted by law)
- Rent, lease, sell, or sublicense the Software
- Remove or alter any proprietary notices

## 4. API Keys and External Services

### 4.1 Key Ownership
- You retain full ownership of API keys you configure
- We do not collect, store, or have access to your API keys
- All API keys are encrypted using AES-256-GCM with keys derived from your system

### 4.2 Multi-Key Support
The Software supports multiple API keys simultaneously:
- Keys are stored encrypted locally
- Automatic failover selects the best available key
- Priority-based key selection based on model availability
- Hardware-adaptive model selection ensures optimal performance

### 4.3 Company API Keys
When using Company API Keys:
- **Data Encryption**: Prompts are encrypted before transmission to the API provider
- **Zero-Knowledge Processing**: The API provider cannot read your prompts
- **Integrity Protection**: All communications are integrity-verified
- **Privacy Guarantee**: We cannot decrypt your data without your encryption key

## 5. Privacy AI Security Features

### 5.1 Encryption Guarantees
- API keys are encrypted at rest using AES-256-GCM
- User data sent to Company API Keys is encrypted before transmission
- Decryption only occurs on your local device
- Master key is stored separately from encrypted data

### 5.2 Security Levels
- **Basic**: Essential privacy protection
- **Enhanced**: Balanced security and usability (default)
- **Paranoid**: Maximum protection with user approval required for all non-system actions

### 5.3 Data Protection
- All sensitive data is encrypted at rest
- TLS 1.3 is required for all external communications
- Certificate pinning for known providers
- Unknown providers are blocked in Paranoid mode

## 6. Third-Party Services

### 6.1 External AI Providers
The Software may integrate with third-party AI service providers:
- OpenAI
- Anthropic
- Google
- AWS Bedrock

You are responsible for:
- Complying with the terms of service of any third-party providers
- Managing your accounts and billing with third parties
- Understanding how your data is used by third parties

### 6.2 No Control
We have no control over and are not responsible for:
- Third-party service availability
- Third-party pricing changes
- Third-party data handling practices

## 7. Company Data and Intellectual Property

### 7.1 Ownership
- You retain ownership of all data you create, store, or process
- Company API Keys provide no rights to access your data
- We do not claim any ownership interest in your data

### 7.2 Company IP Protection
When using Company API Keys:
- Source code remains your intellectual property
- Company data is isolated from AI processing
- Access to development environments is logged
- Work documents and projects are protected

## 8. Disclaimer of Warranties

THE SOFTWARE IS PROVIDED "AS IS" AND WE DISCLAIM ALL WARRANTIES, WHETHER EXPRESS, IMPLIED, STATUTORY, OR OTHERWISE, INCLUDING BUT NOT LIMITED TO:

- THE IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NONINFRINGEMENT
- ANY WARRANTY THAT THE SOFTWARE WILL BE UNINTERRUPTED, SECURE, OR ERROR-FREE
- ANY WARRANTY THAT THE RESULTS OF USING THE SOFTWARE WILL BE RELIABLE

## 9. Limitation of Liability

TO THE MAXIMUM EXTENT PERMITTED BY LAW:

- WE SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES
- WE SHALL NOT BE LIABLE FOR LOSS OF PROFITS, DATA, BUSINESS, OR REVENUE
- WE SHALL NOT BE LIABLE FOR ANY CLAIMS BY THIRD PARTIES
- OUR TOTAL LIABILITY FOR ALL CLAIMS ARISING OUT OF OR RELATED TO THESE TERMS SHALL NOT EXCEED $100

## 10. Indemnification

You agree to indemnify, defend, and hold harmless We from and against any and all claims, liabilities, damages, losses, costs, and expenses (including reasonable attorneys' fees) arising out of or in any way connected with:

- Your access to or use of the Software
- Your violation of these Terms
- Your violation of any rights of any person or entity

## 11. Confidentiality

You agree to keep confidential and not disclose to third parties:
- Your API keys
- Your encryption keys
- Any information you consider confidential regarding the Software

## 12. Termination

We may terminate or suspend your access to the Software immediately without prior notice or liability for any reason, including if you:
- Violate these Terms
- Engage in fraudulent activity
- Use the Software for illegal purposes

Upon termination, your right to use the Software will cease immediately.

## 13. Governing Law

These Terms are governed by the laws of the State of California, United States, without regard to its conflict of laws provisions.

## 14. Dispute Resolution

### 14.1 Negotiation
Parties shall first attempt to resolve any dispute through good-faith negotiation.

### 14.2 Arbitration
Any dispute not resolved through negotiation shall be settled by binding arbitration in accordance with the rules of the American Arbitration Association.

### 14.3 Location
Arbitration shall take place in San Francisco, California.

## 15. Entire Agreement

These Terms constitute the entire agreement between you and We regarding the Software and supersede any prior agreements or communications.

## 16. Changes to Terms

We may revise these Terms at any time. The revised Terms will be posted on the project repository with an updated "Last Updated" date. Your continued use of the Software after any changes constitutes acceptance of the new Terms.

## 17. Contact Information

For questions about these Terms, please contact:
- GitHub: https://github.com/David-f160/ai-os-kernel
- Email: Through GitHub Issues

---

**Disclaimer**: This is a template and does not constitute legal advice. You should consult with a qualified attorney to ensure these Terms of Service are appropriate for your specific situation and jurisdiction.

By using the AI OS Kernel, you acknowledge that you have read, understood, and agree to be bound by these Terms.