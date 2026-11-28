#!/usr/bin/env node
/**
 * Create Bootable AI OS USB/ISO - Windows Compatible Version
 * Uses WSL2 or native Windows tools to build bootable media
 * This version works on Windows with WSL2 enabled
 */

import { mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync, rmSync, statSync, readdirSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const BUILD_DIR = join(PROJECT_ROOT, 'build');
const DIST_DIR = join(PROJECT_ROOT, 'dist');
const OUTPUT_DIR = join(PROJECT_ROOT, 'output');

const CONFIG = {
  alpineVersion: '3.20',
  architecture: 'x86_64',
  nodeVersion: '20.15.0',
  isoName: 'ai-os-kernel.iso',
  usbImageName: 'ai-os-kernel.img',
  partitionSizeMB: 1024,
  bootPartitionMB: 100,
  rootPartitionMB: 900,
};

function runCommand(cmd, options = {}) {
  console.log(`  $ ${cmd}`);
  try {
    const result = execSync(cmd, {
      cwd: PROJECT_ROOT,
      stdio: options.silent ? 'ignore' : 'inherit',
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 100,
      shell: 'powershell.exe',
      ...options
    });
    return result;
  } catch (error) {
    console.error(`  ✗ Command failed: ${cmd}`);
    if (!options.ignoreErrors) throw error;
    return error.stdout || error.message;
  }
}

async function runWSL(cmd, options = {}) {
  const wslCmd = `wsl.exe ${cmd}`;
  return runCommand(wslCmd, options);
}

async function ensureDir(dir) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

async function cleanBuild() {
  console.log('\n🧹 Cleaning previous build...');
  for (const dir of [BUILD_DIR, DIST_DIR, OUTPUT_DIR]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    await ensureDir(dir);
  }
}

async function checkWSL() {
  console.log('\n🔍 Checking WSL2...');
  try {
    const result = runCommand('wsl.exe --status', { silent: true });
    console.log('  ✅ WSL2 available');
    return true;
  } catch {
    console.log('  ⚠️  WSL2 not found. Please install WSL2:');
    console.log('     1. Open PowerShell as Administrator');
    console.log('     2. Run: wsl --install');
    console.log('     3. Restart computer');
    console.log('     4. Install Ubuntu from Microsoft Store');
    return false;
  }
}

async function buildInWSL() {
  console.log('\n🐧 Building in WSL2 (Ubuntu)...');

  // Create build script for WSL
  const wslBuildScript = `#!/bin/bash
set -e

PROJECT_ROOT="/mnt/c/Windows/system32/ai-os-kernel"
BUILD_DIR="\${PROJECT_ROOT}/build"
OUTPUT_DIR="\${PROJECT_ROOT}/output"

echo "🔧 Setting up build environment in WSL..."

# Update and install dependencies
apt-get update -qq
apt-get install -y -qq \
  alpine-linux \
  xorriso \
  limine \
  sgdisk \
  dosfstools \
  e2fsprogs \
  qemu-utils \
  curl \
  xz-utils \
  cpio \
  gzip \
  nodejs \
  npm

# The actual build steps will be in a separate script
# This just prepares the environment
echo "✅ WSL environment ready"
`;

  const wslScriptPath = join(BUILD_DIR, 'wsl-setup.sh');
  writeFileSync(wslScriptPath, wslBuildScript);
  await runWSL(`chmod +x "${wslScriptPath}" && "${wslScriptPath}"`);
}

async function buildISOWithWSL() {
  console.log('\n💿 Building ISO in WSL2...');

  const wslBuildScript = `#!/bin/bash
set -e

PROJECT_ROOT="/mnt/c/Windows/system32/ai-os-kernel"
BUILD_DIR="\${PROJECT_ROOT}/build"
OUTPUT_DIR="\${PROJECT_ROOT}/output"
ROOTFS="\${BUILD_DIR}/rootfs"
ISO_ROOT="\${BUILD_DIR}/iso-root"

mkdir -p "\${ROOTFS}" "\${ISO_ROOT}/boot/limine" "\${ISO_ROOT}/EFI/BOOT" "\${OUTPUT_DIR}"

echo "📦 Downloading Alpine Linux..."
ALPINE_URL="https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/alpine-minirootfs-3.20.0-x86_64.tar.gz"
curl -sL "\${ALPINE_URL}" -o "\${BUILD_DIR}/alpine-rootfs.tar.gz"
tar -xzf "\${BUILD_DIR}/alpine-rootfs.tar.gz" -C "\${ROOTFS}"

echo "📦 Installing Alpine packages..."
# Copy resolv.conf for DNS
cp /etc/resolv.conf "\${ROOTFS}/etc/resolv.conf"

# Install packages
mount -t proc none "\${ROOTFS}/proc"
mount -t sysfs none "\${ROOTFS}/sys"
mount -o bind /dev "\${ROOTFS}/dev"

chroot "\${ROOTFS}" apk add --no-cache \
  linux-lts \
  linux-firmware \
  linux-firmware-atheros \
  linux-firmware-broadcom \
  linux-firmware-intel \
  linux-firmware-realtek \
  iwd \
  wpa_supplicant \
  networkmanager \
  openssh \
  sudo \
  util-linux \
  e2fsprogs \
  dosfstools \
  parted \
  sgdisk \
  grub-efi \
  grub-bios \
  efibootmgr \
  limine \
  bash \
  curl \
  ca-certificates \
  nodejs \
  npm

umount "\${ROOTFS}/proc" "\${ROOTFS}/sys" "\${ROOTFS}/dev"

echo "📦 Bundling AI OS Kernel..."
APP_DIR="\${ROOTFS}/opt/ai-os-kernel"
mkdir -p "\${APP_DIR}"
cp -r "\${PROJECT_ROOT}/src" "\${APP_DIR}/"
cp -r "\${PROJECT_ROOT}/configs" "\${APP_DIR}/" 2>/dev/null || true

# Create production package.json
cat > "\${APP_DIR}/package.json" << 'EOF'
{
  "name": "ai-os-kernel",
  "version": "1.0.0",
  "type": "module",
  "main": "src/core/kernel.js",
  "dependencies": {
    "express": "^4.18.2",
    "axios": "^1.6.0",
    "systeminformation": "^5.22.0"
  }
}
EOF

chroot "\${ROOTFS}" npm install --prefix "/opt/ai-os-kernel" --production

echo "⚙️  Configuring system..."
# Set root password
chroot "\${ROOTFS}" sh -c 'echo "root:aios" | chpasswd'

# Enable services
for svc in networking networkmanager iwd sshd; do
  chroot "\${ROOTFS}" rc-update add \${svc} default 2>/dev/null || true
done

# NetworkManager config
mkdir -p "\${ROOTFS}/etc/NetworkManager/conf.d"
cat > "\${ROOTFS}/etc/NetworkManager/conf.d/ai-os.conf" << 'EOF'
[main]
dhcp=internal
EOF

# iwd config
mkdir -p "\${ROOTFS}/etc/iwd"
cat > "\${ROOTFS}/etc/iwd/main.conf" << 'EOF'
[General]
EnableNetworkConfiguration=true
EOF

# Hostname
echo "ai-os" > "\${ROOTFS}/etc/hostname"

# fstab
cat > "\${ROOTFS}/etc/fstab" << 'EOF'
/dev/disk/by-label/AI-OS-ROOT  /        ext4    defaults,noatime  0  1
/dev/disk/by-label/AI-OS-BOOT  /boot    vfat    defaults          0  2
EOF

# Startup script
cat > "\${APP_DIR}/start.sh" << 'EOF'
#!/bin/sh
export PATH="/usr/bin:/usr/sbin:/bin:/sbin:\$PATH"
export HOME="/root"
export NODE_ENV="production"

rc-service networking start 2>/dev/null || true
rc-service networkmanager start 2>/dev/null || true
rc-service iwd start 2>/dev/null || true

sleep 3

cd /opt/ai-os-kernel
exec /usr/bin/node src/core/kernel.js
EOF
chmod +x "\${APP_DIR}/start.sh"

# OpenRC service
mkdir -p "\${ROOTFS}/etc/init.d"
cat > "\${ROOTFS}/etc/init.d/ai-os-kernel" << 'EOF'
#!/sbin/openrc-run
name="AI OS Kernel"
description="AI Operating System Kernel with Privacy AI"
command="/opt/ai-os-kernel/start.sh"
command_background="yes"
pidfile="/run/ai-os-kernel.pid"
depend() {
    need net
    after firewall
}
EOF
chmod +x "\${ROOTFS}/etc/init.d/ai-os-kernel"
chroot "\${ROOTFS}" rc-update add ai-os-kernel default

echo "🔧 Creating initramfs..."
chroot "\${ROOTFS}" mkinitfs -c /etc/mkinitfs/mkinitfs.conf -k /boot/vmlinuz-lts -o /boot/initramfs-lts \$(ls /lib/modules/)

echo "🔧 Installing bootloader (limine)..."
# Copy limine config
cat > "\${ROOTFS}/boot/limine.cfg" << 'EOF'
timeout: 5
entry "AI OS Kernel"
    protocol: linux
    kernel_path: /boot/vmlinuz-lts
    cmdline: quiet root=/dev/disk/by-label/AI-OS-ROOT rootfstype=ext4
    module_path: /boot/initramfs-lts
entry "AI OS Kernel (Recovery)"
    protocol: linux
    kernel_path: /boot/vmlinuz-lts
    cmdline: quiet root=/dev/disk/by-label/AI-OS-ROOT rootfstype=ext4 single
    module_path: /boot/initramfs-lts
EOF

# Copy limine files
cp -r /usr/share/limine/* "\${ROOTFS}/boot/limine/"

echo "💿 Building ISO..."
cp "\${ROOTFS}/boot/vmlinuz-lts" "\${ISO_ROOT}/boot/"
cp "\${ROOTFS}/boot/initramfs-lts" "\${ISO_ROOT}/boot/"
cp "\${ROOTFS}/boot/limine.cfg" "\${ISO_ROOT}/boot/limine.cfg"

# EFI boot files
cp /usr/share/limine/BOOTX64.EFI "\${ISO_ROOT}/EFI/BOOT/"
cp /usr/share/limine/BOOTIA32.EFI "\${ISO_ROOT}/EFI/BOOT/"
cp /usr/share/limine/limine-eltorito-efi.bin "\${ISO_ROOT}/boot/limine/"

xorriso -as mkisofs \
  -iso-level 3 \
  -full-iso9660-filenames \
  -volid "AI_OS_KERNEL" \
  -efi-boot boot/limine/limine-eltorito-efi.bin \
  -no-emul-boot \
  -boot-load-size 4 \
  -boot-info-table \
  --efi-boot-part --efi-boot-image \
  --protective-msdos-label \
  -output "\${OUTPUT_DIR}/ai-os-kernel.iso" \
  "\${ISO_ROOT}"

# Make ISO hybrid
limine-deploy "\${OUTPUT_DIR}/ai-os-kernel.iso"

echo "✅ ISO created: \${OUTPUT_DIR}/ai-os-kernel.iso"

echo "💾 Creating USB image..."
IMG_PATH="\${OUTPUT_DIR}/ai-os-kernel.img"
IMG_SIZE_MB=1024

dd if=/dev/zero of="\${IMG_PATH}" bs=1M count=\${IMG_SIZE_MB}
sgdisk -n 1:2048:+100M -t 1:ef00 -c 1:"AI-OS-BOOT" "\${IMG_PATH}"
sgdisk -n 2:0:0 -t 2:8300 -c 2:"AI-OS-ROOT" "\${IMG_PATH}"

LOOP=\$(losetup --find --show --partscan "\${IMG_PATH}")
BOOT_PART="\${LOOP}p1"
ROOT_PART="\${LOOP}p2"

mkfs.vfat -F 32 -n "AI-OS-BOOT" "\${BOOT_PART}"
mkfs.ext4 -L "AI-OS-ROOT" "\${ROOT_PART}"

MNT_BOOT="\${BUILD_DIR}/mnt/boot"
MNT_ROOT="\${BUILD_DIR}/mnt/root"
mkdir -p "\${MNT_BOOT}" "\${MNT_ROOT}"

mount "\${BOOT_PART}" "\${MNT_BOOT}"
mount "\${ROOT_PART}" "\${MNT_ROOT}"

cp -r "\${ROOTFS}/boot"/* "\${MNT_BOOT}/"
cp -r "\${ROOTFS}/usr/share/limine"/* "\${MNT_BOOT}/limine/"
cp -a "\${ROOTFS}"/* "\${MNT_ROOT}/"

/usr/bin/limine-install "\${LOOP}"

umount "\${MNT_BOOT}" "\${MNT_ROOT}"
losetup -d "\${LOOP}"

echo "✅ USB image created: \${IMG_PATH}"
`;

  const scriptPath = join(BUILD_DIR, 'build-in-wsl.sh');
  writeFileSync(scriptPath, wslBuildScript);

  // Copy to WSL-accessible path
  await runWSL(`mkdir -p "/mnt/c/Windows/system32/ai-os-kernel/build"`);
  await runWSL(`cp "${scriptPath}" "/mnt/c/Windows/system32/ai-os-kernel/build/build-in-wsl.sh"`);
  await runWSL(`chmod +x "/mnt/c/Windows/system32/ai-os-kernel/build/build-in-wsl.sh"`);

  console.log('  🚀 Running build in WSL (this may take 10-20 minutes)...');
  await runWSL(`"/mnt/c/Windows/system32/ai-os-kernel/build/build-in-wsl.sh"`, {
    timeout: 30 * 60 * 1000 // 30 minutes
  });

  console.log('  ✅ WSL build completed');
}

async function createWindowsWriterScripts() {
  console.log('\n📝 Creating Windows writer scripts...');

  // PowerShell script
  const psScript = `# AI OS Kernel - Write to USB (Run as Administrator)
param(
    [Parameter(Mandatory=$true)]
    [string]\$Device,

    [string]\$Image = "ai-os-kernel.img"
)

Write-Host "AI OS Kernel - USB Writer" -ForegroundColor Cyan
Write-Host "=============================" -ForegroundColor Cyan

if (-not (Test-Path \$Image)) {
    Write-Error "Image not found: \$Image"
    exit 1
}

\$disk = Get-Disk | Where-Object { \$_.DevicePath -like "*\$Device*" }
if (-not \$disk) {
    Write-Error "Device not found: \$Device"
    Write-Host "Available disks:" -ForegroundColor Yellow
    Get-Disk | Format-Table Number, FriendlyName, Size, DevicePath
    exit 1
}

Write-Warning "THIS WILL ERASE ALL DATA ON DISK \$(\$disk.Number) \$(\$disk.FriendlyName)"
\$confirm = Read-Host "Type 'YES' to continue"
if (\$confirm -ne 'YES') {
    Write-Host "Cancelled."
    exit 0
}

# Unmount any mounted partitions
\$disk | Get-Partition | Get-Volume | Where-Object { \$_.DriveLetter } | ForEach-Object {
    Write-Host "Dismounting \$(\$_.DriveLetter):"
    Dismount-DiskImage -ImagePath \$Image -ErrorAction SilentlyContinue
}

Write-Host "Writing image to \$(\$disk.DevicePath)..."
# Use PowerShell's native copy for better progress
\$bytes = [System.IO.File]::ReadAllBytes(\$Image)
\$stream = [System.IO.File]::OpenWrite(\$disk.DevicePath)
\$stream.Write(\$bytes, 0, \$bytes.Length)
\$stream.Close()

Write-Host "\`n✅ Done! USB is ready to boot." -ForegroundColor Green
Write-Host "Insert into target PC, boot from USB (F12/F2/Del for boot menu)."
`;
  writeFileSync(join(PROJECT_ROOT, 'scripts', 'write-usb.ps1'), psScript);

  // Rufus alternative script
  const rufusScript = `@echo off
REM AI OS Kernel - Create Bootable USB with Rufus
REM Download Rufus from https://rufus.ie/

echo AI OS Kernel - USB Creator (using Rufus)
echo =========================================

set IMAGE=output\ai-os-kernel.iso
if not exist "%IMAGE%" (
    echo Image not found: %IMAGE%
    echo Run "npm run build:usb" first
    pause
    exit /b 1
)

echo.
echo This will open Rufus. Please:
echo 1. Select your USB drive
echo 2. Select the ISO: %IMAGE%
echo 3. Partition scheme: GPT
echo 4. Target system: UEFI (non-CSM)
echo 5. File system: FAT32
echo 6. Click START
echo.

start "" "https://rufus.ie/"
timeout /t 5
start "" "Rufus.exe" "%IMAGE%"

echo.
echo If Rufus is not installed, download from https://rufus.ie/
pause
`;
  writeFileSync(join(PROJECT_ROOT, 'scripts', 'create-usb-rufus.bat'), rufusScript);

  console.log('  ✅ Windows writer scripts created');
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║     AI OS Kernel - Bootable USB/ISO Builder (Windows)   ║');
  console.log('╚══════════════════════════════════════════════════════════╝');

  const hasWSL = await checkWSL();
  if (!hasWSL) {
    console.log('\n❌ WSL2 is required for building bootable media on Windows.');
    console.log('   Please install WSL2 and try again.');
    console.log('   See: https://learn.microsoft.com/en-us/windows/wsl/install');
    process.exit(1);
  }

  await cleanBuild();
  await buildInWSL();
  await buildISOWithWSL();
  await createWindowsWriterScripts();

  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║  ✅ BUILD COMPLETE!                                      ║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log(`\n📁 Output files in ${OUTPUT_DIR}:`);
  console.log(`   • ai-os-kernel.iso       - Bootable ISO`);
  console.log(`   • ai-os-kernel.img       - Raw USB disk image`);
  console.log(`\n📝 To write to USB:`);
  console.log(`   PowerShell (Admin): .\\scripts\\write-usb.ps1 -Device X:`);
  console.log(`   Or use Rufus: .\\scripts\\create-usb-rufus.bat`);
}

main();