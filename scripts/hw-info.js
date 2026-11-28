#!/usr/bin/env node

/**
 * Hardware Detection Script
 * Run this to see what hardware the AI OS will use
 */

import { hardwareInfo, getRecommendedModel } from '../src/hardware/detector.js';

async function main() {
  console.log('🔍 AI OS Hardware Detection Report');
  console.log('====================================\n');

  const hw = await hardwareInfo();
  const model = getRecommendedModel(hw);

  console.table({
    'CPU': hw.cpu,
    'Cores': hw.cores,
    'RAM (GB)': hw.ram,
    'Storage (GB)': hw.storage,
    'GPU': hw.gpu || 'None',
    'OS': hw.os,
    'Architecture': hw.architecture,
    'Performance Score': hw.score
  });

  console.log('\n🧠 Recommended AI Model:');
  console.log(`   Type: ${model.type}`);
  console.log(`   Model: ${model.model}`);
  console.log(`   Size: ${model.size} MB`);
  console.log(`   ${model.description}`);

  console.log('\n✅ Hardware detection complete');
}

main().catch(console.error);