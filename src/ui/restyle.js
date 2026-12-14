/**
 * Restyle intents — plain-words requests to change how the OS looks.
 *
 * This is a small local intent parser, not a model call: it runs
 * offline, never sends anything to the cloud, and only ever changes
 * the look of the dashboard (theme / layout). It returns null when the
 * message is not a restyle request, so normal chat passes through
 * untouched.
 *
 * False-positive discipline (this parser runs before normal chat, so
 * a wrong match steals the message and changes the screen):
 * - Info questions ("does dark mode save battery?", "what is a
 *   minimal install?", "how do I make it dark?") are chat, not
 *   commands. Request questions ("can you make it dark?") still work.
 * - Negations ("don't make it dark", "I don't want dark mode") never
 *   apply the thing being refused.
 * - Quoted phrases are stripped before matching, and reported
 *   speech ("my friend told me to make it dark", "he wants me to
 *   reset the layout") is chat, not a command — see
 *   reported-speech.js. Direct requests still parse.
 * - Bare or risky phrases ("minimal", "dark mode", "big tiles",
 *   "no games", "clean up", "back to the default") only count as a
 *   short direct command or with dashboard/screen framing — never as
 *   a word that merely appears in a sentence ("clean up my
 *   downloads", "no games are installed on linux", "chrome went back
 *   to the default search engine").
 * - Strong imperative phrases ("make it dark", "put my games on the
 *   front screen", "hide the games", "reset the layout") stay
 *   recognised mid-message, because they are commands by shape.
 *
 * Every rule below maps to an action the theme/layout system can
 * actually do: apply a built-in theme, move the games widget to the
 * front, hide/show widgets, or switch the layout style. If a request
 * asks for something we cannot do, the parser says so instead of
 * pretending.
 */

import { BUILTIN_THEMES } from './themes.js';
import { isReportedSpeech } from './reported-speech.js';

// Anchor for "short direct command" patterns: start of the message
// (after wrapper stripping) or start of a sentence/clause, with an
// optional "please". Bare phrases must sit here and run to the end
// of the message (modulo a small allowed tail), so the same words
// inside a statement do not match.
const S = String.raw`(?:^|[.!;]\s*)(?:please\s+)?`;
const END = String.raw`(?:\s+please)?\s*[.!]*\s*$`;
const DASH = String.raw`(?:the\s+|my\s+|this\s+)?(?:dashboard|screen|home screen|layout|look|os)`;
const IT = String.raw`(?:it|this|everything|${DASH})`;

function anchored(body) {
  return new RegExp(`${S}(?:${body})${END}`);
}
function anywhere(body) {
  return new RegExp(String.raw`\b(?:${body})\b`);
}

