import type { Envelope } from '@invitedhands/protocol/basics';
import { boundedFetch } from '../../packages/companion/src/http.ts';
import { listAt } from '../../packages/companion/src/program/update.ts';
import type { World } from './world.ts';

/**
 * The public board gives out the signed lines as well, and forgets none. So whoever has our account at GitHub cannot
 * hide that a version was ended.
 */

const PATH = '/v1/versions';
const AT_ONCE = 6;

/** Null when there is no board, or when it does not answer. */
export async function fromBoard({ board, fetch }: World): Promise<unknown[] | null> {
  if (!board) return null;
  const answer = await listAt(fetch, new URL(PATH, board)).catch(() => null);
  return answer?.lines ?? null;
}

/** Whether the board has all of them afterwards. Null when there is none. */
export async function bringToBoard(world: World, lines: readonly Envelope[]): Promise<boolean | null> {
  const { board } = world;
  if (!board) return null;
  for (let at = 0; at < lines.length; at += AT_ONCE)
    await send(world.fetch, new URL(PATH, board), lines.slice(at, at + AT_ONCE)).catch(() => undefined);
  // What it says about each of them does not matter, only what it gives out.
  const there = new Set((await fromBoard(world))?.map((line) => (line as Partial<Envelope> | null)?.payload));
  return lines.every(({ payload }) => there.has(payload));
}

const send = (fetcher: typeof fetch, url: URL, lines: readonly Envelope[]): Promise<unknown> =>
  boundedFetch(
    fetcher,
    url,
    {
      ...{ method: 'POST', headers: { 'content-type': 'application/json' } },
      body: JSON.stringify({ lines }),
    },
    { timeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 },
  );
