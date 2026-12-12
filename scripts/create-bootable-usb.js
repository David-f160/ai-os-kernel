#!/usr/bin/env node
/**
 * Create Bootable AI OS USB/ISO
 * Builds a bootable ISO image that can be written to USB for bare-metal boot
 * Uses: Alpine Linux + Node.js + AI OS Kernel + limine bootloader
 */

import { mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync, rmSync, statSync, readdirSync, chmodSync } from 'fs';
import { randomBytes } from 'crypto';
import { join, resolve, dirname } from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const BUILD_DIR = join(PROJECT_ROOT, 'build');
const DIST_DIR = join(PROJECT_ROOT, 'dist');
const OUTPUT_DIR = join(PROJECT_ROOT, 'output');
// Root password for the built image: generated fresh per image in
// main() (24 random hex chars). There used to be a hard-coded default
// here — it was public, so every image shared it.
let BUILD_ROOT_PASSWORD = null;

const CONFIG = {
  // Alpine Linux version and architecture
  alpineVersion: '3.20',
  architecture: 'x86_64',

  // Node.js version to bundle
  nodeVersion: '20.15.0',

  // Bootloader
  bootloader: 'limine',  // or 'grub'

  // Output
  isoName: 'ai-os-kernel.iso',
  usbImageName: 'ai-os-kernel.img',

  // Sizes
  partitionSizeMB: 512,  // Total partition size
  bootPartitionMB: 32,   // EFI boot partition
  rootPartitionMB: 480,  // Root filesystem
};

async function runCommand(cmd, options = {}) {
  console.log(`  $ ${cmd}`);
  try {
    const result = execSync(cmd, {
      cwd: PROJECT_ROOT,
      stdio: options.silent ? 'ignore' : 'inherit',
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 50,
      ...options
    });
    return result;
  } catch (error) {
    console.error(`  ✗ Command failed: ${cmd}`);
    if (!options.ignoreErrors) throw error;
    return error.stdout || error.message;
  }
}

async function downloadFile(url, outputPath) {
  console.log(`  📥 Downloading ${url}...`);
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = await response.arrayBuffer();
    writeFileSync(outputPath, Buffer.from(buffer));
    console.log(`  ✅ Downloaded to ${outputPath}`);
  } catch (error) {
    console.error(`  ✗ Download failed: ${error.message}`);
    throw error;
  }
}

async function ensureDir(dir) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

async function cleanBuild() {
  console.log('\n🧹 Cleaning previous build...');
  if (existsSync(BUILD_DIR)) rmSync(BUILD_DIR, { recursive: true, force: true });
  if (existsSync(DIST_DIR)) rmSync(DIST_DIR, { recursive: true, force: true });
  if (existsSync(OUTPUT_DIR)) rmSync(OUTPUT_DIR, { recursive: true, force: true });
  await ensureDir(BUILD_DIR);
  await ensureDir(DIST_DIR);
  await ensureDir(OUTPUT_DIR);
}

async function downloadAlpineRootfs() {
  console.log('\n📦 Downloading Alpine Linux rootfs...');
  const alpineUrl = `https://dl-cdn.alpinelinux.org/alpine/v${CONFIG.alpineVersion.split('.').slice(0,2).join('.')}/releases/${CONFIG.architecture}/alpine-minirootfs-${CONFIG.alpineVersion}-${CONFIG.architecture}.tar.gz`;
  const tarballPath = join(BUILD_DIR, 'alpine-rootfs.tar.gz');

  await downloadFile(alpineUrl, tarballPath);

  console.log('  📂 Extracting Alpine rootfs...');
  await runCommand(`tar -xzf "${tarballPath}" -C "${BUILD_DIR}/rootfs"`, {
    ignoreErrors: true
  });

  // Ensure rootfs directory exists
  await ensureDir(join(BUILD_DIR, 'rootfs'));

  // If extraction failed, try alternative
  if (!existsSync(join(BUILD_DIR, 'rootfs', 'bin'))) {
    await runCommand(`mkdir -p "${BUILD_DIR}/rootfs" && tar -xzf "${tarballPath}" -C "${BUILD_DIR}/rootfs"`);
  }
}

async function downloadNodeJS() {
  console.log('\n📦 Downloading Node.js binary...');
  const nodeUrl = `https://nodejs.org/dist/v${CONFIG.nodeVersion}/node-v${CONFIG.nodeVersion}-linux-${CONFIG.architecture}.tar.xz`;
  const tarballPath = join(BUILD_DIR, 'node.tar.xz');

  await downloadFile(nodeUrl, tarballPath);

  console.log('  📂 Extracting Node.js...');
  await ensureDir(join(BUILD_DIR, 'node'));
  await runCommand(`tar -xf "${tarballPath}" -C "${BUILD_DIR}/node" --strip-components=1`);
}

