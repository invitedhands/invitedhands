import { createHash } from 'node:crypto';
import { type RepoRef, repoKey } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import type { AgentAdapter } from '../contracts.ts';
import { CliError, EXIT } from '../errors.ts';
import { Dialogue, type Person, type Typist } from '../flow/person.ts';
import { ABOUT_CHAT, type ToRead } from '../flow/to-read.ts';
import { type NoList, type OwnRequest, readWithLogin } from '../own/index.ts';
import type { Choice } from '../terminal.ts';
import { type OwnEntry, type OwnProject, OwnStore } from './own-store.ts';
import { usableAgents } from './suggest.ts';

/** Lines that are told get lost in a form and on the page, and only at a terminal can Git ask for a login. */
export const atATerminal = (person: Person): person is Typist =>
  !(person instanceof Dialogue) && 'fill' in person;

/** The most text that goes into the chat in one answer. A longer change is only read in the browser. */
export const MOST_FOR_CHAT = 40_000;
/** What was handed to an assistant, so that the next call asks for the answer instead of showing it again. */
const GIVEN = new WeakMap<Context, Set<string>>();
const markOf = (text: string): string => createHash('sha256').update(text).digest('hex');
const IN_CHAT = 'Your assistant got it for the chat. Read it there, or open it here.';

/** What every step needs: the one project, what is kept about it here, and how the person hears of something. */
export class OwnDesk {
  readonly ctx: Context;
  readonly repository: RepoRef;
  readonly store: OwnStore;
  readonly #open: ((text: string) => Promise<ToRead>) | null;
  /** Texts that the person wants in the chat. An assistant gets them as the words of strangers. */
  readonly inChat: { job: string; text: string }[] = [];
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
      choices: [{ value: 'close', label: 'OK, done' }],
    });
    return answer !== null;
  }

  /**
   * Asks only after the whole text was on the screen, or in a file that opened for it. With `about`, the person may also
   * have it in the chat. This returns 'chat' then, and asks for the answer the next time.
   */
  async afterReading<T extends string>(
    person: Person,
    {
      text,
      brief,
      about,
      ...question
    }: { text: string[]; brief: string[]; about?: string; ask: string; choices: Choice<T>[] },
  ): Promise<T | 'unread' | 'chat' | null> {
    if (this.#open === null) return person.choose({ facts: text, ...question });
    const whole = text.join('\n').trim();
    const given = GIVEN.get(this.ctx) ?? new Set<string>();
    if (about !== undefined && given.has(markOf(whole))) {
      const answer = await person.choose<T | 'open'>({
        facts: [...brief.slice(0, 1), IN_CHAT],
        ask: question.ask,
        choices: [...question.choices, { value: 'open', label: 'Open it in the browser first' }],
      });
      return answer === 'open' ? this.#askBeside(person, whole, question) : answer;
    }
    const used = this.inChat.reduce((sum, one) => sum + one.text.length, 0);
    const fits = about !== undefined && used + whole.length <= MOST_FOR_CHAT;
    const toChat = (): 'chat' => {
      this.inChat.push({ job: about!, text: whole });
      GIVEN.set(this.ctx, given.add(markOf(whole)));
      return 'chat';
    };
    if (fits && this.ctx.configs.load()?.read_in_chat) return toChat();
    const read = await person.choose({
      ...{ facts: [], brief, more: [] },
      ask: 'Do you want to read it now?',
      choices: [
        { value: 'yes', label: 'Yes, open in browser' },
        ...(fits ? ([{ value: 'chat', label: 'Show in chat (assistant reads it)' }] as const) : []),
        { value: 'no', label: 'Not now. It stays here' },
      ],
    });
    if (read === 'chat') {
      const sure = await person.choose({
        ...{ facts: [ABOUT_CHAT], only: [ABOUT_CHAT] },
        ask: 'Show this change in the chat?',
        choices: [
          { value: 'yes', label: 'Yes, in the chat' },
          { value: 'no', label: 'No, open it in the browser' },
        ],
      });
      if (sure === null) return null;
      return sure === 'yes' ? toChat() : this.#askBeside(person, whole, question);
    }
    if (read !== 'yes') return read && 'unread';
    return this.#askBeside(person, whole, question);
  }

  /** The question, while the text is open beside it. */
  async #askBeside<T extends string>(
    person: Person,
    text: string,
    question: { ask: string; choices: Choice<T>[] },
  ): Promise<T | null> {
    const { said, forget } = await this.#open!(text);
    try {
      return await person.choose({ facts: said.split('\n'), ...question });
    } finally {
      forget();
    }
  }
}
