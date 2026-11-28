/**
 * AI Personalizer Module
 *
 * Allows AI to customize the computer environment based on user requests
 */

import { hardwareInfo } from '../hardware/detector.js';

// System actions the AI can control
const SYSTEM_ACTIONS = {
  DESKTOP_LAYOUT: 'desktop-layout',
  THEME: 'theme',
  APPLICATIONS: 'applications',
  SHORTCUTS: 'shortcuts',
  SERVICES: 'services',
  SCHEDULE: 'schedule',
  BACKUPS: 'backups',
  SECURITY: 'security'
};

export async function personalize(userRequest, context = {}) {
  const hw = await hardwareInfo();

  // Parse user request to understand what they want
  const intent = parseUserIntent(userRequest);

  // Generate customization plan
  const plan = generatePlan(intent, hw, context);

  // Execute the plan
  const results = await executePlan(plan);

  return {
    success: true,
    intent: intent,
    plan: plan.steps,
    results: results,
    hardware: hw
  };
}

function parseUserIntent(request) {
  const lower = request.toLowerCase();

  // Detect what the user wants to customize
  const detected = {
    desktop: /desktop|screen|wallpaper|background|layout/i.test(lower),
    theme: /theme|color|dark|light|appearance/i.test(lower),
    apps: /apps|applications|programs|software/i.test(lower),
    performance: /faster|performance|speed|optimize/i.test(lower),
    privacy: /privacy|secure|private|security/i.test(lower),
    backup: /backup|save|recovery/i.test(lower),
    schedule: /schedule|automate|task|timer/i.test(lower),
    workspace: /workspace|project|work|coding/i.test(lower),
    gaming: /game|gaming|play|entertainment/i.test(lower)
  };

  return detected;
}

function generatePlan(intent, hardware, context) {
  const steps = [];

  // Desktop layout
  if (intent.desktop) {
    if (intent.workspace) {
      steps.push({
        action: 'create-workspace',
        type: 'workspace-layout',
        config: {
          name: context.themeName || 'Productivity',
          apps: ['code', 'terminal', 'browser', 'notes'],
          layout: 'grid',
          wallpaper: 'minimalist-dark.jpg'
        }
      });
    } else if (intent.gaming) {
      steps.push({
        action: 'create-workspace',
        type: 'gaming-layout',
        config: {
          name: 'Gaming',
          apps: ['steam', 'discord', 'game-launcher'],
          layout: 'full-screen',
          wallpaper: 'gaming-bg.jpg'
        }
      });
    }
  }

  // Theme
  if (intent.theme) {
    const theme = hardware.ram >= 16 ? 'dark' : 'light';
    steps.push({
      action: 'apply-theme',
      type: 'theme',
      config: {
        mode: theme,
        accentColor: '#3b82f6',
        font: 'JetBrains Mono',
        animation: true
      }
    });
  }

  // Performance optimization
  if (intent.performance) {
    steps.push({
      action: 'optimize-system',
      type: 'performance',
      config: {
        services: ['disable-startup', 'enable-ram-dict'],
        cpu: 'performance-mode',
        disk: 'enable-ssd-optimizations'
      }
    });
  }

  // Privacy & Security
  if (intent.privacy) {
    steps.push({
      action: 'apply-security',
      type: 'security',
      config: {
        firewall: true,
        vpn: true,
        encryption: 'full-disk',
        tracking: 'block-all'
      }
    });
  }

  // Applications
  if (intent.apps) {
    steps.push({
      action: 'install-apps',
      type: 'applications',
      config: {
        productivity: ['vscode', 'notion', 'slack'],
        browser: ['firefox', 'brave'],
        development: ['docker', 'git', 'nodejs']
      }
    });
  }

  // Schedule tasks
  if (intent.schedule) {
    steps.push({
      action: 'create-schedule',
      type: 'schedule',
      config: {
        daily: ['cleanup-temp', 'backup-files', 'update-virus'],
        weekly: ['system-maintenance', 'disk-defrag'],
        monthly: ['deep-scan', 'software-update']
      }
    });
  }

  return {
    intent: intent,
    hardwareConstraints: {
      ram: hardware.ram,
      cores: hardware.cores
    },
    steps: steps
  };
}

async function executePlan(plan) {
  const results = [];

  for (const step of plan.steps) {
    try {
      const result = await executeStep(step);
      results.push({ step: step.action, success: true, result });
    } catch (error) {
      results.push({ step: step.action, success: false, error: error.message });
    }
  }

  return results;
}