// Each rule: what the user said (regexes, case-insensitive — the text
// is lowercased first) -> action. Order matters: more specific first.
const RULES = [
  {
    id: 'games-front',
    patterns: [
      anywhere(String.raw`put (?:my |the )?games (?:on|at) the front(?: screen| of (?:the|my) (?:screen|dashboard))?(?!\s+(?:page|row of))`),
      anywhere(String.raw`(?:show|move|put) (?:my |the )?games (?:first|up front|on top|to the front)`),
      anywhere(String.raw`make ${IT} (?:a )?game[- ]?(?:first|focused|front)`),
      // "games first" alone is a command; "games first person
      // shooters are..." is a statement and must not match.
      anchored(String.raw`games (?:first|up front|on top)(?: on (?:the|my) (?:front )?screen)?`),
      anchored(String.raw`games (?:on|at) the front(?: screen)?`)
    ],
    action: { type: 'games-front' },
    summary: 'Moved your games to the front of the screen.'
  },
  {
    id: 'hide-games',
    patterns: [
      // Not "remove the games from Steam / my library" — that is
      // about the games themselves, not the dashboard widget.
      anywhere(String.raw`(?:hide|remove|get rid of) (?:the |my )?games(?: widget| row| tiles?)?(?!\s+from (?:steam|my library|the library|my pc|the computer|my computer|downloads|my account))`),
      anywhere(String.raw`take (?:the )?games off (?:the )?(?:screen|dashboard)`),
      // "no games" only as a short command, never "no games are
      // installed..." / "I have no games".
      anchored(String.raw`no games(?: on (?:the|my) (?:screen|dashboard|home screen))?`)
    ],
    action: { type: 'hide-widget', widget: 'games' },
    summary: 'Hid the games row.'
  },
  {
    id: 'show-games',
    patterns: [
      // Not "add games to my Steam library", not "show games like
      // Minecraft" (a recommendation request).
      anywhere(String.raw`(?:show|bring back|add) (?:the |my )?games(?: widget| row)?(?: back)?(?!\s+(?:to (?:my |the )?(?:steam|library|cart|account)|like|for|that))`),
      anywhere(String.raw`bring (?:the )?games back`)
    ],
    action: { type: 'show-widget', widget: 'games' },
    summary: 'Put the games row back on the screen.'
  },
  {
    id: 'theme-dark',
    patterns: [
      anywhere(String.raw`make ${IT} (?:dark|darker|black)`),
      anywhere(String.raw`darken ${IT}`),
      anchored(String.raw`(?:switch|change|go) to dark(?: mode| theme)?`),
      anchored(String.raw`(?:turn on|enable|activate|use|set) dark(?: mode| theme)?`),
      anchored(String.raw`turn dark (?:mode|theme) on`),
      anchored(String.raw`go dark`),
      // "dark mode" as the whole (short) message is a command;
      // "dark mode is easier on my eyes" is not.
      anchored(String.raw`dark(?: mode| theme)?(?: on| for ${DASH})?`)
    ],
    action: { type: 'apply-theme', themeId: 'minimal-dark' },
    summary: 'Switched to the Minimal Dark theme.'
  },
  {
    id: 'theme-light',
    patterns: [
      anywhere(String.raw`make ${IT} (?:light|brighter|white)`),
      anywhere(String.raw`lighten ${IT}`),
      anchored(String.raw`(?:switch|change|go) to light(?: mode| theme)?`),
      anchored(String.raw`(?:turn on|enable|activate|use|set) light(?: mode| theme)?`),
      anchored(String.raw`turn light (?:mode|theme) on`),
      anchored(String.raw`go light`),
      anchored(String.raw`light(?: mode| theme)?(?: on| for ${DASH})?`)
    ],
    action: { type: 'apply-theme', themeId: 'light' },
    summary: 'Switched to the Light theme.'
  },
  {
    id: 'theme-console',
    patterns: [
      anywhere(String.raw`make ${IT} (?:look )?like a console`),
      anywhere(String.raw`make ${IT} (?:a )?console(?: style| look| mode| layout| theme)?`),
      anywhere(String.raw`make (?:the )?tiles (?:big|bigger)`),
      anchored(String.raw`(?:switch|change|go) to (?:a )?console(?: style| look| mode| layout| theme)?`),
      anchored(String.raw`console (?:style|look|mode|layout|theme)`),
      anchored(String.raw`game[- ]?tiles[- ]?first`),
      // "big tiles" alone is a command; "big tiles are ugly" is not.
      anchored(String.raw`(?:big|bigger) (?:game )?tiles(?: on (?:the|my) screen)?`)
    ],
    action: { type: 'apply-theme', themeId: 'console' },
    summary: 'Switched to the Console theme — big game tiles up front.'
  },
  {
    id: 'minimal',
    patterns: [
      anywhere(String.raw`make ${IT} minimal(?:ist)?`),
      anywhere(String.raw`(?:remove|get rid of) the clutter`),
      // "clean it up" / "clean up the dashboard" yes; "clean up my
      // downloads / room / files" no — the object decides.
      anywhere(String.raw`clean (?:it|this) up`),
      anywhere(String.raw`clean up ${DASH}`),
      anywhere(String.raw`clean ${DASH} up`),
      anywhere(String.raw`simplify (?:it|this|${DASH})`),
      // "minimal" / "no clutter" / "clean up" only as a short
      // direct command ("what is a minimal install?" never reaches
      // here, and "a minimal install is best" does not match).
      anchored(String.raw`minimal(?:ist)?(?: look| style| layout| theme| mode)?`),
      anchored(String.raw`no clutter`),
      anchored(String.raw`clean up`)
    ],
    action: { type: 'apply-theme', themeId: 'minimal-dark' },
    summary: 'Switched to the Minimal Dark theme — clean and uncluttered.'
  },
  {
    id: 'reset',
    patterns: [
      anywhere(String.raw`reset (?:the )?(?:layout|dashboard|look|theme|screen|customi[sz]ation)`),
      anywhere(String.raw`restore (?:the )?default (?:layout|look|theme|dashboard)`),
      anywhere(String.raw`(?:put it|switch|change it) back to (?:the )?default(?: layout| look| theme| dashboard| screen)?`),
      anywhere(String.raw`undo (?:the )?customi[sz]ation`),
      // "back to the default" only as a short command or with a
      // dashboard noun — never "chrome went back to the default
      // search engine".
      anchored(String.raw`(?:go )?back to (?:the )?default(?: layout| look| theme| dashboard| screen)?`),
      anchored(String.raw`reset(?: it| everything)?`)
    ],
    action: { type: 'reset' },
    summary: 'Reset the dashboard to the default look and layout.'
  }
];

