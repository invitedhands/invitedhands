import { isLocal } from './config.ts';
import { Board, type BoardConfig, type ServiceOptions } from './service/board.ts';
import * as deciding from './service/deciding.ts';
import * as people from './service/people.ts';
import * as projects from './service/projects.ts';
import * as recording from './service/recording.ts';
import * as versions from './service/versions.ts';

export { type BoardConfig, RawJson, type ServiceOptions, type SignedRequest } from './service/board.ts';

/** A board that somebody only tries on their own computer sends nothing to GitHub by itself. */
const maySearch = ({ find_projects, find_projects_locally, simulated, origin }: BoardConfig): boolean =>
  Boolean(find_projects) && !simulated && (Boolean(find_projects_locally) || !isLocal(origin));

/**
 * The board of one process: what the routes in `http.ts` work with, and what runs by the clock. It keeps nothing that has
 * to last, that is in the store, so any number of copies can run.
 */
export class BoardService {
  readonly config: BoardConfig;
  readonly board: Board;

  constructor(options: ServiceOptions) {
    this.config = options.config;
    this.board = new Board(options);
  }

  /** Deadlines, retention, postponed decisions and pull request outcomes. */
  async maintain(): Promise<void> {
    this.board.limiters.turn(this.board.now());
    await this.board.store.cleanup();
    for (const id of await this.board.store.dueTasks())
      await this.board.quietly('maintain', () => deciding.recheck(this.board, id));
    await this.board.store.timerRan('upkeep');
  }

  async lookAround(): Promise<void> {
    if (await this.#fetchOneThing()) await this.board.store.timerRan('look_around');
  }

  /**
   * What we fetch for ourselves, one thing in each run, because the free plan gives each one 10 ms. False when something
   * could not be read, so a key for GitHub that is wrong or has ended does not look like a board that is well.
   */
  async #fetchOneThing(): Promise<boolean> {
    let isDone = false;
    let isWell = true;
    for (const [where, turn] of [
      ['record', recording.writeLines],
      ['versions', versions.readVersions],
      ['people', people.lookAtProject],
    ] as const) {
      if (isDone) break;
      const went = await this.board.quietly(where, async () => {
        isDone = await turn(this.board);
      });
      isWell &&= went;
    }
    if (isDone || !maySearch(this.config)) return isWell;
    return (await this.board.quietly('finding', () => projects.findProjects(this.board))) && isWell;
  }
}
