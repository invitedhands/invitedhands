/**
 * People go first. Whoever writes under an issue that they want to do it themselves gets it, and volunteers' AI leaves
 * it alone. GitHub lets nobody assign themselves without rights in the project, so a comment is how people say this.
 *
 * Anybody can write a comment, so a claim is worth little: it ends by itself, and a label that the maintainer puts on
 * later ends it for good. Only the maintainer can give an issue to somebody for longer, by assigning them.
 */

/** The words that our label and our issues tell people to use. They have to work, whatever else is understood. */
export const CLAIM_WORDS = "I'm on it";
const DAY = 24 * 60 * 60_000;
/** Many people start and never come back. After this time without a word the issue is free again. */
export const CLAIM_MS = 7 * DAY;
/** And after this time in any case. Otherwise a dot once a week would keep an issue for ever. */
export const LONGEST_CLAIM_MS = 28 * DAY;

export interface Comment {
  login: string | null;
  /** Null when unknown. Programs cannot take an issue. */
  is_bot: boolean | null;
  at: number;
  /** The Markdown. Leave out comments that somebody has hidden at GitHub. */
  text: string;
}
export interface Claim {
  login: string;
  /** When they first asked for this issue. Nothing that they write later makes a claim younger. */
  since: number;
}

const ISSUE = '(?:(?:it|this|that)(?: (?:one|issue|bug|task|ticket))?|the (?:issue|bug|task|ticket))';
/** "I work on this machine" is about something else, so only these may follow. */
const END =
  "(?=[^\\w']*$|[^\\w' ]| (?:and|as|asap|at|because|but|first|for|if|in|later|myself|next|now|on|over|please|right|since|so|soon|this|today|tomorrow|tonight|too|until|when|while|with)\\b)";
const WILL =
  "(?:i'll|i will|i'm going to|i am going to|i'm gonna|i'd (?:like|love|be happy) to|i would (?:like|love|be happy) to|i want to|i can|can i|could i|may i|let me|happy to)";
const MORE = "(?:(?!not\\b|never\\b)[\\w']+ ){0,2}";
const NOW = '(?:(?:just|already|currently|now|still) )?';
const TAKES: readonly RegExp[] = [
  /^[./](?:assign|take|claim)(?: me| this)?$/,
  /\b(?:assign|give) (?:(?:it|this)(?: issue| one)? )?to me\b|\bassign me\b/,
  new RegExp(`\\b(?:i'm|i am) ${NOW}on (?:it|this)${END}`),
  new RegExp(
    `\\b${WILL} ${MORE}(?:do|take|fix|handle|tackle|pick up|implement|work on|look into) ${ISSUE}${END}`,
  ),
  new RegExp(`\\b${WILL} ${MORE}give ${ISSUE} a (?:try|shot|go)\\b`),
  new RegExp(
    `\\b${WILL} ${MORE}(?:open|send|submit|make|create|prepare|write) a (?:pr|pull request|patch|fix)\\b`,
  ),
  new RegExp(
    `\\b(?:i'm|i am) ${NOW}(?:taking|doing|fixing|handling|tackling|picking up|implementing|working on) ${ISSUE}${END}`,
  ),
  new RegExp(`\\b(?:i've|i have|i) ${NOW}(?:started |start )?(?:working|work) on ${ISSUE}${END}`),
  new RegExp(`^${NOW}working on ${ISSUE}${END}(?!.*\\?$)`),
];
/** Before the words above these turn them around: "how can I fix this", "I don't think I can fix this". */
const TURNED = /\b(?:how|not|never|nobody|cannot|\w+n't)\b/;
const IF_FREE = /\bif (?:not|nobody|no one|no-one)\b[^,]*,?/;

const GIVES_BACK: readonly RegExp[] = [
  /^[./](?:unassign|unclaim|release|drop)(?: me| this)?$|\bunassign me\b/,
  /\bi(?:'m| am| have|'ve)? (?:no longer|not|stopped) (?:\w+ )?(?:working|doing|continuing)\b/,
  /\bi (?:can't|cannot|can not|won't|will not) (?:\w+ )?(?:work on|do|continue|finish)\b/,
  /\bi(?:'m| am| have|'ve)? (?:\w+ )?(?:give|gave|given|giving) (?:(?:it|this) )?(?:up|back)\b/,
  new RegExp(`\\bi(?:'m| am|'ll| will)? (?:drop|dropping) ${ISSUE}${END}`),
  /\b(?:someone|somebody|anyone|anybody)(?: else)? (?:can|may|should|could) (?:now )?(?:take|have|do)\b/,
  /\bfeel free to (?:take|pick|grab|work|do)\b|\bup for grabs\b/,
];
/** "I will not finish today" is no goodbye. */
const LATER = /\b(?:today|tonight|tomorrow|yet|until)\b/;

/** "/take" and "/drop". Nothing shorter says anything here, and a comment can have thousands of such lines. */
const SHORTEST = 5;

/**
 * One line for each sentence, without what they quote, without code, and without what GitHub does not show at once.
 * Nobody may take an issue with words that the maintainer cannot see.
 *
 * Anybody can write a comment, so no pattern may look for an end that is not there from every possible start. Each one
 * stops at the next beginning of the same kind.
 */
const readable = (text: string): string[] =>
  text
    .slice(0, 4000)
    .replace(/<!--[\s\S]*?(?:-->|$)|<details[\s\S]*?(?:<\/details>|$)/gi, ' ')
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, ' ')
    .replace(/!?\[([^[\]\n]*)\]\([^()\n]*\)/g, '$1')
    .split('\n')
    .filter((line) => !/^\s*(?:>|\[[^\]]*\]:|$)/.test(line))
    .join('\n')
    .replace(/<[^<>\n]*>|[*_~]+/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\S\n]+/g, ' ')
    .toLowerCase()
    .replace(/\bim\b/g, "i'm")
    .replace(/\bill (?=take|do|fix|work|open)/g, "i'll ")
    .split(/\n|(?<=[.!?;]) /)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= SHORTEST);

const takes = (sentence: string): boolean => {
  const free = sentence.replace(IF_FREE, '').trim();
  return TAKES.some((pattern) => {
    const at = free.search(pattern);
    return at >= 0 && !TURNED.test(free.slice(0, at));
  });
};
const givesBack = (sentence: string): boolean =>
  !LATER.test(sentence) && GIVES_BACK.some((pattern) => pattern.test(sentence));

/** Who wants to do this themselves, the first one first. Each person can ask for an issue once. */
export function claimsOf(comments: readonly Comment[], now: number): Claim[] {
  const people = new Map<string, { since: number; latest: number; gone: boolean }>();
  for (const { login, is_bot, at, text } of [...comments].sort((a, b) => a.at - b.at)) {
    if (login === null || is_bot !== false) continue;
    const said = readable(text);
    const known = people.get(login);
    // Whoever has asked and still writes is still there.
    if (known) {
      known.latest = at;
      known.gone ||= said.some(givesBack);
    } else if (said.some(takes)) people.set(login, { since: at, latest: at, gone: false });
  }
  return [...people]
    .filter(
      ([, { since, latest, gone }]) => !gone && latest > now - CLAIM_MS && since > now - LONGEST_CLAIM_MS,
    )
    .map(([login, { since }]) => ({ login, since }));
}
