import { isProof } from '@invitedhands/github';
import {
  ApiError,
  type Device,
  deviceIdOf,
  type EnrollRequest,
  EnrollRequestSchema,
  readSignatureInput,
  say,
} from '@invitedhands/protocol';
import { LIMITS } from '../limits.ts';
import type { Caller, Stranger } from '../rows.ts';
import { firstWholeDay, isEstablished } from '../store/known.ts';
import { enrolmentRefused } from '../store/people.ts';
import { verify } from './asking.ts';
import { type Board, parse, RawJson, type SignedRequest } from './board.ts';

/** Connecting a computer, and what somebody can see and delete. */

export async function enroll(board: Board, request: SignedRequest, body: unknown, { address }: Stranger) {
  const input = parse(EnrollRequestSchema, body);
  const deviceId = await deviceIdOf(input.public_key).catch(() => null);
  if (!deviceId || readSignatureInput(request.headers)?.deviceId !== deviceId)
    throw new ApiError(
      'unauthenticated',
      say('not_connected'),
      'Connecting has to be signed with the key of that computer.',
    );
  await verify(board, request, input.public_key);

  return connect(board, input, deviceId, input.proof.kind === 'simulated' ? null : address);
}

export async function connect(
  board: Board,
  input: EnrollRequest,
  deviceId: string,
  asks: string | null,
): Promise<Device> {
  const device = await board.store.startEnrolment(deviceId, input.login, asks);
  if (device) return device;
  let { login } = input;
  let account: number | null = null;
  let proof: { gist: string; version: string } | null = null;
  // Everybody on a simulated board is made up, so nobody is newer than the others.
  let known = true;
  if (input.proof.kind === 'simulated') {
    if (!board.config.simulated) throw enrolmentRefused();
  } else {
    const gist = await board.options.reader.readGist(input.proof.gist_id);
    if (
      !gist ||
      gist.owner.toLowerCase() !== input.login.toLowerCase() ||
      !isProof(gist.text, deviceId, board.config.origin)
    )
      throw enrolmentRefused();
    login = gist.owner;
    account = gist.owner_id;
    proof = { gist: input.proof.gist_id, version: gist.version };
    known = await requireOldEnough(board, { login, account });
  }
  return board.store.enroll({
    device_id: deviceId,
    public_key: input.public_key,
    login,
    account,
    proof,
    standing: board.config.simulated ? 'simulated' : 'verified',
    known,
    address: asks,
  });
}

/**
 * Everybody can join with an account that is old enough. Whether they are known here is what GitHub shows about the time
 * before: others merged their pull requests, in projects that nobody made up for this. Asked once for each computer.
 */
async function requireOldEnough(
  board: Board,
  { login, account }: { login: string; account: number },
): Promise<boolean> {
  const now = board.now();
  const { reader } = board.options;
  await board.store.startLooking(account);
  const past = await reader.readPast(login, now - LIMITS.established.forMs);
  // The name can have changed hands since the gist was read.
  if (past?.id !== account) throw enrolmentRefused();
  const from = past.since + LIMITS.accountAgeMs;
  if (from > now) throw new ApiError('forbidden', say('account_too_young', { day: firstWholeDay(from) }));
  const { owners } = LIMITS.known.before;
  // There is one project of each owner in the list.
  if (past.merged.length < owners) return false;
  const projects = await reader.readProjects(past.merged);
  return projects.filter((project) => isEstablished(project, now)).length >= owners;
}

/** Whether a project counts where somebody new has helped. One of them each time, and true when there was one. */
export async function lookAtProject(board: Board): Promise<boolean> {
  const repo = await board.store.projectToLookAt();
  if (!repo) return false;
  const [found] = await board.options.reader.readProjects([repo]);
  await board.store.helpedIn(repo, found !== undefined && isEstablished(found, board.now()));
  return true;
}

export async function exportDevice(board: Board, caller: Caller): Promise<RawJson> {
  return new RawJson(await board.store.exportDevice(caller));
}

export async function removeDevice(
  board: Board,
  caller: Caller,
  everywhere: boolean,
): Promise<{ deleted: true }> {
  await board.store.removeDevice(caller, everywhere);
  return { deleted: true };
}