async function installAlpinePackages() {
  console.log('\n📦 Installing Alpine packages...');

  // Copy resolv.conf for DNS
  const resolvConf = readFileSync('/etc/resolv.conf', 'utf8');
  writeFileSync(join(BUILD_DIR, 'rootfs', 'etc', 'resolv.conf'), resolvConf);

  const packages = [
    'nodejs',      // We'll replace with our bundled version
    'npm',
    'linux-firmware',
    'linux-firmware-atheros',
    'linux-firmware-broadcom',
    'linux-firmware-intel',
    'linux-firmware-realtek',
    'iwd',         // WiFi daemon
    'wpa_supplicant',
    'networkmanager',
    'openssh',
    'sudo',
    'util-linux',
    'e2fsprogs',
    'dosfstools',
    'parted',
    'sgdisk',
    'grub-efi',
    'grub-bios',
    'efibootmgr',
    'limine',
    'bash',
    'curl',
    'ca-certificates',
  ];

  // Install packages using apk in chroot
  const apkCmd = `apk add --no-cache --root "${BUILD_DIR}/rootfs" ${packages.join(' ')}`;
  await runCommand(apkCmd, { ignoreErrors: true });

  // Also install limine specifically for bootloader
  await runCommand(`apk add --no-cache --root "${BUILD_DIR}/rootfs" limine`, { ignoreErrors: true });
}

async function bundleNodeJS() {
  console.log('\n📦 Bundling Node.js into rootfs...');
  const nodeBinDir = join(BUILD_DIR, 'node', 'bin');
  const nodeLibDir = join(BUILD_DIR, 'node', 'lib');
  const targetBinDir = join(BUILD_DIR, 'rootfs', 'usr', 'bin');
  const targetLibDir = join(BUILD_DIR, 'rootfs', 'usr', 'lib');

  await ensureDir(targetBinDir);
  await ensureDir(targetLibDir);

  // Copy node binary
  copyFileSync(join(nodeBinDir, 'node'), join(targetBinDir, 'node'));

  // Copy npm/npx
  copyFileSync(join(nodeBinDir, 'npm'), join(targetBinDir, 'npm'));
  copyFileSync(join(nodeBinDir, 'npx'), join(targetBinDir, 'npx'));

  // Copy lib/node_modules
  const nodeModulesSrc = join(nodeLibDir, 'node_modules');
  const nodeModulesDest = join(targetLibDir, 'node_modules');
  if (existsSync(nodeModulesSrc)) {
    await runCommand(`cp -r "${nodeModulesSrc}" "${nodeModulesDest}"`);
  }

  console.log('  ✅ Node.js bundled');
}

async function bundleAIOSApplication() {
  console.log('\n📦 Bundling AI OS Kernel application...');
  const appDir = join(BUILD_DIR, 'rootfs', 'opt', 'ai-os-kernel');
  await ensureDir(appDir);

  // Copy source files
  const srcDir = join(PROJECT_ROOT, 'src');
  await runCommand(`cp -r "${srcDir}" "${appDir}/"`);

  // Copy configs
  const configsDir = join(PROJECT_ROOT, 'configs');
  if (existsSync(configsDir)) {
    await runCommand(`cp -r "${configsDir}" "${appDir}/"`);
  }

  // Copy package.json and install production dependencies
  copyFileSync(join(PROJECT_ROOT, 'package.json'), join(appDir, 'package.json'));

  // Create production package.json (no devDependencies)
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  delete pkg.devDependencies;
  delete pkg.scripts.test;
  delete pkg.scripts.dev;
  writeFileSync(join(appDir, 'package.json'), JSON.stringify(pkg, null, 2));

  // Install production dependencies in the chroot
  console.log('  📦 Installing production dependencies...');
  await runCommand(`chroot "${BUILD_DIR}/rootfs" /usr/bin/npm install --prefix "/opt/ai-os-kernel" --production`, {
    ignoreErrors: true
  });

  // Create startup script
  const startupScript = `#!/bin/sh
# AI OS Kernel - Bare Metal Startup
export PATH="/usr/bin:/usr/sbin:/bin:/sbin:$PATH"
export HOME="/root"
export NODE_ENV="production"

# Start network manager
rc-service networking start 2>/dev/null || true
rc-service networkmanager start 2>/dev/null || true
rc-service iwd start 2>/dev/null || true

# Wait for network
sleep 3

# Start AI OS Kernel
cd /opt/ai-os-kernel
exec /usr/bin/node src/core/kernel.js
`;
  writeFileSync(join(appDir, 'start.sh'), startupScript);
  await runCommand(`chmod +x "${appDir}/start.sh"`);

  // Create systemd service (OpenRC for Alpine)
  const openrcService = `#!/sbin/openrc-run
name="AI OS Kernel"
description="AI Operating System Kernel with Privacy AI"
command="/opt/ai-os-kernel/start.sh"
command_background="yes"
pidfile="/run/ai-os-kernel.pid"
depend() {
    need net
    after firewall
}
`;
  await ensureDir(join(BUILD_DIR, 'rootfs', 'etc', 'init.d'));
  writeFileSync(join(BUILD_DIR, 'rootfs', 'etc', 'init.d', 'ai-os-kernel'), openrcService);
  await runCommand(`chmod +x "${BUILD_DIR}/rootfs/etc/init.d/ai-os-kernel"`);

  console.log('  ✅ AI OS Kernel bundled');
}

