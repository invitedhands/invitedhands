import { randomUUID } from 'node:crypto';
import type { Context } from '../context.ts';
import { Cancelled } from '../errors.ts';
import type { Choice } from '../terminal.ts';

/**
 * Every decision in this program is asked through `Person`. The terminal, an agent program's own dialog and the local
 * page implement it, so all three ask the same questions and none of them can skip one.
 */

export interface Question<T extends string = string> {
  /** What to know before answering. Lines written by strangers start with "  | ". */
  facts: string[];
  /**
   * What a form shows first. Together with the question it has at most four rows of 74 letters, because the form of an
   * assistant shows no more. It leaves out limits, never consequences.
   */
  brief?: string[];
  /** What somebody reads there who wants to know more, when the facts are too many for that. */
  more?: string[];
  /**
   * All that a form shows, in the setup. There, a choice "Read on" stood between the answers and was taken for one. What
   * does not fit has to be said before or afterwards.
   */
  only?: string[];
  /** An address that this program built, for something to do before the answer. */
  link?: { address: string; label: string };
  ask: string;
  /** None of them is ever preselected. */
  choices: Choice<T>[];
  /** Shown complete when the person asks for it. */
  details?: { label: string; text: string };
  /** When the question loses its point, such as the end of a reservation. */
  expires?: number;
}

/** Something to type. The answer is always text, also for a number. Label and hint have one row of 45 letters each. */
export interface Field {
  name: string;
  label: string;
  hint?: string;
  length?: { min: number; max: number };
  /** A whole number between these two. */
  whole?: { min: number; max: number };
  /** Makes it a switch, and says how it stands at the start. The answer is "yes" or "no". */
  on?: boolean;
  /** What the same person typed before, when only something else has to be corrected. */
  before?: string;
  /** What is wrong with this answer alone, or null. A terminal then asks only this one again. */
  wrong?: (typed: string) => string | null;
}

export interface Form {
  /** Stands first. A form of switches needs one. */
  ask?: string;
  /** At most four rows where only a few are shown, see `Typist.short`. */
  facts: string[];
  /** What was wrong with the last answer. Then a terminal does not repeat the facts, because they stand above. */
  problem?: string[];
  fields: Field[];
}
export type Typed = Record<string, string>;

export interface Person {
  /** How this person can stop work that is running. */
  readonly howToStop: string;
  tell(...lines: string[]): void;
  /** Null means that nobody answered, which always counts as no. */
  choose<T extends string>(question: Question<T>): Promise<T | null>;
  /** Calls back when the person wants everything to stop. Returns how to stop listening. */
  onStop(handler: (why: string) => void): () => void;
}

/** Somebody who can also type something, such as a name. The page has forms of its own for that. */
export interface Typist extends Person {
  /** Shows only a few rows at once, so a long text has to come in steps. */
  readonly short: boolean;
  /** Null means that nobody answered. */
  fill(form: Form): Promise<Typed | null>;
}

export const yesNo = (yes: string, no: string): Choice<'yes' | 'no'>[] => [
  { value: 'yes', label: yes },
  { value: 'no', label: no },
];

