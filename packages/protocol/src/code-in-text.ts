import { DigestSchema } from './primitives.ts';
import { oneLine } from './text.ts';

/** Finds our code in the description of a pull request, whatever somebody did to the text around it. */

/** Stands in front of the code. Our own texts never let a volunteer write a complete digest. */
export const CODE_LABEL = 'Verification code: ';
const LABEL_LETTERS = 'verificationcode';
/** Stands in front of the fingerprint of the evidence. Whoever keeps the evidence cannot write in the pull request. */
export const EVIDENCE_LABEL = 'Fingerprint of the evidence, so that nobody can change it later: ';
const NAMED_EVIDENCE = new RegExp(`${EVIDENCE_LABEL}\\s*(sha256:[0-9a-f]{64})(?![0-9a-f])`, 'g');
/** The fingerprints of evidence that a description names. Ours names one. */
export const namedEvidence = (body: string): string[] => [
  ...new Set([...asShown(body).matchAll(NAMED_EVIDENCE)].map(([, digest]) => digest!)),
];

/** Entities and markup, resolved the way a browser shows them. Characters that nobody sees are dropped. */
function asShown(markdown: string): string {
  return markdown
    .replace(/<[^<>]*>/g, '')
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|[a-z]{2,10});/gi, (_, decimal?: string, hex?: string) => {
      const point = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : 0x20;
      return point <= 0x10ffff ? String.fromCodePoint(point) : ' ';
    })
    .replace(/[`*_~\\\p{Default_Ignorable_Code_Point}]/gu, '')
    .normalize('NFKC');
}

/**
 * Whether these words say "verification code" to a person. Markup, spaces and line breaks do not matter, and a letter
 * of another alphabet stands for any letter: a look-alike must be found and refused, not overlooked. Only some of the
 * letters have look-alikes, so a sentence that is really in another alphabet is not mistaken for it.
 */
function endsWithLabel(text: string): boolean {
  const end = [...text.slice(-LABEL_LETTERS.length)];
  const same = end.filter((letter, index) => letter === LABEL_LETTERS[index]).length;
  const foreign = end.filter((letter) => letter === '?').length;
  return end.length === LABEL_LETTERS.length && same + foreign === end.length && same >= 5;
}

const lettersOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/[^a-z0-9]/g, '?')
    .replace(/sha256$/, '');

function saysCode(before: string): boolean {
  if (endsWithLabel(lettersOf(before))) return true;
  // "Verification code for this change: …". An address or another sentence in between is about something else.
  const near = lettersOf(before.split(/[@/.;]|\n\s*\n/).at(-1)!);
  for (let more = 1; more <= 30 && more < near.length; more++)
    if (endsWithLabel(near.slice(0, -more))) return true;
  return false;
}

const LETTER = '[\\p{L}\\p{N}]';
/** The beginning of something that could be a code: the name of the method, or many letters in one piece. */
const CODE_START = new RegExp(`sha-?256|(?<!${LETTER})(?=${LETTER}{16})`, 'giu');
const COMPLETE = new RegExp(`^(?:sha-?256)?[\\s:=-]*[0-9a-f]{64}(?!${LETTER})`, 'iu');
const LIKE_A_CODE = new RegExp(`^(sha-?256)?[\\s:=-]*(${LETTER}(?:[\\s:._-]?${LETTER}){15,100})`, 'iu');

/** Whether these words announce something. Many texts mention a verification code that is not one of ours. */
function introduces(before: string): boolean {
  const line = before.split('\n').findLast((entry) => /[\p{L}\p{N}:]/u.test(entry)) ?? '';
  return /:/.test(line.normalize('NFKC'));
}

/**
 * What stands behind the label and looks like a code but is none, or null: a digit too few or too many, spaces in
 * between, a letter of another alphabet. It has to be reported, because a reader would take it for a code.
 */
function damagedCode(text: string): string | null {
  for (const { index } of text.matchAll(CODE_START)) {
    const rest = text.slice(index, index + 250);
    const [, method, code = ''] = LIKE_A_CODE.exec(rest) ?? [];
    const letters = [...code].filter((letter) => /[\p{L}\p{N}]/u.test(letter));
    const hexadecimal = letters.filter((letter) => /[0-9a-f]/i.test(letter)).length;
    // Words are mostly made of other letters and hold no numbers.
    if (hexadecimal < 16 || hexadecimal < letters.length * 0.8 || !/\d.*\d.*\d/s.test(code)) continue;
    if (COMPLETE.test(rest)) continue;
    // Without the name of the method it can be a checksum or the number of a commit, which have these lengths. With
    // another length only the label itself may stand before it.
    if (!method && /^(?:[0-9a-f]{32}|[0-9a-f]{40})$/i.test(code)) continue;
    const before = text.slice(Math.max(0, index - 120), index);
    if (introduces(before) && (method ? saysCode(before) : endsWithLabel(lettersOf(before))))
      return oneLine(code);
  }
  return null;
}

/**
 * The codes in a pull request description. More than one means that somebody edited it. One that is damaged is listed
 * as it stands there, and no code that was ever issued looks like that.
 */
export function verificationCodes(body: string): string[] {
  const codes = new Set<string>();
  const text = asShown(body);
  const damaged = damagedCode(text);
  if (damaged !== null) codes.add(damaged);
  for (const { 0: digits, index } of text.matchAll(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi))
    if (saysCode(text.slice(Math.max(0, index - 120), index))) codes.add(`sha256:${digits.toLowerCase()}`);
  return [...codes];
}

/** Whether it is a complete code. A damaged one must not be looked up. */
export const isCompleteCode = (code: string): boolean => DigestSchema.safeParse(code).success;

/** The one code in a pull request description, or null. */
export function verificationCode(body: string): string | null {
  const [code, second] = verificationCodes(body);
  return code !== undefined && second === undefined && isCompleteCode(code) ? code : null;
}
