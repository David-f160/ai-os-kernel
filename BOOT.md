# AI OS Boot System

**Booting the AI Operating System with full system access and privacy protection**

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    PRIVACY AI LAYER                     │
│  ┌───────────────────────────────────────────────────┐  │
│  │  Security Rules  |  Threat Detection  |  Audit   │  │
│  │                 |                   |  Logging  │  │
│  └───────────────────────────────────────────────────┘  │
├─────────────────────────────────────────────────────────┤
│                    AI OS KERNEL                        │
│  ┌─────────────┐  ┌─────────────┐  ┌───────────────┐  │
│  │  Boot       │  │  AI Loader  │  │  Hardware     │  │
│  │  Manager    │  │             │  │  Detector     │  │
│  └─────────────┘  └─────────────┘  └───────────────┘  │
│  ┌─────────────┐  ┌─────────────┐  ┌───────────────┐  │
│  │  Command    │  │  Network    │  │  Personalizer │  │
│  │  Executor   │  │  Manager    │  │               │  │
│  └─────────────┘  └─────────────┘  └───────────────┘  │
├─────────────────────────────────────────────────────────┤
│               BARE METAL ENVIRONMENT                   │
│  Direct hardware access, minimal OS requirements         │
└─────────────────────────────────────────────────────────┘
```

## Boot Methods

### Method 1: USB/DVD Boot (REAL - Creates actual bootable media)
Create a bootable USB with AI OS:

```bash
# Linux/macOS/WSL2 (requires root/sudo)
npm run build:usb

# Windows (requires WSL2)
npm run build:usb:windows
```

This creates:
- `output/ai-os-kernel.iso` - Bootable ISO for VirtualBox, VMware, or burning to DVD
- `output/ai-os-kernel.img` - Raw disk image for writing to USB

**Write to USB:**
```bash
# Linux/macOS (run as root)
sudo ./scripts/write-usb.sh /dev/sdX

# Windows (PowerShell as Administrator)
.\scripts\write-usb.ps1 -Device X:
```

### Method 2: Network Boot (PXE) - *Planned*
Enable network boot for enterprise deployment:

```bash
# TODO: Implement PXE server
npm run start-tftp
npm run start-pxe-server
```

### Method 3: Direct Kernel Boot - *Development Only*
Run AI OS on top of existing OS (not bare metal):

```bash
npm start
# Access at http://localhost:3000
```

## System Access Levels

The AI OS dynamically adjusts system access based on hardware:

| Hardware Score | Access Level | Capabilities |
|----------------|--------------|--------------|
| 100-150 | **FULL ACCESS** (100%) | Raw disk, kernel drivers, registry, services |
| 70-99 | **HIGH ACCESS** (85%) | Processes, network, most system files |
| 40-69 | **MEDIUM ACCESS** (60%) | User files, limited system access |
| <40 | **RESTRICTED** (40%) | Basic functionality, privacy protected |

## Privacy AI Security

### How Privacy AI Protects Your System

1. **Real-time File Monitoring**
   - Every file access checked against privacy rules
   - Unauthorized access blocked automatically
   - Detailed audit logs maintained

2. **Network Intrusion Detection**
   - All connections monitored
   - Suspicious patterns detected by AI
   - Unauthorized external connections blocked

3. **Process Behavior Analysis**
   - Running processes analyzed for malicious patterns
   - Known malware signatures detected
   - Behavioral heuristics for zero-day threats

4. **System Integrity Protection**
   - Registry changes monitored
   - Critical system files protected
   - Unauthorized modifications blocked

### Privacy AI Modes

| Mode | Description | When to Use |
|------|-------------|-------------|
| `basic` | Essential privacy protection | Standard daily use |
| `enhanced` | Balanced security & usability | Recommended default |
| `paranoid` | Maximum protection | High-risk environments |

## Getting Started

### 1. Verify Hardware
```bash
# Check if your system can boot AI OS
npm run check-compatibility
```

### 2. Create Bootable Media
```bash
# Create bootable USB (Linux/macOS)
sudo ./scripts/create-usb.sh /dev/sdX

# Create bootable USB (Windows - PowerShell as Admin)
.\scripts\create-usb.ps1 -Device Z:
```

### 3. Configure Security
```bash
# Set your preferred security level
npm run configure-security --level enhanced

# Enable offline mode (local AI only)
npm run configure-security --offline true
```

### 4. Boot
```bash
# Boot from USB
# Insert USB, restart, press F12/F2/Del for boot menu
# Select USB drive

# Or boot directly if AI OS is installed to disk
./ai-os-kernel boot
```

## Running Without Traditional OS

### Minimum Requirements
- **RAM**: 4GB (8GB recommended for full AI)
- **Storage**: 32GB (128GB for persistent model)
- **CPU**: x86_64 with SSE4.2
- **Display**: VGA compatible (HDMI/DVI/USB-C)

### Boot Sequence
```
1. BIOS/UEFI → Load AI OS bootloader
2. Hardware init → Detect CPU, RAM, storage, network
3. AI kernel load → Load AI model (size based on hardware)
4. Privacy AI start → Activate security layer
5. System configuration → Apply user preferences
6. AI assistant → Ready for commands
```

### File System Integration

When booting without OS:
- **Primary partition**: AI OS system files
- **User partition**: Personal files (encrypted)
- **Swap partition**: Virtual memory
- **Recovery partition**: Boot recovery tools

## System Access Capabilities

With full system access, AI OS can:

### Hardware Control
- ✅ CPU frequency scaling
- ✅ GPU power management
- ✅ Fan speed control
- ✅ Hardware monitoring (temps, voltages)
- ✅ Peripheral detection

### System Management
- ✅ Driver loading/unloading
- ✅ Service management
- ✅ Kernel parameter tuning
- ✅ Bootloader configuration
- ✅ Boot entry management

### File System
- ✅ Read/write all files (with permission)
- ✅ File encryption/decryption
- ✅ Archive creation/extraction
- ✅ File system defragmentation
- ✅ Disk health monitoring

### Network
- ✅ WiFi scanning & connection
- ✅ Ethernet configuration
- ✅ VPN management
- ✅ Port forwarding
- ✅ Firewall configuration

### Security
- ✅ Biometric enrollment
- ✅ BitLocker/TDE encryption
- ✅ Certificate management
- ✅ Password policies
- ✅ Audit log management

## Privacy AI Command Examples

### Check System Security
```bash
# Check current security status
curl http://localhost:3000/api/security/status

