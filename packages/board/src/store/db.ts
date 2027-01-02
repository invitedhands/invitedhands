import type { Said } from '@invitedhands/protocol';
import type { SqlDriver, SqlValue } from '../driver.ts';
import { Limiters } from '../limiter.ts';
import { DAY, LIMITS, MINUTE } from '../limits.ts';
import { Memo } from '../memo.ts';
import type { RepoRow } from '../rows.ts';
import { migrate } from '../schema.ts';

/** What the operator can stop: all work, or only that pull requests open. */
export interface Switches {
  work: boolean;
  releases: boolean;
}

/**
 * The database, and what the object only remembers for as long as it runs. Every function in this folder gets it first.
 * Whatever changes something does it inside one `tx`, and never waits there.
 */
export class Db {
  readonly sql: SqlDriver;
  readonly clock: () => number;
  readonly limiters = new Limiters();
  readonly requests = this.limiters.make(LIMITS.requestsPerMinute, MINUTE);
  readonly upstream = this.limiters.make(LIMITS.upstreamPerTenMinutes, 10 * MINUTE);
  /** What somebody reads from GitHub right now, to tell others that asking again soon is worth it. */
  readonly reading = new Map<string, { repo: string; pulls: boolean; list: boolean; since: number }>();
  list: { text: string; until: number } | null = null;
  readonly publicUpstream = this.limiters.make(LIMITS.publicUpstreamPerTenMinutes, 10 * MINUTE);
  /** Projects added without an account. Addresses are only in memory, until the maintenance after these ten minutes. */
  readonly registering = this.limiters.make(LIMITS.strangersRegister.together, 10 * MINUTE);
  readonly registeringFrom = this.limiters.make(LIMITS.strangersRegister.perAddress, 10 * MINUTE);
  /** Proofs of an account that we looked at, with addresses in the same way. */
  readonly proofs = this.limiters.make(LIMITS.proofs.together, 10 * MINUTE);
  readonly firstProofs = this.limiters.make(LIMITS.proofs.firstTries, 10 * MINUTE);
  readonly proofsFrom = this.limiters.make(LIMITS.proofs.perAddress, 10 * MINUTE);
  readonly proofsOf = this.limiters.make(LIMITS.proofs.perAccount, 10 * MINUTE);
  /** Work that started today, by the owner of the project. Enough in memory: a board that forgets it is quiet. */
  readonly started = this.limiters.make(Number.POSITIVE_INFINITY, DAY);
  readonly refused = new Memo<{ until: number; said: Said; detail: string }>();
  /** When a page of results was last compared with GitHub. */
  readonly pages = new Memo<number>();
  /** Until the operator has said something. */
  readonly at_first: Switches;

  constructor(sql: SqlDriver, clock: () => number, at_first: Switches) {
    this.sql = sql;
    this.clock = clock;
    this.at_first = at_first;
    migrate(sql);
  }

  all<T>(sql: string, ...params: SqlValue[]): T[] {
    return this.sql.exec(sql, ...params) as T[];
  }

  one<T>(sql: string, ...params: SqlValue[]): T | null {
    return this.all<T>(sql, ...params)[0] ?? null;
  }

  /** Rows inserted, updated or deleted since the database was opened. */
  written(): number {
    return this.one<{ n: number }>('SELECT total_changes() AS n')!.n;
  }

  tx<T>(body: (now: number) => T): T {
    return this.sql.transaction(() => body(this.clock()));
  }
}

/**
 * Writes one row. A column that is left out gets the default of the schema, and `insert<SomeRow>` lets the compiler find
 * a forgotten one. `rest`: what comes after the values, for a row that can be there already.
 */
export function insert<Row extends object>(db: Db, table: string, row: Row, rest = ''): void {
  const values = Object.values(row) as SqlValue[];
  const marks = values.map(() => '?').join(', ');
  db.sql.exec(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${marks}) ${rest}`, ...values);
}

/** For `rest`: the row that is there gets these columns of the new one. */
export const update = (key: string, ...columns: string[]): string =>
  `ON CONFLICT (${key}) DO UPDATE SET ${columns.map((name) => `${name} = excluded.${name}`).join(', ')}`;

export const setting = (db: Db, key: string, value: string): void =>
  insert(db, 'settings', { key, value }, update('key', 'value'));

export const repoRow = (db: Db, key: string): RepoRow | null =>
  db.one<RepoRow>('SELECT * FROM repositories WHERE key = ?', key);
