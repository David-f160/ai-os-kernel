#!/usr/bin/env node

/**
 * Build script for AI OS Kernel
 */

import { mkdirSync, readdirSync, statSync, readFileSync, writeFileSync, copyFileSync } from 'fs';
import { join, extname } from 'path';

const srcDir = './src';
const buildDir = './build';
const distDir = './dist';

console.log('🔨 Building AI OS Kernel...');
console.log('=============================\n');

// Create build directories
mkdirSync(buildDir, { recursive: true });
mkdirSync(distDir, { recursive: true });

function copyFiles(src, dest) {
  const entries = readdirSync(src);

  entries.forEach(entry => {
    const srcPath = join(src, entry);
    const destPath = join(dest, entry);
    const stat = statSync(srcPath);

    if (stat.isDirectory()) {
      mkdirSync(destPath, { recursive: true });
      copyFiles(srcPath, destPath);
    } else if (extname(entry) === '.js') {
      // Minify JS for production (simple minification)
      const content = readFileSync(srcPath, 'utf8');
      const minified = content
        .replace(/\/\*\*[\s\S]*?\*\//g, '') // Remove comments
        .replace(/\/\/.*/g, '') // Remove single-line comments
        .replace(/\s+/g, ' ') // Normalize whitespace
        .replace(/\s*([{};:,=])/g, '$1') // Remove space before punctuation
        .replace(/([{};:,=])\s*/g, '$1'); // Remove space after punctuation

      writeFileSync(destPath, minified);
      console.log(`   Built: ${entry}`);
    } else {
      copyFileSync(srcPath, destPath);
    }
  });
}

// Build the project
copyFiles(srcDir, buildDir);

// Copy configs
if (existsSync('./configs')) {
  execSync('cp -r ./configs ./build/');
}

console.log('\n✅ Build complete!');
console.log(`   Output: ${distDir}/`);

// Helper function (using simple check)
function existsSync(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

// Import execSync for copy
import { execSync } from 'child_process';