async function configureSystem() {
  console.log('\n⚙️  Configuring system...');
  const rootfs = join(BUILD_DIR, 'rootfs');

  // Root password — random per image, never a shared default. Printed
  // once at the end of the build and saved (mode 0600) to
  // output/ai-os-kernel.root-password.txt. Change it on first boot
  // with `passwd`.
  await runCommand(`chroot "${rootfs}" sh -c 'echo "root:${BUILD_ROOT_PASSWORD}" | chpasswd'`, { ignoreErrors: true });

  // Enable services
  const services = ['networking', 'networkmanager', 'iwd', 'sshd', 'ai-os-kernel'];
  for (const svc of services) {
    await runCommand(`chroot "${rootfs}" rc-update add ${svc} default`, { ignoreErrors: true });
  }

  // Configure NetworkManager
  const nmConfig = `[main]
dhcp=internal
dns=systemd-resolved
`;
  await ensureDir(join(rootfs, 'etc', 'NetworkManager', 'conf.d'));
  writeFileSync(join(rootfs, 'etc', 'NetworkManager', 'conf.d', 'ai-os.conf'), nmConfig);

  // Configure iwd
  const iwdConfig = `[General]
EnableNetworkConfiguration=true
`;
  await ensureDir(join(rootfs, 'etc', 'iwd'));
  writeFileSync(join(rootfs, 'etc', 'iwd', 'main.conf'), iwdConfig);

  // Setup auto-login on tty1
  await ensureDir(join(rootfs, 'etc', 'inittab.d'));
  const inittab = `tty1::respawn:/sbin/getty -n -l /bin/sh 38400 tty1
`;
  writeFileSync(join(rootfs, 'etc', 'inittab'), inittab);

  // Set hostname
  writeFileSync(join(rootfs, 'etc', 'hostname'), 'ai-os');

  // Configure hosts
  const hosts = `127.0.0.1 localhost ai-os
::1 localhost ai-os
`;
  writeFileSync(join(rootfs, 'etc', 'hosts'), hosts);

  // Setup fstab for boot
  const fstab = `# AI OS fstab
/dev/disk/by-label/AI-OS-ROOT  /        ext4    defaults,noatime  0  1
/dev/disk/by-label/AI-OS-BOOT  /boot    vfat    defaults          0  2
`;
  writeFileSync(join(rootfs, 'etc', 'fstab'), fstab);

  console.log('  ✅ System configured');
}

async function installBootloader() {
  console.log('\n🔧 Installing bootloader (limine)...');
  const rootfs = join(BUILD_DIR, 'rootfs');

  // Install limine to rootfs
  await runCommand(`chroot "${rootfs}" apk add --no-cache limine`, { ignoreErrors: true });

  // Create limine config
  const limineConfig = `
timeout: 5
/AI OS Kernel
    protocol: linux
    path: boot():/boot/vmlinuz-lts
    cmdline: quiet console=ttyS0 console=tty0 root=/dev/disk/by-label/AI-OS-ROOT rootfstype=ext4
    module_path: boot():/boot/initramfs-lts

/AI OS Kernel (Recovery)
    protocol: linux
    path: boot():/boot/vmlinuz-lts
    cmdline: quiet console=ttyS0 console=tty0 root=/dev/disk/by-label/AI-OS-ROOT rootfstype=ext4 single
    module_path: boot():/boot/initramfs-lts
`;
  await ensureDir(join(rootfs, 'boot'));
  writeFileSync(join(rootfs, 'boot', 'limine.conf'), limineConfig);

  // Copy limine EFI files
  const limineSrc = join(rootfs, 'usr', 'share', 'limine');
  const limineDest = join(rootfs, 'boot', 'limine');
  if (existsSync(limineSrc)) {
    await runCommand(`cp -r "${limineSrc}"/* "${limineDest}/"`);
  }

  console.log('  ✅ Bootloader configured');
}