const GREETING = /^(?:hey|hi|hello|yo|ok|okay|please|thanks|thank you)(?:\s+muse)?[,!.\s]+/;
const REQUEST_QUESTION =
  /^(?:can|could|will|would) (?:you|we)(?: please)? (?=(?:make|switch|change|put|hide|show|remove|add|bring|reset|turn|enable|use|set|go|clean|simplify|undo|restore|darken|lighten)\b)/;
const WANT_WRAPPER =
  /^(?:i (?:want|need|'d like|would like)(?: you)? to|i (?:want|need|'d like|would like)|give me|let's|lets|go ahead and|just|please)\s+/;
const INFO_START =
  /^(?:what|why|how|when|where|who|whom|which|does|do|did|is|are|was|were|should|can i|could i|will it|would it|explain|describe|tell me|talk about|i wonder|i was wondering|i want to know|i'd like to know|do you know|did you know|if|because|while|since)\b/;
const IMPERATIVE_START =
  /^(?:make|switch|change|put|hide|show|remove|add|bring|reset|turn|enable|use|set|go|clean|simplify|undo|restore|darken|lighten|back)\b/;
const NEGATION =
  /\b(?:don't|do not|dont|never)\b[^.!?;]{0,40}?\b(?:make|switch|change|put|hide|show|remove|add|bring|reset|turn|enable|use|set|clean|simplify|undo|restore|dark|light|minimal|console|games|clutter|default)\b/;
const NEGATED_WANT =
  /\b(?:don't|do not|dont)\s+(?:want|need|like)\b[^.!?;]{0,30}?\b(?:dark|light|minimal|console|games|clutter|default|theme|layout)\b/;

/**
 * Normalise a message for matching, or return null when the message
 * is chat/discussion rather than a command: an info question, a
 * negated request, a conditional statement, or only a quote.
 */
function commandText(message) {
  let text = message
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  // Quoted phrases are being talked about, not issued: he said
  // "make it dark" must not restyle anything.
  text = text
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    .replace(/(^|\s)'[^']+'/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;

  // Reported speech is being talked about, not issued: "my friend
  // told me to make it dark" must not restyle anything. Checked
  // before wrapper stripping so no lead-in can launder it into a
  // direct command.
  if (isReportedSpeech(text)) return null;

  while (GREETING.test(text)) text = text.replace(GREETING, '').trim();
  // "when you get a chance, make it dark" / "if you can, ..." are
  // requests with a polite lead-in, not conditionals.
  text = text.replace(/^(?:when you (?:get a chance|can)|if you (?:can|could))[, ]+/, '');

  const isRequestQuestion = REQUEST_QUESTION.test(text);
  if (isRequestQuestion) {
    text = text.replace(/^(?:can|could|will|would) (?:you|we)(?: please)?\s+/, '');
  }

  // Discussion / info-question framing, checked before the want
  // wrapper is stripped so "i want to know what dark mode does"
  // cannot slip through as "dark mode".
  if (INFO_START.test(text)) return null;

  while (WANT_WRAPPER.test(text)) text = text.replace(WANT_WRAPPER, '').trim();
  while (GREETING.test(text)) text = text.replace(GREETING, '').trim();
  if (!text || INFO_START.test(text)) return null;

  // A trailing "?" is only a request when the sentence is shaped
  // like one ("can you make it dark?", "make it dark?"). "dark
  // mode?" / "does dark mode save battery?" are questions for chat.
  if (text.endsWith('?') && !isRequestQuestion && !IMPERATIVE_START.test(text)) {
    return null;
  }
  text = text.replace(/\?+$/, '').trim();

  // Negations: refuse the action instead of applying it. Filler
  // phrases that merely contain a negation word are not refusals.
  const refusalCheck = text
    .replace(/\bnever mind\b/g, ' ')
    .replace(/\bdon't worry\b/g, ' ')
    .replace(/\bno worries\b/g, ' ');
  if (
    NEGATION.test(refusalCheck) ||
    NEGATED_WANT.test(refusalCheck) ||
    /\bnot (?:dark|light|minimal|console)\b/.test(refusalCheck) ||
    /\bno (?:dark|light) (?:mode|theme)\b/.test(refusalCheck) ||
    /\bwithout (?:dark|light) (?:mode|theme)\b/.test(refusalCheck)
  ) {
    return null;
  }

  return text;
}

/**
 * Parse a chat message for a restyle request.
 * Returns { ruleId, action, summary } or null when it is not one.
 * The first matching rule wins; a message can carry one restyle action.
 */
export function parseRestyle(message) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const text = commandText(message);
  if (!text) return null;
  for (const rule of RULES) {
    if (rule.patterns.some((re) => re.test(text))) {
      return { ruleId: rule.id, action: { ...rule.action }, summary: rule.summary };
    }
  }
  return null;
}

/**
 * Apply a parsed restyle action using a ThemeManager + LayoutManager.
 * Returns { applied: true, summary } or { applied: false, reason }.
 * Never throws for a user-facing request — failures come back as a
 * plain-words reason instead.
 */
export function applyRestyle(parsed, managers) {
  if (!parsed) return { applied: false, reason: 'Not a restyle request.' };
  const { themeManager, layoutManager } = managers || {};
  const { action } = parsed;

  try {
    switch (action.type) {
      case 'apply-theme': {
        if (!themeManager) return { applied: false, reason: 'Themes are not available right now.' };
        themeManager.applyTheme(action.themeId);
        return { applied: true, summary: parsed.summary, themeId: action.themeId };
      }
      case 'games-front': {
        if (!layoutManager) return { applied: false, reason: 'Layout is not available right now.' };
        const layout = layoutManager.getLayout();
        if (!layout.widgets.some((w) => w.id === 'games')) {
          layoutManager.addWidget('games', 'wide');
        }
        layoutManager.moveWidget('games', 0);
        return { applied: true, summary: parsed.summary };
      }
      case 'hide-widget': {
        if (!layoutManager) return { applied: false, reason: 'Layout is not available right now.' };
        const layout = layoutManager.getLayout();
        if (!layout.widgets.some((w) => w.id === action.widget)) {
          return { applied: false, reason: `The ${action.widget} widget is not on screen right now.` };
        }
        layoutManager.removeWidget(action.widget);
        return { applied: true, summary: parsed.summary };
      }
      case 'show-widget': {
        if (!layoutManager) return { applied: false, reason: 'Layout is not available right now.' };
        const layout = layoutManager.getLayout();
        if (layout.widgets.some((w) => w.id === action.widget)) {
          return { applied: false, reason: `The ${action.widget} widget is already on screen.` };
        }
        layoutManager.addWidget(action.widget);
        return { applied: true, summary: parsed.summary };
      }
      case 'reset': {
        if (!themeManager || !layoutManager) {
          return { applied: false, reason: 'Customization is not available right now.' };
        }
        themeManager.applyTheme('minimal-dark');
        layoutManager.reset();
        return { applied: true, summary: parsed.summary };
      }
      default:
        return { applied: false, reason: 'I do not know how to do that yet.' };
    }
  } catch (error) {
    return { applied: false, reason: error.message };
  }
}

export default parseRestyle;
