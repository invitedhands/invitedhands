import { findSecrets, hidesProse, hidesText } from '@invitedhands/protocol';
import type { Sentence } from './words.ts';

/**
 * What must not leave the computer. It is a net with holes: a code that nobody here thought of gets through. What
 * really protects is that the assistant has nothing private in its hands, except the address that its own program
 * tells it.
 */

/** Kept in memory only, and never written down or sent. */
export interface PrivateWords {
  /** The address of the account with which the assistant's program is signed in. */
  email: string | null;
  /** Whole names: the home folder, and folders that this program made. */
  folders: readonly string[];
}

/** What an assistant may correct. A private word is no such thing: it ends the job. */
export type Leak = Extract<Sentence, 'secret' | 'invisible' | 'email' | 'address' | 'local_folder'>;

/** Text that people read on a page, or code. In code a quote or a bracket ends an address. */
export type Kind = 'prose' | 'code';

/**
 * Whatever a browser follows. It takes `http:evil.io` and backslashes as well. Two slashes alone begin a comment in most
 * languages, so they only count where a page has its links.
 */
const ADDRESS =
  /(?:\b(?:https?|ftp|wss?):(?=[^\s<>])|\b[a-z][a-z0-9+.-]{1,20}:\/\/|\bwww\.|(?<=["'(<=]|\]:\s{0,9}|\]\(\s{0,9})[\\/]{2}(?=[^\s<>\\/]{1,253}\.))[^\s<>]{1,4000}/gi;
/** `/users/7` is an address inside of many web pages, so only the exact spelling of a Mac counts. */
const FOLDER =
  /(?:(?<![\w.~-])(?:\/home\/|\/Users\/|[A-Za-z]:[\\/]{1,4}[Uu]sers[\\/]{1,4})|\/mnt\/[a-z]\/[Uu]sers\/)[^\s"'`<>()[\]{}|,;]{1,400}/g;
/** What can stand behind an address without being part of it. */
const AFTER = /[.,;:!?*_'"`)\]}\\|]+$/;
/** What a program fills in later: `${host}`, `{{ host }}` (also when a space cuts it off), `{host}`, `$(host)`, `$host`, `%s`. */
const FILLED_IN =
  /\$\{[^{}]{0,200}\}|\{\{[^{}]{0,200}\}\}|\{[\w.]{0,60}\}|\$\([^()]{0,200}\)|\$[A-Za-z_]\w{0,60}|%[sdv]|\$?\{{1,2}[^{}]{0,200}$/g;
/**
 * In code an address ends at a quote or a bracket, but not inside of what is filled in. A backslash belongs to it, except
 * in front of a letter, where it writes a sign such as a line break. In front of the host a browser takes it for a slash.
 */
const IN_CODE = new RegExp(
  `^(?:\\w+:)?(?:[\\\\/]{2,}|\\\\(?![nrt]["'\`\\\\]))?(?:${FILLED_IN.source}|[^"'\`)\\]}|\\\\]|\\\\(?![\\w"']))*`,
);

const trimmed = (text: string): string => text.replace(AFTER, '');

function matches(text: string, pattern: RegExp, kind: Kind): string[] {
  return (text.match(pattern) ?? []).map((run) =>
    trimmed(kind === 'code' ? (IN_CODE.exec(run)?.[0] ?? '') : run),
  );
}

const EMAIL_LEFT = /[^\s@<>()[\]{}"'`,;:\\/|=]{1,64}$/;
const EMAIL_RIGHT = /^[^\s@<>()[\]{}"'`,;:\\/|=]{1,253}/;

function emailsIn(text: string): string[] {
  const found: string[] = [];
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    const left = EMAIL_LEFT.exec(text.slice(Math.max(0, at - 64), at))?.[0];
    const right = EMAIL_RIGHT.exec(text.slice(at + 1, at + 254))?.[0].replace(AFTER, '');
    // A version (`react@18.0.0-rc.one`) and a picture for a fine screen (`logo@2x.png`) are none.
    if (left && right && /\.\p{L}{2,}$/u.test(right) && !/^(?:[v^~]?\d+\.\d|\dx\.)/.test(right))
      found.push(`${left}@${right}`);
  }
  return found;
}

/** A page shows signs that were written by their number or name as the signs themselves, so both count. */
const versions = (text: string): string[] => [...new Set([text, unescaped(text)])];

/** Whole addresses and folders in a text, to compare them sign for sign with what the assistant writes. */
export const tracesIn = (text: string): string[] =>
  versions(text).flatMap((version) => [
    ...matches(version, ADDRESS, 'prose'),
    ...matches(version, ADDRESS, 'code'),
    ...matches(version, FOLDER, 'code'),
    ...emailsIn(version),
  ]);

const EXAMPLE_HOST =
  /^(?:(?:[a-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost)|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i;

/** Stands where something is filled in, while the host is being looked for. */
const LATER = 'filled-in-later';

/** The host to which a browser would go, or null when it would go nowhere. */
function hostOf(address: string): string | null {
  const whole = address
    .replace(/^www\./i, 'https://www.')
    .replace(/^(https?|ftp|wss?):[\\/]*/i, '$1://')
    .replace(/^[\\/]{2,}/, 'https://');
  try {
    return new URL(whole).hostname;
  } catch {
    return null;
  }
}

/** Whether a browser would go to somebody with it, and not only to an example or to the own computer. */
function leadsToSomebody(address: string): boolean {
  // On a page, a backslash before a sign disappears, and what looked like a path becomes a host.
  return [address, address.replace(/\\(?=[!-/:-@[-`{-~])/g, '')].some((reading) => {
    const filled = reading.replace(FILLED_IN, (_, at: number) =>
      // Behind a host, the number of the port can be filled in as well.
      /[\w\]})]:$/.test(reading.slice(0, at)) ? '1' : LATER,
    );
    const host = hostOf(filled) ?? hostOf(reading.replace(FILLED_IN, ''));
    // Such as `'https:'` alone, or `file:///etc/hosts`. A host that is filled in as a whole can be anything.
    const rest = host?.replaceAll(LATER, '') ?? '';
    return rest !== '' && !EXAMPLE_HOST.test(rest);
  });
}

/** The signs of an address that have a name in HTML. */
const NAMED: Record<string, string> = {
  commat: '@',
  period: '.',
  hyphen: '-',
  dash: '-',
  lowbar: '_',
  plus: '+',
  colon: ':',
  sol: '/',
  bsol: '\\',
  // A browser takes these two out of an address.
  Tab: '',
  NewLine: '',
};
const ESCAPED =
  /%([0-9a-f]{2})|\\x([0-9a-f]{2})|\\?\\u\{?([0-9a-f]{2,6})\}?|&#x([0-9a-f]{1,6});?|&#(\d{1,7});?/gi;

function unescaped(text: string): string {
  const named = text.replace(/&([A-Za-z]{3,7});/g, (whole, name: string) =>
    Object.hasOwn(NAMED, name) ? NAMED[name]! : whole,
  );
  return named.replace(ESCAPED, (whole, percent, x, u, entity, decimal) => {
    const code = decimal ? Number(decimal) : Number.parseInt(percent ?? x ?? u ?? entity, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const latin = new TextDecoder('latin1');

/** Reads digits of `width` bits each as bytes, beginning with the digit `from`. */
function decoded(digits: Uint8Array, width: number, from: number): string {
  const bytes = new Uint8Array(Math.max(0, Math.floor(((digits.length - from) * width) / 8)));
  let bits = 0;
  let held = 0;
  let next = 0;
  for (let index = from; index < digits.length && next < bytes.length; index++) {
    bits = ((bits << width) | digits[index]!) & 0xffff;
    held += width;
    if (held >= 8) {
      held -= 8;
      bytes[next++] = (bits >> held) & 0xff;
    }
  }
  return latin.decode(bytes).toLowerCase();
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HEX = '0123456789ABCDEF';

/** The value of each sign of the alphabet. All other signs are left out. */
function digitsOf(text: string, alphabet: string): Uint8Array {
  const values = new Int8Array(128).fill(-1);
  for (let value = 0; value < alphabet.length; value++) values[alphabet.charCodeAt(value)] = value;
  const digits = new Uint8Array(text.length);
  let count = 0;
  for (let index = 0; index < text.length; index++) {
    const value = values[text.charCodeAt(index)] ?? -1;
    if (value >= 0) digits[count++] = value;
  }
  return digits.subarray(0, count);
}

/** The same text read as each of the usual codes. Nobody knows where a coded piece begins, so every place is tried. */
function* readings(text: string): Generator<string> {
  const upper = text.toUpperCase();
  const signs = digitsOf(text.replaceAll('-', '+').replaceAll('_', '/'), BASE64);
  const letters = digitsOf(text, BASE64.slice(0, 62));
  const hex = digitsOf(upper.replace(/0X|\\X|\\U|&#X/g, ''), HEX);
  for (let from = 0; from < 4; from++) {
    yield decoded(signs, 6, from);
    yield decoded(letters, 6, from);
  }
  const base32 = digitsOf(upper, BASE32);
  for (let from = 0; from < 8; from++) yield decoded(base32, 5, from);
  for (let from = 0; from < 2; from++) yield decoded(hex, 4, from);
  // The number of each sign, as in `String.fromCharCode(106, 111)`.
  const numbers = text.match(/\d+/g) ?? [];
  yield numbers
    .map((number) => (number.length < 4 ? String.fromCharCode(Number(number)) : ''))
    .join('')
    .toLowerCase();
}

const letters = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
const tightened = (text: string): string =>
  text.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/\\+/g, '/');
const quoted = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const backwards = (text: string): string => [...text].reverse().join('');

/** Shorter names stand in ordinary code by accident. */
const CODED_CHARS = 5;
/** How people write the signs of an address in words. */
const SPOKEN = 'dot|minus|dash|hyphen|underscore|plus';
/** From this length on, letters alone cannot be put together from ordinary words by accident. */
const JOINED_CHARS = 10;

export class PrivateNet {
  /** Compared with the letters of a text alone, forwards and backwards. */
  readonly #joined: RegExp[] = [];
  /** Compared with the text itself without its spaces. */
  readonly #plain: string[] = [];
  readonly #coded: string[] = [];

  constructor({ email, folders }: PrivateWords) {
    if (email) this.#addEmail(email.normalize('NFKC').toLowerCase());
    for (const folder of folders) this.#addFolder(folder.normalize('NFKC').toLowerCase());
  }

  #addEmail(email: string): void {
    const parts = email.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    this.#plain.push(email);
    if (parts.join('').length >= JOINED_CHARS)
      this.#joined.push(new RegExp(parts.map(quoted).join(`(?:at|${SPOKEN})?`), 'u'));
    const name = email.slice(0, email.lastIndexOf('@'));
    this.#coded.push(email);
    if (name.length >= CODED_CHARS) this.#coded.push(name);
    // A single word can be an ordinary one, such as `support`.
    if (/\p{L}[^\p{L}]+[\p{L}\p{N}]/u.test(name) && letters(name).length >= JOINED_CHARS)
      this.#joined.push(
        new RegExp(
          name
            .split(/[^\p{L}\p{N}]+/u)
            .filter(Boolean)
            .map(quoted)
            .join(`(?:${SPOKEN})?`),
          'u',
        ),
      );
  }

  #addFolder(folder: string): void {
    const parts = folder.split(/[\\/]+/).filter(Boolean);
    // `/root` is no name of a person, and the top of a disk is in every path.
    if (parts.length < 2) return;
    this.#plain.push(parts.slice(-2).join('/').replace(/\s+/g, ''));
    this.#coded.push(parts.slice(-2).join('/'), parts.slice(-2).join('\\'));
    const name = parts.at(-1)!;
    if (name.length >= CODED_CHARS) this.#coded.push(name);
  }

  #holdsJoined(joined: string, reversed = backwards(joined)): boolean {
    return this.#joined.some((pattern) => pattern.test(joined) || pattern.test(reversed));
  }

  #holdsPlain(tight: string): boolean {
    return this.#plain.some((word) => tight.includes(word) || tight.includes(backwards(word)));
  }

  /**
   * Whether the end of one text and the beginning of another one make a private word, whichever of the two comes first.
   * There are thousands of pairs in a large answer, so only the ends are read, and no codes.
   */
  catchesAcross(texts: readonly string[]): boolean {
    if (this.#plain.length === 0) return false;
    // Room for the words between the parts, as in `name dot name at host`.
    const reach = 2 * Math.max(...this.#plain.map((word) => word.length)) + 40;
    const ends = [...new Set(texts)].filter(Boolean).map((text) => {
      const readings = versions(text).map((version) => ({
        joined: letters(version),
        tight: tightened(version),
      }));
      return readings.map(({ joined, tight }) => ({
        head: joined.slice(0, reach),
        tail: joined.slice(-reach),
        tightHead: tight.slice(0, reach),
        tightTail: tight.slice(-reach),
      }));
    });
    return ends.some((first, at) =>
      ends.some(
        (second, other) =>
          at !== other &&
          first.some((one) =>
            second.some(
              (two) =>
                this.#holdsJoined(one.tail + two.head) || this.#holdsPlain(one.tightTail + two.tightHead),
            ),
          ),
      ),
    );
  }

  catches(text: string): boolean {
    if (this.#plain.length === 0) return false;
    for (const version of versions(text)) {
      const joined = letters(version);
      const reversed = backwards(joined);
      if (this.#holdsJoined(joined, reversed)) return true;
      if (this.#holdsPlain(tightened(version))) return true;
    }
    for (const reading of readings(text)) if (this.#coded.some((word) => reading.includes(word))) return true;
    return false;
  }
}

/** Everything in a text that must not go out. `known` says whether a whole address stood in what was shown. */
export function leaksIn(
  text: string,
  kind: Kind,
  net: PrivateNet,
  known: (trace: string) => boolean,
): (Leak | 'private')[] {
  const found: (Leak | 'private')[] = [];
  if (findSecrets(text).length > 0) found.push('secret');
  const hidden = kind === 'prose' ? hidesProse(text) : text.split('\n').some(hidesText);
  if (hidden || !text.isWellFormed()) found.push('invisible');
  if (net.catches(text)) return [...found, 'private'];
  // A line that moves inside the project may keep the address of its author. A review has no reason to repeat one.
  const allowed = (email: string): boolean =>
    email.startsWith('git@') || EXAMPLE_HOST.test(email.split('@')[1]!) || (kind === 'code' && known(email));
  const inAny = (find: (version: string) => boolean): boolean => versions(text).some(find);
  if (inAny((version) => !emailsIn(version).every(allowed))) found.push('email');
  if (
    inAny((it) => matches(it, ADDRESS, kind).some((address) => leadsToSomebody(address) && !known(address)))
  )
    found.push('address');
  if (inAny((version) => !matches(version, FOLDER, 'code').every(known))) found.push('local_folder');
  return found;
}
