import { PRODUCT } from '@invitedhands/protocol';
import { Cancelled } from '../packages/companion/src/errors.ts';
import { StreamPrompter, Terminal } from '../packages/companion/src/terminal.ts';
import type { Village } from './village.ts';

/** The practice world for people who like to type. Every command is the real one, and only the world around it is made up. */

const { bin } = PRODUCT;

const row = (left: string, right: string): string => `  ${left.padEnd(24)}${right}`;
const about = ({ world }: Village): string =>
  [
    '',
    'Here you can type the real commands without breaking anything. The projects, the other people, their AI and GitHub are made up.',
    '',
    row(`${bin} setup`, 'Answer the questions. Any GitHub name works here'),
    row(`${bin} work`, 'Do one job'),
    row(`${bin} watch`, 'What looked unusual in the projects that you help'),
    row(`${bin} status`, 'What is going on'),
    row(`${bin} stop`, 'Stop everything'),
    row(`${bin} help`, 'All commands'),
    '',
    'Only in this practice world:',
    '',
    row('others', 'Let the others work, and see how it goes on'),
    row('day, week', 'Let time pass'),
    row('thief', `Somebody steals an account and publishes a version of ${world.name}`),
    row('end', 'End the practice and delete everything'),
  ].join('\n');

/** Splits at spaces. Quotes keep words together. */
export const wordsOf = (line: string): string[] =>
  [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    ([, double, single, word]) => double ?? single ?? word!,
  );

export async function practiceCommands(
  village: Village,
  input: NodeJS.ReadStream | (NodeJS.ReadableStream & { isTTY?: boolean }),
  output: NodeJS.WritableStream,
): Promise<void> {
  /** A new one each time, because a command closes its own at the end. */
  const terminal = (): Terminal => {
    const prompter = new StreamPrompter(input as never, output as never, true);
    return new Terminal(output as never, output as never, prompter);
  };
  const say = (text: string): unknown => output.write(`${text}\n`);
  say(about(village));
  for (;;) {
    const own = terminal();
    const line = await own.prompter.line('\npractice> ').catch((error: unknown) => {
      if (error instanceof Cancelled) return 'end';
      throw error;
    });
    own.prompter.close();
    const [first = '', ...rest] = wordsOf(line);
    const before = village.story.length;
    if (first === 'end') return;
    if (first === bin) await village.you.type(rest, terminal());
    else if (first === 'others') await village.othersWork();
    else if (first === 'day') village.pass(1);
    else if (first === 'week') village.pass(7);
    else if (first === 'thief') village.steal();
    else if (first !== '')
      say(`This is not known here. Commands begin with "${bin}". To see them all: ${bin} help`);
    for (const told of village.story.slice(before)) say(`  ${told}`);
  }
}