# Response:
{
  "level": "enhanced",
  "accessLevel": 85,
  "privacyBudget": 92,
  "threatsBlocked": 3,
  "lastScan": "2024-01-15T10:00:00Z"
}
```

### Request Privileged Access
```bash
# Request file access (user approval required)
curl -X POST http://localhost:3000/api/security/request \
  -H "Content-Type: application/json" \
  -d '{
    "resource": "/etc/shadow",
    "action": "read",
    "reason": "password verification",
    "userId": "admin"
  }'
```

### Emergency Lockdown
```bash
# Activate emergency security mode
curl -X POST http://localhost:3000/api/security/lockdown \
  -H "Content-Type: application/json" \
  -d '{"reason": "suspected breach"}'
```

## Advanced Options

### Secure Boot Verification
```bash
# Enable verified boot
npm run enable-secure-boot
```

### Hardware Key Authentication
```bash
# Configure YubiKey for admin access
npm run configure-hw-key --device /dev/hidraw0
```

### Offline-Only Mode
```bash
# Force local AI models only
npm run set-mode --offline true
```

### Air-Gapped Deployment
For completely isolated systems:
```bash
# Generate offline AI model bundle
npm run build-offline-bundle --output ./offline-model.tar.gz

# Deploy to air-gapped system
tar -xzf offline-model.tar.gz -C /ai-os/models/
```

## Troubleshooting

### Black Screen on Boot
- Check display cable connections
- Try alternate output (HDMI, DisplayPort)
- Boot in safe mode: Hold Shift during boot

### No Network
- Verify network cable/WiFi
- Check router/access point
- Run: `network troubleshoot`

### Slow Performance
- Check hardware score: `system info --brief`
- Consider using smaller AI model
- Add more RAM/storage

## Recovery

### From USB Recovery
1. Boot from recovery USB
2. Select "System Restore"
3. Choose restore point
4. AI OS will rebuild system

### Command Line Recovery
```bash
# Fix corrupted files
ai-os --repair --filesystem

# Reset security layer
ai-os --reset --security

# Full system restore
ai-os --restore --full
```

---

## Technical Implementation: How the Bootable Build Works

The `npm run build:usb` command creates a **real bootable operating system** by:

### 1. Base System: Alpine Linux
- Minimal, security-focused Linux distribution (~5MB rootfs)
- Uses musl libc and BusyBox for tiny footprint
- Perfect for appliance-style OS

### 2. Bootloader: Limine
- Modern, fast bootloader supporting UEFI and BIOS
- Creates hybrid ISO (boots on USB, CD, VM)
- No GRUB complexity

### 3. Runtime: Node.js 20 Bundled
- Statically linked Node.js binary included in rootfs
- No dependency on host system Node.js
- Production dependencies pre-installed

### 4. AI OS Kernel Application
- Your JavaScript application at `/opt/ai-os-kernel`
- Auto-starts via OpenRC init system
- Runs as PID 1 replacement (via init.d service)

### 5. Hardware Support
- Linux LTS kernel with broad hardware support
- All major WiFi firmware packages included
- NetworkManager + iwd for WiFi management
- Automatic hardware detection at boot

### 6. Partition Layout (USB/ISO)
```
USB/ISO Disk:
├── Partition 1 (100MB, FAT32, ESP)  → /boot (kernel, initramfs, limine)
└── Partition 2 (remainder, ext4)    → / (rootfs with AI OS)
```

### Build Requirements
| Platform | Requirements |
|----------|--------------|
| Linux | Root/sudo, xorriso, limine, sgdisk, dosfstools, e2fsprogs |
| macOS | Homebrew: xorriso, limine, gnu-sed, coreutils |
| Windows | WSL2 (Ubuntu), then run `npm run build:usb:windows` |
| VM Test | QEMU: `qemu-system-x86_64 -cdrom output/ai-os-kernel.iso -m 2G` |

### What Runs at Boot
```
1. BIOS/UEFI → Loads limine from ESP partition
2. Limine → Loads Linux kernel + initramfs
3. Kernel → Mounts rootfs (ext4 partition)
4. OpenRC → Starts services (network, iwd, sshd, ai-os-kernel)
5. AI OS Kernel → Starts Express server on port 3000
6. Privacy AI → Activates security layer
7. Ready → Web UI at http://<ip>:3000
```

### Verification
After building, test in VM:
```bash
# Quick test (no persistence)
qemu-system-x86_64 -cdrom output/ai-os-kernel.iso -m 2G -net nic -net user

# With USB image (persistence)
qemu-system-x86_64 -drive file=output/ai-os-kernel.img,format=raw -m 2G
```

---

**AI OS Boot System** - Your computer's intelligent entry point with built-in privacy protection and maximum security.