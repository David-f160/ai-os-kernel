# AI OS Kernel Installer

A Windows GUI installer for flashing AI OS Kernel onto USB drives.

## Prerequisites

1. **Run as Administrator** - Required for USB device access
2. **Install Node.js** - Download from https://nodejs.org
3. **Install electron-builder** - `npm install -g electron-builder`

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
```

## Building NSIS Installer

```powershell
# Build with installer UI
npm run build
```

## Development

```powershell
# Start development version
npm start
```

## Features

- **Username/Password Setup** - Optional credentials for first boot
- **USB Drive Enumeration** - Automatically detects USB drives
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

## Building on Linux/macOS/WSL2

Use the native build system instead:

```bash
sudo npm run build:usb    # From the root project directory
```

This creates a bootable USB image that can be flashed using `dd` or balenaEtcher.