# AI OS Kernel Installer

A Windows GUI installer for flashing AI OS Kernel onto USB drives.

## Overview

✅ **Build Complete** - Portable EXE available in `dist/`

The installer includes:
- Multi-key encryption for API keys
- AES-256-GCM encryption
- Automatic USB drive detection
- Optional username/password setup

## Prerequisites

1. **Run as Administrator** - Required for USB device access
2. **Install Node.js** - Download from https://nodejs.org

## Building the Installer

```powershell
# Clone the repository
git clone https://github.com/David-f160/ai-os-kernel.git
cd ai-os-kernel/installer

# Install dependencies (as Administrator)
npm install

# Build portable EXE
npm run build:portable

# The .exe will be in the dist/ folder
# Or run install.bat to launch the installer
```

## Available Build Commands

- `npm run start` - Start development version
- `npm run pack` - Build packed portable app
- `npm run build:portable` - Build portable app (same as pack)
- `npm run clean` - Remove built files

## Features

### Security Features ✅
- **AES-256-GCM Encryption** - All API keys encrypted at rest
- **Multi-Key Support** - Multiple API keys with automatic failover
- **Company Data Isolation** - Prompts encrypted for company keys
- **Admin Execution** - Requires Administrator privileges for USB access

### Core Features
- **Username/Password Setup** - Optional credentials for first boot
- **USB Drive Enumeration** - Automatically detects USB drives via PowerShell
- **Image Selection** - Browse for .img, .iso, or .dd files
- **Progress Tracking** - Real-time flash progress display
- **Settings Persistence** - Remembers your preferences

## Usage

1. Select or enter a username/password (optional)
2. Choose your USB drive from the dropdown
3. Browse and select the AI OS image file
4. Click "Flash to USB"
5. Wait for completion - Eject when done

## Requirements

- **USB Drive**: Minimum 8GB, all data will be erased
- **Windows 10/11** with Administrator privileges
- **PowerShell** execution policy configured

## Encryption & Multi-Key Support

### How It Works

All API keys are encrypted using AES-256-GCM:

```
User Input → Encrypt (AES-256-GCM) → Store encrypted key
Load API: Decrypt → Use key → Re-encrypt if needed
```

### Multi-Key Failover

When multiple API keys are configured:
1. System selects highest priority healthy key
2. Falls back to next priority on failure
3. Uses hardware-adaptive model selection
4. Encrypts prompts for company keys

### Security Level Options

- **BASIC**: Standard protection
- **ENHANCED**: Balanced security (default)
- **PARANOID**: Maximum protection

## Building on Linux/macOS/WSL2

Use the native build system instead:

```bash
sudo npm run build:usb    # From the root project directory
```

This creates a bootable USB image that can be flashed using `dd` or balenaEtcher.

## Legal Documents

The installer includes these legal protections:

- **Terms of Service** - `/TERMS_OF_SERVICE.md`
- **Privacy Policy** - `/PRIVACY_POLICY.md`
- **Disclaimer** - `/DISCLAIMER.md`

### GDPR/CCPA Compliance

- Data encrypted at rest
- Right to erasure supported
- Minimal data collection
- User consent for analytics

## Troubleshooting

### "electron-builder" NSIS errors
If you encounter NSIS template errors, use `npm run pack` which uses electron-packager directly:
```powershell
npm run pack
copy "AI-OS-Kernel-Installer-win32-x64\AI-OS-Kernel-Installer.exe" "dist\AI-OS-Kernel-Installer-1.0.0.exe"
```

### Drive detection not working
The installer uses PowerShell `Get-Disk` cmdlet to detect USB drives. Run PowerShell as Administrator and ensure the execution policy allows script execution:
```powershell
Set-ExecutionPolicy RemoteSigned -Scope CurrentUser
```

## Output Files

After building, you'll find in `dist/`:
- `AI-OS-Kernel-Installer-1.0.0-portable.zip` - Zip archive of the portable app
- `AI-OS-Kernel-Installer-1.0.0.exe` - Standalone portable executable
- `builder-debug.yml` - Debug configuration file

## Git History

- Latest commit: Multi-key encryption, legal docs, security rules added
- Previous commit: `21fe171` - Initial commit with AI tampering protection