import { ApiError, type ErrorCode, type Said } from '@invitedhands/protocol';
import { type BoardStore, STORE } from './store.ts';

/** How the service reaches the store: direct calls in Node, one RPC method on Cloudflare. */
export type StorePort = {
  [K in keyof BoardStore]: (...args: Parameters<BoardStore[K]>) => Promise<ReturnType<BoardStore[K]>>;
};

/** Errors lose their class when they cross an RPC boundary, so refusals travel as values. */
export type StoreAnswer =
  { ok: true; value: unknown } | { ok: false; code: ErrorCode; said: Said; detail: string };

/** `method` can come from outside of this program, so only names of our own count. */
export function answer(store: BoardStore, method: string, args: unknown[]): StoreAnswer {
  if (!Object.hasOwn(store, method)) throw new Error('unknown store method');
  try {
    const run = store[method as keyof BoardStore] as (...values: unknown[]) => unknown;
    return { ok: true, value: run(...args) };
  } catch (error) {
    if (error instanceof ApiError)
      return { ok: false, code: error.code, said: error.said, detail: error.detail };
    throw error;
  }
}

export function storePort(
  call: (method: string, args: unknown[]) => StoreAnswer | Promise<StoreAnswer>,
): StorePort {
  const methods = Object.keys(STORE).map((method) => [
    method,
    async (...args: unknown[]) => {
      const result = await call(method, args);
      if (!result.ok) throw new ApiError(result.code, result.said, result.detail);
      return result.value;
    },
  ]);
  return Object.fromEntries(methods) as StorePort;
}

export const localPort = (store: BoardStore): StorePort =>
  storePort((method, args) => answer(store, method, args));