export function atTerminal(ctx: Context): Typist {
  const { term, deps } = ctx;
  /** Enter alone means "not now", as closing a form does. */
  const typeOne = async ({ label, hint, whole, wrong }: Field): Promise<string | null> => {
    if (whole) return String(await term.askNumber(label, whole.min, whole.max));
    for (;;) {
      const answer = await term.ask(`${hint ? `${label} (${hint})` : label}:`);
      if (answer.trim() === '') return null;
      const problem = wrong?.(answer) ?? null;
      if (problem === null) return answer;
      term.print(`  ${problem}`);
    }
  };
  const type = async ({ ask = '', facts, problem, fields }: Form): Promise<Typed | null> => {
    if (problem) term.print(...problem.map((line) => `  ${line}`));
    else if (facts.length > 0) term.print(...facts);
    if (fields.every(({ on }) => on !== undefined)) {
      const [names, on] = [fields, fields.filter((field) => field.on)].map((some) =>
        some.map(({ name }) => name),
      );
      const choices = fields.map(({ name, label, hint = '' }) => ({ value: name, label, hint }));
      const picked = await term.chooseSeveral(ask, choices, on!);
      return Object.fromEntries(names!.map((name) => [name, picked.includes(name) ? 'yes' : 'no']));
    }
    const typed: Typed = {};
    for (const field of fields) {
      const answer = await typeOne(field);
      if (answer === null) return null;
      typed[field.name] = answer;
    }
    return typed;
  };
  /** Ctrl+C during a question ends the question, so that a job is still given back. */
  const orNothing = async <T>(ask: () => Promise<T>): Promise<T | null> => {
    const stop = deps.onInterrupt(() => term.prompter.close());
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof Cancelled)) throw error;
      term.note(error.message);
      return null;
    } finally {
      stop();
    }
  };
  const answer = async <T extends string>(question: Question<T>): Promise<T> => {
    const { choices, ask, details } = question;
    if (question.facts.length > 0) term.print(...question.facts);
    if (question.link) term.print(`${question.link.label}: ${question.link.address}`);
    if (!details && choices.map((choice) => choice.value).join() === 'yes,no')
      return ((await term.confirm(ask)) ? 'yes' : 'no') as T;
    for (;;) {
      const shown = [...choices, ...(details ? [{ value: null, label: details.label }] : [])];
      const picked = await term.choose<T | null>(ask, shown);
      if (picked !== null) return picked;
      term.print(details!.text);
    }
  };
  return {
    howToStop: 'Press Ctrl+C to stop at any time.',
    short: false,
    tell: (...lines) => term.print(...lines),
    choose: (question) => orNothing(() => answer(question)),
    fill: (form) => orNothing(() => type(form)),
    onStop: (handler) => deps.onInterrupt(() => handler('you pressed Ctrl+C')),
  };
}

/**
 * For a job that started by itself. Nobody is there, so every question that a job can ask gets no answer, and that always
 * counts as no: a large download, another try, a project that was not chosen. What the person allowed beforehand is not
 * a question any more. A program that says yes to whatever it is asked must never exist here.
 */
export const nobody = (ctx: Context): Person => ({
  howToStop: '',
  tell: () => undefined,
  choose: async () => null,
  onStop: (handler) => ctx.deps.onInterrupt(() => handler('this computer ended the program')),
});

/** What a person is asked right now: to choose something, or to type something. */
export type Asking = { kind: 'question'; question: Question } | { kind: 'form'; form: Form };
type Kind = Asking['kind'];
/** The next question or the end. */
export type Turn<R, K extends Kind = Kind> =
  (Extract<Asking, { kind: K }> & { id: string }) | { kind: 'done'; result: R };

/** Longer than any name, code or address that we ask for. */
const MOST_TYPED = 500;

function fitting(asking: Asking, value: unknown): string | Typed | null {
  if (asking.kind === 'question')
    return asking.question.choices.find((choice) => choice.value === value)?.value ?? null;
  if (typeof value !== 'object' || value === null) return null;
  const typed: Typed = {};
  for (const { name, on } of asking.form.fields) {
    const given = Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
    if (on !== undefined) {
      // One that is missing was not switched on by anybody.
      if (given !== undefined && typeof given !== 'boolean') return null;
      typed[name] = given ? 'yes' : 'no';
      continue;
    }
    if (typeof given !== 'string' && typeof given !== 'number') return null;
    typed[name] = String(given).trim();
    if (typed[name].length > MOST_TYPED) return null;
  }
  return typed;
}

/** How long an unanswered question stays open. */
const ANSWER_MS = 10 * 60 * 1000;
const KEPT_LINES = 200;

/**
 * Runs a flow whose questions are answered from outside, one message at a time. It holds the flow between two
 * messages, so nothing about its state has to be handed out. `K` says what the other side can show: the page only
 * questions, and an assistant also something to type.
 */
