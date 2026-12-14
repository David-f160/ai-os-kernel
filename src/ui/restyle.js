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
 * actually do: apply a built-in theme, customize the current theme
 * (colors, tile shape, text size, density, opacity, animations),
 * change layout settings, resize a widget, move the games widget to
 * the front, or hide/show widgets. If a request asks for something
 * we cannot do, the parser says so instead of pretending.
 */

import { BUILTIN_THEMES, applyThemePatch, contrastRatio } from './themes.js';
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


/**
 * Color looks for "make it purple" and friends: an accent plus a
 * matching background/surface/border tint in dark and light variants.
 * applyRestyle picks the variant from the current theme (or the
 * dark/light shade asked for) and only replaces text/muted when the
 * current ones would not stay readable on the new background.
 */
export const COLOR_LOOKS = {
  purple: { accent: '#a855f7', dark: { background: '#1a0b2e', surface: '#2a1450', border: '#5b21b6', gradientTo: '#2e1065' }, light: { background: '#f5f3ff', surface: '#ffffff', border: '#c4b5fd', gradientTo: '#ede9fe' } },
  blue: { accent: '#3b82f6', dark: { background: '#0a1628', surface: '#12263f', border: '#1d4ed8', gradientTo: '#172554' }, light: { background: '#eff6ff', surface: '#ffffff', border: '#93c5fd', gradientTo: '#dbeafe' } },
  green: { accent: '#22c55e', dark: { background: '#071a0e', surface: '#0f2d1a', border: '#166534', gradientTo: '#052e16' }, light: { background: '#f0fdf4', surface: '#ffffff', border: '#86efac', gradientTo: '#dcfce7' } },
  red: { accent: '#ef4444', dark: { background: '#1f0a0a', surface: '#331212', border: '#991b1b', gradientTo: '#450a0a' }, light: { background: '#fef2f2', surface: '#ffffff', border: '#fca5a5', gradientTo: '#fee2e2' } },
  pink: { accent: '#ec4899', dark: { background: '#200a18', surface: '#36122a', border: '#9d174d', gradientTo: '#500724' }, light: { background: '#fdf2f8', surface: '#ffffff', border: '#f9a8d4', gradientTo: '#fce7f3' } },
  orange: { accent: '#f97316', dark: { background: '#201106', surface: '#361d0d', border: '#9a3412', gradientTo: '#431407' }, light: { background: '#fff7ed', surface: '#ffffff', border: '#fdba74', gradientTo: '#ffedd5' } },
  teal: { accent: '#14b8a6', dark: { background: '#04201d', surface: '#0a3330', border: '#0f766e', gradientTo: '#042f2e' }, light: { background: '#f0fdfa', surface: '#ffffff', border: '#5eead4', gradientTo: '#ccfbf1' } },
  yellow: { accent: '#eab308', dark: { background: '#1c1804', surface: '#2e2808', border: '#a16207', gradientTo: '#422006' }, light: { background: '#fefce8', surface: '#ffffff', border: '#fde047', gradientTo: '#fef9c3' } }
};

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
    id: 'games-huge',
    patterns: [
      anywhere(String.raw`make (?:my |the )?games (?:huge|bigger|extra large|xlarge)`),
      anchored(String.raw`(?:huge|bigger) games`),
      anchored(String.raw`games (?:huge|bigger|extra large|xlarge)`)
    ],
    action: { type: 'widget-size', widget: 'games', size: 'xlarge', moveToFront: true },
    summary: 'Made your games extra large and moved them to the front.'
  },
  {
    // Before 'minimal': "minimal, no animations" is about motion,
    // not a theme switch.
    id: 'animations-off',
    patterns: [
      anywhere(String.raw`(?:turn|switch) (?:the )?animations? off`),
      anywhere(String.raw`(?:turn|switch) off (?:the )?animations?`),
      anywhere(String.raw`(?:disable|stop|kill) (?:the )?animations?`),
      anywhere(String.raw`minimal(?:ist)?,? no animations?`),
      anchored(String.raw`no animations?`),
      anchored(String.raw`animations? off`)
    ],
    action: { type: 'customize-theme', patch: { animations: false } },
    summary: 'Turned animations off.'
  },
  {
    id: 'animations-on',
    patterns: [
      anywhere(String.raw`(?:turn|switch) (?:the )?animations? (?:back )?on`),
      anywhere(String.raw`(?:turn|switch) (?:back )?on (?:the )?animations?`),
      anywhere(String.raw`enable (?:the )?animations?`),
      anchored(String.raw`animations? (?:back )?on`)
    ],
    action: { type: 'customize-theme', patch: { animations: true } },
    summary: 'Turned animations on.'
  },
  {
    // Before 'theme-console': "big rounded tiles" is a tile shape,
    // not the console theme's big square tiles.
    id: 'tiles-rounded',
    patterns: [
      anywhere(String.raw`make (?:the )?tiles (?:big and )?rounded`),
      anchored(String.raw`big rounded tiles`),
      anchored(String.raw`rounded tiles`)
    ],
    action: { type: 'customize-theme', patch: { tileShape: 'rounded', cornerRadius: 28 } },
    summary: 'Made the tiles big and rounded.'
  },
  {
    id: 'tiles-square',
    patterns: [
      anywhere(String.raw`make (?:the )?tiles square`),
      anchored(String.raw`square tiles`)
    ],
    action: { type: 'customize-theme', patch: { tileShape: 'square', cornerRadius: 4 } },
    summary: 'Made the tiles square.'
  },
  {
    id: 'tiles-pill',
    patterns: [
      anywhere(String.raw`make (?:the )?tiles (?:pill|pill-shaped|fully rounded)`),
      anchored(String.raw`pill(?:-shaped)? tiles`)
    ],
    // cornerRadius null clears any explicit radius so the pill
    // shape's full rounding decides.
    action: { type: 'customize-theme', patch: { tileShape: 'pill', cornerRadius: null } },
    summary: 'Made the tiles pill-shaped.'
  },
  // Built-in preset names. Bare names only as a short direct command
  // ("neon", "cozy warm"); inside a statement they do not match.
  ...[
    ['neon', 'neon', 'Neon'],
    ['cozy-warm', String.raw`cozy[ -]warm`, 'Cozy Warm'],
    ['forest', 'forest', 'Forest'],
    ['ocean', 'ocean', 'Ocean'],
    ['mono-terminal', String.raw`mono[ -]terminal`, 'Mono Terminal'],
    ['pastel', 'pastel', 'Pastel']
  ].map(([themeId, nameRe, label]) => ({
    id: `theme-${themeId}`,
    patterns: [
      anywhere(String.raw`make ${IT} (?:look )?(?:like )?(?:the )?${nameRe}(?: theme| look| mode)?`),
      anchored(String.raw`(?:switch|change|go) to (?:the |a )?${nameRe}(?: theme| look| mode)?`),
      anchored(String.raw`(?:turn on|enable|use|set) (?:the )?${nameRe}(?: theme| look| mode)?`),
      anchored(String.raw`(?:the |a )?${nameRe}(?: theme| look| mode)?`)
    ],
    action: { type: 'apply-theme', themeId },
    summary: `Switched to the ${label} theme.`
  })),
  {
    // Colors: imperative shapes only ("make it purple", "purple
    // theme", bare "purple"). A color word inside a statement
    // ("purple is my favorite", "the sky is blue") never matches.
    // The patch carries the accent; applyRestyle fills in a matching
    // background tint based on the current theme (or the dark/light
    // shade asked for).
    id: 'color-look',
    patterns: [
      anywhere(String.raw`make ${IT} (?:look )?(dark |light )?(purple|blue|green|red|pink|orange|teal|yellow)`),
      anywhere(String.raw`(?:paint|turn|change) ${IT} (?:to )?(dark |light )?(purple|blue|green|red|pink|orange|teal|yellow)`),
      anchored(String.raw`(?:switch|change|go) to (?:a |the )?(dark |light )?(purple|blue|green|red|pink|orange|teal|yellow)(?: theme| look| mode)?`),
      anchored(String.raw`(?:a |the )?(dark |light )?(purple|blue|green|red|pink|orange|teal|yellow) (?:theme|look|mode)`),
      anchored(String.raw`(purple|blue|green|red|pink|orange|teal|yellow)`)
    ],
    build(match) {
      const groups = match.slice(1).filter(Boolean).map((g) => g.trim());
      const color = groups.at(-1);
      const shade = groups.length > 1 ? groups[0] : null;
      return {
        action: {
          type: 'customize-theme',
          color,
          shade,
          patch: { colors: { accent: COLOR_LOOKS[color].accent } }
        },
        summary: `Made it ${shade ? `${shade} ` : ''}${color}.`
      };
    }
  },
  {
    id: 'text-bigger',
    patterns: [
      anywhere(String.raw`make (?:the )?(?:text|font) (?:bigger|larger)`),
      anywhere(String.raw`(?:increase|raise) (?:the )?(?:text|font) size`),
      anchored(String.raw`(?:bigger|larger) (?:text|font)`)
    ],
    action: { type: 'customize-theme', patch: { fontScaleDelta: 0.1 } },
    summary: 'Made the text bigger.'
  },
  {
    id: 'text-smaller',
    patterns: [
      anywhere(String.raw`make (?:the )?(?:text|font) smaller`),
      anywhere(String.raw`(?:decrease|lower|reduce) (?:the )?(?:text|font) size`),
      anchored(String.raw`smaller (?:text|font)`)
    ],
    action: { type: 'customize-theme', patch: { fontScaleDelta: -0.1 } },
    summary: 'Made the text smaller.'
  },
  {
    id: 'density-compact',
    patterns: [
      anywhere(String.raw`make ${IT} (?:more )?compact`),
      anchored(String.raw`compact(?: layout| mode| look)?`)
    ],
    action: { type: 'customize-theme', patch: { density: 'compact' } },
    summary: 'Made the layout compact.'
  },
  {
    id: 'density-spacious',
    patterns: [
      anywhere(String.raw`make ${IT} (?:more )?spacious`),
      anchored(String.raw`spacious(?: layout| mode| look)?`)
    ],
    action: { type: 'customize-theme', patch: { density: 'spacious' } },
    summary: 'Made the layout spacious.'
  },
  {
    id: 'density-comfortable',
    patterns: [
      anywhere(String.raw`make ${IT} comfortable`),
      anchored(String.raw`comfortable(?: layout| mode| look)?`)
    ],
    action: { type: 'customize-theme', patch: { density: 'comfortable' } },
    summary: 'Set the layout density back to comfortable.'
  },
  {
    id: 'widgets-transparent',
    patterns: [
      anywhere(String.raw`make (?:the )?widgets transparent`),
      anchored(String.raw`transparent widgets`)
    ],
    action: { type: 'customize-theme', patch: { widgetOpacity: 0.75 } },
    summary: 'Made the widgets transparent.'
  },
  {
    id: 'widgets-solid',
    patterns: [
      anywhere(String.raw`make (?:the )?widgets (?:solid|opaque)`),
      anchored(String.raw`(?:solid|opaque) widgets`)
    ],
    action: { type: 'customize-theme', patch: { widgetOpacity: 1 } },
    summary: 'Made the widgets solid.'
  },
  {
    id: 'headers-hide',
    patterns: [anywhere(String.raw`hide (?:the )?(?:widget )?headers?`)],
    action: { type: 'layout-settings', patch: { showHeaders: false } },
    summary: 'Hid the widget headers.'
  },
  {
    id: 'headers-show',
    patterns: [anywhere(String.raw`show (?:the )?(?:widget )?headers?`)],
    action: { type: 'layout-settings', patch: { showHeaders: true } },
    summary: 'Showing the widget headers.'
  },
  {
    id: 'controls-hide',
    patterns: [anywhere(String.raw`hide (?:the )?(?:widget )?controls?`)],
    action: { type: 'layout-settings', patch: { showControls: false } },
    summary: 'Hid the widget controls.'
  },
  {
    id: 'controls-show',
    patterns: [anywhere(String.raw`show (?:the )?(?:widget )?controls?`)],
    action: { type: 'layout-settings', patch: { showControls: true } },
    summary: 'Showing the widget controls.'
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
    ],
    action: { type: 'reset' },
    summary: 'Reset the dashboard to the default look and layout.'
  }
];

