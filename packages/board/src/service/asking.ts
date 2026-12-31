import { ApiError, deviceIdOf, readSignatureInput, say, verifyRequest } from '@invitedhands/protocol';
import type { Caller } from '../rows.ts';
import type { Board, SignedRequest } from './board.ts';

/** Who is asking. */

export async function verify(board: Board, request: SignedRequest, publicKey: string): Promise<Caller> {
  const signed = await verifyRequest(request, publicKey, board.now());
  if (!signed) throw new ApiError('unauthenticated', say('not_connected'));
  return { device_id: signed.deviceId, nonce: signed.nonce, created: signed.created };
}

export async function authenticate(board: Board, request: SignedRequest): Promise<Caller> {
  const id = readSignatureInput(request.headers)?.deviceId;
  if (!id) throw new ApiError('unauthenticated', say('not_connected'));
  // A device id is a digest of its key, so a remembered key cannot be wrong. Revocation is checked by the store.
  const key = board.keys.get(id) ?? (await board.store.deviceKey(id));
  if (!key) throw new ApiError('unauthenticated', say('not_connected'));
  const caller = await verify(board, request, key);
  board.keys.set(id, key);
  return caller;
}

export async function authenticateOperator(board: Board, request: SignedRequest): Promise<Caller> {
  const key = board.config.operator_key;
  if (!key) throw new ApiError('not_found', say('operator_only'));
  board.operatorId ??= await deviceIdOf(key);
  if (readSignatureInput(request.headers)?.deviceId !== board.operatorId)
    throw new ApiError('forbidden', say('operator_only'));
  return verify(board, request, key);
}
