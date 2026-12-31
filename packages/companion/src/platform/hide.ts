import { HERE, pathOf } from './computer.ts';

/**
 * Removes a folder of this computer from text that others will read, however a program wrote it. The home folder holds
 * the name of the account, which is often the name of the person.
 */

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** The numbers after a percent sign are written in both cases. */
const eitherCase = (hex: string): string => hex.replace(/[A-F]/g, (sign) => `[${sign}${sign.toLowerCase()}]`);

/** One sign as it is, as in a web address, as Git writes it between quotes, and as in JSON. */
function written(sign: string): string[] {
  const bytes = [...Buffer.from(sign)];
  const hex = (value: number, length: number): string =>
    eitherCase(value.toString(16).toUpperCase().padStart(length, '0'));
  return [
    literal(sign),
    bytes.map((byte) => `%${hex(byte, 2)}`).join(''),
    ...(sign > '~'
      ? [
          bytes.map((byte) => `\\\\{1,2}${byte.toString(8)}`).join(''),
          sign.replace(/[\s\S]/g, (unit) => `\\\\{1,2}u${hex(unit.charCodeAt(0), 4)}`),
        ]
      : []),
  ];
}

/** Disks of Windows and macOS do not tell `A` from `a`, and a Mac may keep `ö` as an `o` with two dots after it. */
export function anyWay(name: string, oneCase: boolean): string {
  return [...name.normalize('NFC')]
    .map((sign) => {
      const cases = oneCase ? [sign, sign.toLowerCase(), sign.toUpperCase()] : [sign];
      const forms = new Set(cases.flatMap((form) => [form, form.normalize('NFD')]));
      return `(?:${[...new Set([...forms].flatMap(written))].join('|')})`;
    })
    .join('');
}

const SLASH = '(?:\\\\?\\/|%2[Ff]){1,4}';
const ANY_SLASH = '(?:[\\\\/]|%2[Ff]|%5[Cc]){1,4}';
/** Windows gives long names a second, short one. How it shortens other letters than A to Z cannot be known here. */
const SHORT = '[^\\\\/\\s~"]{1,6}~\\d{1,3}(?:\\.[^\\\\/\\s."]{1,3})?';
const HAS_NO_SHORT = /^[\w-]{1,8}(?:\.\w{1,3})?$/;

function onWindows(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  const drive = /^([a-z]):$/i.exec(parts[0] ?? '')?.[1];
  const names = (drive ? parts.slice(1) : parts).map((name) =>
    HAS_NO_SHORT.test(name) ? anyWay(name, true) : `(?:${anyWay(name, true)}|${SHORT})`,
  );
  if (!drive) return `[\\\\/]{2,8}${names.join(ANY_SLASH)}`;
  const start = [
    // As another computer sees it, which works on the same one too.
    `[\\\\/]{2,8}[^\\\\/\\s]{1,64}${ANY_SLASH}${drive}\\$`,
    `${drive}(?::|%3[Aa])`,
    // In Git Bash, Cygwin and WSL.
    `\\/(?:(?:mnt|cygdrive)\\/)?${drive}(?=\\/)`,
  ];
  return [`(?:${start.join('|')})`, ...names].join(ANY_SLASH);
}

function elsewhere(folder: string, mac: boolean): string {
  const names = folder.split('/').filter(Boolean);
  // On a Mac `/var` and `/tmp` are links to folders in `/private`, and both names appear.
  if (mac && names[0] === 'private' && names.length > 1) names.shift();
  const start = mac ? `(?:${SLASH}private)?` : '';
  return start + names.map((name) => SLASH + anyWay(name, mac)).join('');
}

/**
 * Claude Code names the folder in which it keeps a project after the folder of that project, with a dash for every sign
 * but letters and digits, and tells the model so. Null for a folder such as `/root`, which names nobody.
 */
function withDashes(folder: string, platform: NodeJS.Platform): string | null {
  const names = folder.split(/[\\/]+/).filter(Boolean);
  const drive = platform === 'win32' && /^[a-z]:$/i.test(names[0]!);
  if (platform === 'darwin' && names[0] === 'private') names.shift();
  if (names.length < 2) return null;
  const dashed = names.map((name, index) => {
    const signs = [...name.normalize('NFC')].map((sign) => {
      const forms = [sign, sign.normalize('NFD')].map((form) => form.replace(/[^a-z\d]/gi, '-'));
      return forms[0] === forms[1] ? forms[0] : `(?:${forms.join('|')})`;
    });
    const short = platform === 'win32' && !(drive && index === 0) && !HAS_NO_SHORT.test(name);
    return short ? `(?:${signs.join('')}|[a-z\\d-]{1,6}-\\d{1,3})` : signs.join('');
  });
  const start = drive ? '' : platform === 'darwin' ? '(?:-private)?-' : '-{1,2}';
  return `(?<![A-Za-z\\d])${start}${dashed.join('-')}(?![A-Za-z\\d])`;
}

/** Replaces `folder` in `text`. The root of a disk names nobody, so it stays. */
export function hideFolder(text: string, folder: string, by: string, here = HERE): string {
  const { platform } = here;
  if (folder.length <= pathOf(here).parse(folder).root.length) return text;
  const mac = platform === 'darwin';
  const usual = platform === 'win32' ? onWindows(folder) : elsewhere(folder, mac);
  const pattern = [usual, withDashes(folder, platform)].filter((form) => form !== null).join('|');
  return text.replace(new RegExp(pattern, platform === 'win32' || mac ? 'gi' : 'g'), () => by);
}
