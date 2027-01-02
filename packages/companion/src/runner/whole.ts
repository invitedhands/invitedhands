import {
  buildFileChange,
  isDocPath,
  isTestPath,
  matchesAny,
  pathProblem,
  renderDiff,
  revealLine,
  URI,
  WRITTEN_BY_PROGRAMS,
} from '@invitedhands/protocol';
import { READ_AT_ONCE } from '../contracts.ts';
import { asText, type InMemory, MissingCommit, type Tree } from '../workspace/index.ts';
import { Abandoned, download, type Job } from './job.ts';
import { unforged } from './marker.ts';

/**
 * Work that volunteers split into parts. Every part can look harmless while all together are not, so the security
 * reviewer of the last part also gets what all parts changed. The list of files comes from the board.
 */

/** What a volunteer's allowance has to pay for. The files of the change itself are always shown. */
const LIMITS = { file_bytes: 100_000, total_bytes: 600_000, other_names: 100 } as const;
/** A signed statement has room for more than this, but not for names without end. */
const UNREAD_BYTES = 24_000;
const byPeople = (path: string): boolean => !matchesAny(WRITTEN_BY_PROGRAMS, path);

export interface Whole {
  /** False when the commit before the first part is gone. Then the files are shown as they are now. */
  compared: boolean;
  /** The files of the last part itself. */
  own: ReadonlySet<string>;
  /** What a reviewer gets to read. The first page has the number 1, and a long file has several. */
  pages: { path: string; text: string }[];
  left_out: { path: string; why: string }[];
  /** On the list, and the same as before the first part. */
  same: string[];
  /** Changed by others in the meantime. */
  others: string[];
}

/** Shows each file that any part changed. `candidate` is the project including the last part. */
export async function gatherWhole(job: Job, candidate: Tree): Promise<Whole> {
  const { task, candidate: change } = job.work;
  const { since, last } = task.part!;
  const own = new Set(change!.changeset.files.map(({ path }) => path));
  const named = [...new Set([...own, ...last!.files])].sort((a, b) => rank(a, own) - rank(b, own));
  const before = await sourceAt(job, since, new Set(named));
  const now = await versionOf(candidate, job.source);
  const whole: Whole = { compared: before !== null, own, pages: [], left_out: [], same: [], others: [] };
  let room: number = LIMITS.total_bytes;
  for (const path of named) {
    const view =
      !own.has(path) && !byPeople(path) ? { why: 'written by a program' } : await viewOf(path, before, now);
    if (view === null) {
      whole.same.push(path);
      continue;
    }
    const size = Buffer.byteLength(view.text ?? '');
    const tooLarge = !own.has(path) && size > Math.min(room, LIMITS.file_bytes);
    if (view.text === undefined || tooLarge) {
      whole.left_out.push({ path, why: view.why ?? 'too large' });
      continue;
    }
    room -= size;
    whole.pages.push(...pagesOf(path, view.text).map((text) => ({ path, text })));
  }
  if (before)
    whole.others = changedBetween(before.source, job.source).filter((path) => !named.includes(path));
  const problem = whyIncomplete(
    whole,
    whole.left_out.map(({ path }) => path),
    'cannot be shown',
  );
  // It depends on nothing but the files, so every other reviewer would come to the same end.
  if (problem) throw new Abandoned('whole_unreadable', `The review of all parts cannot begin: ${problem}.`);
  return whole;
}

/** Half as many, because some signs count twice. */
const PIECE = new RegExp(`[\\s\\S]{1,${READ_AT_ONCE.line_chars / 2}}`, 'gu');
/** Code far to the right would be cut off by the tools for reading, and nobody would notice. */
const foldLines = (text: string): string[] =>
  text
    .replace(/\n$/, '')
    .split('\n')
    .flatMap((line) =>
      line.length <= READ_AT_ONCE.line_chars
        ? [line]
        : line.match(PIECE)!.map((part, index) => (index === 0 ? part : `\\ the same line goes on: ${part}`)),
    );

