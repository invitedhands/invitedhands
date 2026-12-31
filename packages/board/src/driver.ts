import type { OlderStates } from './older-state.ts';

/** The few SQL operations the store needs, so that the same code runs on a Durable Object and on Node. */

export type SqlValue = string | number | null;
export type Row = Record<string, unknown>;

export interface SqlDriver {
  exec(sql: string, ...params: SqlValue[]): Row[];
  /** Runs `body` atomically. It must be synchronous and must not start another transaction. */
  transaction<T>(body: () => T): T;
}

const isThenable = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function';

/**
 * Adds the two guards both databases lack. A Durable Object commits an async callback's first writes and then
 * lets the rest run outside the transaction; nesting works there but fails on Node.
 */
export function guardTransactions(run: <T>(body: () => T) => T): SqlDriver['transaction'] {
  let active = false;
  return (body) => {
    if (active) throw new Error('transactions do not nest');
    if (Object.prototype.toString.call(body) === '[object AsyncFunction]')
      throw new TypeError('a transaction body must be synchronous');
    active = true;
    try {
      return run(() => {
        const result = body();
        if (isThenable(result)) throw new TypeError('a transaction body must be synchronous');
        return result;
      });
    } finally {
      active = false;
    }
  };
}

/** The part of `DurableObjectStorage` that is used here. */
export interface DurableStorage extends OlderStates {
  sql: { exec(sql: string, ...params: SqlValue[]): { toArray(): Row[] } };
  transactionSync<T>(body: () => T): T;
}

/** The part of `DurableObjectState` that is used here. */
export interface ObjectState {
  storage: DurableStorage;
  /** Ends this copy of the program. The next question starts another one. */
  abort(reason: string): void;
}

export function durableDriver(storage: DurableStorage): SqlDriver {
  return {
    exec: (sql, ...params) => storage.sql.exec(sql, ...params).toArray(),
    transaction: guardTransactions((body) => storage.transactionSync(body)),
  };
}
