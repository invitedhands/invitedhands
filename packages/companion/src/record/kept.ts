import type { RecordPlace } from '@invitedhands/github';
import { digestOf } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import type { Identity } from '../state/key-store.ts';
import { RecordStore } from './store.ts';

/** This computer, the record that it follows, and what it remembers of it. */
export type Kept = Identity & { place: RecordPlace; store: RecordStore };

/** Null when there is no record to follow: the switch is off, or this computer has another board or none. */
export async function followed(ctx: Context): Promise<Kept | null> {
  const place = ctx.deps.record;
  const identity = place && (await ctx.keys.load());
  if (!place || !identity?.enrolled || identity.board !== place.board) return null;
  return { ...identity, place, store: new RecordStore(ctx.paths) };
}

/** Names the keys that came with this program. */
export const mark = ({ place }: Kept): Promise<string> => digestOf(place.keys);
export const newestKey = ({ place }: Kept): string => place.keys.at(-1)!.key;
