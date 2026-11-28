#!/usr/bin/env node
/**
 * Simple Bootable Media Builder for AI OS Kernel
 * Downloads a pre-built minimal Linux and injects AI OS
 * Works on Linux/macOS/WSL2 - creates bootable ISO/USB
 */

import { mkdirSync, writeFileSync, copyFileSync, readFileSync, existsSync, rmSync, statSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import https from 'https';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const BUILD_DIR = join(PROJECT_ROOT, 'build');
const OUTPUT_DIR = join(PROJECT_ROOT, 'output');

const CONFIG = {
  // Use Alpine Linux as base (small, secure, perfect for appliances)
  alpineVersion: '3.20.0',
  architecture: 'x86_64',
  nodeVersion: '20.15.0',

  // Output
  isoName: 'ai-os-kernel.iso',
  usbImageName: 'ai-os-kernel.img',

  // URLs
  alpineUrl: 'https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/alpine-minirootfs-3.20.0-x86_64.tar.gz',
  nodeUrl: 'https://nodejs.org/dist/v20.15.0/node-v20.15.0-linux-x64.tar.xz',
  limineUrl: 'https://github.com/limine-bootloader/limine/releases/download/v8.0.1/limine-8.0.1-linux-x86_64.tar.gz',
};

function runCommand(cmd, options = {}) {
  console.log(`  $ ${cmd}`);
  try {
    const result = execSync(cmd, {
      cwd: PROJECT_ROOT,
      stdio: options.silent ? 'ignore' : 'inherit',
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 100,
      ...options
    });
    return result;
  } catch (error) {
    console.error(`  ✗ Command failed: ${cmd}`);
    if (!options.ignoreErrors) throw error;
    return error.stdout || error.message;
  }
}

async function downloadFile(url, outputPath, description) {
  console.log(`  📥 Downloading ${description}...`);
  const { createWriteStream, unlink } = await import('fs');
  return new Promise((resolve, reject) => {
    const file = createWriteStream(outputPath);
    https.get(url, (response) => {
      if (response.statusCode !== 200) {
        reject(new Error(`HTTP ${response.statusCode}`));
        return;
      }
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        console.log(`  ✅ Downloaded ${description}`);
        resolve();
      });
    }).on('error', (err) => {
      unlink(outputPath, () => {});
      reject(err);
    });
  });
}

