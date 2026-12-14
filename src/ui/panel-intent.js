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
 *
 * False-positive discipline (this parser runs before both restyle
 * and normal chat, so a wrong match steals the message):
 * - Info questions ("how do I make a panel with buttons for dark
 *   mode?"), negations before the trigger ("don't make a panel…"),
 *   quoted phrases, and reported speech ("she said make a panel
 *   with buttons for dark mode", "he wants me to add buttons…")
 *   are chat, not panel requests — see reported-speech.js. Request
 *   questions ("can you make me a panel…?") still work.
 * - A trigger with no recognised buttons and nothing skipped is not
 *   a panel request at all ("make a card for my mom", "add buttons
 *   to my jacket" fall through to chat).
 * - Button intents are only read from the request tail after the
 *   trigger, and only from the first sentence unless a following
 *   sentence continues the button list ("Make me a panel. Buttons
 *   for dark mode."). A later unrelated sentence ("I love dark
 *   mode.") adds no buttons.
 * - Strong phrases ("dark mode", "local ai", "games first") count
 *   anywhere in that tail. Bare single words ("dark", "light",
 *   "local", "cloud", "mute", "performance"…) only count when the
 *   message is clearly enumerating buttons around them ("buttons
 *   for dark and light", "a panel for performance") and never when
 *   they modify something else ("a dark blue background", "my local
 *   weather", "cloud storage", "mute my phone", "minimal effort").
 * - A negated button ("buttons for light mode, not dark") is left
 *   out instead of being added.
 * - Unsupported asks ("download", "install", "api key"…) only land
 *   in `skipped` when they are phrased as a requested button in the
 *   same clause — not when the word merely appears ("a panel for my
 *   download folder", "…for dark mode, my api key expired").
 */

import { PANEL_ID_RE } from './panels.js';
import { isReportedSpeech } from './reported-speech.js';

const TRIGGER = new RegExp(
  String.raw`\b(?:` +
    String.raw`make (?:me )?(?:a |an )?(?:small |little |custom |lightweight |minimal |simple )?(?:panel|card|set of buttons|buttons|button)` +
    String.raw`|add (?:a |an )?(?:small |little |custom |lightweight |minimal |simple )?(?:panel|card|buttons|button)` +
    String.raw`|create (?:me )?(?:a |an )?(?:small |little |custom |lightweight |minimal |simple )?(?:panel|card|set of buttons|buttons)` +
    String.raw`|build (?:me )?(?:a |an )?(?:small |little |custom |lightweight |minimal |simple )?(?:panel|card|set of buttons|buttons)` +
    String.raw`|give me (?:a |an )?(?:small |little |custom |lightweight |minimal |simple )?(?:panel|card|set of buttons|buttons)` +
    String.raw`|i (?:want|need|'d like|would like) (?:a |an )?(?:small |little |custom |lightweight |minimal |simple )?(?:panel|card|set of buttons|buttons)` +
    String.raw`)\b`
);

const COLORS = ['blue', 'green', 'red', 'purple', 'pink', 'gray', 'grey', 'orange', 'yellow', 'brown', 'teal'];

// Each entry: phrases the user might say -> the button it becomes.
// `strong` phrases are unambiguous button asks. `bare` single words
// additionally need enumeration context (see bareWordMatches) and
// are rejected when the next word shows they modify something else.
const BUTTON_INTENTS = [
  {
    id: 'dark-mode',
    label: 'Dark mode',
    strong: [/\bdark (?:mode|theme)\b/],
    bare: [{ word: 'dark', excludeNext: COLORS }],
    action: { type: 'apply-theme', themeId: 'minimal-dark' }
  },
  {
    id: 'light-mode',
    label: 'Light mode',
    strong: [/\blight (?:mode|theme)\b/],
    bare: [{ word: 'light', excludeNext: [...COLORS, 'bulb', 'bulbs', 'switch'] }],
    action: { type: 'apply-theme', themeId: 'light' }
  },
  {
    id: 'console-theme',
    label: 'Console theme',
    strong: [/\bconsole (?:theme|style|look|mode|layout)\b/],
    bare: [{ word: 'console', excludeNext: ['collection', 'games', 'game', 'controller', 'controllers', 'edition', 'version', 'table'] }],
    action: { type: 'apply-theme', themeId: 'console' }
  },
  {
    id: 'games-first',
    label: 'Games first',
    strong: [/\bgames (?:on|at) the front\b/, /\bgames first\b/, /\bgames up front\b/],
    bare: [],
    action: { type: 'layout-preset', preset: 'games-first' }
  },
  {
    id: 'minimal-layout',
    label: 'Minimal layout',
    strong: [
      /\bminimal(?:ist)? (?:layout|look|style|theme|mode)\b/,
      /\bno clutter\b/,
      /\bclean (?:it|this) up\b/,
      /\bclean up (?:the |my )?(?:dashboard|screen|layout)\b/
    ],
    bare: [
      { word: 'minimal', excludeNext: ['effort', 'amount', 'impact', 'changes', 'change', 'design'] },
      // "buttons for clean up" yes; "a panel to clean up my
      // downloads" no (next word is the thing being cleaned).
      { word: 'clean up', excludeNext: ['my', 'the', 'your', 'a', 'an', 'this', 'that'] }
    ],
    action: { type: 'layout-preset', preset: 'minimal' }
  },
  {
    id: 'lightweight',
    label: 'Lightweight mode',
    strong: [
      /\blightweight mode\b/,
      /\bperformance mode\b/,
      /\bquiet mode\b/,
      /\bbattery (?:saver|saving|mode)\b/,
      /\bmake it (?:fast|faster|lag[- ]?free)\b/,
      /\bstop (?:it )?lagging\b/
    ],
    bare: [
      { word: 'lightweight', excludeNext: ['panel', 'card', 'design', 'app', 'version', 'layout'] },
      { word: 'performance', excludeNext: ['stats', 'statistics', 'graph', 'graphs', 'monitor', 'monitoring', 'issues', 'problems'] },
      { word: 'battery', excludeNext: ['level', 'percentage', 'percent', 'life', 'health', 'icon', 'indicator', 'status'] }
    ],
    action: { type: 'toggle-lightweight', enabled: true }
  },
  {
    id: 'local-mode',
    label: 'Local AI',
    strong: [/\blocal (?:mode|ai)\b/, /\boffline mode\b/],
    bare: [
      { word: 'local', excludeNext: ['weather', 'news', 'files', 'file', 'server', 'storage', 'network', 'time', 'area', 'shops', 'store'] },
      { word: 'offline', excludeNext: ['games', 'files', 'file', 'maps', 'music', 'videos'] }
    ],
    action: { type: 'set-ai-mode', mode: 'local' }
  },
  {
    id: 'cloud-mode',
    label: 'Cloud AI',
    strong: [/\bcloud (?:mode|ai)\b/],
    bare: [{ word: 'cloud', excludeNext: ['storage', 'drive', 'files', 'file', 'backup', 'server', 'service', 'services', 'gaming'] }],
    action: { type: 'set-ai-mode', mode: 'cloud' }
  },
  {
    id: 'hybrid-mode',
    label: 'Hybrid AI',
    strong: [/\bhybrid (?:mode|ai)\b/],
    bare: [{ word: 'hybrid', excludeNext: ['car', 'cars', 'drive', 'app', 'work'] }],
    action: { type: 'set-ai-mode', mode: 'hybrid' }
  },
  {
    id: 'show-games',
    label: 'Show games',
    strong: [/\bshow (?:the )?games\b/],
    bare: [],
    action: { type: 'show-widget', widget: 'games' }
  },
  {
    id: 'hide-games',
    label: 'Hide games',
    strong: [/\bhide (?:the )?games\b/],
    bare: [],
    action: { type: 'hide-widget', widget: 'games' }
  },
  {
    id: 'refresh-games',
    label: 'Refresh games',
    strong: [/\brefresh (?:the )?games\b/, /\bscan (?:for )?(?:new )?games\b/, /\bfind (?:my )?games\b/],
    bare: [],
    action: { type: 'refresh-games' }
  },
  {
    id: 'mute',
    label: 'Mute',
    strong: [/\bmute (?:button|mode)\b/],
    // "buttons to mute" / "mute and dark mode" yes; "mute my phone
    // while you do it" no.
    bare: [{ word: 'mute', excludeNext: ['my', 'the', 'this', 'that', 'it', 'tv', 'phone', 'music', 'mic', 'microphone', 'notifications', 'yourself'] }],
    action: { type: 'set-volume', muted: true }
  },
  {
    id: 'reset-layout',
    label: 'Reset layout',
    strong: [/\breset (?:the )?(?:layout|dashboard|look)\b/],
    bare: [],
    action: { type: 'reset-layout' }
  }
];

const BARE_WORDS = new Set(
  BUTTON_INTENTS.flatMap((intent) => intent.bare.map((b) => b.word))
);

// Phrases that ask for something the allowlist cannot do. Each is
// reported back as "I can't put a button for that" instead of being
// silently dropped or invented — but only when phrased as a
// requested button (see unsupportedMatches).
const UNSUPPORTED = [
  { label: 'installing apps or games', patterns: [/\binstall(?:ing)?\b/], excludeNext: ['button'] },
  { label: 'uninstalling apps', patterns: [/\buninstall(?:ing)?\b/], excludeNext: [] },
  { label: 'changing passwords', patterns: [/\bchange (?:the |my )?password\b/, /\bnew password\b/], excludeNext: [] },
  { label: 'running a command', patterns: [/\brun (?:a )?command\b/, /\bopen (?:a )?terminal\b/], excludeNext: [] },
  { label: 'opening an app', patterns: [/\bopen (?:an? )?(?:app|program|game)\b/], excludeNext: [] },
  { label: 'launching a game', patterns: [/\blaunch (?:a )?(?:game|app)\b/], excludeNext: [] },
  {
    label: 'downloading files',
    patterns: [/\bdownload(?:ing|s)?\b/],
    excludeNext: ['speed', 'folder', 'history', 'manager', 'button']
  },
  { label: 'deleting files', patterns: [/\bdelete (?:a |the )?files?\b/], excludeNext: [] },
  {
    label: 'shutting down or restarting',
    patterns: [/\bshut ?down\b/, /\brestart(?:ing)?\b/, /\breboot\b/],
    excludeNext: ['button']
  },
  { label: 'changing API keys', patterns: [/\bapi keys?\b/, /\badd (?:a |an )?key\b/], excludeNext: [] }
];

// Title follows the buttons actually made, not words that merely
// appeared ("a lightweight panel with dark mode" is a Themes panel).
function titleFor(buttons) {
  const ids = new Set(buttons.map((b) => b.id));
  if (ids.has('lightweight')) return 'Performance';
  if (ids.has('dark-mode') || ids.has('light-mode') || ids.has('console-theme')) return 'Themes';
  if (ids.has('games-first') || ids.has('show-games') || ids.has('hide-games') || ids.has('refresh-games')) {
    return 'Games';
  }
  if (ids.has('local-mode') || ids.has('cloud-mode') || ids.has('hybrid-mode')) return 'AI Mode';
  return 'My Panel';
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'panel';
}

const GREETING = /^(?:hey|hi|hello|yo|ok|okay|please|thanks|thank you)(?:\s+muse)?[,!.\s]+/;
const REQUEST_QUESTION =
  /^(?:can|could|will|would) you(?: please)? (?=(?:make|add|create|build|give)\b)/;
const INFO_START =
  /^(?:what|why|how|when|where|who|whom|which|does|do|did|is|are|was|were|should|can i|could i|explain|describe|tell me|talk about|i wonder|i was wondering|i want to know|i'd like to know|do you know|did you know|if|because|while|since)\b/;
const NEGATION_BEFORE_TRIGGER =
  /\b(?:don't|do not|dont|never|no longer)\b[^.!?;]{0,30}?\b(?:make|add|create|build|give|want|need|panel|card|buttons)\b/;

/** Lowercase, strip quoted phrases (talked about, not issued). */
function normalise(message) {
  let text = message
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  text = text
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    .replace(/(^|\s)'[^']+'/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
  while (GREETING.test(text)) text = text.replace(GREETING, '').trim();
  return text;
}

/**
 * The part of the message buttons may be read from: everything after
 * the trigger, limited to the first sentence plus any following
 * sentence that plainly continues the button list.
 */
function requestScope(text, triggerEnd) {
  const tail = text.slice(triggerEnd).replace(/[?]+$/, '').trim();
  const sentences = tail.split(/(?<=[.!;])\s+/);
  const kept = [sentences[0] || ''];
  for (const sentence of sentences.slice(1)) {
    if (/^(?:buttons?|with|for|and|also add|add)\b/.test(sentence)) kept.push(sentence);
    else break;
  }
  return kept.join(' ');
}

/** Word/comma tokens with their offsets, for context checks. */
function tokensOf(scope) {
  const tokens = [];
  for (const match of scope.matchAll(/[a-z']+|,/g)) {
    tokens.push({ word: match[0], index: match.index });
  }
  return tokens;
}

/** True when a match at `index` is refused just before it. */
function negatedAt(tokens, index) {
  const before = tokens.filter((t) => t.index < index).slice(-3).map((t) => t.word);
  // Only the words since the last list separator count: in "buttons
  // for dark mode and no clutter" the "no" belongs to clutter.
  const sinceSeparator = [];
  for (const word of before) {
    if (word === ',' || word === 'and' || word === 'or') sinceSeparator.length = 0;
    else sinceSeparator.push(word);
  }
  return sinceSeparator.some((w) => ['not', 'no', 'never', 'without', "don't"].includes(w));
}

function strongMatches(scope, tokens, patterns) {
  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, 'g');
    for (const match of scope.matchAll(re)) {
      if (!negatedAt(tokens, match.index)) return true;
    }
  }
  return false;
}

/**
 * A bare word counts as a button only inside a clear enumeration:
 * introduced by for/with/and/or/to/a comma, followed by
 * and/or/button/end-of-list, or sitting next to another bare button
 * word. It never counts after an article/possessive ("a dark blue
 * background", "my local weather") or before an excluded noun.
 */
function bareWordMatches(scope, tokens, { word, excludeNext }) {
  const parts = word.split(' ');
  for (let i = 0; i + parts.length <= tokens.length; i += 1) {
    if (!parts.every((part, j) => tokens[i + j].word === part)) continue;
    const prev = tokens[i - 1]?.word;
    const next = tokens[i + parts.length]?.word;
    if (next && excludeNext.includes(next)) continue;
    if (prev && ['a', 'an', 'the', 'my', 'your', 'this', 'that'].includes(prev)) continue;
    if (negatedAt(tokens, tokens[i].index)) continue;
    const introduced = prev === undefined || [',', 'for', 'with', 'and', 'or', 'to', 'button', 'buttons'].includes(prev);
    const listed =
      next === undefined ||
      [',', 'and', 'or', 'button', 'buttons', 'please'].includes(next) ||
      BARE_WORDS.has(next);
    if (introduced && listed) return true;
    // "dark and light" mid-list: followed by a list joiner is enough
    // even when the introducer was further back.
    if (next === 'and' || next === 'or' || next === ',') return true;
  }
  return false;
}

/**
 * Unsupported asks only count in the clause that requests buttons,
 * phrased as a button ask ("buttons to install Steam", "a button
 * for downloading files") — not as a word in a later aside ("…for
 * dark mode, my api key expired", "a panel for my download folder").
 */
function unsupportedMatches(scope, tokens, item) {
  // Cut the scope at a new clause about something else.
  const clause = scope.split(
    /[.;]|\bbut\b|\bwhile\b|\bbecause\b|,\s*(?=(?:i|my|it|he|she|they|we)\b)|\bi (?:need|want|have|am|was)\b/
  )[0];
  for (const pattern of item.patterns) {
    const re = new RegExp(pattern.source, 'g');
    for (const match of clause.matchAll(re)) {
      const before = tokens.filter((t) => t.index < match.index);
      const prevWords = before.slice(-4).map((t) => t.word);
      const next = tokens.find((t) => t.index >= match.index + match[0].length)?.word;
      if (next && item.excludeNext.includes(next)) continue;
      if (negatedAt(tokens, match.index)) continue;
      const subjectBefore = ['i', 'you', 'he', 'she', 'they', 'we'].includes(prevWords[prevWords.length - 1]);
      const buttonContext = prevWords.some((w) =>
        [',', 'button', 'buttons', 'to', 'for', 'and', 'or'].includes(w)
      );
      if (buttonContext && !subjectBefore) return true;
    }
  }
  return false;
}

/**
 * Parse a chat message for a panel request.
 * Returns null when it is not one, otherwise
 * { title, buttons: [{ id, label, action }], skipped: [labels] }.
 * Buttons are always allowlisted actions; anything else lands in
 * `skipped` with a plain-words label. A trigger with neither buttons
 * nor skipped asks returns null so ordinary chat falls through.
 */
export function parsePanelRequest(message) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const text = normalise(message);
  if (!text) return null;

  // Reported speech ("she said make a panel…") is being talked
  // about, not issued — never build a panel from it.
  if (isReportedSpeech(text)) return null;

  const isRequestQuestion = REQUEST_QUESTION.test(text);
  if (!isRequestQuestion && INFO_START.test(text)) return null;

  const trigger = TRIGGER.exec(text);
  if (!trigger) return null;

  // "don't make a panel…" / "never add buttons…" refuse the panel
  // itself; a negation after the trigger only refuses that button.
  const beforeTrigger = text
    .slice(0, trigger.index)
    .replace(/\bnever mind\b/g, ' ')
    .replace(/\bdon't worry\b/g, ' ');
  if (NEGATION_BEFORE_TRIGGER.test(beforeTrigger + ' panel')) return null;
  if (/\b(?:don't|do not|dont|never)\s*$/.test(beforeTrigger.trimEnd() + ' ')) return null;

  // A trailing "?" needs request shape: "can you make me a panel…?"
  // or an imperative start, not "a panel with buttons for dark?".
  if (
    text.endsWith('?') &&
    !isRequestQuestion &&
    !/^(?:make|add|create|build|give|i (?:want|need|'d like|would like))\b/.test(text)
  ) {
    return null;
  }

  const scope = requestScope(text, trigger.index + trigger[0].length);
  const tokens = tokensOf(scope);

  const buttons = [];
  const seen = new Set();
  for (const intent of BUTTON_INTENTS) {
    if (seen.has(intent.id)) continue;
    const matched =
      strongMatches(scope, tokens, intent.strong) ||
      intent.bare.some((bare) => bareWordMatches(scope, tokens, bare));
    if (matched) {
      seen.add(intent.id);
      buttons.push({ id: intent.id, label: intent.label, action: { ...intent.action } });
    }
  }

  const skipped = [];
  for (const item of UNSUPPORTED) {
    if (unsupportedMatches(scope, tokens, item)) skipped.push(item.label);
  }

  if (buttons.length === 0 && skipped.length === 0) return null;

  return { title: titleFor(buttons), buttons, skipped };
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