async function executeStep(step) {
  // In a real implementation, this would execute actual system commands
  // For now, returning mock results

  switch (step.type) {
    case 'workspace-layout':
      return {
        message: `Created workspace: ${step.config.name}`,
        apps: step.config.apps,
        layout: step.config.layout
      };

    case 'theme':
      return {
        message: `Applied ${step.config.mode} theme`,
        accentColor: step.config.accentColor
      };

    case 'performance':
      return {
        message: 'System optimized for performance',
        optimizations: step.config
      };

    case 'security':
      return {
        message: 'Security policies applied',
        settings: step.config
      };

    case 'applications':
      return {
        message: 'Required applications configured',
        apps: step.config
      };

    case 'schedule':
      return {
        message: 'Scheduled tasks created',
        tasks: step.config
      };

    default:
      return { message: 'Step completed' };
  }
}

// Preset configurations
export const PRESETS = {
  coding: {
    name: 'Developer Setup',
    description: 'Optimized for programming and software development',
    desktop: {
      layout: 'dual-monitor',
      apps: ['vscode', 'terminal', 'browser', 'database-gui', 'docker-desktop'],
      wallpaper: 'code-wallpaper.jpg'
    },
    theme: {
      mode: 'dark',
      accentColor: '#10b981',
      font: 'JetBrains Mono',
      animation: false
    },
    services: [
      'enable-docker',
      'start-local-server',
      'enable-git'
    ]
  },

  contentCreation: {
    name: 'Content Creator Setup',
    description: 'Optimized for video editing, graphic design, and content creation',
    desktop: {
      layout: 'three-monitor',
      apps: ['premiere', 'after-effects', 'photoshop', 'daVinci', 'spotify'],
      wallpaper: 'creative-bg.jpg'
    },
    theme: {
      mode: 'dark',
      accentColor: '#8b5cf6',
      font: 'Comic Sans MS',
      animation: true
    },
    services: [
      'enable-gpu-performance',
      'allocate-render-memory'
    ]
  },

  gaming: {
    name: 'Gaming Setup',
    description: 'Optimized for gaming and entertainment',
    desktop: {
      layout: 'full-screen',
      apps: ['steam', 'discord', 'game-launcher', 'overlay', 'stream-recorder'],
      wallpaper: 'gaming-wallpaper.jpg'
    },
    theme: {
      mode: 'light',
      accentColor: '#f59e0b',
      font: 'Impact',
      animation: false
    },
    services: [
      'enable-game-mode',
      'disable-notifications',
      'prioritize-gpu'
    ]
  },

  productivity: {
    name: 'Productivity Setup',
    description: 'Optimized for work and daily tasks',
    desktop: {
      layout: 'single-monitor',
      apps: ['email', 'calendar', 'notes', 'browser', 'slack'],
      wallpaper: 'productivity-bg.jpg'
    },
    theme: {
      mode: 'light',
      accentColor: '#3b82f6',
      font: 'Arial',
      animation: true
    },
    services: [
      'enable-notifications',
      'optimize-for-email',
      'enable-calendar-sync'
    ]
  },

  media: {
    name: 'Media Center Setup',
    description: 'Optimized for streaming, music, and media consumption',
    desktop: {
      layout: 'tv-mode',
      apps: ['netflix', 'spotify', 'youtube', 'plex', 'kodi'],
      wallpaper: 'media-wallpaper.jpg'
    },
    theme: {
      mode: 'dark',
      accentColor: '#8b5cf6',
      font: 'Helvetica',
      animation: true
    },
    services: [
      'enable-streaming',
      'setup-remote-control',
      'enable-audio-enhancement'
    ]
  },

  education: {
    name: 'Education Setup',
    description: 'Optimized for learning, research, and study',
    desktop: {
      layout: 'split-screen',
      apps: ['browser', 'pdf-reader', 'notetaking', 'flashcards', 'dictionary'],
      wallpaper: 'education-bg.jpg'
    },
    theme: {
      mode: 'light',
      accentColor: '#f59e0b',
      font: 'Georgia',
      animation: true
    },
    services: [
      'enable-bookmark-backup',
      'setup-note-sync',
      'enable-dictionary-overlay'
    ]
  },

  creative: {
    name: 'Creative Studio Setup',
    description: 'Optimized for art, design, and creative work',
    desktop: {
      layout: 'multi-monitor',
      apps: ['gimp', 'krita', 'blender', 'fonts', 'color-picker'],
      wallpaper: 'artistic-bg.jpg'
    },
    theme: {
      mode: 'dark',
      accentColor: '#ec4899',
      font: 'Comic Sans MS',
      animation: true
    },
    services: [
      'enable-gpu-art',
      'setup-color-profile',
      'enable-brush-presets'
    ]
  }
};