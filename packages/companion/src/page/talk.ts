import type { Context } from '../context.ts';
import type { AgentAdapter } from '../contracts.ts';
import { CliError } from '../errors.ts';
import { Dialogue, type Person } from '../flow/person.ts';
import { type Suggested, usableAgents } from '../maintainer/suggest.ts';
import type { Place } from './app.ts';
import type { Fields } from './fields.ts';
import type { Shell } from './html.ts';
import { question, working } from './views.ts';

/**
 * Work that goes on behind a page, such as an assistant that reads the project: its questions, what it says, and its end.
 * `page` is the page that shows it. Its buttons are called `<page>-answer` and `<page>-stop`.
 */
export class Talk {
  readonly #ctx: Context;
  readonly #page: string;
  readonly #answerMs: number | undefined;
  #run: Dialogue<string[]> | null = null;

  constructor(ctx: Context, page: string, answerMs?: number) {
    this.#ctx = ctx;
    this.#page = page;
    this.#answerMs = answerMs;
  }

  get running(): boolean {
    return this.#run !== null && !this.#run.over;
  }

  /** What `work` returns is the notice on the next page. */
  start(work: (person: Person, said: readonly string[]) => Promise<string[]>): void {
    this.#run = new Dialogue(
      (person) => work(person, this.#run?.said ?? []),
      this.#ctx.deps.now,
      this.#answerMs,
    );
  }

  /** With an assistant of the person. They pick one when there are several. */
  async startAssistant(
    notice: string[],
    say: { which: string; done: string; without: string; none: string },
    work: (person: Person, adapter: AgentAdapter) => Promise<Suggested>,
  ): Promise<void> {
    const { agents, problems } = await usableAgents(this.#ctx);
    if (agents.length === 0) {
      notice.push('No AI assistant on this computer can do that from here.', ...problems, say.none);
      return;
    }
    this.start(async (person, said) => {
      const picked =
        agents.length === 1
          ? agents[0]!.id
          : await person.choose({
              facts: [],
              ask: say.which,
              choices: agents.map(({ id, display_name }) => ({ value: id, label: display_name })),
            });
      const adapter = agents.find(({ id }) => id === picked);
      const outcome = adapter ? await work(person, adapter) : 'declined';
      if (outcome === 'suggested') return [say.done];
      return [...(outcome === 'failed' ? said.slice(-1) : ['Your AI was not started.']), say.without];
    });
  }

  /** Null when nothing goes on. What came out of it was moved into the notice then. */
  show(place: Place, notice: string[], ask: typeof question = question): Shell | null {
    const run = this.#run;
    if (!run) return null;
    try {
      const turn = run.look();
      if (turn.kind === 'question') return ask(place, notice, turn.id, turn.question, `${this.#page}-answer`);
      if (turn.kind === 'working')
        return working(place, notice, run.said, { stop: `${this.#page}-stop`, stay: this.#page });
      notice.push(...turn.result);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      notice.push(...error.lines);
    }
    this.#run = null;
    return null;
  }

  /** True when the button was for this, or when no other one may do anything because the work still goes on. */
  async press(view: string, fields: Fields, notice: string[]): Promise<boolean> {
    if (view === `${this.#page}-answer`) {
      if (!this.#run?.answer(fields.get('question') ?? '', fields.get('answer') ?? ''))
        notice.push('That question was not open any more. Nothing was done.');
      return true;
    }
    if (view === `${this.#page}-stop`) {
      await this.#run?.stop('you pressed Stop');
      return true;
    }
    return this.running;
  }

  async stop(why: string): Promise<void> {
    await this.#run?.stop(why);
  }

  /** Nothing of it is shown any more. */
  forget(): void {
    this.#run = null;
  }
}