export class Dialogue<R, K extends Kind = 'question'> implements Typist {
  readonly howToStop = 'You can stop it at any time.';
  readonly short = true;
  /** What the flow said so far. */
  readonly said: string[] = [];
  onTell: ((line: string) => void) | null = null;
  readonly #answerMs: number;
  readonly #now: () => number;
  readonly #stoppers = new Set<(why: string) => void>();
  readonly #ended: Promise<void>;
  #waiting: (() => void)[] = [];
  #open: { id: string; asking: Asking; settle: (value: string | Typed | null) => void } | null = null;
  #stopped = false;
  #outcome: { result: R } | { error: unknown } | null = null;

  constructor(
    flow: (person: 'form' extends K ? Typist : Person) => Promise<R>,
    now: () => number,
    answerMs = ANSWER_MS,
  ) {
    this.#answerMs = answerMs;
    this.#now = now;
    this.#ended = flow(this).then(
      (result) => this.#finish({ result }),
      (error: unknown) => this.#finish({ error }),
    );
  }

  #finish(outcome: { result: R } | { error: unknown }): void {
    this.#outcome = outcome;
    this.#wake();
  }

  #wake(): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const resolve of waiting) resolve();
  }

  tell(...lines: string[]): void {
    const flat = lines.flatMap((line) => line.split('\n'));
    this.said.push(...flat);
    this.said.splice(0, Math.max(0, this.said.length - KEPT_LINES));
    for (const line of flat) if (line.trim() !== '') this.onTell?.(line.trim());
  }

  choose<T extends string>(question: Question<T>): Promise<T | null> {
    return this.#ask(
      { kind: 'question', question: question as Question },
      question.expires,
    ) as Promise<T | null>;
  }

  fill(form: Form): Promise<Typed | null> {
    return this.#ask({ kind: 'form', form }) as Promise<Typed | null>;
  }

  #ask(asking: Asking, expires?: number): Promise<string | Typed | null> {
    if (this.#stopped) return Promise.resolve(null);
    return new Promise((resolve) => {
      const wait = expires === undefined ? this.#answerMs : expires - this.#now();
      const timer = setTimeout(() => settle(null), Math.max(0, Math.min(wait, 24 * 60 * 60 * 1000)));
      timer.unref();
      const settle = (value: string | Typed | null): void => {
        clearTimeout(timer);
        this.#open = null;
        resolve(value);
        this.#wake();
      };
      this.#open = { id: randomUUID(), asking, settle };
      this.#wake();
    });
  }

  onStop(handler: (why: string) => void): () => void {
    this.#stoppers.add(handler);
    return () => this.#stoppers.delete(handler);
  }

  /** What is going on right now, without waiting. Throws what the flow threw. */
  look(): Turn<R, K> | { kind: 'working' } {
    if (this.#outcome) {
      if ('error' in this.#outcome) throw this.#outcome.error;
      return { kind: 'done', result: this.#outcome.result };
    }
    return this.#open ? ({ ...this.#open.asking, id: this.#open.id } as Turn<R, K>) : { kind: 'working' };
  }

  /** Waits for the next question or the end. */
  async next(): Promise<Turn<R, K>> {
    for (;;) {
      const turn = this.look();
      if (turn.kind !== 'working') return turn as Turn<R, K>;
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
  }

  /** Resolves when this question is not open any more, for whatever reason. */
  async closed(id: string): Promise<void> {
    while (this.#open?.id === id) await new Promise<void>((resolve) => this.#waiting.push(resolve));
  }

  /** False when this question is not open any more. Anything that does not fit to it counts as no answer. */
  answer(id: string, value: unknown): boolean {
    const open = this.#open;
    if (!open || open.id !== id) return false;
    open.settle(fitting(open.asking, value));
    return true;
  }

  get over(): boolean {
    return this.#outcome !== null;
  }

  /** Ends an open question with no, refuses later ones and stops running work. Resolves when all is given back. */
  async stop(why: string): Promise<void> {
    this.#stopped = true;
    this.#open?.settle(null);
    for (const handler of this.#stoppers) handler(why);
    await this.#ended;
  }
}
