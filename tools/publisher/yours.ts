import type { Envelope } from '@invitedhands/protocol/basics';
import { dayOf, inWords, type Memory, readMemory, remember } from './memory.ts';
import { hereIn } from './places.ts';
import { commandAt } from './program.ts';
import { Problem, readFor, type World } from './world.ts';

/** The two questions about who signed a line. After a theft, only the person can answer them. */

export const commandOf = ({ home }: World): string => (home ? commandAt(home) : 'node tools/publisher.mjs');

/**
 * What the list has and this computer did not sign. Whoever stole a key signs somewhere else, and nothing of theirs may
 * be called "yours" here.
 */
export async function askAboutOthers(world: World, key: string, list: readonly Envelope[]): Promise<Memory> {
  const { talk } = world;
  const memory = await readMemory(world, key);
  const known = new Set(memory.counts.map(({ payload }) => payload));
  const others = (await readFor(world, list))
    .flatMap(({ valid }) => valid)
    .filter(({ envelope, names }) => {
      const version = names !== null && names !== 'something newer' ? names.version : null;
      return !known.has(envelope.payload) && !(version && memory.ended.has(version));
    })
    .map(({ envelope }) => envelope);
  if (others.length === 0) return memory;
  talk.say(
    `This was signed with a key of yours, but not ${hereIn(world.home)}:`,
    // Every one of them. Whoever has our GitHub account chooses their order, and would hide the one that matters.
    ...[...new Map(others.map((line) => [line.payload, inWords(line)])).values()].map((line) => `  ${line}`),
    '',
    'Say yes only when you remember each of them, for example from another computer or another stick of yours.',
  );
  if (!/^y(?:es)?$/i.test(await talk.ask('Did you sign all of this yourself? (yes or no)')))
    throw new Problem(
      `Nothing was signed. If one of them is not yours, somebody else has your key.\nEnd it now, with the one on paper: ${commandOf(world)} end-key`,
    );
  remember(key, others, Date.now());
  return readMemory(world, key);
}

/** Whoever stole the key can have signed something as well, so the person says which lines are really theirs. */
export async function askWhich(
  { talk, home }: World,
  lost: readonly Envelope[],
  { since }: Memory,
): Promise<Envelope[]> {
  const isMine = ({ payload }: Envelope): boolean => since.get(payload) === null;
  const lines = [...lost.filter(isMine), ...lost.filter((line) => !isMine(line))];
  const about = (line: Envelope): string => {
    const at = since.get(line.payload);
    if (at === undefined) return '';
    return at === null ? '  (signed here)' : `  (not signed here, you said yes to it on ${dayOf(at)})`;
  };
  talk.say(
    '',
    `All of this was signed with the usual key. What was not signed ${hereIn(home)} can be from the thief:`,
    ...lines.map((line, at) => `  ${at + 1}.  ${inWords(line)}${about(line)}`),
    '',
    'What is really yours gets signed again with the paper now. The computers that have such a version take a new',
    'one only when somebody still vouches for theirs. If you are not sure about a line, leave it out.',
  );
  for (;;) {
    const typed = await talk.ask('Which numbers are yours? For example: 1 2. Or: all. Or: none.');
    if (/^all$/i.test(typed)) return lines;
    if (/^none$/i.test(typed)) return [];
    const picked = typed.split(/[\s,]+/).map((one) => lines[Number(one) - 1]);
    if (picked.every((one) => one !== undefined)) return [...new Set(picked)];
    talk.say(`Please type numbers from 1 to ${lines.length}.`);
  }
}
