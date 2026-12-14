/**
 * Command intents — deterministic mapping from the user's own
 * words (typed chat or a voice transcript) to allowlisted command
 * ids. Model output NEVER selects commands; only this parser,
 * running over the user's message, may.
 *
 * Same false-positive discipline as restyle.js / panel-intent.js,
 * because this runs before normal chat and some of these commands
 * shut the computer down:
 * - Reported speech ("my friend told me to shut down") is chat.
 * - Negations ("don't shut down", "never lock my screen") are chat.
 * - Info questions ("does shutdown save power?", "how do I lock
 *   my screen?") are chat. Request questions ("can you lock my
 *   screen?") still work, as do the two status questions that are
 *   commands by shape: "what wifi networks are there?" and
 *   "how is my computer?".
 * - Quoted phrases are stripped before matching.
 * - Game launches resolve against the scanned games list only.
 *   "launch <something>" that is not a scanned game is refused
 *   honestly instead of guessed at; ordinary "open <thing>"
 *   chat ("open my downloads") stays chat.
 *
 * Returns { commandId, args } for a command, { refused: message }
 * for a recognised-but-impossible launch, or null for chat.
 */

import { isReportedSpeech } from '../ui/reported-speech.js';

const GREETING = /^(?:hey|hi|hello|yo|ok|okay|please|thanks|thank you)(?:\s+muse)?[,!.\s]+/;
const REQUEST_QUESTION =
  /^(?:can|could|will|would) (?:you|we)(?: please)? (?=(?:open|launch|start|play|pause|resume|lock|shut|shutdown|restart|reboot|sleep|scan|show|check|put|turn|skip|connect|remind|set|delete|remove|cancel|mute|unmute)\b)/;
