import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensurePrivateDir, touchPrivate } from './files.ts';

/**
 * A process lock held by the operating system. An empty SQLite file is only the handle: the lock disappears with
 * the process, so a crash never leaves a stale lock that somebody has to judge and delete.
 */
export class Busy extends Error {}

export interface Lock {
  release(): void;
}

export function acquireLock(file: string, waitMs: number): Lock {
  ensurePrivateDir(path.dirname(file));
  touchPrivate(file);
  const db = new DatabaseSync(file, { timeout: waitMs });
  try {
    db.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === 5) throw new Busy(`${file} is held by another process`);
    throw error;
  }
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      db.exec('ROLLBACK');
      db.close();
    },
  };
}

export function withLock<T>(file: string, body: () => T): T {
  const lock = acquireLock(file, 5000);
  try {
    return body();
  } finally {
    lock.release();
  }
}
