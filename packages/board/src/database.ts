import { say } from '@invitedhands/protocol';
import type { SqlDriver } from './driver.ts';
import { type Chosen, MARK, type OlderStates, whatStays } from './older-state.ts';
import { answer, type StoreAnswer } from './port.ts';
import { type BoardStore, openStore } from './store.ts';

/** One database with everything that is asked of it. At Cloudflare it is a Durable Object. */
export class BoardDatabase {
  readonly #open: () => BoardStore;
  readonly #sql: SqlDriver;
  readonly #older: OlderStates;
  readonly #clock: () => number;
  #store: BoardStore | null = null;
  #closed: string | null = null;

  constructor(
    sql: SqlDriver,
    older: OlderStates,
    { releases, clock = Date.now }: { releases: boolean; clock?: () => number },
  ) {
    this.#sql = sql;
    this.#older = older;
    this.#clock = clock;
    this.#open = () => openStore(sql, clock, { releases });
  }

  /** Opened by the first question and not before: a state that cannot be opened must not stop the way back. */
  call(method: string, args: unknown[]): StoreAnswer {
    if (this.#closed !== null) return { ok: false, code: 'paused', said: say('service_failed'), detail: '' };
    this.#store ??= this.#open();
    return answer(this.#store, method, args);
  }

  close(mark: string): ReturnType<typeof whatStays> {
    this.#closed = mark;
    return whatStays(this.#sql, this.#clock());
  }

  async choose(mark: string, to: number | string): Promise<Chosen> {
    // It started again meanwhile, or somebody else goes back as well. Then the notes may not be whole.
    const requireClosed = (): void => {
      if (this.#closed !== mark) throw new Error('it was not closed');
    };
    requireClosed();
    let bookmark: string;
    try {
      bookmark = typeof to === 'number' ? await this.#older.getBookmarkForTime(to) : to;
    } catch (error) {
      return { refused: String(error).slice(0, 200) };
    }
    requireClosed();
    try {
      this.#sql.exec('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', MARK, mark);
    } catch {
      // Then this state is so broken that nobody will take it for the older one.
    }
    return { undo: await this.#older.onNextSessionRestoreBookmark(bookmark) };
  }
}
