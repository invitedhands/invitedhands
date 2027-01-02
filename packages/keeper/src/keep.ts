import { z } from 'zod';
import {
  type BoardKeys,
  follow,
  hasStopped,
  type KeptLine,
  linesIn,
  MOST_BYTES_A_YEAR,
  openLine,
  recordDay,
  recordFile,
} from '../../protocol/src/record.ts';
import { type Net, textAt } from './ask.ts';
import { add, Damaged, opened, readOwn } from './files.ts';
import { readSettings } from './settings.ts';
import * as words from './words.ts';

/**
 * One run of the keeper. It asks the noticeboard for new lines, adds them, and compares a copy with the first
 * repository. What does not fit is told and never repaired, because a person has to look at it.
 */

export interface World extends Net {
  folder: string;
  /** Owner and name of the repository that this runs in. */
  repository: string;
  now: number;
}

export interface Outcome {
  added: KeptLine[];
  /** One sentence. */
  says: string;
  /** Everything that does not fit. What turns the run red comes first. */
  problems: words.Problem[];
}

interface Found {
  /** Everything that is sure, and never less than before. */
  lines: KeptLine[];
  /** What was signed behind a gap. */
  behind: KeptLine[];
  problem?: words.Problem | undefined;
  /** Nobody answered, or not with lines. */
  silent?: boolean;
}

export async function keep(world: World): Promise<Outcome> {
  const { folder, now } = world;
  const { board, keys, first } = readSettings(folder);
  const isCopy = world.repository.toLowerCase() !== first.toLowerCase();
  const stop = (problem: words.Problem): Outcome => ({ added: [], says: problem.title, problems: [problem] });
  const own = await readOwn(folder, keys).catch((error: unknown) => error as Error);
  if (own instanceof Damaged) return stop(words.damaged(own.place));
  if (own instanceof Error) throw own;
  // Not everything has to fit here: after a new key, a copy may lack the last line of the old one.
  const begun = await follow(own, [], keys, now);
  if (begun.state === 'two_lines') return stop(words.twoLines(begun.proof, 'a file of this repository'));

  const asked = await fromBoard(world, board, keys, own, begun.lines);
  const compared: Found = isCopy ? await fromFirst(world, first, keys, own, asked) : asked;
  const { lines, behind } = compared;
  const isHere = new Set(own.map(signedAs));
  const added = [...lines, ...behind].filter((line) => !isHere.has(signedAs(line))).sort(byNumber);
  add(folder, added);

  // With a gap in the files that nobody has filled yet, the newest line here is still the newest one.
  const isWhole = begun.state === 'fits' || lines.length > begun.lines.length;
  const last = newestOf([...(isWhole ? lines : own), ...behind]);
  const other = replaced(own, [...lines, ...behind]);
  const problems = [
    asked.problem,
    // Both can show the same two lines, and one issue is enough.
    compared.problem?.title === asked.problem?.title ? undefined : compared.problem,
    other && words.replaced(other),
    last && hasStopped(last, now) ? words.stopped(last, asked.silent === true) : undefined,
  ]
    .filter((problem) => problem !== undefined)
    .sort((a, b) => Number(b.red !== null) - Number(a.red !== null));
  const quiet = words.inShort({
    added,
    last,
    board: !asked.silent,
    first: isCopy && !compared.silent,
    isCopy,
  });
  return { added, says: [quiet, ...problems.map(({ title }) => `${title}.`)].join(' '), problems };
}

const byNumber = (a: KeptLine, b: KeptLine): number => a.number - b.number;
const newestOf = (lines: readonly KeptLine[]): KeptLine | undefined => lines.toSorted(byNumber).at(-1);
/** After a new key the noticeboard can sign an old line once more, and only with that signature it counts. */
const signedAs = ({ digest, envelope }: KeptLine): string => `${envelope.signatures[0]!.keyid} ${digest}`;

/**
 * Lines that this repository had, and that do not count any more because others came in their place. Only a new key can
 * do that. As long as nothing came in their place, the noticeboard can still sign the same ones once more.
 */
function replaced(own: readonly KeptLine[], now: readonly KeptLine[]): words.Replaced | undefined {
  const counts = new Set(now.map(({ digest }) => digest));
  const before = own.filter(({ digest }) => !counts.has(digest)).sort(byNumber);
  // Behind a gap the first ones may have nothing in their place yet, and a later one has.
  const byPlace = new Map(now.map((line) => [line.number, line]));
  const was = before.find(({ number }) => byPlace.has(number));
  return was && { before, was, instead: byPlace.get(was.number)! };
}

/**
 * Lines behind a gap do not count yet, and are kept all the same. Otherwise a noticeboard that leaves out one day, or
 * jumps ahead in its numbers, could write everything after it anew, and nobody would have the first version. Only the
 * newest key can do that. Two of its lines for one day are an alarm in `follow`, so nobody can fill the files with it.
 */
