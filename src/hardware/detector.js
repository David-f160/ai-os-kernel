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
      score: 50,
      // Fabricated fallback values — consumers must label them as
      // estimates, never present them as measured hardware.
      estimated: true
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
  // RAM-aware: a high score alone must never pick a model the machine
  // cannot hold. A 70B model needs ~40GB just for weights, so it is only
  // offered when RAM is unknown (legacy callers pass only {score}) or
  // >= 64GB. Same guard, in miniature, for the smaller tiers.
  const ramOk = (gb) => hardware.ram == null || hardware.ram >= gb;

  // Determine which AI model to load based on hardware
  if (hardware.score >= 100 && ramOk(64)) {
    return {
      type: 'large',
      model: 'llama-3-70b',
      size: 40000, // MB (40GB)
      description: 'Large language model for complex tasks'
    };
  } else if (hardware.score >= 70 && ramOk(8)) {
    return {
      type: 'medium',
      model: 'llama-3-8b',
      size: 5000, // MB (5GB)
      description: 'Medium language model for general AI tasks'
    };
  } else if (hardware.score >= 40 && ramOk(4)) {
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

/**
 * Pick an Ollama model tag that fits the machine's RAM.
 *
 * | RAM        | Ollama model   | Size  | Tier   |
 * |------------|----------------|-------|--------|
 * | < 8 GB     | llama3.2:1b    | ~1.3GB| tiny   |
 * | 8–15 GB    | llama3.2:3b    | ~2GB  | small  |
 * | 16–63 GB   | llama3.1:8b    | ~4.7GB| medium |
 * | >= 64 GB   | llama3.3:70b   | ~43GB | large  |
 *
 * The 70B model needs ~43GB of weights alone, so it is only picked when
 * the machine has 64GB+ RAM. Unknown RAM (no `ram` field) is treated as
 * 8GB — the safe middle — instead of assuming a big machine.
 */
export function getOllamaModel(hardware = {}) {
  const ram = typeof hardware.ram === 'number' ? hardware.ram : 8;

  if (ram >= 64) {
    return {
      type: 'large',
      model: 'llama3.3:70b',
      size: 43000, // MB (~43GB)
      description: 'Large language model for complex tasks (needs 64GB+ RAM)'
    };
  } else if (ram >= 16) {
    return {
      type: 'medium',
      model: 'llama3.1:8b',
      size: 4700, // MB (~4.7GB)
      description: 'Medium language model for general AI tasks'
    };
  } else if (ram >= 8) {
    return {
      type: 'small',
      model: 'llama3.2:3b',
      size: 2000, // MB (~2GB)
      description: 'Small language model for everyday chat'
    };
  } else {
    return {
      type: 'tiny',
      model: 'llama3.2:1b',
      size: 1300, // MB (~1.3GB)
      description: 'Tiny model for low-RAM machines'
    };
  }
}