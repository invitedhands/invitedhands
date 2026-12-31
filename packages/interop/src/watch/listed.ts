import type { NpmPackage } from './npm.ts';
import { DAY, SIGN_DAYS } from './signs.ts';

/**
 * GitHub's public list of malicious versions, as npm hands it to everybody who runs `npm audit`. Ask it with POST and
 * `{ [package]: versions }`, for as many packages at once as you like. A question that failed says nothing.
 */
export const LIST_ADDRESS = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk';

/** Where each version that is on the list is explained. */
export type Listed = ReadonlyMap<string, string>;

/**
 * The versions to ask about at each look, also those of the 30 days before, because a version gets on the list hours or
 * days after it came out. Those that npm has removed are among them: somebody may have installed one before that.
 */
export const toLookUp = ({ versions, gone }: NpmPackage, since: number): string[] =>
  [...versions, ...gone].filter(({ at }) => at >= since - SIGN_DAYS * DAY).map(({ version }) => version);

/** The number for "Embedded Malicious Code". The answer names ordinary mistakes as well. */
const MALICIOUS = 'CWE-506';
const ENTRY = /^https:\/\/github\.com\/advisories\/(GHSA(?:-[0-9a-z]{4}){3})$/;

export function readListed(name: string, asked: readonly string[], answer: unknown): Listed {
  const found = new Map<string, string>();
  const entries = (answer as Record<string, unknown> | null)?.[name];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!Array.isArray(entry?.cwe) || !entry.cwe.includes(MALICIOUS)) continue;
    const id = ENTRY.exec(String(entry.url))?.[1];
    const link = id
      ? `https://github.com/advisories/${id}`
      : `https://github.com/advisories?query=${encodeURIComponent(`type:malware ${name}`)}`;
    // The answer is about all versions that were asked for. With a single one, there is nothing to find out.
    for (const version of asked)
      if (asked.length === 1 || isIn(version, String(entry.vulnerable_versions))) found.set(version, link);
  }
  return found;
}

/**
 * A range as npm writes it: `=1.14.1`, `>=4.1.1 <=4.1.2`, `^1.2.0`, `~2`, `1.x`, `*`, `1.0.0 - 2.0.0`, or several of
 * them with `||`. Early versions count like all others, because a list of malicious code should rather name too much.
 * What cannot be read contains nothing.
 */
function isIn(version: string, range: string): boolean {
  const own = parts(version);
  if (!own) return false;
  return range.split('||').some((some) => {
    const [, from, to] = /^\s*([^\s,]+)\s+-\s+([^\s,]+)\s*$/.exec(some) ?? [];
    const limits = from
      ? [`>=${from}`, `<=${to}`]
      : some
          .replace(/([<>=^~])\s+/g, '$1')
          .split(/[\s,]+/)
          .filter(Boolean);
    return limits.length > 0 && limits.every((limit) => holds(own, limit));
  });
}

function holds(own: Parts, limit: string): boolean {
  const [, sign = '', rest = ''] = /^(\^|~>?|[<>]?=?)v?(.*)$/.exec(limit) ?? [];
  // `1`, `1.x` and `1.2.*` leave the end open. `known` counts the numbers before that.
  const written = rest.split(/[-+]/)[0]!.split('.');
  const open = written.findIndex((part) => /^[x*]$/i.test(part));
  const known = open < 0 ? written.length : open;
  const whole = known >= 3;
  if (written.length > 3 || (open >= 0 && !written.every((part) => /^(\d+|[x*])$/i.test(part)))) return false;
  if (known === 0) return open === 0 && sign !== '<' && sign !== '>';
  const other = parts(open < 0 ? rest : written.slice(0, known).join('.'));
  if (!other) return false;
  const lowest: Parts = whole ? other : { numbers: other.numbers, early: ['0'] };
  /** The first version after all that agree with `other` up to this place. */
  const next = (place: number): Parts => ({
    numbers: other.numbers.map((number, index) =>
      index < place ? number : index === place ? number + 1 : 0,
    ),
    early: ['0'],
  });
  const below = (end: Parts): boolean => compare(own, lowest) >= 0 && compare(own, end) < 0;
  if (sign === '^') {
    const first = other.numbers.slice(0, known).findIndex((number) => number !== 0);
    return below(next(first < 0 ? Math.min(known, 3) - 1 : first));
  }
  if (sign.startsWith('~')) return below(next(Math.min(known - 1, 1)));
  if (!whole) {
    if (sign === '' || sign === '=') return below(next(known - 1));
    if (sign === '>') return compare(own, { numbers: next(known - 1).numbers, early: [] }) >= 0;
    if (sign === '<=') return compare(own, next(known - 1)) < 0;
  }
  const order = compare(own, lowest);
  if (order === 0) return sign !== '<' && sign !== '>';
  return order < 0 ? sign.startsWith('<') : sign.startsWith('>');
}

interface Parts {
  numbers: number[];
  /** Of `1.0.0-beta.2`: `beta`, `2`. */
  early: string[];
}
function parts(version: string): Parts | null {
  const [, first, second = '0', third = '0', early] =
    /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9a-z.-]+))?(?:\+.*)?$/i.exec(version) ?? [];
  if (first === undefined) return null;
  return { numbers: [first, second, third].map(Number), early: early?.split('.') ?? [] };
}

/** By the order of semver: `1.0.0-beta.2`, `1.0.0-beta.10`, `1.0.0`. */
function compare(a: Parts, b: Parts): number {
  for (const [index, number] of a.numbers.entries())
    if (number !== b.numbers[index]) return number - b.numbers[index]!;
  if (a.early.length === 0 || b.early.length === 0) return b.early.length - a.early.length;
  for (const [index, one] of a.early.entries()) {
    const other = b.early[index];
    if (other === undefined) return 1;
    if (one === other) continue;
    const [left, right] = [one, other].map((word) => (/^\d+$/.test(word) ? Number(word) : null));
    if (left != null && right != null) return left - right;
    if (left != null || right != null) return left != null ? -1 : 1;
    return one < other ? -1 : 1;
  }
  return a.early.length - b.early.length;
}
