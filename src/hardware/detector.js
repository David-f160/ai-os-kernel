/**
 * Hardware Detection Module
 *
 * Detects CPU, RAM, Storage, GPU, and other system specs
 */

import si from 'systeminformation';

export async function hardwareInfo() {
  try {
    const [cpu, mem, gpu, os] = await Promise.all([
      si.cpu(),
      si.mem(),
      si.graphics(),
      si.osInfo()
    ]);

    // Disk detection - use diskLayout (replacement for deprecated disk())
    let storage = 256; // default
    try {
      const diskLayout = await si.diskLayout();
      if (diskLayout && diskLayout.length > 0) {
        storage = Math.round(diskLayout.map(d => d.size).reduce((a, b) => a + b, 0) / (1024 * 1024 * 1024));
      }
    } catch (diskError) {
      // Fallback to fsSize if diskLayout fails
      try {
        const fsSize = await si.fsSize();
        if (fsSize && fsSize.length > 0) {
          storage = Math.round(fsSize.map(f => f.size).reduce((a, b) => a + b, 0) / (1024 * 1024 * 1024));
        }
      } catch (fsError) {
        // Use default
      }
    }

    return {
      cpu: `${cpu.manufacturer} ${cpu.brand}`,
      cores: cpu.cores,
      ram: Math.round(mem.total / (1024 * 1024 * 1024)),
      storage,
      gpu: gpu.controllers.length > 0 ? gpu.controllers[0].model : null,
      os: os.distro,
      architecture: os.arch,
      score: calculatePerformanceScore(cpu.cores, mem.total, gpu.controllers.length)
    };
  } catch (error) {
    console.error('Hardware detection failed:', error.message);
    // Return minimal info
    return {
      cpu: 'Unknown',
      cores: 4,
      ram: 8,
      storage: 256,
      gpu: null,
      os: 'Unknown',
      architecture: 'x64',
      score: 50
    };
  }
}

function calculatePerformanceScore(cores, ramBytes, gpuCount) {
  // Simple heuristic for AI performance scoring
  const cpuScore = cores * 10;
  const ramScore = Math.round(ramBytes / (1024 * 1024 * 1024)) * 2;
  const gpuScore = gpuCount > 0 ? 30 : 0;

  return cpuScore + ramScore + gpuScore;
}

export function getRecommendedModel(hardware) {
  // Determine which AI model to load based on hardware
  if (hardware.score >= 100) {
    return {
      type: 'large',
      model: 'llama-3-70b',
      size: 40000, // MB (40GB)
      description: 'Large language model for complex tasks'
    };
  } else if (hardware.score >= 70) {
    return {
      type: 'medium',
      model: 'llama-3-8b',
      size: 5000, // MB (5GB)
      description: 'Medium language model for general AI tasks'
    };
  } else if (hardware.score >= 40) {
    return {
      type: 'small',
      model: 'llama-3-1b',
      size: 1500, // MB (1.5GB)
      description: 'Small model for basic AI functions'
    };
  } else {
    return {
      type: 'tiny',
      model: 'phi-2',
      size: 500, // MB (500MB)
      description: 'Minimal model for embedded devices'
    };
  }
}