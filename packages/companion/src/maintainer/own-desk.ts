import { type RepoRef, repoKey } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import type { AgentAdapter } from '../contracts.ts';
import { CliError, EXIT } from '../errors.ts';
import { Dialogue, type Person, type Typist } from '../flow/person.ts';
import type { ToRead } from '../flow/to-read.ts';
import { type NoList, type OwnRequest, readWithLogin } from '../own/index.ts';
import type { Choice } from '../terminal.ts';
import { type OwnEntry, type OwnProject, OwnStore } from './own-store.ts';
import { usableAgents } from './suggest.ts';

/** Lines that are told get lost in a form and on the page, and only at a terminal can Git ask for a login. */
export const atATerminal = (person: Person): person is Typist =>
  !(person instanceof Dialogue) && 'fill' in person;

/** What every step needs: the one project, what is kept about it here, and how the person hears of something. */
export class OwnDesk {
  readonly ctx: Context;
  readonly repository: RepoRef;
  readonly store: OwnStore;
  readonly #open: ((text: string) => Promise<ToRead>) | null;
  /** Requests that cannot be done, by the code of the reason. Null: the list by label. The person has read why. */
  readonly unable: { request: OwnRequest | null; code: NoList['code'] }[] = [];

  /**
   * `open`: only for an assistant, whose forms show a few rows. It puts a long text where the person reads it, and says
   * where that is.
   */
  constructor(ctx: Context, repository: RepoRef, open: ((text: string) => Promise<ToRead>) | null = null) {
    this.ctx = ctx;
    this.repository = repository;
    this.store = new OwnStore(ctx.paths, ctx.deps.now);
    this.#open = open;
  }

  /** All questions here name this project, so a job of another one never gets one of them. */
  requireMine(entries: readonly OwnEntry[]): void {
    const other = entries.find(({ job }) => repoKey(job.repository) !== this.key);
    if (!other) return;
    const { owner, name } = other.job.repository;
    throw new CliError(EXIT.problem, `This work is for ${owner}/${name}, and not for ${this.name}.`);
  }

  get key(): string {
    return repoKey(this.repository);
  }

  get name(): string {
    return `${this.repository.owner}/${this.repository.name}`;
  }

  /** With the login of `gh` only after a yes to that. GitHub then answers more questions an hour. */
  fetch(project: OwnProject | null): typeof fetch {
    const { gh, fetch: open } = this.ctx.deps;
    return gh && project?.github_login === true ? readWithLogin(gh) : open;
  }

  async agents(): Promise<AgentAdapter[]> {
    const { agents, problems } = await usableAgents(this.ctx);
    if (agents.length > 0) return agents;
    throw new CliError(EXIT.setup, 'No AI assistant on this computer can do that.', null, problems);
  }

  /** What the person chose before, or what is usual. */
  settingsOf(writer: string): OwnProject {
    return (
      this.store.project(this.repository) ?? {
        ...{ repository: this.repository, writer, reader: null, at: this.ctx.deps.now() },
        ...{ github_login: null, run_tests: false, how_often_read: 'when_it_matters' },
        ...{ main: null, id: null },
      }
    );
  }

  /** The end of something. False when nobody was there to read it. */
  async tell(person: Person, brief: string, lines: string[] = []): Promise<boolean> {
    if (atATerminal(person)) {
      person.tell('', brief, ...lines);
      return true;
    }
    const answer = await person.choose({
      // A form of an assistant begins with a question, or nobody sees that it waits for something.
      ...(this.#open
        ? { facts: [brief, ...lines], ask: 'Have you read this?' }
        : { facts: lines, ask: brief }),
      choices: [{ value: 'close', label: 'Close this' }],
    });
    return answer !== null;
  }

  /** Asks only after the whole text was on the screen, or in a file that opened for it. */
  async afterReading<T extends string>(
    person: Person,
    { text, brief, ...question }: { text: string[]; brief: string[]; ask: string; choices: Choice<T>[] },
  ): Promise<T | 'unread' | null> {
    if (this.#open === null) return person.choose({ facts: text, ...question });
    const read = await person.choose({
      ...{ facts: [], brief, more: [] },
      ask: 'Do you want to read it now?',
      choices: [
        { value: 'yes', label: 'Yes, open it' },
        { value: 'no', label: 'Not now. It stays here' },
      ],
    });
    if (read !== 'yes') return read && 'unread';
    const { said, forget } = await this.#open(text.join('\n'));
    try {
      return await person.choose({ facts: said.split('\n'), ...question });
    } finally {
      forget();
    }
  }
}
