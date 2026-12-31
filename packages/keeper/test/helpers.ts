import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { type DeviceKey, digestOf, generateKey } from '../../protocol/src/index.ts';
import {
  type BoardKeys,
  type KeptLine,
  nextLine,
  recordDay,
  recordFile,
  signLine,
} from '../../protocol/src/record.ts';
import { keep, type Outcome } from '../src/keep.ts';
import type { Problem } from '../src/words.ts';

/** A made-up noticeboard, a made-up GitHub, and folders that are thrown away. The keys are made for the test. */

export const DAY = 86_400_000;
export const FIRST = 'somebody/record';
export const COPY = 'outsider/my-copy';
export const BOARD = 'https://board.example';
export const nothing = await digestOf(null);
export const newKey = async (): Promise<DeviceKey> => (await generateKey()).key;

const root = mkdtempSync(path.join(tmpdir(), 'invitedhands-keeper-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** So many days more. The first day is 30 December 2025, so a record soon needs a second file. */
export async function recordOf(
  key: DeviceKey,
  days: number,
  before: readonly KeptLine[] = [],
): Promise<KeptLine[]> {
  const lines = [...before];
  for (let made = 0; made < days; made++) {
    const last = lines.at(-1) ?? null;
    const day = last ? recordDay(Date.parse(last.line.day) + DAY) : '2025-12-30';
    lines.push(await signLine(key, nextLine(last, day, nothing)));
  }
  return lines;
}

export const sent = (lines: readonly KeptLine[]): unknown[] => lines.map(({ envelope }) => envelope);

/** The files as they lie in a repository. */
export function filesOf(lines: readonly KeptLine[]): Record<string, string> {
  const files: Record<string, string> = { '2025.jsonl': '' };
  for (const { line, envelope } of lines) {
    const file = recordFile(line.day);
    files[file] = `${files[file] ?? ''}${JSON.stringify(envelope)}\n`;
  }
  return files;
}

export function folderOf(keys: BoardKeys, files: Record<string, string>): string {
  const folder = mkdtempSync(path.join(root, 'repository-'));
  const settings = { board: BOARD, keys, first: FIRST };
  writeFileSync(path.join(folder, 'settings.json'), JSON.stringify(settings));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
  return folder;
}

export const readFiles = (folder: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(folder)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => [name, readFileSync(path.join(folder, name), 'utf8')]),
  );

type Answer = Response | Error;
const answerOf = (lines: readonly unknown[], url: URL): Response => {
  const after = Number(url.searchParams.get('after'));
  return Response.json({ lines: lines.slice(after, after + 100) });
};

export interface Around {
  /** What the noticeboard sends, from the first line on. Or how it answers every time. */
  board?: readonly unknown[] | (() => Answer);
  /** The files of the first repository. Or how GitHub answers every time. */
  first?: Record<string, string | Uint8Array<ArrayBuffer>> | (() => Answer);
}

export interface Seen extends Outcome {
  asked: string[];
  /** The first of them. */
  problem: Problem | null;
}

/** Runs the keeper once, a few hours after the day of the last line unless `now` is another time. */
export async function run(
  folder: string,
  repository: string,
  { board = [], first = {} }: Around,
  now: number,
): Promise<Seen> {
  const asked: string[] = [];
  const net = async (address: string | URL | Request, init?: RequestInit): Promise<Response> => {
    assert.equal(init?.redirect, 'manual', 'nobody can send the keeper somewhere else');
    const url = new URL(String(address));
    asked.push(url.href);
    let answer: Answer;
    if (url.origin === BOARD) answer = typeof board === 'function' ? board() : answerOf(board, url);
    else if (typeof first === 'function') answer = first();
    else {
      const file = first[url.pathname.replace(`/${FIRST}/HEAD/`, '')];
      answer = new Response(file ?? '404: Not Found', { status: file === undefined ? 404 : 200 });
    }
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const outcome = await keep({ folder, repository, now, fetch: net as typeof fetch, pause: async () => {} });
  return { ...outcome, asked, problem: outcome.problems[0] ?? null };
}

/** Two in the morning after the day of this line. */
export const morningAfter = (line: KeptLine): number => Date.parse(line.line.day) + DAY + 2 * 3_600_000;
