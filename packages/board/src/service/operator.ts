import { UpstreamError } from '@invitedhands/github';
import { AdminRequestSchema, ApiError, say } from '@invitedhands/protocol';
import { LIMITS } from '../limits.ts';
import type { Caller } from '../rows.ts';
import { readDelivery } from '../webhook.ts';
import { type Board, parse, type SignedRequest } from './board.ts';
import { recheck } from './deciding.ts';
import { goBack } from './older-state.ts';

/** What the operator may do, and what GitHub tells us. */

export async function admin(board: Board, caller: Caller, body: unknown): Promise<Record<string, unknown>> {
  const request = parse(AdminRequestSchema, body);
  switch (request.action) {
    case 'kill_switch':
      await board.store.setSwitches(caller, { work: request.work, releases: request.releases });
      return { work: request.work, releases: request.releases };
    case 'revoke_owner': {
      const { account, unread } = await numberOf(board, request.login);
      const { revoked, numberMissing } = await board.store.revokeOwner(
        caller,
        request.login,
        account,
        unread,
      );
      if (numberMissing)
        throw new ApiError(
          'conflict',
          say('request_not_accepted'),
          'GitHub could not be asked for the number of this account, so another name would get past the block. Only the name is shut out so far. Send the same once more until it works.',
        );
      return { revoked_devices: revoked };
    }
    case 'unblock_owner': {
      const { account } = await numberOf(board, request.login);
      return { unblocked_accounts: await board.store.unblockOwner(caller, request.login, account) };
    }
    case 'revoke_device':
      return { revoked_devices: await board.store.revokeDevice(caller, request.device_id) };
    case 'block_repository':
      return {
        cancelled_tasks: await board.store.blockRepository(caller, request.repository, request.blocked),
      };
    case 'projects_to_look_at':
      return { projects: await board.store.projectsToLookAt(caller) };
    case 'go_back':
      return goBack(board, caller, request.to, request.blind ?? false);
    case 'metrics': {
      const went_back_halfway = (await board.options.past?.beside.areNotesOpen()) ?? false;
      const metrics = await board.store.metrics(caller);
      return { metrics, data_in: board.config.data_in ?? null, went_back_halfway };
    }
  }
}

/**
 * GitHub's number for an account that may not have connected yet, so that another name does not help it. Null when nobody
 * has this name, and also when GitHub cannot be read, which `unread` says.
 */
async function numberOf(board: Board, login: string): Promise<{ account: number | null; unread: boolean }> {
  if (board.config.simulated) return { account: null, unread: false };
  try {
    const found = await board.options.reader.readAccounts([login]);
    return { account: found[0]?.id ?? null, unread: false };
  } catch (error) {
    if (error instanceof UpstreamError) return { account: null, unread: true };
    throw error;
  }
}

/** The event only says where to look. What happens next depends on what GitHub answers when asked. */
export async function webhook(board: Board, request: SignedRequest): Promise<{ checked: number }> {
  const secret = board.config.webhook_secret;
  if (!secret) throw new ApiError('not_found', say('unknown_address'));
  const delivery = await readDelivery(secret, request.headers, request.body);
  if (!delivery)
    throw new ApiError(
      'unauthenticated',
      say('request_not_accepted'),
      'The signature of this delivery is not valid.',
    );
  if (!delivery.target) return { checked: 0 };
  const tasks = (await board.store.webhook(delivery.id, delivery.signature, delivery.target)).slice(
    0,
    LIMITS.tasksPerEvent,
  );
  for (const id of tasks) await board.quietly('webhook', () => recheck(board, id));
  return { checked: tasks.length };
}
