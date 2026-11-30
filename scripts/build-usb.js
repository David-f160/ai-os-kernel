#!/usr/bin/env node
/**
 * Cross-Platform Bootable USB/ISO Builder for AI OS Kernel
 * Detects the current OS and delegates to the appropriate builder script
 */

import { execSync } from 'child_process';
import { homedir } from 'os';
import { writeFileSync, existsSync, mkdirSync, copyFileSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const SCRIPTS_DIR = join(PROJECT_ROOT, 'scripts');
const OS_PLATFORM = process.platform;

const BUILDERS = {
  win32: join(SCRIPTS_DIR, 'create-bootable-usb-windows.js'),
  darwin: join(SCRIPTS_DIR, 'create-bootable-usb-macos.sh'),
  linux: join(SCRIPTS_DIR, 'create-bootable-usb-linux.sh')
};

const getBuilderScript = () => {
  const script = BUILDERS[OS_PLATFORM];
  if (!script) {
    console.error(`❌ Unsupported platform: ${OS_PLATFORM}`);
    console.error(`Supported platforms: win32 (Windows), darwin (macOS), linux`);
    process.exit(1);
  }
  return script;
};

const checkDependencies = (scriptPath) => {
  console.log(`🔍 Detecting OS: ${OS_PLATFORM}`);
  console.log(`📜 Using builder script: ${scriptPath}`);

  if (OS_PLATFORM === 'win32') {
    // Check for WSL2 on Windows
    try {
      execSync('wsl.exe --status', { stdio: 'ignore' });
      console.log('✅ WSL2 available on Windows');
    } catch {
      console.warn('⚠️  WSL2 not detected. Windows builder requires WSL2.');
    }
  }

  if (OS_PLATFORM === 'darwin') {
    // Check for macOS tools
    const required_tools = ['xorriso', 'diskutil', 'dd', 'sgdisk'];
    for (const tool of required_tools) {
      try {
        execSync(`which ${tool} > /dev/null 2>&1`, { stdio: 'ignore' });
        console.log(`✅ ${tool} available`);
      } catch {
        console.warn(`⚠️  ${tool} not found. Please install it first.`);
      }
    }
  }

  if (OS_PLATFORM === 'linux') {
    // Check for Linux tools
    const required_tools = ['xorriso', 'dd', 'sgdisk', 'mkfs.vfat', 'mkfs.ext4'];
    for (const tool of required_tools) {
      try {
        execSync(`which ${tool} > /dev/null 2>&1`, { stdio: 'ignore' });
        console.log(`✅ ${tool} available`);
      } catch {
        console.warn(`⚠️  ${tool} not found. Please install it first.`);
      }
    }
  }
};

const main = () => {
  console.log('╔═════════════════════════════════════════════════════════╗');
  console.log(`║   AI OS Kernel - Cross-Platform USB/ISO Builder       ║`);
  console.log(`║   Platform: ${OS_PLATFORM.padEnd(10)} ║`);
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log('');

  const builderScript = getBuilderScript();
  checkDependencies(builderScript);

  // Make shell scripts executable on non-Windows platforms
  if (OS_PLATFORM !== 'win32') {
    try {
      copyFileSync(builderScript, builderScript); // Just verify it exists
      // We can't chmod in Node.js cross-platform easily, but the scripts should already be chmod +x
      console.log('✅ Builder script verified');
    } catch (e) {
      console.error(`❌ Failed to verify builder script: ${e.message}`);
    }
  }

  console.log('');
  console.log('🚀 Starting build process...');
  console.log('');

  // Execute the builder script
  try {
    if (OS_PLATFORM === 'win32') {
      // Windows: run via PowerShell or WSL
      const wslScript = `wsl.exe "${builderScript}"`;
      execSync(wslScript, {
        cwd: PROJECT_ROOT,
        stdio: 'inherit'
      });
    } else {
      // macOS and Linux: execute directly
      execSync(`${builderScript}`, {
        cwd: PROJECT_ROOT,
        stdio: 'inherit'
      });
    }
  } catch (error) {
    console.error('');
    console.error('❌ Build failed!');
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }

  console.log('');
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║   Build process completed!                           ║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log('');
  console.log('📁 Check the "output/" directory for generated files:');
  console.log(`   - ai-os-kernel.iso   - Bootable ISO image`);
  console.log(`   - ai-os-kernel.img   - Raw USB disk image`);
  console.log('');
  console.log('📝 To write to USB:');
  if (OS_PLATFORM === 'win32') {
    console.log('   PowerShell (Admin): .\\scripts\\write-usb.ps1 -Device X:');
    console.log('   Or use Rufus: .\\scripts\\create-usb-rufus.bat');
  } else if (OS_PLATFORM === 'darwin') {
    console.log('   ./scripts/write-usb-macos.sh <device>');
  } else {
    console.log('   ./scripts/write-usb-linux.sh <device>');
  }
};

main();