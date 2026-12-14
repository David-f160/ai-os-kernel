/**
 * DEPRECATED / UNWIRED — do not use.
 *
 * This early keyword-guessing module was never connected to the
 * kernel or dashboard, and its fake intent detection (substring
 * matches like "play" -> gaming preset, with invented configs)
 * must NOT be wired into real commands. Voice now works through
 * the real pipeline: the dashboard transcribes speech and sends
 * the transcript to POST /api/chat with source:'voice', where
 * src/commands/intent.js maps the user's words deterministically
 * to the permission-gated allowlist in src/commands/registry.js.
 *
 * Kept only as history until a cleanup removes it; nothing
 * imports it (verified 2026-12-14: no references in src/, tests/
 * or scripts/).
 */

import { hardwareInfo } from '../hardware/detector.js';

// Voice commands that trigger system actions
const VOICE_COMMANDS = {
  SETUP: ['set up my computer', 'configure my system', 'make my computer'],
  CODING: ['coding', 'program', 'developer', 'code', 'vscode'],
  GAMING: ['gaming', 'games', 'play', 'steam', 'xbox'],
  PRODUCTIVITY: ['work', 'productivity', 'email', 'slack', 'notes'],
  MEDIA: ['media', 'music', 'video', 'stream', 'netflix'],
  EDUCATION: ['study', 'learn', 'education', 'school', 'research'],
  CREATIVE: ['art', 'design', 'creative', 'photoshop', 'blend'],
  WIFI: ['wifi', 'network', 'internet', 'connect to'],
  STATUS: ['status', 'how is', 'check', 'what'],
  HELP: ['help', 'what can', 'options']
};

export async function processVoiceCommand(transcript) {
  const hw = await hardwareInfo();
  const detected = detectIntent(transcript);

  if (detected?.action) {
    return {
      response: `I'm setting up your computer for ${detected.intent} now...`,
      action: detected.action,
      config: buildConfig(detected.intent, transcript),
      hardware: hw
    };
  }

  // Generic chat response
  return {
    response: `You said: "${transcript}". I can help you customize your computer. Try saying "set up my computer for coding" or "make my desktop better for gaming"`,
    suggestion: 'Try a specific setup request!'
  };
}

function detectIntent(transcript) {
  if (!transcript || typeof transcript !== 'string') {
    return null;
  }
  const lower = transcript.toLowerCase();

  for (const [intent, keywords] of Object.entries(VOICE_COMMANDS)) {
    if (keywords.some(kw => lower.includes(kw))) {
      return {
        intent: intent.toLowerCase(),
        action: intent.toLowerCase(),
        score: calculateConfidence(lower, keywords)
      };
    }
  }

  return null;
}

function calculateConfidence(text, keywords) {
  const matches = keywords.filter(kw => text.includes(kw));
  return matches.length / keywords.length;
}

