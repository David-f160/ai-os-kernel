/**
 * Panel requests — "make me a panel with buttons for …".
 *
 * A small local intent parser, like the restyle parser: it runs
 * offline, never sends anything to the cloud, and only ever builds
 * panel definitions out of the allowlisted actions in panels.js.
 *
 * Two parts:
 * - a trigger: the user has to ask for a panel / card / buttons to be
 *   made — "make it dark" on its own is a restyle, not a panel.
 * - button intents: each recognised phrase becomes one button. Phrases
 *   asking for something NOT on the allowlist are collected as
 *   `skipped` and reported in plain words instead of being invented.
 */

import { PANEL_ID_RE } from './panels.js';

const TRIGGER = [
  /make (me )?(a )?(small )?(panel|card|set of buttons|buttons)/,
  /add (a )?(panel|card|buttons)/,
  /create (a )?(panel|card|set of buttons)/,
  /build (me )?(a )?(panel|card|set of buttons)/
];

// Each entry: phrases the user might say -> the button it becomes.
const BUTTON_INTENTS = [
  {
    id: 'dark-mode',
    label: 'Dark mode',
    patterns: [/dark( mode| theme)?/],
    action: { type: 'apply-theme', themeId: 'minimal-dark' }
  },
  {
    id: 'light-mode',
    label: 'Light mode',
    patterns: [/light( mode| theme)?/],
    action: { type: 'apply-theme', themeId: 'light' }
  },
  {
    id: 'console-theme',
    label: 'Console theme',
    patterns: [/console( theme| style| look)?/],
    action: { type: 'apply-theme', themeId: 'console' }
  },
  {
    id: 'games-first',
    label: 'Games first',
    patterns: [/games (on|at) the front/, /games first/, /games up front/],
    action: { type: 'layout-preset', preset: 'games-first' }
  },
  {
    id: 'minimal-layout',
    label: 'Minimal layout',
    patterns: [/minimal/, /no clutter/, /clean (it )?up/],
    action: { type: 'layout-preset', preset: 'minimal' }
  },
  {
    id: 'lightweight',
    label: 'Lightweight mode',
    patterns: [/lightweight/, /performance( mode)?/, /quiet mode/, /battery( saver| saving)?/, /make it (fast|faster|lag[- ]?free)/, /stop (it )?lagging/],
    action: { type: 'toggle-lightweight', enabled: true }
  },
  {
    id: 'local-mode',
    label: 'Local AI',
    patterns: [/local( mode| ai)?/, /offline( mode)?/],
    action: { type: 'set-ai-mode', mode: 'local' }
  },
  {
    id: 'cloud-mode',
    label: 'Cloud AI',
    patterns: [/cloud( mode| ai)?/],
    action: { type: 'set-ai-mode', mode: 'cloud' }
  },
  {
    id: 'hybrid-mode',
    label: 'Hybrid AI',
    patterns: [/hybrid( mode| ai)?/],
    action: { type: 'set-ai-mode', mode: 'hybrid' }
  },
  {
    id: 'show-games',
    label: 'Show games',
    patterns: [/show (the )?games/],
    action: { type: 'show-widget', widget: 'games' }
  },
  {
    id: 'hide-games',
    label: 'Hide games',
    patterns: [/hide (the )?games/],
    action: { type: 'hide-widget', widget: 'games' }
  },
  {
    id: 'refresh-games',
    label: 'Refresh games',
    patterns: [/refresh (the )?games/, /scan (for )?(new )?games/, /find (my )?games/],
    action: { type: 'refresh-games' }
  },
  {
    id: 'mute',
    label: 'Mute',
    patterns: [/mute/],
    action: { type: 'set-volume', muted: true }
  },
  {
    id: 'reset-layout',
    label: 'Reset layout',
    patterns: [/reset (the )?layout/],
    action: { type: 'reset-layout' }
  }
];

// Phrases that ask for something the allowlist cannot do. Each is
// reported back as "I can't put a button for that" instead of being
// silently dropped or invented.
const UNSUPPORTED = [
  { label: 'installing apps or games', patterns: [/install (a|an|the)?/] },
  { label: 'uninstalling apps', patterns: [/uninstall/] },
  { label: 'changing passwords', patterns: [/change (the|my)? ?password/, /new password/] },
  { label: 'running a command', patterns: [/run (a )?command/, /open (a )?terminal/] },
  { label: 'opening an app', patterns: [/open (an? )?(app|program|game)/] },
  { label: 'launching a game', patterns: [/launch (a )?game/] },
  { label: 'downloading files', patterns: [/download/] },
  { label: 'deleting files', patterns: [/delete (a )?file/] },
  { label: 'shutting down or restarting', patterns: [/shut ?down/, /restart (the )?(computer|pc|os)/, /reboot/] },
  { label: 'changing API keys', patterns: [/api key/, /add (a )?key/] }
];

function titleFor(text) {
  if (/performance|lightweight|quiet|battery|lag/.test(text)) return 'Performance';
  if (/theme|dark|light|console/.test(text)) return 'Themes';
  if (/games/.test(text)) return 'Games';
  if (/ai mode|local|cloud|hybrid/.test(text)) return 'AI Mode';
  return 'My Panel';
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'panel';
}

/**
 * Parse a chat message for a panel request.
 * Returns null when it is not one, otherwise
 * { title, buttons: [{ id, label, action }], skipped: [labels] }.
 * Buttons are always allowlisted actions; anything else lands in
 * `skipped` with a plain-words label.
 */
export function parsePanelRequest(message) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const text = message.toLowerCase();
  if (!TRIGGER.some((re) => re.test(text))) return null;

  const buttons = [];
  const seen = new Set();
  for (const intent of BUTTON_INTENTS) {
    if (intent.patterns.some((re) => re.test(text)) && !seen.has(intent.id)) {
      seen.add(intent.id);
      buttons.push({ id: intent.id, label: intent.label, action: { ...intent.action } });
    }
  }

  const skipped = [];
  for (const item of UNSUPPORTED) {
    if (item.patterns.some((re) => re.test(text))) skipped.push(item.label);
  }

  return { title: titleFor(text), buttons, skipped };
}

/**
 * Build a panel definition from a parsed request, with a unique id
 * against the ids already in use. Returns { panel, skipped } or null
 * when the message is not a panel request. A request with no
 * recognised buttons still returns a panel with zero buttons and a
 * note — the caller decides whether to store it (it should not).
 */
export function buildPanelFromRequest(message, existingIds = []) {
  const parsed = parsePanelRequest(message);
  if (!parsed) return null;
  let id = slug(parsed.title);
  if (!PANEL_ID_RE.test(id)) id = 'my-panel';
  let candidate = id;
  let n = 2;
  const taken = new Set(existingIds);
  while (taken.has(candidate)) {
    candidate = `${id}-${n}`;
    n += 1;
  }
  const panel = {
    id: candidate,
    title: parsed.title,
    description: `Made from your request: "${message.trim().slice(0, 120)}"`,
    buttons: parsed.buttons
  };
  return { panel, skipped: parsed.skipped };
}

export default parsePanelRequest;