async function ensureDir(dir) {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

async function cleanBuild() {
  console.log('\n🧹 Cleaning previous build...');
  for (const dir of [BUILD_DIR, OUTPUT_DIR]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    await ensureDir(dir);
  }
}

async function downloadDependencies() {
  console.log('\n📦 Downloading dependencies...');

  const downloads = [
    { url: CONFIG.alpineUrl, path: join(BUILD_DIR, 'alpine-rootfs.tar.gz'), name: 'Alpine Linux rootfs' },
    { url: CONFIG.nodeUrl, path: join(BUILD_DIR, 'node.tar.xz'), name: 'Node.js' },
    { url: CONFIG.limineUrl, path: join(BUILD_DIR, 'limine.tar.gz'), name: 'Limine bootloader' },
  ];

  for (const dl of downloads) {
    if (!existsSync(dl.path)) {
      await downloadFile(dl.url, dl.path, dl.name);
    } else {
      console.log(`  ✅ ${dl.name} already cached`);
    }
  }
}

async function extractRootfs() {
  console.log('\n📂 Extracting Alpine rootfs...');
  const rootfsDir = join(BUILD_DIR, 'rootfs');
  await ensureDir(rootfsDir);

  await runCommand(`tar -xzf "${join(BUILD_DIR, 'alpine-rootfs.tar.gz')}" -C "${rootfsDir}"`);
}

async function installLimine() {
  console.log('\n🔧 Installing Limine bootloader...');
  const limineDir = join(BUILD_DIR, 'limine');
  await ensureDir(limineDir);

  await runCommand(`tar -xzf "${join(BUILD_DIR, 'limine.tar.gz')}" -C "${limineDir}" --strip-components=1`);
}

async function bundleNodeJS() {
  console.log('\n📦 Bundling Node.js...');
  const nodeDir = join(BUILD_DIR, 'node');
  await ensureDir(nodeDir);

  await runCommand(`tar -xf "${join(BUILD_DIR, 'node.tar.xz')}" -C "${nodeDir}" --strip-components=1`);
}

async function prepareRootfs() {
  console.log('\n⚙️  Preparing rootfs...');
  const rootfs = join(BUILD_DIR, 'rootfs');

  // Copy resolv.conf for DNS
  try {
    const resolvConf = readFileSync('/etc/resolv.conf', 'utf8');
    writeFileSync(join(rootfs, 'etc', 'resolv.conf'), resolvConf);
  } catch {
    writeFileSync(join(rootfs, 'etc', 'resolv.conf'), 'nameserver 8.8.8.8\nnameserver 1.1.1.1\n');
  }

  // Install Alpine packages (run in chroot)
  console.log('  📦 Installing Alpine packages...');
  const packages = [
    'linux-lts',
    'linux-firmware',
    'linux-firmware-atheros',
    'linux-firmware-broadcom',
    'linux-firmware-intel',
    'linux-firmware-realtek',
    'iwd',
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
    'bash',
    'curl',
    'ca-certificates',
  ];

  // Mount pseudo filesystems for chroot
  await runCommand(`mount -t proc none "${rootfs}/proc"`, { ignoreErrors: true });
  await runCommand(`mount -t sysfs none "${rootfs}/sys"`, { ignoreErrors: true });
  await runCommand(`mount -o bind /dev "${rootfs}/dev"`, { ignoreErrors: true });

  try {
    const apkCmd = `chroot "${rootfs}" apk add --no-cache ${packages.join(' ')}`;
    await runCommand(apkCmd, { ignoreErrors: true });
  } finally {
    await runCommand(`umount "${rootfs}/proc" "${rootfs}/sys" "${rootfs}/dev"`, { ignoreErrors: true });
  }

  // Copy Node.js binary
  console.log('  📦 Installing Node.js...');
  const nodeBin = join(BUILD_DIR, 'node', 'bin', 'node');
  const targetBin = join(rootfs, 'usr', 'bin', 'node');
  if (existsSync(nodeBin)) {
    copyFileSync(nodeBin, targetBin);
    // Copy npm
    const npmBin = join(BUILD_DIR, 'node', 'bin', 'npm');
    if (existsSync(npmBin)) copyFileSync(npmBin, join(rootfs, 'usr', 'bin', 'npm'));
    const npxBin = join(BUILD_DIR, 'node', 'bin', 'npx');
    if (existsSync(npxBin)) copyFileSync(npxBin, join(rootfs, 'usr', 'bin', 'npx'));

    // Copy node_modules
    const nodeModulesSrc = join(BUILD_DIR, 'node', 'lib', 'node_modules');
    const nodeModulesDest = join(rootfs, 'usr', 'lib', 'node_modules');
    if (existsSync(nodeModulesSrc)) {
      await runCommand(`cp -r "${nodeModulesSrc}" "${nodeModulesDest}"`);
    }
  }

  console.log('  ✅ Rootfs prepared');
}

async function bundleAIOS() {
  console.log('\n📦 Bundling AI OS Kernel...');
  const rootfs = join(BUILD_DIR, 'rootfs');
  const appDir = join(rootfs, 'opt', 'ai-os-kernel');
  await ensureDir(appDir);

  // Copy source
  await runCommand(`cp -r "${join(PROJECT_ROOT, 'src')}" "${appDir}/"`);
  await runCommand(`cp -r "${join(PROJECT_ROOT, 'configs')}" "${appDir}/" 2>/dev/null || true`);

  // Create production package.json
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  delete pkg.devDependencies;
  delete pkg.scripts.test;
  delete pkg.scripts.dev;
  delete pkg.scripts['build:usb'];
  delete pkg.scripts['build:usb:windows'];
  writeFileSync(join(appDir, 'package.json'), JSON.stringify(pkg, null, 2));

  // Install dependencies in chroot
  console.log('  📦 Installing AI OS dependencies...');
  await runCommand(`mount -t proc none "${rootfs}/proc"`, { ignoreErrors: true });
  await runCommand(`mount -t sysfs none "${rootfs}/sys"`, { ignoreErrors: true });
  await runCommand(`mount -o bind /dev "${rootfs}/dev"`, { ignoreErrors: true });

  try {
    await runCommand(`chroot "${rootfs}" /usr/bin/npm install --prefix "/opt/ai-os-kernel" --production`, {
      ignoreErrors: true
    });
  } finally {
    await runCommand(`umount "${rootfs}/proc" "${rootfs}/sys" "${rootfs}/dev"`, { ignoreErrors: true });
  }

  // Create startup script
  const startupScript = `#!/bin/sh
# AI OS Kernel - Bare Metal Startup
export PATH="/usr/bin:/usr/sbin:/bin:/sbin:\$PATH"
export HOME="/root"
export NODE_ENV="production"

# Start network services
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

  // Create OpenRC service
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
  await ensureDir(join(rootfs, 'etc', 'init.d'));
  writeFileSync(join(rootfs, 'etc', 'init.d', 'ai-os-kernel'), openrcService);
  await runCommand(`chmod +x "${rootfs}/etc/init.d/ai-os-kernel"`);

  // Enable services
  await runCommand(`mount -t proc none "${rootfs}/proc"`, { ignoreErrors: true });
  await runCommand(`mount -t sysfs none "${rootfs}/sys"`, { ignoreErrors: true });
  await runCommand(`mount -o bind /dev "${rootfs}/dev"`, { ignoreErrors: true });

  try {
    const services = ['networking', 'networkmanager', 'iwd', 'sshd', 'ai-os-kernel'];
    for (const svc of services) {
      await runCommand(`chroot "${rootfs}" rc-update add ${svc} default`, { ignoreErrors: true });
    }
  } finally {
    await runCommand(`umount "${rootfs}/proc" "${rootfs}/sys" "${rootfs}/dev"`, { ignoreErrors: true });
  }

  // Configure system
  await configureSystem(rootfs);

  console.log('  ✅ AI OS Kernel bundled');
}

async function configureSystem(rootfs) {
  console.log('  ⚙️  Configuring system...');

  // Root password
  await runCommand(`chroot "${rootfs}" sh -c 'echo "root:aios" | chpasswd'`, { ignoreErrors: true });

  // NetworkManager
  await ensureDir(join(rootfs, 'etc', 'NetworkManager', 'conf.d'));
  writeFileSync(join(rootfs, 'etc', 'NetworkManager', 'conf.d', 'ai-os.conf'), `[main]
dhcp=internal
dns=systemd-resolved
`);

  // iwd
  await ensureDir(join(rootfs, 'etc', 'iwd'));
  writeFileSync(join(rootfs, 'etc', 'iwd', 'main.conf'), `[General]
EnableNetworkConfiguration=true
`);

  // Hostname
  writeFileSync(join(rootfs, 'etc', 'hostname'), 'ai-os');

  // Hosts
  writeFileSync(join(rootfs, 'etc', 'hosts'), `127.0.0.1 localhost ai-os
::1 localhost ai-os
`);

  // fstab
  writeFileSync(join(rootfs, 'etc', 'fstab'), `# AI OS fstab
/dev/disk/by-label/AI-OS-ROOT  /        ext4    defaults,noatime  0  1
/dev/disk/by-label/AI-OS-BOOT  /boot    vfat    defaults          0  2
`);

  // inittab for auto-login
  writeFileSync(join(rootfs, 'etc', 'inittab'), `tty1::respawn:/sbin/getty -n -l /bin/sh 38400 tty1
`);
}

async function createInitramfs() {
  console.log('\n📦 Creating initramfs...');
  const rootfs = join(BUILD_DIR, 'rootfs');

  await runCommand(`mount -t proc none "${rootfs}/proc"`, { ignoreErrors: true });
  await runCommand(`mount -t sysfs none "${rootfs}/sys"`, { ignoreErrors: true });
  await runCommand(`mount -o bind /dev "${rootfs}/dev"`, { ignoreErrors: true });

  try {
    // Use mkinitfs (Alpine's initramfs tool)
    await runCommand(`chroot "${rootfs}" mkinitfs -c /etc/mkinitfs/mkinitfs.conf -k /boot/vmlinuz-lts -o /boot/initramfs-lts \$(ls /lib/modules/)`, {
      ignoreErrors: true
    });

    // Fallback if mkinitfs fails
    if (!existsSync(join(rootfs, 'boot', 'initramfs-lts'))) {
      console.log('  ⚠️  mkinitfs failed, creating minimal initramfs...');
      await runCommand(`cd "${rootfs}" && find . -path ./proc -prune -o -path ./sys -prune -o -path ./dev -prune -o -print | cpio -o -H newc | gzip > boot/initramfs-lts`, {
        ignoreErrors: true
      });
    }
  } finally {
    await runCommand(`umount "${rootfs}/proc" "${rootfs}/sys" "${rootfs}/dev"`, { ignoreErrors: true });
  }

  console.log('  ✅ Initramfs created');
}

async function createISO() {
  console.log('\n💿 Creating bootable ISO...');
  const rootfs = join(BUILD_DIR, 'rootfs');
  const isoRoot = join(BUILD_DIR, 'iso-root');
  const limineDir = join(BUILD_DIR, 'limine');

  await ensureDir(join(isoRoot, 'boot', 'limine'));
  await ensureDir(join(isoRoot, 'EFI', 'BOOT'));

  // Copy kernel and initramfs
  if (existsSync(join(rootfs, 'boot', 'vmlinuz-lts'))) {
    copyFileSync(join(rootfs, 'boot', 'vmlinuz-lts'), join(isoRoot, 'boot', 'vmlinuz-lts'));
  } else {
    console.error('  ✗ Kernel not found! Build may have failed.');
    return;
  }

  if (existsSync(join(rootfs, 'boot', 'initramfs-lts'))) {
    copyFileSync(join(rootfs, 'boot', 'initramfs-lts'), join(isoRoot, 'boot', 'initramfs-lts'));
  }

  // Create limine config
  const limineConfig = `timeout: 5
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
`;
  writeFileSync(join(isoRoot, 'boot', 'limine.cfg'), limineConfig);

  // Copy limine EFI files
  const limineFiles = ['BOOTX64.EFI', 'BOOTIA32.EFI', 'limine-eltorito-efi.bin', 'limine-bios.sys', 'limine-bios-cd.bin'];
  for (const file of limineFiles) {
    const src = join(limineDir, file);
    if (existsSync(src)) {
      if (file.endsWith('.EFI')) {
        copyFileSync(src, join(isoRoot, 'EFI', 'BOOT', file));
      } else {
        copyFileSync(src, join(isoRoot, 'boot', 'limine', file));
      }
    }
  }

  // Also copy limine.cfg to boot/limine
  copyFileSync(join(isoRoot, 'boot', 'limine.cfg'), join(isoRoot, 'boot', 'limine', 'limine.cfg'));

  // Build ISO with xorriso
  console.log('  💿 Building ISO...');
  const isoPath = join(OUTPUT_DIR, CONFIG.isoName);

  await runCommand([
    'xorriso',
    '-as', 'mkisofs',
    '-iso-level', '3',
    '-full-iso9660-filenames',
    '-volid', 'AI_OS_KERNEL',
    '-efi-boot', 'boot/limine/limine-eltorito-efi.bin',
    '-no-emul-boot',
    '-boot-load-size', '4',
    '-boot-info-table',
    '--efi-boot-part', '--efi-boot-image',
    '--protective-msdos-label',
    '-output', `"${isoPath}"`,
    `"${isoRoot}"`
  ].join(' '), { ignoreErrors: true });

  // Make ISO hybrid bootable (for USB)
  if (existsSync(isoPath)) {
    await runCommand(`"${limineDir}/limine-deploy" "${isoPath}"`, { ignoreErrors: true });
    console.log(`  ✅ ISO created: ${isoPath}`);
  }
}

async function createUSBImage() {
  console.log('\n💾 Creating USB disk image...');
  const rootfs = join(BUILD_DIR, 'rootfs');
  const limineDir = join(BUILD_DIR, 'limine');
  const imgPath = join(OUTPUT_DIR, CONFIG.usbImageName);
  const imgSizeMB = 1024;

  // Create empty disk image
  await runCommand(`dd if=/dev/zero of="${imgPath}" bs=1M count=${imgSizeMB}`, { ignoreErrors: true });

  // Create partition table
  await runCommand(`sgdisk -n 1:2048:+100M -t 1:ef00 -c 1:"AI-OS-BOOT" "${imgPath}"`, { ignoreErrors: true });
  await runCommand(`sgdisk -n 2:0:0 -t 2:8300 -c 2:"AI-OS-ROOT" "${imgPath}"`, { ignoreErrors: true });

  // Setup loop device
  const loopOutput = await runCommand(`losetup --find --show --partscan "${imgPath}"`, { silent: true });
  const loopDevice = loopOutput.trim();

  if (!loopDevice) {
    console.error('  ✗ Failed to create loop device (need root/sudo)');
    return;
  }

  const bootPart = `${loopDevice}p1`;
  const rootPart = `${loopDevice}p2`;

  try {
    // Format partitions
    await runCommand(`mkfs.vfat -F 32 -n "AI-OS-BOOT" "${bootPart}"`, { ignoreErrors: true });
    await runCommand(`mkfs.ext4 -L "AI-OS-ROOT" "${rootPart}"`, { ignoreErrors: true });

    // Mount
    const mntBoot = join(BUILD_DIR, 'mnt', 'boot');
    const mntRoot = join(BUILD_DIR, 'mnt', 'root');
    await ensureDir(mntBoot);
    await ensureDir(mntRoot);

    await runCommand(`mount "${bootPart}" "${mntBoot}"`, { ignoreErrors: true });
    await runCommand(`mount "${rootPart}" "${mntRoot}"`, { ignoreErrors: true });

    // Copy boot files
    await runCommand(`cp -r "${rootfs}/boot"/* "${mntBoot}/"`, { ignoreErrors: true });
    await runCommand(`mkdir -p "${mntBoot}/limine"`, { ignoreErrors: true });
    await runCommand(`cp "${limineDir}"/* "${mntBoot}/limine/"`, { ignoreErrors: true });
    await runCommand(`cp "${mntBoot}/limine.cfg" "${mntBoot}/limine/"`, { ignoreErrors: true });

    // Copy rootfs
    await runCommand(`cp -a "${rootfs}"/* "${mntRoot}/"`, { ignoreErrors: true });

    // Install limine
    await runCommand(`"${limineDir}/limine-install" "${loopDevice}"`, { ignoreErrors: true });

    // Unmount
    await runCommand(`umount "${mntBoot}" "${mntRoot}"`, { ignoreErrors: true });

  } finally {
    await runCommand(`losetup -d "${loopDevice}"`, { ignoreErrors: true });
  }

  console.log(`  ✅ USB image created: ${imgPath}`);
}

async function createWriterScripts() {
  console.log('\n📝 Creating USB writer scripts...');

  // PowerShell for Windows
  const psScript = `# AI OS Kernel - Write to USB (Run as Administrator)
param(
    [Parameter(Mandatory=\$true)]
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
if (\$confirm -ne 'YES') { exit 0 }

Write-Host "Writing image to \$(\$disk.DevicePath)..."
\$bytes = [System.IO.File]::ReadAllBytes(\$Image)
\$stream = [System.IO.File]::OpenWrite(\$disk.DevicePath)
\$stream.Write(\$bytes, 0, \$bytes.Length)
\$stream.Close()

Write-Host "\`n✅ Done! USB is ready to boot." -ForegroundColor Green
Write-Host "Boot from USB (F12/F2/Del for boot menu)."
`;
  writeFileSync(join(PROJECT_ROOT, 'scripts', 'write-usb.ps1'), psScript);

  // Bash for Linux/macOS
  const bashScript = `#!/bin/bash
# AI OS Kernel - Write to USB (Linux/macOS)
# Usage: sudo ./write-usb.sh /dev/sdX [image.img]

set -e
IMAGE="\${2:-ai-os-kernel.img}"
DEVICE="\$1"

if [ -z "\$DEVICE" ]; then
    echo "Usage: \$0 /dev/sdX [image.img]"
    echo "Available disks:"
    lsblk -d -o NAME,SIZE,MODEL,TRAN
    exit 1
fi

if [ ! -f "\$IMAGE" ]; then
    echo "Image not found: \$IMAGE"
    exit 1
fi

echo "AI OS Kernel - USB Writer"
echo "========================="
echo "Device: \$DEVICE"
echo "Image:  \$IMAGE"
echo ""
echo "⚠️  THIS WILL ERASE ALL DATA ON \$DEVICE"
read -p "Type 'YES' to continue: " confirm
if [ "\$confirm" != "YES" ]; then exit 0; fi

for part in \${DEVICE}*; do umount "\$part" 2>/dev/null || true; done

echo "Writing image..."
sudo dd if="\$IMAGE" of="\$DEVICE" bs=4M status=progress conv=fsync

echo ""
echo "✅ Done! USB is ready to boot."
`;
  writeFileSync(join(PROJECT_ROOT, 'scripts', 'write-usb.sh'), bashScript);
  await runCommand(`chmod +x "${PROJECT_ROOT}/scripts/write-usb.sh"`);

  console.log('  ✅ Writer scripts created');
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║     AI OS Kernel - Simple Bootable Builder              ║');
  console.log('╚══════════════════════════════════════════════════════════╝');

  const startTime = Date.now();

  try {
    await cleanBuild();
    await downloadDependencies();
    await extractRootfs();
    await installLimine();
    await bundleNodeJS();
    await prepareRootfs();
    await bundleAIOS();
    await createInitramfs();
    await createISO();
    await createUSBImage();
    await createWriterScripts();

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log('\n╔══════════════════════════════════════════════════════════╗');
    console.log('║  ✅ BUILD COMPLETE!                                      ║');
    console.log('╚══════════════════════════════════════════════════════════╝');
    console.log(`\n📁 Output files in ${OUTPUT_DIR}:`);
    console.log(`   • ${CONFIG.isoName}       - Bootable ISO (CD/DVD/VirtualBox/VMware)`);
    console.log(`   • ${CONFIG.usbImageName}  - Raw USB disk image (dd to USB)`);
    console.log(`\n📝 To write to USB:`);
    console.log(`   Windows (Admin PowerShell): .\\scripts\\write-usb.ps1 -Device X:`);
    console.log(`   Linux/macOS: sudo ./scripts/write-usb.sh /dev/sdX`);
    console.log(`\n💡 Test in VM: qemu-system-x86_64 -cdrom output/${CONFIG.isoName} -m 2G`);
    console.log(`\n⏱️  Build time: ${elapsed}s`);

  } catch (error) {
    console.error('\n❌ Build failed:', error.message);
    console.error('   This script requires Linux/macOS/WSL2 with root privileges.');
    console.error('   On Windows, use: npm run build:usb:windows');
    process.exit(1);
  }
}

main();