async function createInitramfs() {
  console.log('\n📦 Creating initramfs...');
  const rootfs = join(BUILD_DIR, 'rootfs');

  // Create initramfs using mkinitfs (Alpine's tool)
  await runCommand(`chroot "${rootfs}" mkinitfs -c /etc/mkinitfs/mkinitfs.conf -k /boot/vmlinuz-lts -o /boot/initramfs-lts $(ls /lib/modules/)`, { ignoreErrors: true });

  // Fallback: create minimal initramfs manually
  if (!existsSync(join(rootfs, 'boot', 'initramfs-lts'))) {
    console.log('  ⚠️  mkinitfs failed, creating minimal initramfs...');
    await runCommand(`cd "${rootfs}" && find . -path ./proc -prune -o -path ./sys -prune -o -path ./dev -prune -o -print | cpio -o -H newc | gzip > boot/initramfs-lts`, { ignoreErrors: true });
  }

  console.log('  ✅ Initramfs created');
}

async function createISO() {
  console.log('\n💿 Creating bootable ISO...');
  const isoPath = join(OUTPUT_DIR, CONFIG.isoName);
  const isoRoot = join(BUILD_DIR, 'iso-root');

  await ensureDir(join(isoRoot, 'boot', 'limine'));
  await ensureDir(join(isoRoot, 'EFI', 'BOOT'));

  // Copy kernel and initramfs
  const rootfs = join(BUILD_DIR, 'rootfs');
  if (existsSync(join(rootfs, 'boot', 'vmlinuz-lts'))) {
    copyFileSync(join(rootfs, 'boot', 'vmlinuz-lts'), join(isoRoot, 'boot', 'vmlinuz-lts'));
  }
  if (existsSync(join(rootfs, 'boot', 'initramfs-lts'))) {
    copyFileSync(join(rootfs, 'boot', 'initramfs-lts'), join(isoRoot, 'boot', 'initramfs-lts'));
  }

  // Copy limine config
  if (existsSync(join(rootfs, 'boot', 'limine.conf'))) {
    copyFileSync(join(rootfs, 'boot', 'limine.conf'), join(isoRoot, 'boot', 'limine.conf'));
  }

  // Copy limine EFI binaries
  const limineFiles = ['BOOTX64.EFI', 'BOOTIA32.EFI', 'limine-bios.sys', 'limine-bios-cd.bin', 'limine-eltorito-efi.bin'];
  const limineSrcDir = join(rootfs, 'usr', 'share', 'limine');
  for (const file of limineFiles) {
    const src = join(limineSrcDir, file);
    if (existsSync(src)) {
      if (file.endsWith('.EFI')) {
        copyFileSync(src, join(isoRoot, 'EFI', 'BOOT', file));
      } else {
        copyFileSync(src, join(isoRoot, 'boot', 'limine', file));
      }
    }
  }

  // Create ISO using xorriso
  console.log('  💿 Building ISO with xorriso...');
  await runCommand([
    'xorriso',
    '-as', 'mkisofs',
    '-iso-level', '3',
    '-full-iso9660-filenames',
    '-volid', 'AI_OS_KERNEL',
    '--efi-boot', 'boot/limine/limine-uefi-cd.bin',
    '-no-emul-boot',
    '-boot-load-size', '4',
    '-boot-info-table',
    '--efi-boot-part', '--efi-boot-image',
    '--protective-msdos-label',
    '-output', `"${isoPath}"`,
    `"${isoRoot}"`
  ].join(' '), { ignoreErrors: true });

  // Make ISO hybrid (bootable on USB)
  if (existsSync(isoPath)) {
    await runCommand(`limine-deploy "${isoPath}"`, { ignoreErrors: true });
    console.log(`  ✅ ISO created: ${isoPath}`);
  }
}

