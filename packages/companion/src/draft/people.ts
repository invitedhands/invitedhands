import { OwnerSchema } from '@invitedhands/protocol';
import type { Source } from './types.ts';

/** Names of accounts in the files of a project. A wrong one would give a stranger a say, or let all work wait for nobody. */

const BOT =
  /(?:^|-)(?:ro)?bot$|\[bot\]$|^(?:dependabot|renovate|mergify|github-actions|codecov|greenkeeper)\b/i;

/** Why this cannot be one person on GitHub, or null. */
export function personProblem(login: string): string | null {
  if (login.includes('/')) return 'this is a team, and only single people can be named';
  if (BOT.test(login)) return 'this is a bot, and only people can be named';
  return OwnerSchema.safeParse(login).success ? null : 'this is not the name of a GitHub account';
}

/** `login` is safe inside a pattern, because `personProblem` lets only letters, digits and hyphens through. */
export const namesWord = (text: string, login: string): boolean =>
  new RegExp(`(?<![\\w-])${login}(?![\\w-])`, 'i').test(text);

/** Written as an account of GitHub: not a part of an address, a team, or the owner of some repository. */
const namesAccount = (text: string, login: string): boolean =>
  new RegExp(`(?:(?<![\\w.+/-])@|(?<![\\w.-])github\\.com/)${login}(?![\\w-]|/[\\w.-]|\\.\\w)`, 'i').test(
    text,
  );

const CODE_OWNERS = /^(?:\.github\/|docs\/)?CODEOWNERS$/;
const OWNERS = /^OWNERS$/;
const LIST_OF_PEOPLE = /^(?:\.github\/|docs\/)?(?:MAINTAINERS|OWNERS)(?:\.(?:md|rst|adoc|txt|ya?ml))?$/i;
const LOOKS_AFTER =
  /(?<![a-z])(?:co-?)?(?:maintain(?:ers?|ed by)|(?:code ?)?owners?|reviewers?|committers?)(?![a-z])/i;
const NO_LONGER = /(?<![a-z])(?:emeritus|former|past|previous|retired|inactive|alumni)(?![a-z])/i;

/** What stands above a line and says what it is about: headings with those they belong to, or a key of a YAML file. */
export function headingsAbove(lines: readonly string[], line: number): string[] {
  const found: string[] = [];
  let level = 8;
  const take = (text: string, depth: number): void => {
    if (depth >= level) return;
    level = depth;
    found.push(text);
  };
  for (let index = line - 2; index >= 0 && level > 1; index--) {
    const text = lines[index]!.trim().slice(0, 300);
    const [, marks] = /^(#{1,6})\s/.exec(text) ?? [];
    const under = lines[index + 1]?.trim() ?? '';
    if (marks) take(text, marks.length);
    else if (text !== '' && index + 1 < line - 1 && /^(?:={3,}|-{3,}|~{3,})$/.test(under))
      take(text, under.startsWith('=') ? 1 : 2);
    else if (/^[^-*|].*:$/.test(text)) take(text, 7);
  }
  return found;
}

/** Whether exactly this line says that the account looks after the project today. */
export function provesRole(login: string, { path, line, quote }: Source, lines: readonly string[]): boolean {
  const whole = lines[line - 1]?.slice(0, 2000) ?? '';
  if (!namesWord(quote, login)) return false;
  if (CODE_OWNERS.test(path)) {
    // First the files, then their owners. What follows a "#" is a remark.
    const owners = whole
      .replace(/(?:^|\s)#.*$/, '')
      .trim()
      .split(/\s+/)
      .slice(1);
    return owners.some((owner) => owner.toLowerCase() === `@${login.toLowerCase()}`);
  }
  const plainName = OWNERS.test(path) && new RegExp(`^\\s*-\\s*["']?${login}["']?\\s*$`, 'i').test(whole);
  const about = [whole, ...headingsAbove(lines, line)];
  return (
    (plainName || namesAccount(whole, login)) &&
    !about.some((text) => NO_LONGER.test(text)) &&
    (LIST_OF_PEOPLE.test(path) || about.some((text) => LOOKS_AFTER.test(text)))
  );
}
