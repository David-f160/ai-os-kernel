/**
 * Reported speech — "my friend told me to make it dark".
 *
 * The restyle and panel intent parsers run before normal chat, so a
 * command that is merely being *reported* (someone else said it,
 * wants it, or told the user to do it) must not restyle the
 * dashboard or build a panel. The user is talking about the request,
 * not issuing it; if they want it done they can say so directly
 * ("make it dark", "can you make it dark?"), which still parses.
 *
 * Input is the parsers' normalised text: lowercased, quotes already
 * stripped (quoted phrases are handled there). This guard catches
 * the unquoted reported forms:
 * - "my friend told me to make it dark"
 * - "she said make a panel with buttons for dark mode"
 * - "he wants me to reset the layout"
 * - "my mom asked me to hide the games"
 * - "someone suggested i make it minimal"
 * - "i was told to switch to light mode"
 * - "john told me to make it dark" (any name as subject)
 *
 * First-person issuance is NOT reported speech: "i told you to make
 * it dark" and "i want dark mode" are the user directing the OS.
 * A reporting verb with no third-party subject ("tell me a joke,
 * then make it dark" / "make it dark and tell me a joke") also
 * stays a direct request.
 */

// People who can be the subject of a reported request.
const PERSON_NOUN =
  String.raw`(?:friend|friends|mom|mother|dad|father|brother|sister|teacher|girlfriend|boyfriend|cousin|roommate|boss|coworker|co-worker|teammate|classmate|neighbor|neighbour|kid|kids|son|daughter|partner|wife|husband|grandma|grandmother|grandpa|grandfather|uncle|aunt|guy|girl|man|woman|person|people|chat|stream|video|article|post|website|app|ai|bot|assistant)`;
const REPORT_VERB =
  String.raw`(?:told|tells|telling|asked|asks|asking|wants|wanted|said|says|say|suggested|suggests|thinks|thought|reckons|insists|insisted|begged|ordered|demanded|reminded|keeps telling|kept telling)`;

const REPORTED_PATTERNS = [
  // Pronoun / indefinite subject: "she said…", "they want…",
  // "someone suggested…", "he keeps telling me…"
  new RegExp(
    String.raw`\b(?:he|she|they|someone|somebody|everyone|everybody|anyone|anybody)\s+(?:\w+ly\s+)?${REPORT_VERB}\b`
  ),
  // Possessive/article + person noun: "my friend told me…",
  // "the teacher said…", "a guy in chat wants…"
  new RegExp(
    String.raw`\b(?:my|his|her|their|our|the|a|an)\s+(?:\w+\s+)?${PERSON_NOUN}\s+(?:\w+ly\s+)?${REPORT_VERB}\b`
  ),
  // Any other subject (a name) with an explicit reported-command
  // shape: "john told me to…", "alex wants you to…",
  // "sam said i should…". First person is excluded — "i told you
  // to make it dark" is the user issuing the order themselves.
  /\b(?!i\b|we\b)\w+\s+(?:told|asked)\s+(?:me|us|you)\s+to\b/,
  /\b(?!i\b|we\b)\w+\s+(?:wants|wanted)\s+(?:me|us|you)\s+to\b/,
  /\b(?!i\b|we\b)\w+\s+(?:said|says)\s+(?:to|that|i should|you should|we should)\b/,
  // Passive: "i was told to…", "we got told to…", "been told to…"
  /\b(?:i|we)\s+(?:was|were|got|have been|'ve been|am being|are being)\s+told\b/,
  /\bbeen told to\b/,
  // Attribution lead-in: "according to my friend, make it dark"
  /\baccording to\b/
];

/**
 * True when normalised (lowercase, quote-stripped) text frames its
 * command as reported speech from someone else.
 */
export function isReportedSpeech(text) {
  if (typeof text !== 'string' || !text) return false;
  return REPORTED_PATTERNS.some((re) => re.test(text));
}

export default isReportedSpeech;
