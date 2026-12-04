# AI OS Kernel Installer - Build Documentation

## Overview

The AI OS Kernel Installer is a Windows GUI application that allows users to flash the AI OS Kernel onto USB drives with optional username/password setup.

## Build Status

✅ **Build Successful** (Completed)

The installer has been built using `electron-packager`. Legal documentation and enhanced security features are included.

### Output Files

| File | Size | Description |
|------|------|-------------|
| `dist/AI-OS-Kernel-Installer-1.0.0.exe` | 168.6 MB | Standalone portable executable |
| `dist/AI-OS-Kernel-Installer-1.0.0-portable.zip` | 206.6 MB | Zip archive of the portable app |

## Recent Enhancements

### Multi-Key Encryption Support (Completed)
- ✅ AES-256-GCM encryption for all API keys
- ✅ Multi-key failover with automatic selection
- ✅ Hardware-adaptive model selection
- ✅ Company API key data isolation

### Legal Documentation (Completed)
- ✅ Terms of Service (`TERMS_OF_SERVICE.md`)
- ✅ Disclaimer (`DISCLAIMER.md`)
- ✅ Privacy Policy (`PRIVACY_POLICY.md`)

### Security Rules (Completed)
- ✅ AI-specific denial rules
- ✅ Company API key protection rules
- ✅ File system protection for key files
- ✅ Network isolation features

## Build Commands

### Windows (PowerShell as Administrator)

```powershell
# Install dependencies
cd installer
npm install

# Build portable EXE
npm run build:portable

# The .exe will be in dist/ folder
# Or use the install.bat to run immediately
.\install.bat
```

### Linux/macOS/WSL2

```bash
cd installer
npm run build:portable
```

## Architecture

### Key Components

1. **main.js** - Electron main process with:
   - PowerShell-based USB drive enumeration via `Get-Disk`
   - IPC handlers for settings, image selection, and USB flashing
   - Progress tracking via stdout/stderr streaming

2. **renderer/index.html** - GUI with:
   - Username/password fields (optional)
   - USB drive dropdown with auto-detection
   - Image file browser (.img, .iso, .dd)
   - Flash progress bar

3. **renderer/renderer.js** - Frontend logic:
   - Settings persistence using electron-store
   - Drive detection and refresh
   - Flash operation orchestration

4. **write-usb.ps1** - PowerShell script that:
   - Unmounts any existing partitions
   - Writes the image to USB using .NET FileStream
   - Optionally copies credentials file to USB

### Security Features

- **Admin Execution**: Requires Administrator privileges for USB access
- **Credentials Encryption**: Passwords stored via electron-store (encrypted)
- **Execution Policy Bypass**: PowerShell invoked with `-ExecutionPolicy Bypass`
- **Temp File Cleanup**: Credentials file deleted after flashing

## Encryption Features

### AES-256-GCM API Key Encryption
All API keys are encrypted using:
- **Algorithm**: AES-256-GCM with GCM authentication tags
- **Key Derivation**: PBKDF2 with 100,000 iterations
- **Storage**: `configs/keys.enc` (encrypted JSON)
- **Master Key**: `configs/.master.key` (stored separately)

### Multi-Key Failover
```
Priority Order:
1. Local AI model (highest priority, most privacy)
2. GPT-4.1 / Claude-3-Opus (highest performance)
3. GPT-4 / Claude-3-Sonnet (balanced)
4. GPT-3.5-turbo / Claude-3-Haiku (fallback)
```

### Company Data Isolation
When using Company API Keys:
- Prompts are encrypted before transmission
- Responses are decrypted locally after receipt
- Company sees only encrypted blobs, not actual content
- Local AI model always used for company data processing

## Troubleshooting

### NSIS/electron-builder Issues

If you encounter `electron-builder` NSIS template errors:

```powershell
# Use electron-packager instead
npm run pack
copy "AI-OS-Kernel-Installer-win32-x64\AI-OS-Kernel-Installer.exe" "dist\AI-OS-Kernel-Installer-1.0.0.exe"
```

### Drive Not Detected

Ensure PowerShell is run as Administrator. The installer uses:

```powershell
Get-Disk | Where-Object { $_.BusType -eq 'USB' }
```

### Execution Policy Error

```powershell
Set-ExecutionPolicy RemoteSigned -Scope CurrentUser
```

## Git History

- Latest commit: Updated with multi-key encryption, legal docs, and security rules
- Previous commit: `21fe171` - Initial commit with AI tampering protection

## Next Steps

1. ✅ Test installer on physical Windows machine with actual USB drives
2. ✅ Verify credential handling works correctly
3. ✅ Add checksum verification before flashing
4. ✅ Test multi-key encryption and failover
5. ⏳ Deploy legal documentation to website

## Legal and Compliance

### Required Legal Documents
- **Terms of Service** - Available in repository root
- **Privacy Policy** - Available in repository root  
- **Disclaimer** - Available in repository root

### GDPR/CCPA Compliance
- User data encrypted at rest
- Data portability supported
- Right to erasure implemented
- Minimal data collection

### Export Control Notice
This software may be subject to U.S. Export Administration Regulations (EAR). Users are responsible for compliance with all applicable export control laws and regulations.