import {
  ApiError,
  NotSentRequestSchema,
  type OpeningAnswer,
  OpeningRequestSchema,
  repoKey,
  say,
  type TaskStatus,
} from '@invitedhands/protocol';
import type { Caller } from '../rows.ts';
import { type Board, parse } from './board.ts';

/**
 * Somebody opens the pull request of a change that others wrote and checked. This only gives them their turn. Everything
 * that GitHub has to say about it is asked when they want the permission, like for its writer.
 */
export async function claim(board: Board, caller: Caller, body: unknown): Promise<OpeningAnswer> {
  const { repositories } = parse(OpeningRequestSchema, body);
  if (board.config.simulated) throw new ApiError('forbidden', say('only_simulated'));
  return board.store.claimOpening(caller, repositories.map(repoKey));
}

export async function notSent(
  board: Board,
  caller: Caller,
  taskId: string,
  body: unknown,
): Promise<TaskStatus> {
  parse(NotSentRequestSchema, body);
  return board.store.notSent(caller, taskId);
}