function buildConfig(intent, transcript) {
  const baseConfigs = {
    coding: {
      name: 'Developer Setup',
      description: 'Configured for coding and software development',
      desktop: {
        layout: 'dual-monitor',
        apps: ['vscode', 'terminal', 'browser', 'docker', 'postman'],
        wallpaper: 'coding-wallpaper.jpg',
        theme: {
          mode: 'dark',
          accentColor: '#10b981',
          font: 'JetBrains Mono',
          animation: false
        }
      },
      services: ['enable-git', 'enable-docker', 'optimize-vscode']
    },

    gaming: {
      name: 'Gaming Setup',
      description: 'Optimized for gaming and entertainment',
      desktop: {
        layout: 'full-screen',
        apps: ['steam', 'discord', 'game-launcher', 'overlay', 'stream-recorder'],
        wallpaper: 'gaming-wallpaper.jpg',
        theme: {
          mode: 'light',
          accentColor: '#f59e0b',
          font: 'Impact',
          animation: false
        }
      },
      services: ['enable-game-mode', 'disable-notifications', 'prioritize-gpu']
    },

    productivity: {
      name: 'Productivity Setup',
      description: 'Optimized for work and daily tasks',
      desktop: {
        layout: 'single-monitor',
        apps: ['email', 'calendar', 'notes', 'browser', 'slack', 'zoom'],
        wallpaper: 'productivity-bg.jpg',
        theme: {
          mode: 'light',
          accentColor: '#3b82f6',
          font: 'Arial',
          animation: true
        }
      },
      services: ['enable-notifications', 'optimize-for-email', 'enable-calendar-sync']
    },

    media: {
      name: 'Media Center Setup',
      description: 'Optimized for streaming, music, and media consumption',
      desktop: {
        layout: 'tv-mode',
        apps: ['netflix', 'spotify', 'youtube', 'plex', 'kodi'],
        wallpaper: 'media-wallpaper.jpg',
        theme: {
          mode: 'dark',
          accentColor: '#8b5cf6',
          font: 'Helvetica',
          animation: true
        }
      },
      services: ['enable-streaming', 'setup-remote-control', 'enable-audio-enhancement']
    },

    education: {
      name: 'Education Setup',
      description: 'Optimized for learning, research, and study',
      desktop: {
        layout: 'split-screen',
        apps: ['browser', 'pdf-reader', 'notetaking', 'flashcards', 'dictionary'],
        wallpaper: 'education-bg.jpg',
        theme: {
          mode: 'light',
          accentColor: '#f59e0b',
          font: 'Georgia',
          animation: true
        }
      },
      services: ['enable-bookmark-backup', 'setup-note-sync', 'enable-dictionary-overlay']
    },

    creative: {
      name: 'Creative Studio Setup',
      description: 'Optimized for art, design, and creative work',
      desktop: {
        layout: 'multi-monitor',
        apps: ['gimp', 'krita', 'blender', 'fonts', 'color-picker'],
        wallpaper: 'artistic-bg.jpg',
        theme: {
          mode: 'dark',
          accentColor: '#ec4899',
          font: 'Comic Sans MS',
          animation: true
        }
      },
      services: ['enable-gpu-art', 'setup-color-profile', 'enable-brush-presets']
    }
  };

  return {
    preset: intent,
    custom: transcript,
    config: baseConfigs[intent] || baseConfigs.productivity
  };
}

// Speech synthesis — browser-only. In Node there is no `window`, so
// report unsupported instead of throwing a ReferenceError.
export async function speak(text, language = 'en-US') {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    speechSynthesis.speak(utterance);
    return true;
  }
  return false;
}

// Get voice suggestions based on hardware
export function getVoiceSuggestions(hardware, intent) {
  const suggestions = [];

  switch (intent) {
    case 'coding':
      suggestions.push('Would you like Visual Studio Code with a dark theme?');
      suggestions.push('Shall I install Python and Git for development?');
      suggestions.push('Do you want a terminal positioned on the right?');
      break;

    case 'gaming':
      suggestions.push('Would you like Steam and Discord installed?');
      suggestions.push('Should I enable game mode and disable notifications?');
      suggestions.push('Do you want the desktop arranged for full-screen games?');
      break;

    case 'media':
      suggestions.push('Would you like Netflix, Spotify, and YouTube installed?');
      suggestions.push('Should I set up a TV mode for media consumption?');
      break;

    case 'education':
      suggestions.push('Would you like PDF readers and note-taking apps?');
      suggestions.push('Should I set up flashcards and dictionaries?');
      break;

    case 'creative':
      suggestions.push('Would you like GIMP, Krita, and Blender installed?');
      suggestions.push('Should I set up GPU acceleration for art apps?');
      break;

    default:
      suggestions.push('What apps would you like installed?');
      suggestions.push('Would you prefer a dark or light theme?');
      suggestions.push('How many monitors do you want to use?');
  }

  return suggestions;
}

export const VOICE_CONSTANTS = {
  VOICE_COMMANDS,
  DEFAULT_LANGUAGE: 'en-US',
  SUPPORTED_LANGUAGES: ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'zh-CN']
};