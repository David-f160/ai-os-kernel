# AI OS Security Policy

## Core File Protection

This policy prevents the integrated AI from modifying critical system files.

### Protected Files (No AI Modification Allowed)

| File/Directory | Description | Protection Level |
|----------------|-------------|------------------|
| `package.json` | Project configuration | PROTECTED |
| `BOOT.md` | Boot documentation | READ-ONLY |
| `BUILD_SUMMARY.md` | Build documentation | READ-ONLY |
| `MANIFESTO.md` | Project mission/vision | READ-ONLY |
| `configs/` | Configuration files | PROTECTED |
| `src/core/kernel.js` | Core kernel entry | PROTECTED |
| `src/boot/boot-kernel.js` | Boot sequence | PROTECTED |
| `scripts/build*.js` | Build scripts | READ-ONLY |
| `scripts/write-usb.*` | USB writers | READ-ONLY |

### Protection Mechanisms

1. **File Lock Hash**: Critical files include SHA256 hashes that are verified at startup
2. **AI Permission Rules**: AI responses blocked for file modification commands
3. **Git Version Control**: All protected files tracked in Git for integrity verification
4. **Backup Policy**: Weekly snapshots stored in `backups/core/`

### AI Command Restrictions

The AI **cannot**:
- Run `npm update` or `npm install` without explicit authorization
- Modify files in `src/core/` or `scripts/` without user confirmation
- Access `configs/` without encryption at rest validation
- Deploy changes to boot configuration without multi-factor approval

### Approved Update Flow

To update the AI OS without AI interference:

```bash
# 1. Manual update (AI cannot do this)
git pull origin main

# 2. Run update script
npm run update

# 3. AI can help explain changes, but cannot modify
```

### Security Level Configuration

In your AI OS configuration:

```javascript
const securityConfig = {
  aiSelfModification: false,        // AI cannot modify itself
  coreFileWrite: 'prompt',        // Require user approval
  updatePermission: 'manual',     // Updates require manual trigger
  kernelIntegrity: 'verified',    // Hash verification on every boot
  backupBeforeUpdate: true        // Auto-backup before any changes
};
```

### Emergency Recovery

If AI tampering is detected:

```bash
# 1. Stop AI services
pkill -f "ai-os-kernel"

# 2. Restore from backup
git checkout HEAD -- config/ src/core/ scripts/

# 3. Verify integrity
npm run verify-integrity

# 4. Restart with clean state
npm start
```

---
Last Updated: Build System Implementation
Hash: Verify with `sha256sum package.json`