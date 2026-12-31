import { closeSync, constants, mkdirSync, openSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { asksForWatch, POLICY_PATH, PRODUCT } from '@invitedhands/protocol';
import { Document, isMap, parseDocument } from 'yaml';
import type { Folder } from '../discovery/folder.ts';
import { CliError, EXIT } from '../errors.ts';
import { lstatOrNull, replaceFile } from '../state/files.ts';
import { typeToSwitchOff, WATCH_OFF } from './words.ts';

/**
 * The files that this program writes into a project: its policy, and up to three short pages that a maintainer may add for the
 * Cyber Resilience Act. Each one only after a person saw it. It never commits and never pushes.
 */

const MOST_BYTES = 1024 * 1024;

/** The text of the file that is there now, or null. */
export function currentFile(folder: Folder): string | null {
  const read = folder.read(POLICY_PATH, MOST_BYTES);
  if (read.ok) return read.text;
  if (read.reason === 'missing') return null;
  throw new CliError(
    EXIT.problem,
    `${path.join(folder.root, POLICY_PATH)} cannot be used: ${read.why}. Nothing was written.`,
  );
}

/**
 * Top-level settings that start with `x-` belong to other tools, so a new file carries them over with their comments.
 * Null means that the old file seems to have some but cannot be read.
 */
function otherToolsText(old: string): string | null {
  if (!/^["']?x-/m.test(old)) return '';
  const doc = parseDocument(old, { version: '1.2', schema: 'core' });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return null;
  doc.contents.items = doc.contents.items.filter((pair) => String(pair.key).startsWith('x-'));
  if (doc.contents.items.length === 0) return '';
  const kept = new Document();
  kept.contents = doc.contents as unknown as typeof kept.contents;
  return `\n${kept.toString({ lineWidth: 0 })}`;
}

/** Settings of other tools in the file that would be replaced. They are not ours to drop. */
export function keptSettings(folder: Folder, old: string | null): string {
  const kept = old === null ? '' : otherToolsText(old);
  if (kept !== null) return kept;
  throw new CliError(
    EXIT.problem,
    `${path.join(folder.root, POLICY_PATH)} holds settings of other tools (x-...), but it cannot be read. Nothing was written.`,
    `Fix it first. "${PRODUCT.bin} policy check" shows what is wrong.`,
  );
}

export const endsWatch = (before: string | null, after: string): boolean =>
  asksForWatch(before) && !asksForWatch(after);

/** What the person typed next to the warning, and the name that they had to type. */
export interface SwitchOff {
  typed: string;
  name: string;
}

/**
 * Writes inside the named folder only: `.github` must be a real directory and the file must not be a link. `before` is
 * what the person saw as the old file, so a change that somebody made in the meantime is never overwritten. Every change
 * to the file goes through here, so nothing in this program can take the watch out without `off`.
 */
export function writePolicy(
  folder: Folder,
  text: string,
  before: string | null,
  off: SwitchOff | null = null,
): string {
  if (endsWatch(before, text) && (!off || off.typed.trim().toLowerCase() !== off.name.toLowerCase()))
    throw new CliError(
      EXIT.problem,
      ['Nothing was written.', ...WATCH_OFF].join(' '),
      off
        ? `${typeToSwitchOff(off.name)}.`
        : `Keep "watch: true" in the file, or switch it off yourself with "${PRODUCT.bin} policy init".`,
    );
  const dir = path.join(folder.root, path.dirname(POLICY_PATH));
  const file = path.join(folder.root, POLICY_PATH);
  if (!lstatOrNull(dir)) mkdirSync(dir);
  if (!lstatOrNull(dir)!.isDirectory())
    throw new CliError(EXIT.problem, `${dir} is not a real folder. Nothing was written.`);
  if (currentFile(folder) !== before)
    throw new CliError(
      EXIT.problem,
      `${file} was ${before === null ? 'created' : 'changed'} in the meantime. Nothing was written.`,
      'Start again to work with the file as it is now.',
    );
  const temporary = `${file}.${process.pid}.tmp`;
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
  try {
    writeFileSync(fd, text);
    replaceFile(temporary, file);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  } finally {
    closeSync(fd);
  }
  return file;
}

/** Where GitHub looks for such pages. */
const PLACES = ['', '.github', 'docs', 'doc'];
const ENDINGS = /^(?:\.(?:md|markdown|rst|adoc|txt))?$/i;
export type PageName = 'SECURITY' | 'SUPPORT' | 'SECURITY-RULES';

/**
 * The page of this name that is there already, in any spelling. A link counts as well, because it is somebody's work, and
 * so does a folder with the name of a page, such as `SUPPORT.md/`. A folder such as `docs/security` is no page.
 */
export function pageThere(folder: Folder, page: PageName): string | null {
  for (const place of PLACES) {
    const dir = path.join(folder.root, place);
    if (!lstatOrNull(dir)?.isDirectory()) continue;
    const found = readdirSync(dir, { withFileTypes: true }).find((entry) => {
      const { name, ext } = path.parse(entry.name);
      return name.toUpperCase() === page && ENDINGS.test(ext) && !(entry.isDirectory() && ext === '');
    });
    if (found) return path.posix.join(place, found.name);
  }
  return null;
}

/** Writes a page that does not exist yet. Unlike the policy, one that is there is never replaced. */
export function writeNewPage(folder: Folder, page: PageName, text: string): string {
  const name = `${page}.md`;
  const there = pageThere(folder, page);
  const refused = (what: string): CliError =>
    new CliError(EXIT.problem, `${what} exists already, and this program never replaces it.`);
  if (there !== null) throw refused(there);
  const file = path.join(folder.root, name);
  let fd: number;
  try {
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw refused(name);
    throw error;
  }
  try {
    writeFileSync(fd, `${text.trimEnd()}\n`);
  } catch (error) {
    unlinkSync(file);
    throw error;
  } finally {
    closeSync(fd);
  }
  return name;
}
