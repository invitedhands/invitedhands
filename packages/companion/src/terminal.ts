import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { hidesText, revealLine } from '@invitedhands/protocol';
import { Cancelled } from './errors.ts';

/**
 * Plain text in, plain text out. No colour, no cursor movement, no spinners: the same output works in a terminal,
 * a log file and a screen reader, so there is nothing for NO_COLOR to switch off.
 */

/** Terminal escapes, direction overrides and invisible characters could make untrusted text imitate our own output. */
const UNSAFE = /[\p{Cc}\u2028\u2029\p{Default_Ignorable_Code_Point}]/gu;

/** Untrusted text on one line. */
export function safe(text: string, max = 200): string {
  const flat = text.replace(/[\t\n]+/g, ' ').replace(UNSAFE, '');
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/**
 * Text that a person answers for, such as a change. Nothing is cut and invisible characters are written out. Each
 * line gets a prefix, so none of it can pass for a line of ours.
 */
export function fullText(text: string, prefix = '  | '): string {
  const lines = text.trimEnd().split('\n');
  return lines.map((line) => prefix + revealLine(line)).join('\n');
}

/** Text to copy into a file. Only a line that hides something is written differently from what it is. */
export const copyText = (text: string): string =>
  text
    .trimEnd()
    .split('\n')
    .map((line) => (hidesText(line) ? revealLine(line) : line))
    .join('\n');

export interface Choice<T> {
  value: T;
  label: string;
  /** What it means, on a line of its own. */
  hint?: string;
}

const listed = <T>(choices: Choice<T>[], mark: (choice: Choice<T>) => [before: string, after: string]) =>
  choices.flatMap((choice, index) => {
    const [before, after] = mark(choice);
    return [
      `  ${index + 1}. ${before}${choice.label}${after}`,
      ...(choice.hint ? [`     ${choice.hint}`] : []),
    ];
  });

/** The only way anything in this program obtains an answer from a person. Tests supply their own. */
export interface Prompter {
  /** True only when a person can read the question and type an answer. */
  readonly interactive: boolean;
  line(question: string): Promise<string>;
  /** The same for a secret. Nothing of it appears on the screen. */
  hidden?(question: string): Promise<string>;
  close(): void;
}

/** What a terminal sends for keys that are no text, such as arrows, and around text that was pasted. */
const KEY = /\u001b(?:\[[\d;?]*[ -/]*[@-~]|O.)/g;
const LONGEST_SECRET = 4096;

export class StreamPrompter implements Prompter {
  readonly interactive: boolean;
  readonly #input: Readable & { isTTY?: boolean; setRawMode?: (raw: boolean) => unknown };
  readonly #output: Writable;
  readonly #typed: boolean;
  #reader: Interface | null = null;
  #lines: string[] = [];
  #waiting: { resolve: (line: string) => void; reject: (error: Error) => void } | null = null;
  #ended = false;
  #stopHidden: (() => void) | null = null;

  constructor(input: Readable & { isTTY?: boolean }, output: Writable, interactive: boolean) {
    this.#input = input;
    this.#output = output;
    this.interactive = interactive;
    this.#typed = input.isTTY === true;
  }

  #open(): void {
    if (this.#reader) return;
    // `terminal: false` leaves line editing and Ctrl+C to the terminal itself.
    const reader = createInterface({ input: this.#input, terminal: false });
    this.#reader = reader;
    reader.on('line', (line) => {
      const waiting = this.#waiting;
      this.#waiting = null;
      if (waiting) waiting.resolve(line);
      else this.#lines.push(line);
    });
    reader.on('close', () => {
      // Set aside for a hidden answer, which reads the input itself.
      if (this.#reader !== reader) return;
      this.#ended = true;
      this.#waiting?.reject(new Cancelled('Cancelled: the input ended before an answer was given.'));
      this.#waiting = null;
    });
  }

  async line(question: string): Promise<string> {
    this.#open();
    // Whatever was typed before the question appeared cannot be an answer to it.
    if (this.#typed) this.#lines = [];
    this.#output.write(question);
    const ready = this.#lines.shift();
    if (ready !== undefined) return ready;
    if (this.#ended) throw new Cancelled('Cancelled: the input ended before an answer was given.');
    return new Promise((resolve, reject) => {
      this.#waiting = { resolve, reject };
    });
  }

  async hidden(question: string): Promise<string> {
    const input = this.#input;
    // Without this switch, everything typed would stay readable on the screen.
    if (!this.#typed || !input.setRawMode || this.#ended)
      throw new Cancelled('Cancelled: this terminal cannot hide what you type.');
    const reader = this.#reader;
    this.#reader = null;
    this.#lines = [];
    reader?.close();
    this.#output.write(question);
    input.setRawMode(true);
    const answer = Promise.withResolvers<string>();
    let text = '';
    const read = (chunk: Buffer | string): void => {
      for (const char of String(chunk).replace(KEY, '')) {
        // Ctrl+C and Ctrl+D arrive as characters while the terminal hides the input.
        if (char === '\u0003' || char === '\u0004') answer.reject(new Cancelled());
        else if (char === '\r' || char === '\n') answer.resolve(text);
        else if (char === '\u007f' || char === '\b') text = text.slice(0, -1);
        else if (char >= ' ' && text.length < LONGEST_SECRET) text += char;
      }
    };
    const end = (): void => answer.reject(new Cancelled());
    input.on('data', read).on('end', end).resume();
    this.#stopHidden = end;
    try {
      return await answer.promise;
    } finally {
      this.#stopHidden = null;
      input.off('data', read).off('end', end);
      input.setRawMode(false);
      input.pause();
      this.#output.write('\n');
    }
  }

  close(): void {
    this.#stopHidden?.();
    this.#reader?.close();
    this.#input.pause();
  }
}

export class Terminal {
  readonly #out: Writable;
  readonly #err: Writable;
  readonly prompter: Prompter;

  constructor(out: Writable, err: Writable, prompter: Prompter) {
    this.#out = out;
    this.#err = err;
    this.prompter = prompter;
  }

  get interactive(): boolean {
    return this.prompter.interactive;
  }

  print(...lines: string[]): void {
    this.#out.write(`${lines.join('\n')}\n`);
  }

  note(...lines: string[]): void {
    this.#err.write(`${lines.join('\n')}\n`);
  }

  json(value: unknown): void {
    this.#out.write(`${JSON.stringify(value, null, 2)}\n`);
  }

  async ask(question: string): Promise<string> {
    const answer = await this.prompter.line(`${question} `);
    if (!this.prompter.interactive) this.print('');
    return answer.trim();
  }

  /** For a secret. It is not shown, and nothing of it is kept here. */
  async askHidden(question: string): Promise<string> {
    if (!this.prompter.hidden) throw new Cancelled('Cancelled: this terminal cannot hide what you type.');
    return this.prompter.hidden(`${question} `);
  }

  /** Only a typed yes counts. An empty line repeats the question; three unclear answers mean no. */
  async confirm(question: string): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const answer = (await this.ask(`${question} Type yes or no:`)).toLowerCase();
      if (answer === 'yes' || answer === 'y') return true;
      if (answer === 'no' || answer === 'n') return false;
    }
    this.print('No clear answer, so this counts as no.');
    return false;
  }

  /** Enter takes `preset`, which is our recommendation, an earlier answer of the person, or just the usual answer. */
  async choose<T>(
    question: string,
    choices: Choice<T>[],
    preset?: T,
    why: 'recommended' | 'kept' | 'usual' = 'recommended',
  ): Promise<T> {
    const known = choices.find(({ value }) => preset !== undefined && value === preset);
    const [mark, enter] = {
      recommended: [' (recommended)', 'Press Enter for the recommended answer'],
      kept: [' (your answer now)', 'Press Enter to keep your answer'],
      usual: ['', `Press Enter for ${choices.indexOf(known!) + 1}`],
    }[why] as [string, string];
    this.print('', question, ...listed(choices, (choice) => ['', choice === known ? mark : '']));
    for (let attempt = 0; attempt < 5; attempt++) {
      const answer = await this.ask(
        `${known ? `${enter}, or type` : 'Type'} a number from 1 to ${choices.length}:`,
      );
      if (known && answer === '') return known.value;
      const picked = /^\d{1,2}$/.test(answer) ? choices[Number(answer) - 1] : undefined;
      if (picked) return picked.value;
    }
    throw new Cancelled('Cancelled: no valid choice was made.');
  }

  /** Several answers at once. The recommended ones are marked, and Enter keeps them. With none, there has to be an answer. */
  async chooseSeveral<T>(question: string, choices: Choice<T>[], recommended: readonly T[]): Promise<T[]> {
    this.print(
      '',
      question,
      ...listed(choices, ({ value }) => [recommended.includes(value) ? '[x] ' : '[ ] ', '']),
    );
    const example = choices.length > 2 ? '1 3' : '1 2';
    for (let attempt = 0; attempt < 5; attempt++) {
      const answer = await this.ask(
        recommended.length > 0
          ? `Press Enter for the marked ones, or type all numbers you want, such as ${example}:`
          : `Type all numbers you want, such as ${example}:`,
      );
      if (answer === '' && recommended.length > 0) return [...recommended];
      const picked = answer
        .split(/[\s,]+/)
        .map((text) => choices[/^\d{1,2}$/.test(text) ? Number(text) - 1 : -1]);
      if (picked.every((choice) => choice !== undefined))
        return choices.filter((choice) => picked.includes(choice)).map(({ value }) => value);
    }
    throw new Cancelled('Cancelled: no valid choice was made.');
  }

  async askNumber(question: string, min: number, max: number): Promise<number> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const answer = await this.ask(`${question} (${min} to ${max}):`);
      const value = Number(answer);
      if (/^\d{1,4}$/.test(answer) && value >= min && value <= max) return value;
    }
    throw new Cancelled('Cancelled: no valid number was given.');
  }
}

/** Left-aligned columns separated by two spaces. */
export function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const row of rows)
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  return rows
    .map((row) =>
      row
        .map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index]!)))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