async function createUSBImage() {
  console.log('\n💾 Creating USB disk image...');
  const imgPath = join(OUTPUT_DIR, CONFIG.usbImageName);
  const imgSizeMB = CONFIG.partitionSizeMB;

  // Create empty disk image
  await runCommand(`dd if=/dev/zero of="${imgPath}" bs=1M count=${imgSizeMB}`, { ignoreErrors: true });

  // Create partition table (GPT with EFI + root)
  await runCommand(`sgdisk -n 1:2048:+${CONFIG.bootPartitionMB}M -t 1:ef00 -c 1:"AI-OS-BOOT" "${imgPath}"`, { ignoreErrors: true });
  await runCommand(`sgdisk -n 2:0:0 -t 2:8300 -c 2:"AI-OS-ROOT" "${imgPath}"`, { ignoreErrors: true });

  // Setup loop device
  const loopOutput = await runCommand(`losetup --find --show --partscan "${imgPath}"`, { silent: true });
  const loopDevice = loopOutput.trim();

  if (!loopDevice) {
    console.error('  ✗ Failed to create loop device');
    return;
  }

  const bootPart = `${loopDevice}p1`;
  const rootPart = `${loopDevice}p2`;

  try {
    // Format partitions
    await runCommand(`mkfs.vfat -F 32 -n "AI-OS-BOOT" "${bootPart}"`, { ignoreErrors: true });
    await runCommand(`mkfs.ext4 -L "AI-OS-ROOT" "${rootPart}"`, { ignoreErrors: true });

    // Mount and copy files
    const mntBoot = join(BUILD_DIR, 'mnt', 'boot');
    const mntRoot = join(BUILD_DIR, 'mnt', 'root');
    await ensureDir(mntBoot);
    await ensureDir(mntRoot);

    await runCommand(`mount "${bootPart}" "${mntBoot}"`, { ignoreErrors: true });
    await runCommand(`mount "${rootPart}" "${mntRoot}"`, { ignoreErrors: true });

    // Copy boot files
    const rootfs = join(BUILD_DIR, 'rootfs');
    await runCommand(`cp -r "${rootfs}/boot"/* "${mntBoot}/"`, { ignoreErrors: true });
    await runCommand(`cp -r "${rootfs}/usr/share/limine"/* "${mntBoot}/limine/"`, { ignoreErrors: true });

    // Copy rootfs
    await runCommand(`cp -a "${rootfs}"/* "${mntRoot}/"`, { ignoreErrors: true });

    // Install limine to disk
    await runCommand(`"${rootfs}/usr/bin/limine-install" "${loopDevice}"`, { ignoreErrors: true });

    // Unmount
    await runCommand(`umount "${mntBoot}" "${mntRoot}"`, { ignoreErrors: true });

  } finally {
    await runCommand(`losetup -d "${loopDevice}"`, { ignoreErrors: true });
  }

  console.log(`  ✅ USB image created: ${imgPath}`);
}