/** Splits what is shown of a file, so that one call of a tool shows each page from its first to its last line. */
function pagesOf(path: string, text: string): string[] {
  const pages: string[][] = [[]];
  let bytes = 0;
  for (const line of foldLines(text)) {
    const size = Buffer.byteLength(line) + 1;
    // One line is kept for the title.
    if (pages.at(-1)!.length > READ_AT_ONCE.lines - 2 || bytes + size > READ_AT_ONCE.bytes - 500) {
      pages.push([]);
      bytes = 0;
    }
    pages.at(-1)!.push(line);
    bytes += size;
  }
  const title = (index: number): string[] =>
    pages.length === 1
      ? []
      : [`Part ${index + 1} of ${pages.length} of what follows about one file: ${path}`];
  return pages.map((lines, index) => `${[...title(index), ...lines].join('\n')}\n`);
}

/** The change itself first, then code, tests and pages. */
function rank(path: string, own: ReadonlySet<string>): number {
  if (own.has(path)) return 0;
  return isDocPath(path) ? 3 : isTestPath(path) ? 2 : 1;
}

interface Version {
  tree: Tree;
  names: ReadonlySet<string>;
  source: InMemory;
}
const versionOf = async (tree: Tree, source: InMemory): Promise<Version> => ({
  ...{ tree, source },
  names: new Set((await tree.walk()).files.keys()),
});

/** Null when the commit does not exist any more. Every other problem ends the job: it can work the next time. */
async function sourceAt(job: Job, commit: string, wanted: ReadonlySet<string>): Promise<Version | null> {
  const { task } = job.work;
  if (commit === task.baseline.commit) return versionOf(job.source.tree, job.source);
  try {
    const asked = { commit, only: (path: string) => wanted.has(path), skip_binary: !job.tests };
    const source = await download(job, asked);
    return await versionOf(source.tree, source);
  } catch (error) {
    // Only the answer of the protocol itself about this very commit. Words in any other error could mean anything.
    if (error instanceof MissingCommit && error.commit === commit) return null;
    const { message } = error as Error;
    throw new Abandoned('source_unavailable', `The project could not be downloaded: ${message}`);
  }
}

/** What a reviewer gets to see of one file, why it cannot be shown, or null when nothing changed. */
async function viewOf(
  path: string,
  before: Version | null,
  now: Version,
): Promise<{ text: string; why?: never } | { text?: never; why: string } | null> {
  if (pathProblem(path) !== null) return { why: 'its name can mean different files' };
  const [old, current] = [before && (await read(before, path)), await read(now, path)];
  if (typeof current === 'object' && current !== null) return current;
  if (typeof old === 'object' && old !== null) return old;
  if (before && old === current) return null;
  if (!before)
    return current === null
      ? { why: 'it does not exist any more, and neither does the version before' }
      : { text: wholeText(path, current) };
  try {
    const change = await buildFileChange(path, old, current);
    return {
      text: renderDiff({ schema: URI.candidate, baseline_commit: '0'.repeat(40), files: [change!] }),
    };
  } catch {
    // So much changed that a comparison is no help. The file as it is now is.
    return current === null ? { why: 'too large' } : { text: wholeText(path, current) };
  }
}

const wholeText = (path: string, text: string): string =>
  `The file ${path} as it is now:\n${text.split('\n').map(revealLine).join('\n')}\n`;

/** Why a file was not downloaded, in the words for the reviewer. */
const WHY_SKIPPED: Record<InMemory['skipped'][number]['reason'], string> = {
  symlink: 'symbolic link',
  submodule: 'submodule',
  unsafe_path: 'unsafe name or mode',
  case_collision: 'name shared with another file',
  too_large: 'too large',
  binary_asset: 'binary asset',
};
const skippedAs = (source: InMemory, path: string) =>
  source.skipped.find((entry) => entry.path === path)?.reason;

