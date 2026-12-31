import { AnswerRequestSchema, ApiError, type RepoRef, repoKey, say } from '@invitedhands/protocol';
import type { Caller } from '../rows.ts';
import { type Board, parse, RawJson } from './board.ts';
import { hasSay } from './reading.ts';

/** What somebody of a project says about a change that volunteers could not finish. */

export async function answer(
  board: Board,
  caller: Caller,
  ref: RepoRef,
  body: unknown,
): Promise<Record<string, never>> {
  const request = parse(AnswerRequestSchema, body);
  const key = repoKey(ref);
  const asker = await board.store.whoAnswers(caller, key, request);
  if (asker && !(await hasSay(board, asker, asker.repository)))
    throw new ApiError('forbidden', say('answer_not_yours'));
  await board.store.answerChange(caller, key, request, asker === null);
  return {};
}

/**
 * One change that went back, with its last version and the words about safety, for everybody who may decide about it. What
 * may be about code that is merged already is not in it: only accounts that may approve work read that.
 */
export async function unfinished(
  board: Board,
  caller: Caller,
  { issue, ...ref }: RepoRef & { issue: number },
): Promise<RawJson> {
  const { asks, body } = await board.store.unfinished(caller, repoKey(ref), issue);
  if (asks && !(await hasSay(board, asks, asks.repository)))
    throw new ApiError('forbidden', say('nothing_for_you'));
  return new RawJson(body);
}