const GREETING = /^(?:hey|hi|hello|yo|ok|okay|please|thanks|thank you)(?:\s+muse)?[,!.\s]+/;
const REQUEST_QUESTION =
  /^(?:can|could|will|would) (?:you|we)(?: please)? (?=(?:make|switch|change|put|hide|show|remove|add|bring|reset|turn|enable|use|set|go|clean|simplify|undo|restore|darken|lighten|paint)\b)/;
const WANT_WRAPPER =
  /^(?:i (?:want|need|'d like|would like)(?: you)? to|i (?:want|need|'d like|would like)|give me|let's|lets|go ahead and|just|please)\s+/;
const INFO_START =
  /^(?:what|why|how|when|where|who|whom|which|does|do|did|is|are|was|were|should|can i|could i|will it|would it|explain|describe|tell me|talk about|i wonder|i was wondering|i want to know|i'd like to know|do you know|did you know|if|because|while|since)\b/;
const IMPERATIVE_START =
  /^(?:make|switch|change|put|hide|show|remove|add|bring|reset|turn|enable|use|set|go|clean|simplify|undo|restore|darken|lighten|paint|back)\b/;
const NEGATION =
  /\b(?:don't|do not|dont|never)\b[^.!?;]{0,40}?\b(?:make|switch|change|put|hide|show|remove|add|bring|reset|turn|enable|use|set|clean|simplify|undo|restore|paint|dark|light|minimal|console|games|clutter|default|neon|forest|ocean|pastel|purple|blue|green|red|pink|orange|teal|yellow|compact|spacious|transparent|animations?|headers?|controls?)\b/;
const NEGATED_WANT =
  /\b(?:don't|do not|dont)\s+(?:want|need|like)\b[^.!?;]{0,30}?\b(?:dark|light|minimal|console|games|clutter|default|theme|layout|neon|forest|ocean|pastel|purple|blue|green|red|pink|orange|teal|yellow|compact|spacious|transparent)\b/;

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
    /\bnot (?:dark|light|minimal|console|neon|forest|ocean|pastel|purple|blue|green|red|pink|orange|teal|yellow|compact|spacious|transparent)\b/.test(refusalCheck) ||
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
    for (const re of rule.patterns) {
      const match = re.exec(text);
      if (!match) continue;
      if (rule.build) {
        const built = rule.build(match);
        return { ruleId: rule.id, action: built.action, summary: built.summary };
      }
      return {
        ruleId: rule.id,
        action: structuredClone(rule.action),
        summary: rule.summary
      };
    }
  }
  return null;
}


/**
 * Apply a customize-theme action: patch the current look. When the
 * current theme is a built-in, the result is cloned into the user's
 * own 'my-look' theme (built-ins are never overwritten); when it is
 * already a user theme, that theme is updated in place. The patch
 * goes through applyThemePatch, so only validated fields land.
 * `fontScaleDelta` is a restyle-only relative patch, resolved
 * against the current scale here (and clamped by applyThemePatch).
 */
function applyCustomizeTheme(action, themeManager) {
  const current = themeManager.getCurrentTheme();
  const patch = structuredClone(action.patch || {});
  if (action.color && COLOR_LOOKS[action.color]) {
    const look = COLOR_LOOKS[action.color];
    const currentIsLight =
      contrastRatio(current.colors.background, '#000000') >
      contrastRatio(current.colors.background, '#ffffff');
    const shade = action.shade || (currentIsLight ? 'light' : 'dark');
    const tint = look[shade];
    patch.colors = {
      ...(patch.colors || {}),
      accent: look.accent,
      background: tint.background,
      surface: tint.surface,
      border: tint.border
    };
    // Keep the user's text colors unless they would be unreadable
    // on the new background.
    if (contrastRatio(current.colors.text, tint.background) < 4.5) {
      patch.colors.text = shade === 'light' ? '#1e293b' : '#f8fafc';
    }
    if (contrastRatio(current.colors.muted, tint.background) < 4.5) {
      patch.colors.muted = shade === 'light' ? '#475569' : '#cbd5e1';
    }
    patch.background = {
      type: 'gradient',
      gradientFrom: tint.background,
      gradientTo: tint.gradientTo,
      gradientAngle: current.background?.gradientAngle ?? 135
    };
  }
  if (typeof patch.fontScaleDelta === 'number') {
    patch.fontScale = (current.fontScale ?? 1) + patch.fontScaleDelta;
    delete patch.fontScaleDelta;
  }
  const patched = applyThemePatch(current, patch);
  // Never mutate a built-in or an imported/user theme in place:
  // AI restyles always land in 'my-look' (updated in place only
  // when that is already the current theme), so the original
  // theme the user picked/imported stays untouched and re-appliable.
  const saved = current.id === 'my-look'
    ? themeManager.importTheme(patched)
    : themeManager.importTheme({
        ...patched,
        id: 'my-look',
        name: 'My Look',
        description: 'Your custom look, made by asking the AI.'
      });
  themeManager.applyTheme(saved.id);
  return saved;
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
        const panelWidgets = layoutManager.getLayout().widgets.filter((w) => w.id.startsWith('panel-'));
        const layout = layoutManager.reset();
        if (panelWidgets.length) {
          layoutManager.save({ ...layout, widgets: [...layout.widgets, ...panelWidgets.slice(0, Math.max(0, 20 - layout.widgets.length))] });
        }
        return { applied: true, summary: parsed.summary };
      }
      case 'customize-theme': {
        if (!themeManager) return { applied: false, reason: 'Themes are not available right now.' };
        const saved = applyCustomizeTheme(action, themeManager);
        return { applied: true, summary: parsed.summary, themeId: saved.id };
      }
      case 'layout-settings': {
        if (!layoutManager) return { applied: false, reason: 'Layout is not available right now.' };
        if (typeof layoutManager.updateSettings === 'function') {
          layoutManager.updateSettings(action.patch || {});
        } else {
          const layout = layoutManager.getLayout();
          layoutManager.save({
            ...layout,
            settings: { ...(layout.settings || {}), ...(action.patch || {}) }
          });
        }
        return { applied: true, summary: parsed.summary };
      }
      case 'widget-size': {
        if (!layoutManager) return { applied: false, reason: 'Layout is not available right now.' };
        const layout = layoutManager.getLayout();
        if (!layout.widgets.some((w) => w.id === action.widget)) {
          layoutManager.addWidget(action.widget, action.size);
        } else {
          layoutManager.resizeWidget(action.widget, action.size);
        }
        if (action.moveToFront) layoutManager.moveWidget(action.widget, 0);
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