/** The text of a file, null when there is none at this path, and why not when there is no text to show. */
async function read(
  { tree, names, source }: Version,
  path: string,
): Promise<string | null | { why: string }> {
  const reason = skippedAs(source, path);
  if (reason) return { why: WHY_SKIPPED[reason] };
  if (!names.has(path)) return null;
  return asText(await tree.read(path)) ?? { why: 'no plain text' };
}

/** Also what is not downloaded, such as links and large files, can be another one now. */
const changedBetween = (before: InMemory, now: InMemory): string[] =>
  [...new Set([before, now].flatMap(({ files, skipped_ids }) => [...files.keys(), ...skipped_ids.keys()]))]
    .filter(
      (path) =>
        before.files.get(path)?.oid !== now.files.get(path)?.oid ||
        before.skipped_ids.get(path) !== now.skipped_ids.get(path) ||
        skippedAs(before, path) !== skippedAs(now, path),
    )
    .sort();

/** The files on the list that a reviewer did not read. `all` says that every page of the job was. */
export const notRead = ({ pages, left_out }: Whole, all: boolean): string[] => [
  ...new Set([...(all ? [] : pages), ...left_out].map(({ path }) => path)),
];

/** Why a review that left out these files would not count, or null. `unreadIn` of the release gate decides the same. */
export function whyIncomplete(
  { own, pages, left_out, same }: Whole,
  unread: readonly string[],
  what: 'not read' | 'cannot be shown' = 'not read',
): string | null {
  const verb = (many: boolean): string => (what === 'not read' ? `${many ? 'were' : 'was'} ${what}` : what);
  const missing = unread.find((path) => own.has(path));
  if (missing !== undefined) return `${missing} belongs to this change and ${verb(false)}`;
  const listed = new Set([...[...pages, ...left_out].map(({ path }) => path), ...same]);
  const others = [...listed].filter((path) => !own.has(path) && byPeople(path)).length;
  const left = unread.filter(byPeople).length;
  if (left * 2 > others)
    return `${left} of the ${others} files that people changed in the other parts ${verb(true)}`;
  return fits(unread) ? null : `the list of files that ${verb(true)} is too long`;
}

/** Whether these names have room in a signed statement. */
export const fits = (unread: readonly string[]): boolean => JSON.stringify(unread).length <= UNREAD_BYTES;

/** The pages as blocks of the job itself. */
export const showPages = ({ pages }: Whole, marker: string): string =>
  pages
    .map(({ text }, index) => {
      const name = `DATA all-parts-${index + 1} ${marker}`;
      return `[BEGIN ${name}]\n${unforged(text.trimEnd(), marker)}\n[END ${name}]`;
    })
    .join('\n\n');

/** The words for the prompt. Names of files are data, because other people chose them. */
export function describeWhole(whole: Whole, more: number): Record<'whole_view' | 'whole_files', string> {
  const { compared, own, pages, left_out, same, others } = whole;
  const rest = others.length - LIMITS.other_names;
  const paths = pages.map(({ path }) => path);
  const lines = [
    ...pages.map(({ path }, index) => {
      const [first, last] = [paths.indexOf(path), paths.lastIndexOf(path)];
      const part = first === last ? '' : `, part ${index - first + 1} of ${last - first + 1}`;
      return `${index + 1}: ${path}${part}${own.has(path) ? ' (this change)' : ''}`;
    }),
    ...left_out.map(({ path, why }) => `not shown: ${path} (${why})`),
    ...same.map((path) => `the same as before the first part: ${path}`),
    ...(more > 0 ? [`not listed: ${more} more files`] : []),
    ...(others.length > 0 ? ['', 'Changed by other people in the meantime, only for you to know:'] : []),
    ...others.slice(0, LIMITS.other_names),
    ...(rest > 0 ? [`and ${rest} more`] : []),
  ];
  return {
    whole_view: compared
      ? 'Each one shows what changed in that file since the time before the first part, up to and including this change.'
      : 'The version of the project before the first part does not exist any more. So each one shows a whole file as it is now, with this change, and you cannot see what is new in it.',
    whole_files: lines.join('\n'),
  };
}
