import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { guardTransactions, type Row, type SqlDriver } from './driver.ts';

export interface NodeDriver extends SqlDriver {
  close(): void;
}

/** `path` is a file, or ":memory:" for a store that disappears with the process. */
export function nodeDriver(path: string): NodeDriver {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
  const statements = new Map<string, StatementSync>();
  return {
    exec(sql, ...params) {
      let statement = statements.get(sql);
      if (!statement) {
        statement = db.prepare(sql);
        statements.set(sql, statement);
      }
      return statement.all(...params) as Row[];
    },
    transaction: guardTransactions((body) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = body();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    }),
    close: () => db.close(),
  };
}
