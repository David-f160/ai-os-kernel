/**
 * Restyle intents — plain-words requests to change how the OS looks.
 *
 * This is a small local intent parser, not a model call: it runs
 * offline, never sends anything to the cloud, and only ever changes
 * the look of the dashboard (theme / layout). It returns null when the
 * message is not a restyle request, so normal chat passes through
 * untouched.
 *
 * Every rule below maps to an action the theme/layout system can
 * actually do: apply a built-in theme, move the games widget to the
 * front, hide/show widgets, or switch the layout style. If a request
 * asks for something we cannot do, the parser says so instead of
 * pretending.
 */

import { BUILTIN_THEMES } from './themes.js';

// Each rule: what the user said (regexes, case-insensitive) -> action.
// Order matters: more specific rules first.
const RULES = [
  {
    id: 'games-front',
    patterns: [
      /put (my )?games (on|at) the front/,
      /games (on|at) the front/,
      /show (my )?games (first|up front|on top)/,
      /games (first|up front)/,
      /make (it|this) (a )?game[- ]?(first|focused|front)/
    ],
    action: { type: 'games-front' },
    summary: 'Moved your games to the front of the screen.'
  },
  {
    id: 'hide-games',
    patterns: [/hide (the )?games/, /remove (the )?games/, /no games/],
    action: { type: 'hide-widget', widget: 'games' },
    summary: 'Hid the games row.'
  },
  {
    id: 'show-games',
    patterns: [/show (the )?games/, /bring (back )?(the )?games/, /add (the )?games/],
    action: { type: 'show-widget', widget: 'games' },
    summary: 'Put the games row back on the screen.'
  },
  {
    id: 'theme-dark',
    patterns: [
      /make it dark/,
      /dark (mode|theme)/,
      /switch to dark/,
      /make (it|this|everything) (darker|black)/
    ],
    action: { type: 'apply-theme', themeId: 'minimal-dark' },
    summary: 'Switched to the Minimal Dark theme.'
  },
  {
    id: 'theme-light',
    patterns: [
      /make it light/,
      /light (mode|theme)/,
      /switch to light/,
      /make (it|this|everything) (brighter|white)/
    ],
    action: { type: 'apply-theme', themeId: 'light' },
    summary: 'Switched to the Light theme.'
  },
  {
    id: 'theme-console',
    patterns: [
      /make it (look )?like a console/,
      /console (style|look|mode|layout)/,
      /game[- ]?tiles-first/,
      /big (game )?tiles/
    ],
    action: { type: 'apply-theme', themeId: 'console' },
    summary: 'Switched to the Console theme — big game tiles up front.'
  },
  {
    id: 'minimal',
    patterns: [
      /make it minimal/,
      /minimal(ist)? (look|style|layout)?/,
      /no clutter/,
      /clean (it )?up/,
      /simplify (it|this|the (screen|dashboard))/
    ],
    action: { type: 'apply-theme', themeId: 'minimal-dark' },
    summary: 'Switched to the Minimal Dark theme — clean and uncluttered.'
  },
  {
    id: 'reset',
    patterns: [/reset (the )?(layout|dashboard|look|theme)/, /back to (the )?default/, /undo (the )?customi[sz]ation/],
    action: { type: 'reset' },
    summary: 'Reset the dashboard to the default look and layout.'
  }
];

/**
 * Parse a chat message for a restyle request.
 * Returns { ruleId, action, summary } or null when it is not one.
 * The first matching rule wins; a message can carry one restyle action.
 */
export function parseRestyle(message) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const text = message.toLowerCase();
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
