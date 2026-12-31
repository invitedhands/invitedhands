import { ApiError, say } from '@invitedhands/protocol';
import { recordFile } from '@invitedhands/protocol/record';
import { MINUTE } from '../limits.ts';
import { NOTHING, noOlderStates, OLDEST_MS, type Stays, together } from '../older-state.ts';
import { claimedLines } from '../record.ts';
import type { Caller } from '../rows.ts';
import type { Board } from './board.ts';

/** So many computers at a time, because deleting one can touch much of what they did. */
const AT_ONCE = 10;

const refuse = (detail: string): ApiError => new ApiError('conflict', say('request_not_accepted'), detail);

/**
 * Sets the database back. Whatever stops it halfway, the same request once more finishes it: the notes stay until all of
 * them were done, and doing them twice changes nothing.
 */
export async function goBack(
  board: Board,
  caller: Caller,
  to: string,
  blind: boolean,
): Promise<Record<string, unknown>> {
  const { past } = board.options;
  if (!past) throw noOlderStates();
  const { beside } = past;
  const notes = await beside.openNotes(caller);
  // What the notes beside have to say when this ends, however it ends.
  let kept = notes;
  const keep = async (next: typeof notes): Promise<void> => {
    await beside.keepNotes(next);
    kept = next;
  };
  try {
    const target = to === 'undo' ? notes.undo : timeOf(to, board.now());
    if (target === null) throw refuse('It never went back, so there is nothing to undo.');
    if (!blind) await requirePublished(board);

    const mark = crypto.randomUUID();
    const { stays: now, unreadable } = await past.close(mark);
    const stays = together(notes.stays ?? NOTHING, now);
    try {
      if (unreadable.length > 0 && !blind)
        throw refuse(
          `The database cannot say any more: ${unreadable.join(', ')}. So people who deleted their data since then would be there again, and nobody could delete them. With blind=true it goes back all the same. Nothing changed.`,
        );
      await keep({ stays, undo: notes.undo });
      const chosen = await past.choose(mark, target);
      if ('refused' in chosen) {
        await keep(notes);
        throw refuse(`Cloudflare has no such state: ${chosen.refused}. Nothing changed.`);
      }
      await keep({ stays, undo: chosen.undo });
    } finally {
      // Also after a mistake, because until then it answers nobody.
      await past.restart();
    }
    const done = await doAgain(board, mark, stays);
    kept = { stays: null, undo: kept.undo };
    return { went_back_to: to, ...done, unreadable, work: false, releases: false };
  } finally {
    await beside.keepNotes(kept, true);
  }
}

function timeOf(to: string, now: number): number {
  const time = Date.parse(to);
  if (time > now - MINUTE || time < now - OLDEST_MS)
    throw refuse('Cloudflare keeps the states of the last 30 days, and none of them is this one.');
  return time;
}

async function doAgain(
  { store }: Board,
  mark: string,
  { left, revoked: now, revoked_before, ...rest }: Stays,
): Promise<{ left_again: number; blocked_again: number; projects_again: number }> {
  const { accounts: blocked_again, projects: projects_again } = await store.holdOlderState(mark, rest);
  const revoked = [...new Set([...now, ...revoked_before])];
  let left_again = 0;
  for (let at = 0; at < Math.max(left.length, revoked.length); at += AT_ONCE) {
    const some = (ids: string[]): string[] => ids.slice(at, at + AT_ONCE);
    left_again += await store.leaveAgain({ left: some(left), revoked: some(revoked) });
  }
  return { left_again, blocked_again, projects_again };
}

/** Otherwise the board signs the same day a second time, and it looks as if it had cheated. */
async function requirePublished({ options: { record }, store }: Board): Promise<void> {
  if (!record) return;
  const { last } = await store.recordLines([]).catch(() => {
    throw refuse(
      'The database cannot say which line of the public record is the newest. With blind=true it goes back all the same. Nothing changed.',
    );
  });
  if (!last) return;
  const text = await record.read(recordFile(last.day));
  if (!claimedLines(text ?? '').some(({ number }) => number === last.number))
    throw refuse(
      `The newest line of the public record, for ${last.day}, is not at GitHub yet. Wait until it is there. With blind=true it goes back all the same. Nothing changed.`,
    );
}