async function behindTheGap(
  read: readonly unknown[],
  lines: readonly KeptLine[],
  keys: BoardKeys,
  now: number,
): Promise<KeptLine[]> {
  const since = lines.at(-1)?.line.day ?? BEFORE_THE_FIRST;
  const today = recordDay(now);
  const found = new Map<string, KeptLine>();
  for (const content of read) {
    const line = await openLine(content, keys.at(-1)!.key);
    if (line && line.line.day > since && line.line.day <= today) found.set(line.digest, line);
  }
  return [...found.values()];
}
/** No record is as old as this. */
const BEFORE_THE_FIRST = '2025-01-01';
const FIRST_YEAR = Number(BEFORE_THE_FIRST.slice(0, 4));
const DAY_MS = 86_400_000;

/** The noticeboard sends at most 100 lines at once. This is enough for more than ten years. */
const MOST_ASKED = 50;
const MOST_BYTES_AN_ANSWER = 1024 * 1024;
const AnswerSchema = z.object({ lines: z.array(z.unknown()).max(100) });

function linesFrom(text: string | null): unknown[] | undefined {
  try {
    return AnswerSchema.safeParse(JSON.parse(text ?? '')).data?.lines;
  } catch {
    return undefined;
  }
}

/** `sure`: the lines among `own` that count without anything from outside. */
async function fromBoard(
  world: World,
  board: string,
  keys: BoardKeys,
  own: readonly KeptLine[],
  sure: KeptLine[],
): Promise<Found> {
  // All of it first. Which lines of an ended key count is only certain with the last one that it signed.
  const read: unknown[] = [];
  let silent = false;
  let unknown = 0;
  for (let asked = 0, after = sure.length; asked < MOST_ASKED; asked++) {
    const text = await textAt(`${board}/v1/record?after=${after}`, MOST_BYTES_AN_ANSWER, world);
    const answer = linesFrom(text);
    silent = !answer;
    if (!answer || answer.length === 0) break;
    const signed = (await Promise.all(answer.map((content) => opened(content, keys)))).filter(
      (line) => line !== null,
    );
    if (signed.length === 0) unknown = answer.length;
    read.push(...signed.map(({ envelope }) => envelope));
    const newest = Math.max(...signed.map(({ number }) => number));
    if (newest <= after) break;
    after = newest;
  }
  const found = await follow(own, read, keys, world.now);
  if (found.state === 'two_lines')
    return { lines: sure, behind: [], silent, problem: words.twoLines(found.proof, 'the noticeboard') };
  const { lines } = found;
  const behind = found.state === 'fits' ? [] : await behindTheGap(read, lines, keys, world.now);
  // It stands in a title, so it has to be the same one each day, whatever is kept behind the gap.
  const ended = keys.at(-2)?.last?.number ?? 0;
  const last = lines.at(-1) ?? newestOf(own.filter(({ number }) => number <= ended));
  if (unknown > 0) return { lines, behind, problem: words.unknownKey(unknown, last) };
  if (found.state === 'unclear' && !silent) return { lines, behind, problem: words.unclear(found.why, last) };
  return { lines, behind, silent };
}

async function fromFirst(
  world: World,
  first: string,
  keys: BoardKeys,
  own: readonly KeptLine[],
  asked: Found,
): Promise<Found> {
  const { lines: sure, behind: mine } = asked;
  const here = [...own, ...sure, ...mine];
  // Every year, also one of which nothing is here yet: a new copy has no line of an earlier year.
  const files = new Set(here.map(({ line }) => recordFile(line.day)));
  const from = Math.min(FIRST_YEAR, ...here.map(({ line }) => Number(line.day.slice(0, 4))));
  const to = Number(recordDay(world.now + DAY_MS).slice(0, 4));
  for (let year = from; year <= to; year++) files.add(recordFile(`${year}-01-01`));
  const theirs: unknown[] = [];
  for (const file of [...files].sort()) {
    const url = `https://raw.githubusercontent.com/${first}/HEAD/${file}`;
    const text = await textAt(url, MOST_BYTES_A_YEAR, world);
    if (text === null) return { lines: sure, behind: mine, silent: true };
    theirs.push(...linesIn(text));
  }
  const all = new Map(here.map((line) => [line.digest, line]));
  const found = await follow([...all.values()], theirs, keys, world.now);
  if (found.state === 'two_lines')
    return { lines: sure, behind: mine, problem: words.twoLines(found.proof, first) };
  // The first repository can have a line that the noticeboard did not give to us.
  const { lines } = found;
  const read = [...mine.map(({ envelope }) => envelope), ...theirs];
  const behind = found.state === 'fits' ? [] : await behindTheGap(read, lines, keys, world.now);

  const there = new Set<string | undefined>();
  for (const content of theirs) there.add((await opened(content, keys))?.digest);
  const missing = [...lines, ...behind].find(({ digest }) => !there.has(digest));
  // It fetches its lines at another time, so the newest ones may be on their way.
  const isGone = missing !== undefined && hasStopped(missing, world.now);
  return { lines, behind, problem: isGone ? words.gone(missing, first) : undefined };
}