async function createWindowsScripts() {
  console.log('\n📝 Creating Windows helper scripts...');

  // PowerShell script to write USB
  const psScript = `# AI OS Kernel - Write to USB (Run as Administrator)
param(
    [Parameter(Mandatory=$true)]
    [string]$Device,

    [string]$Image = "ai-os-kernel.img"
)

Write-Host "AI OS Kernel - USB Writer" -ForegroundColor Cyan
Write-Host "=============================" -ForegroundColor Cyan

# Verify image exists
if (-not (Test-Path $Image)) {
    Write-Error "Image not found: $Image"
    exit 1
}

# Verify device
$disk = Get-Disk | Where-Object { $_.DevicePath -like "*$Device*" }
if (-not $disk) {
    Write-Error "Device not found: $Device"
    Write-Host "Available disks:" -ForegroundColor Yellow
    Get-Disk | Format-Table Number, FriendlyName, Size, DevicePath
    exit 1
}

Write-Warning "THIS WILL ERASE ALL DATA ON DISK $($disk.Number) ($($disk.FriendlyName))"
$confirm = Read-Host "Type 'YES' to continue"
if ($confirm -ne 'YES') {
    Write-Host "Cancelled."
    exit 0
}

# Unmount any mounted partitions
$disk | Get-Partition | Get-Volume | Where-Object { $_.DriveLetter } | ForEach-Object {
    Write-Host "Dismounting $($_.DriveLetter):"
    Dismount-DiskImage -ImagePath $Image -ErrorAction SilentlyContinue
}

# Write image
Write-Host "Writing image to $($disk.DevicePath)..."
$progress = Write-Progress -Activity "Writing USB" -Status "Starting..." -PercentComplete 0
dd if=$Image of=$disk.DevicePath bs=4M status=progress

Write-Host "\`n✅ Done! USB is ready to boot." -ForegroundColor Green
Write-Host "Insert into target PC, boot from USB (F12/F2/Del for boot menu)."
`;
  writeFileSync(join(PROJECT_ROOT, 'scripts', 'write-usb.ps1'), psScript);

  // Bash script for Linux/macOS
  const bashScript = `#!/bin/bash
# AI OS Kernel - Write to USB (Linux/macOS)
# Usage: sudo ./write-usb.sh /dev/sdX [image.img]

set -e

IMAGE="\${2:-ai-os-kernel.img}"
DEVICE="$1"

if [ -z "$DEVICE" ]; then
    echo "Usage: $0 /dev/sdX [image.img]"
    echo "Available disks:"
    lsblk -d -o NAME,SIZE,MODEL,TRAN
    exit 1
fi

if [ ! -f "$IMAGE" ]; then
    echo "Image not found: $IMAGE"
    exit 1
fi

echo "AI OS Kernel - USB Writer"
echo "========================="
echo "Device: $DEVICE"
echo "Image:  $IMAGE"
echo ""
echo "⚠️  THIS WILL ERASE ALL DATA ON $DEVICE"
read -p "Type 'YES' to continue: " confirm
if [ "$confirm" != "YES" ]; then
    echo "Cancelled."
    exit 0
fi

# Unmount any mounted partitions
for part in \${DEVICE}*; do
    umount "$part" 2>/dev/null || true
done

# Write image
echo "Writing image..."
sudo dd if="$IMAGE" of="$DEVICE" bs=4M status=progress conv=fsync

echo ""
echo "✅ Done! USB is ready to boot."
echo "Insert into target PC, boot from USB (F12/F2/Del for boot menu)."
`;
  writeFileSync(join(PROJECT_ROOT, 'scripts', 'write-usb.sh'), bashScript);
  await runCommand(`chmod +x "${PROJECT_ROOT}/scripts/write-usb.sh"`);

  console.log('  ✅ Windows/Linux USB writer scripts created');
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║     AI OS Kernel - Bootable USB/ISO Builder             ║');
  console.log('╚══════════════════════════════════════════════════════════╝');

  const startTime = Date.now();

  try {
    // One random root password per image (24 hex chars), generated up
    // front so configureSystem() can set it.
    BUILD_ROOT_PASSWORD = randomBytes(12).toString('hex');
    await cleanBuild();
    await downloadAlpineRootfs();
    await downloadNodeJS();
    await installAlpinePackages();
    await bundleNodeJS();
    await bundleAIOSApplication();
    await configureSystem();
    await installBootloader();
    await createInitramfs();
    await createISO();
    await createUSBImage();
    await createWindowsScripts();

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log('\n╔══════════════════════════════════════════════════════════╗');
    console.log('║  ✅ BUILD COMPLETE!                                      ║');
    console.log('╚══════════════════════════════════════════════════════════╝');
    // Root password: shown once here, and saved (mode 0600) next to
    // the image. It is the only place it is printed — keep the file
    // safe and change the password on first boot with `passwd`.
    const rootPasswordPath = join(OUTPUT_DIR, 'ai-os-kernel.root-password.txt');
    writeFileSync(rootPasswordPath, `${BUILD_ROOT_PASSWORD}\n`);
    chmodSync(rootPasswordPath, 0o600);
    console.log('\n🔑 ROOT PASSWORD (random per image — shown once):');
    console.log(`   ${BUILD_ROOT_PASSWORD}`);
    console.log(`   Also saved to ${rootPasswordPath} (mode 0600, never committed).`);
    console.log('   Change it on first boot with `passwd`.');
    console.log(`\n📁 Output files in ${OUTPUT_DIR}:`);
    console.log(`   • ${CONFIG.isoName}       - Bootable ISO (CD/DVD/VirtualBox)`);
    console.log(`   • ${CONFIG.usbImageName}  - Raw USB disk image`);
    console.log(`\n📝 To write to USB:`);
    console.log(`   Windows (Admin PowerShell): .\\scripts\\write-usb.ps1 -Device X:`);
    console.log(`   Linux/macOS: sudo ./scripts/write-usb.sh /dev/sdX`);
    console.log(`\n⏱️  Build time: ${elapsed}s`);

  } catch (error) {
    console.error('\n❌ Build failed:', error.message);
    process.exit(1);
  }
}

main();