const WANT_WRAPPER =
  /^(?:i (?:want|need|'d like|would like)(?: you)? to|i (?:want|need|'d like|would like)|let's|lets|go ahead and|just|please)\s+/;
const INFO_START =
  /^(?:what|why|how|when|where|who|whom|which|does|do|did|is|are|was|were|should|can i|could i|will it|would it|explain|describe|tell me|talk about|i wonder|i was wondering|i want to know|i'd like to know|do you know|did you know|if|because|while|since)\b/;
// Status questions that ARE the command (checked before INFO_START).
const WIFI_QUESTION =
  /^(?:what|which|show me|list)(?: are)? (?:the |my )?(?:wifi|wi-fi|wireless)(?: networks?| connections?)?(?: (?:are )?(?:there|around|nearby|available))?\??$/;
const STATUS_QUESTION =
  /^(?:how is|how's|hows) (?:my |the )?(?:computer|pc|system|machine)(?: doing)?\??$/;
const PLAYING_QUESTION =
  /^(?:what(?:'s| is) (?:playing|this song|the song)|what song is (?:this|playing))\??$/;
const REMINDERS_QUESTION =
  /^(?:what(?:'s| is| are)? (?:my |the )?reminders?|show (?:me )?(?:my |the )?reminders?|list (?:my |the )?reminders?)\??$/;
const NEGATION =
  /\b(?:don't|do not|dont|never|stop)\b[^.!?;]{0,40}?\b(?:shut|shutdown|restart|reboot|sleep|lock|open|launch|start|play|pause|scan|connect|turn off|remind|delete|remove|cancel|mute|unmute)\b/;
const NEGATED_WANT =
  /\b(?:don't|do not|dont)\s+(?:want|need)\b[^.!?;]{0,40}?\b(?:shut|shutdown|restart|reboot|sleep|lock|music|wifi|reminder|timer)\b/;

const PC = String.raw`(?:my |the |this )?(?:computer|pc|machine|system)`;
const END = String.raw`(?:\s+please)?\s*[.!]*\s*$`;

// Ordered: specific / dangerous shapes first, generic launch last.
const RULES = [
  // Power — always needs confirmation downstream, and the power
  // category is off by default, so a match here still cannot run
  // anything on its own.
  { re: new RegExp(String.raw`^(?:shut ?down|power off|turn off) ${PC}${END}`), commandId: 'power-shutdown' },
  { re: /^(?:shut ?down|shutdown)$/, commandId: 'power-shutdown' },
  { re: new RegExp(String.raw`^(?:restart|reboot) ${PC}${END}`), commandId: 'power-restart' },
  { re: /^(?:restart|reboot)$/, commandId: 'power-restart' },
  { re: new RegExp(String.raw`^(?:put ${PC} to sleep|sleep ${PC})${END}`), commandId: 'power-sleep' },
  // Lock screen.
  { re: new RegExp(String.raw`^lock (?:my |the |this )?(?:computer|pc|screen|machine)${END}`), commandId: 'lock-screen' },
  { re: /^lock (?:it|the screen)$/, commandId: 'lock-screen' },
  // System actions.
  { re: new RegExp(String.raw`^(?:open|launch|start) (?:the |my )?calculator(?: app)?${END}`), commandId: 'open-calculator' },
  { re: new RegExp(String.raw`^(?:open|launch|start) (?:the |my )?(?:file manager|files app|files|explorer|finder)${END}`), commandId: 'open-file-manager' },
  { re: new RegExp(String.raw`^(?:open|launch|start) (?:the |my )?(?:web )?browser${END}`), commandId: 'open-browser' },
  { re: new RegExp(String.raw`^(?:open|launch|start) (?:the |my )?terminal${END}`), commandId: 'open-terminal' },
  // Music (browser-side playback via clientAction).
  { re: new RegExp(String.raw`^(?:play|resume|unpause)(?: the| some| my)? music${END}`), commandId: 'music-play' },
  { re: /^(?:play|resume)$/, commandId: 'music-play' },
  { re: new RegExp(String.raw`^(?:pause|stop|turn off)(?: the| my)? music${END}`), commandId: 'music-pause' },
  { re: /^pause$/, commandId: 'music-pause' },
  { re: new RegExp(String.raw`^(?:next|skip)(?: song| track)?${END}`), commandId: 'music-next' },
  { re: new RegExp(String.raw`^(?:previous|prev|last)(?: song| track)${END}`), commandId: 'music-previous' },
  // Music volume / status (dashboard player only, never OS volume).
  { re: /^(?:what is playing|what's playing)$/, commandId: 'music-status' },
  { re: new RegExp(String.raw`^(?:turn (?:the )?(?:music )?volume up|volume up|louder)${END}`), commandId: 'music-volume', args: { action: 'up' } },
  { re: new RegExp(String.raw`^(?:turn (?:the )?(?:music )?volume down|volume down|quieter)${END}`), commandId: 'music-volume', args: { action: 'down' } },
  { re: new RegExp(String.raw`^(?:mute|silence)(?: the)?(?: music| player)?${END}`), commandId: 'music-volume', args: { action: 'mute' } },
  { re: new RegExp(String.raw`^unmute(?: the)?(?: music| player)?${END}`), commandId: 'music-volume', args: { action: 'unmute' } },
  // Reminders list (creation/deletion parsed below with args).
  { re: /^list reminders$/, commandId: 'reminder-list' },
  // WiFi scan / status.
  { re: new RegExp(String.raw`^(?:scan|search|look)(?: for)? (?:wifi|wi-fi|wireless)(?: networks?)?${END}`), commandId: 'wifi-scan' },
  { re: new RegExp(String.raw`^(?:show|list)(?: me)? (?:the )?(?:wifi|wi-fi|wireless)(?: networks?)?${END}`), commandId: 'wifi-scan' },
  { re: new RegExp(String.raw`^(?:wifi|wi-fi) (?:status|connection)${END}`), commandId: 'wifi-status' },
  { re: new RegExp(String.raw`^(?:am i|are we) connected(?: to (?:wifi|wi-fi))?\??$`), commandId: 'wifi-status' },
  // System status.
  { re: new RegExp(String.raw`^(?:system|computer|pc) (?:status|info|information)${END}`), commandId: 'system-status' },
  { re: new RegExp(String.raw`^check (?:my |the )?(?:computer|pc|system)(?: status)?${END}`), commandId: 'system-status' },
  { re: new RegExp(String.raw`^(?:show|scan)(?: me)? (?:my |the )?games${END}`), commandId: 'scan-games' }
];

// Objects of "open/launch X" that are ordinary chat, not app names.
const GENERIC_OPEN_OBJECTS = new Set([
  'my downloads', 'downloads', 'my documents', 'documents', 'my files',
  'settings', 'the settings', 'a file', 'the file', 'a folder',
  'the folder', 'a document', 'the document', 'a website', 'the website',
  'a link', 'the link', 'a tab', 'a window', 'the window', 'a book',
  'my email', 'email', 'a song', 'the song', 'a video', 'youtube',
  'google', 'the dashboard', 'dashboard', 'the door', 'my heart',
  'games', 'the games', 'music', 'the music', 'wifi', 'the wifi'
]);

function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(?:the|my) /, '');
}

/** Resolve a spoken game name against the scanned list only. */
export function resolveGame(name, games) {
  const wanted = normalizeName(name);
  if (!wanted || !Array.isArray(games)) return null;
  return games.find((g) =>
    normalizeName(g.name) === wanted ||
    normalizeName(g.id) === wanted ||
    g.id === wanted.replace(/\s+/g, '-')
  ) || null;
}

/**
 * Normalise a message for matching, or return null when it is
 * chat/discussion rather than a command. Mirrors restyle.js.
 */
function commandText(message) {
  let text = message
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  // A quoted negation/attribution must not be stripped into a
  // command: i "don't" want to play music / "he said" shut down
  // are discussion, not instructions.
  const quotedSpans = text.match(/"[^"]*"|“[^”]*”|(^|\s)'[^']+'/g) || [];
  if (quotedSpans.some((span) => /\b(?:don't|do not|dont|never|not|said|says|told|asked|wants|wanted)\b/.test(span))) {
    return null;
  }
  text = text
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    .replace(/(^|\s)'[^']+'/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  if (isReportedSpeech(text)) return null;

  while (GREETING.test(text)) text = text.replace(GREETING, '').trim();
  text = text.replace(/^(?:when you (?:get a chance|can)|if you (?:can|could))[, ]+/, '');

  const isRequestQuestion = REQUEST_QUESTION.test(text);
  if (isRequestQuestion) {
    text = text.replace(/^(?:can|could|will|would) (?:you|we)(?: please)?\s+/, '');
  }

  // The two status questions that are commands by shape.
  if (WIFI_QUESTION.test(text)) return 'scan wifi';
  if (STATUS_QUESTION.test(text)) return 'system status';
  if (PLAYING_QUESTION.test(text)) return 'what is playing';
  if (REMINDERS_QUESTION.test(text)) return 'list reminders';

  if (INFO_START.test(text)) return null;

  while (WANT_WRAPPER.test(text)) text = text.replace(WANT_WRAPPER, '').trim();
  while (GREETING.test(text)) text = text.replace(GREETING, '').trim();
  if (!text || INFO_START.test(text)) return null;

  // A trailing "?" is only a request when shaped like one
  // ("can you lock my screen?", "lock my screen?").
  const imperativeStart =
    /^(?:open|launch|start|play|pause|resume|lock|shut|shutdown|restart|reboot|sleep|scan|show|check|put|turn|skip|connect|next|previous|remind|set|delete|remove|cancel|mute|unmute|volume)\b/;
  if (text.endsWith('?') && !isRequestQuestion && !imperativeStart.test(text)) {
    return null;
  }
  text = text.replace(/\?+$/, '').trim();

  const refusalCheck = text
    .replace(/\bnever mind\b/g, ' ')
    .replace(/\bdon't worry\b/g, ' ')
    .replace(/\bno worries\b/g, ' ');
  if (NEGATION.test(refusalCheck) || NEGATED_WANT.test(refusalCheck)) return null;

  return text;
}

const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40,
  fortyfive: 45, 'forty-five': 45, sixty: 60, ninety: 90
};
const UNIT_MS = {
  second: 1000, seconds: 1000, sec: 1000, secs: 1000,
  minute: 60000, minutes: 60000, min: 60000, mins: 60000,
  hour: 3600000, hours: 3600000, hr: 3600000, hrs: 3600000,
  day: 86400000, days: 86400000,
  week: 604800000, weeks: 604800000
};

function delayMsFrom(amountText, unitText) {
  const amount = /^\d+(?:\.\d+)?$/.test(amountText)
    ? Number(amountText)
    : NUMBER_WORDS[amountText];
  const unit = UNIT_MS[unitText];
  if (!amount || !unit || amount <= 0) return null;
  const delayMs = Math.round(amount * unit);
  if (delayMs <= 0 || delayMs > 365 * 24 * 60 * 60 * 1000) return null;
  return delayMs;
}

/**
 * Reminder/timer creation shapes:
 *   "remind me in 10 minutes to call mom"
 *   "remind me to call mom in 10 minutes"
 *   "set a timer for 5 minutes" / "timer for 5 minutes"
 *   "set a reminder in 2 hours to stretch"
 * Returns { commandId, args } or null (chat). Relative delays
 * only — no calendar guessing, no external service.
 */
function parseReminderCreate(text) {
  const amount = String.raw`(\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty-five|forty|sixty|ninety)`;
  const unit = String.raw`(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)`;
  let match = text.match(new RegExp(
    String.raw`^(?:remind me|set (?:a |an )?reminder)(?: in ${amount} ${unit})? to (.+?)(?: in ${amount} ${unit})?(?: please)?$`
  ));
  if (match) {
    const [, amount1, unit1, reminderText, amount2, unit2] = match;
    const delayMs = delayMsFrom(amount1 || amount2, unit1 || unit2);
    const clean = reminderText.trim();
    if (delayMs && clean && clean.length <= 200) {
      return { commandId: 'reminder-create', args: { text: clean, delayMs } };
    }
    return null;
  }
  match = text.match(new RegExp(
    String.raw`^(?:set (?:a |an )?timer|timer) for ${amount} ${unit}(?: to (.+?))?(?: please)?$`
  ));
  if (match) {
    const [, amountText, unitText, timerText] = match;
    const delayMs = delayMsFrom(amountText, unitText);
    if (!delayMs) return null;
    const clean = (timerText || 'Timer done').trim();
    if (!clean || clean.length > 200) return null;
    return { commandId: 'reminder-create', args: { text: clean, delayMs } };
  }
  return null;
}

/** Resolve a spoken track title against the scanned library only. */
export function resolveTrack(name, tracks) {
  const wanted = normalizeName(name);
  if (!wanted || !Array.isArray(tracks)) return null;
  const matches = tracks.filter((t) => normalizeName(t.title) === wanted);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Parse a chat/voice message for a command.
 * options.games: last scanned games [{id, name}] for launch
 * resolution. Returns { commandId, args } | { refused } | null.
 */
export function parseCommandIntent(message, options = {}) {
  if (typeof message !== 'string' || !message.trim()) return null;
  const text = commandText(message);
  if (!text) return null;

  for (const rule of RULES) {
    if (rule.re.test(text)) return { commandId: rule.commandId, args: { ...(rule.args || {}) } };
  }

  // Set player volume to an exact percent.
  const volumeSet = text.match(
    /^(?:set )?(?:the )?(?:music )?volume (?:to )?(\d{1,3})(?: percent|%)?(?: please)?$/
  );
  if (volumeSet) {
    const percent = Number(volumeSet[1]);
    if (percent >= 0 && percent <= 100) {
      return { commandId: 'music-volume', args: { percent } };
    }
    return { commandId: 'music-volume', refused: 'Music volume must be from 0 to 100 percent — nothing was changed.' };
  }

  // Reminders / timers.
  const reminderCreate = parseReminderCreate(text);
  if (reminderCreate) return reminderCreate;
  const reminderDelete = text.match(
    /^(?:delete|remove|cancel) (?:my |the )?reminder(?: to| for|:)? (.+?)(?: please)?$/
  );
  if (reminderDelete) {
    const wanted = normalizeName(reminderDelete[1]);
    const matches = (options.reminders || []).filter(
      (r) => !r.done && normalizeName(r.text) === wanted
    );
    if (matches.length === 1) {
      return { commandId: 'reminder-delete', args: { reminderId: matches[0].id } };
    }
    if (matches.length > 1) {
      return {
        commandId: 'reminder-delete',
        refused: 'More than one reminder matches that — delete the right one in the Reminders widget. Nothing was deleted.'
      };
    }
    return {
      commandId: 'reminder-delete',
      refused: 'I could not find a reminder with that exact text — check the Reminders widget. Nothing was deleted.'
    };
  }

  // Play a scanned track by exact title (before game launch, so
  // "play <song>" wins over "play <game>" only on an exact title).
  const playTrack = text.match(/^play (?:the )?(?:song |track )?(.+?)(?: please)?$/);
  if (playTrack && Array.isArray(options.tracks) && options.tracks.length) {
    const track = resolveTrack(playTrack[1].trim(), options.tracks);
    if (track) return { commandId: 'music-play', args: { trackId: track.id } };
  }

  // WiFi connect: "connect to <ssid>". The registry precheck
  // refuses secured/vanished networks and confirmation is always
  // required, so a loose name here still cannot connect anything
  // on its own. SSID case is recovered from the scan server-side.
  const connect = text.match(/^connect to (?:the )?(?:wifi |wi-fi )?(?:network )?(.+?)(?: wifi| wi-fi| network)?(?: please)?$/);
  if (connect) {
    const ssid = connect[1].trim();
    const generic = new Set([
      'internet', 'the internet', 'wifi', 'wi-fi', 'my phone', 'a network',
      'the network', 'my computer', 'bluetooth'
    ]);
    if (ssid && ssid.length <= 32 && !generic.has(ssid)) {
      return { commandId: 'wifi-connect', args: { ssid } };
    }
    return null;
  }

  // Launch a scanned game/app: "open/launch/start/play <name>".
  const launch = text.match(/^(open|launch|start|play) (?:the game |game )?(.+?)(?: please)?$/);
  if (launch) {
    const [, verb, rawName] = launch;
    const name = rawName.trim();
    // "play music" etc. already matched above; a bare generic
    // object is chat, not a failed launch.
    if (GENERIC_OPEN_OBJECTS.has(name) || GENERIC_OPEN_OBJECTS.has(`the ${name}`)) return null;
    const game = resolveGame(name, options.games);
    if (game) return { commandId: 'launch-game', args: { gameId: game.id } };
    // Only refuse honestly when the shape is clearly a launch
    // request: launch/start verbs, an explicit "game", or a short
    // name after open/play. Longer "open ..." sentences are chat.
    const explicitGame = /\bgame\b/.test(text);
    if (verb === 'launch' || explicitGame ||
        ((verb === 'open' || verb === 'play') && name.split(/\s+/).length <= 3)) {
      const known = (options.games || []).map((g) => g.name).filter(Boolean);
      return {
        refused:
          `I can only launch games and apps from a scan of this computer, and "${name}" is not in the scan` +
          (known.length ? ` (found: ${known.join(', ')})` : ' (no games found yet)') +
          '. Nothing was launched.'
      };
    }
    return null;
  }

  return null;
}

export default parseCommandIntent;
