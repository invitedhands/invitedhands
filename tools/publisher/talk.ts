import { setTimeout as wait } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

/** What stands on the screen, and what a person types. Tests bring a stand-in. */
export interface Talk {
  say(...lines: string[]): void;
  ask(question: string): Promise<string>;
  /** Nothing of the answer is shown. */
  askHidden(question: string): Promise<string>;
  /** Shows something that must not stay on the screen, until `body` is over. */
  alone<T>(body: () => Promise<T>): Promise<T>;
  /** Around a whole command: what is typed while no question is open does not show, and no shell gets it afterwards. */
  around?<T>(body: () => Promise<T>): Promise<T>;
}

export class Stopped extends Error {}

/** For error texts, which can hold anything. Line breaks stay, and other signs that steer or hide text become `?`. */
export const plain = (text: string): string =>
  text.replace(/(?!\n)[\p{Cc}\u2028\u2029\p{Default_Ignorable_Code_Point}]/gu, '?');

/** Gets what is typed while a question is open. */
let answer: ((text: string) => void) | null = null;
const STOP = '\u0003';
const typed = (text: string): void => {
  if (answer) answer(text);
  else if (text.includes(STOP)) process.exit(130);
};

const asks = (question: string, shows: boolean): Promise<string> =>
  new Promise((resolve, reject) => {
    const { stdout } = process;
    const show = (text: string): void => void (shows && stdout.write(text));
    let words = '';
    const end = (then: () => void): void => {
      answer = null;
      stdout.write('\n');
      then();
    };
    answer = (text) => {
      for (const letter of stripVTControlCharacters(text)) {
        if (letter === '\r' || letter === '\n') return end(() => resolve(words.trim()));
        if (letter === STOP || letter === '\u0004') return end(() => reject(new Stopped()));
        if (letter === '\u007f' || letter === '\b') {
          if (words) show('\b \b');
          words = [...words].slice(0, -1).join('');
        } else if (letter >= ' ') {
          words += letter;
          show(letter);
        }
      }
    };
    stdout.write(`${question} `);
  });

/** Works only inside of `around`. */
export const terminal: Talk = {
  say: (...lines) => console.log(lines.join('\n')),
  ask: (question) => asks(question, true),
  askHidden: (question) => asks(question, false),
  async alone(body) {
    const { stdout } = process;
    // A second screen, as editors use it. Each line is emptied before it closes, for terminals that keep it.
    const close = (): void => {
      stdout.write(`\u001b[H${'\u001b[2K\u001b[B'.repeat(stdout.rows || 100)}\u001b[?1049l`);
    };
    stdout.write('\u001b[?1049h\u001b[H');
    process.once('exit', close);
    try {
      return await body();
    } finally {
      process.off('exit', close);
      close();
    }
  },
  async around(body) {
    const { stdin } = process;
    stdin.setRawMode(true).setEncoding('utf8').on('data', typed).resume();
    try {
      return await body();
    } finally {
      // Whatever was typed at the last moment would go to the shell, which keeps it in its history.
      await wait(100);
      stdin.off('data', typed).setRawMode(false).pause();
    }
  },
};
