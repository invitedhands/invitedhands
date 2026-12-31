import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Trace } from '../sandbox/trace.ts';
import { ensurePrivateDir, readPrivate, removePrivate, writePrivate } from '../state/files.ts';
import { removeTree } from '../workspace/files.ts';
import { createTempRoot, sweepStaleRoots } from '../workspace/temp.ts';
import { SIGNED } from './log.ts';

/**
 * Nothing that a job brought stays on this computer. Usually the job itself removes it. For a job that was cut off, a
 * small file says that containers or images may be left, and the next start removes them. Without such a file no
 * container engine is asked, because most people never use one.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30;
/** Often it turns out only months later that a change is bad, and a signed fingerprint says nothing without its log. */
const KEEP_SIGNED_DAYS = 365;
const LOG = /^job-.+\.log$/;

const TraceSchema = z.strictObject({
  session: z.string().regex(/^[0-9a-f]{16}$/),
  images: z.array(z.string().max(500)),
  ended: z.boolean(),
  written_at: z.int(),
});

const folderOf = (state_dir: string): string => join(state_dir, 'leftovers');
const fileOf = (state_dir: string, session: string): string => join(folderOf(state_dir), `${session}.json`);

export function writeTrace(state_dir: string, trace: Trace): void {
  ensurePrivateDir(state_dir);
  ensurePrivateDir(folderOf(state_dir));
  writePrivate(fileOf(state_dir, trace.session), JSON.stringify({ ...trace, written_at: Date.now() }));
}

export const forgetTrace = (state_dir: string, session: string): boolean =>
  removePrivate(fileOf(state_dir, session));

const namesIn = (folder: string): Promise<string[]> => readdir(folder).catch(() => []);

async function removeOldLogs(state_dir: string, now: number): Promise<void> {
  const folder = join(state_dir, 'job-logs');
  const names = await namesIn(folder);
  const signed = new Set(
    names.filter((name) => name.endsWith(SIGNED)).flatMap((name) => [name, name.replace(SIGNED, '.log')]),
  );
  for (const name of names) {
    const path = join(folder, name);
    const days = signed.has(name) ? KEEP_SIGNED_DAYS : KEEP_DAYS;
    if (LOG.test(name) && now - (await lstat(path)).mtimeMs > days * DAY_MS) await removeTree(path);
  }
}

interface Settings {
  state_dir: string;
  keep_images: boolean;
  now?: number;
}

/**
 * Removes what earlier jobs left behind, and returns what the person should know about it. Only for a moment in which
 * no job runs with this state folder.
 */
export async function tidyUp({ state_dir, keep_images, now = Date.now() }: Settings): Promise<string[]> {
  await sweepStaleRoots();
  await removeOldLogs(state_dir, now);
  // Only images are left of a job that ended. This person wants to keep them.
  const traces = readTraces(state_dir, await namesIn(folderOf(state_dir))).filter(
    ({ ended }) => !(ended && keep_images),
  );
  return traces.length > 0 ? removeAll(traces, { state_dir, keep_images, now }) : [];
}

type Written = z.infer<typeof TraceSchema>;

function readTraces(state_dir: string, names: string[]): Written[] {
  return names.flatMap((name) => {
    try {
      const text = readPrivate(join(folderOf(state_dir), name)) ?? '';
      return TraceSchema.safeParse(JSON.parse(text)).data ?? [];
    } catch {
      return [];
    }
  });
}

async function removeAll(
  traces: Written[],
  { state_dir, keep_images, now }: Required<Settings>,
): Promise<string[]> {
  // Loaded only now, because every command starts with this file.
  const { findEngine } = await import('../sandbox/engine.ts');
  const { isHere, removeTrace } = await import('../sandbox/trace.ts');
  const { PULL_LIMIT_MS } = await import('../sandbox/images.ts');
  const temp = await createTempRoot();
  try {
    const { engine } = await findEngine(await temp.directory('engine-config'));
    if (!engine)
      return [
        'What earlier jobs left in Docker or Podman can only be removed while that program runs. Start it, and the next command here removes the rest.',
      ];
    let removed = false;
    for (const trace of traces) {
      const last = trace.images.at(-1);
      // The engine may still be busy with a download that nobody waits for any more.
      const arriving =
        !trace.ended &&
        last !== undefined &&
        now - trace.written_at < PULL_LIMIT_MS &&
        !(await isHere(engine, last));
      const left = await removeTrace(engine, trace, keep_images);
      if (arriving) continue;
      if (left) writeTrace(state_dir, left);
      else removed = forgetTrace(state_dir, trace.session) || removed;
    }
    return removed ? ['Removed what earlier jobs had left behind.'] : [];
  } finally {
    await temp.dispose();
  }
}