export const plural = (count: number, noun: string, many = `${noun}s`): string =>
  `${count} ${count === 1 ? noun : many}`;

/**
 * By the clock and the time zone of the computer, like everything that a person reads. Only the days of the public record
 * and the times of a signed check are the same for everybody, and `minute` says so.
 */
export function localTime(ms: number): string {
  const parts = LOCAL.formatToParts(ms);
  const part = (wanted: Intl.DateTimeFormatPartTypes): string =>
    parts.find(({ type }) => type === wanted)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')} ${part('year')}, ${part('hour')}:${part('minute')}`;
}
const LOCAL = new Intl.DateTimeFormat('en-GB', {
  ...{ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  ...{ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
});
/** Such as "5 January 2027". Days of the public record are the same everywhere, so they are said in `UTC`. */
export const dayInWords = (ms: number, timeZone?: 'UTC'): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone }).format(ms);
/** `2027-12` is "December 2027". A month is no moment, so it is the same everywhere. */
export const monthInWords = (month: string): string =>
  dayInWords(Date.parse(`${month}-01`), 'UTC').replace(/^\d+ /, '');
/** The day alone, for lists. */
export function localDay(ms: number): string {
  const at = new Date(ms);
  const two = (count: number): string => String(count).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** Next to something signed that several people hold, so it says which clock it means. */
export const minute = (ms: number): string =>
  `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
