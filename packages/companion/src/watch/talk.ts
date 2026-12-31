import { PRODUCT, type RepoRef, repoKey } from '@invitedhands/protocol';
import { removeEntry, watchByItself, watchOnlyWhenAsked } from '../background/switch.ts';
import { Timer } from '../background/timer.ts';
import type { Context } from '../context.ts';
import { type Person, yesNo } from '../flow/person.ts';
import { saidYes } from '../flow/setup.ts';
import { nameInRow } from '../repositories.ts';
import { helpedHere, looksByItself, shownHere, watchStore } from './here.ts';
import { type Item, idOf, itemsOf, stepLines, stepsFor, toAvoid } from './lines.ts';
import { find, isAsked } from './store.ts';

/**
 * Everything about the watch that only a person can answer. A terminal and the forms of an assistant ask the same. No
 * function here takes an answer from anywhere else, so an AI cannot give one.
 */

/** Nobody goes through more forms than this in one go. */
const MOST = 10;

export interface Gone {
  read: number;
  /** What nobody has read yet. */
  left: number;
  /** The person did not answer, so nobody asks again. */
  closed: boolean;
  /** A project whose maintainer says "That was not me". */
  taken: RepoRef | null;
  /** For a maintainer who said that it was them. A terminal has shown it already. */
  avoid: string[];
}

/**
 * Goes through what this computer found, and the next time through the rest. It ends as soon as somebody closes a
 * question. When all of it was read, it begins again.
 */
export async function goThrough(ctx: Context, person: Person, short: boolean): Promise<Gone> {
  const all = itemsOf(shownHere(ctx)).filter(
    // A terminal has shown the rest already.
    ({ kind, ask }) => short || ask || kind === 'go_on',
  );
  const store = watchStore(ctx);
  const known = store.load().read;
  const fresh = all.filter((item) => !known.includes(idOf(item)));
  const waiting = oneOfEachFirst(fresh.length > 0 ? fresh : all);
  let read = 0;
  const avoid: string[] = [];
  const gone = (closed: boolean, taken: RepoRef | null = null): Gone => ({
    ...{ read, left: waiting.length - read, closed, taken, avoid },
  });
  for (const item of waiting.slice(0, MOST)) {
    const answer = await askAbout(ctx, person, item, short);
    if (answer === null) return gone(true);
    read++;
    if (answer === 'not_me') {
      await showSteps(ctx, person, item, short);
      return gone(false, item.project);
    }
    const how = item.ask ? toAvoid(item) : [];
    if (!short && how.length > 0) person.tell('', ...how);
    else avoid.push(...how.filter((line) => !avoid.includes(line)));
    store.wasRead(idOf(item));
  }
  return gone(false);
}

/** Whoever publishes many versions in one project must not hide what happened in another one. */
function oneOfEachFirst(items: readonly Item[]): Item[] {
  const seen = new Set<string>();
  const [first, rest]: [Item[], Item[]] = [[], []];
  for (const item of items) {
    const project = repoKey(item.project);
    (seen.has(project) ? rest : first).push(item);
    seen.add(project);
  }
  return [...first, ...rest];
}

/** Null when nobody answered. */
async function askAbout(
  ctx: Context,
  person: Person,
  { project, kind, lines, link, ask, version }: Item,
  short: boolean,
): Promise<'done' | 'not_me' | null> {
  const name = nameInRow(project);
  const facts = short ? [...lines, ...(link ? [link] : [])] : lines.slice(0, 1);
  if (kind === 'go_on') {
    const answer = await person.choose({
      facts: [],
      ask: `The watch for ${name} has ended. Go on watching for yourself?`,
      choices: yesNo('Yes, go on', 'No'),
    });
    if (answer !== null) watchStore(ctx).goOn(project, answer === 'yes');
    return answer && 'done';
  }
  if (!ask) {
    const next = [{ value: 'read' as const, label: 'I have read it' }];
    return (await person.choose({ facts, ask: `About ${name}. Have you read it?`, choices: next })) && 'done';
  }
  const answer = await person.choose({
    facts,
    ask: `About ${name}. Was this you?`,
    choices: yesNo('Yes, that was me', 'No'),
  });
  if (answer === null) return null;
  if (answer === 'no') return 'not_me';
  // A yes to anything else changes nothing: that notice stays until its time is over, or an attacker could hide it.
  if (version) watchStore(ctx).thatWasMe(project, version);
  return 'done';
}

async function showSteps(ctx: Context, person: Person, item: Item, short: boolean): Promise<void> {
  const steps = stepLines(stepsFor(ctx, item.project, item));
  if (!short) {
    person.tell('', 'Somebody else may have your account. Do this now, in this order:', '', ...steps);
    return;
  }
  await person.choose({
    facts: [
      'Take this computer off the network, and do not switch it off.',
      'Then go on with another device. Your email account comes first.',
    ],
    ask: 'Somebody else may have your account. Do you want to read all steps?',
    choices: [{ value: 'close', label: 'No, close it' }],
    details: { label: 'Show me all steps', text: steps.join('\n') },
  });
}

/** Begins or ends the watch for one project. Returns what is true now. */
export async function askToWatch(
  ctx: Context,
  person: Person,
  repo: RepoRef,
): Promise<{ watches: boolean; said: string }> {
  const store = watchStore(ctx);
  const known = find(store.load(), repo);
  const name = nameInRow(repo);
  if (known && isAsked(known)) {
    const timer = timerChoice(ctx);
    const helped = helpedHere(ctx).some((one) => repoKey(one) === repoKey(known.asked));
    const answer = await person.choose({
      facts: [
        helped
          ? 'You also help this project. So this computer goes on looking at it as long as you do.'
          : 'After a no, this computer does not look at it any more, and you hear nothing about it.',
      ],
      ask: `You watch ${name} already. Go on?`,
      choices: [
        { value: 'yes', label: 'Yes, go on' },
        ...(timer ? [{ value: 'timer' as const, label: timer }] : []),
        { value: 'no', label: 'No, stop watching' },
      ],
    });
    if (answer !== 'no') {
      const more = answer !== 'timer' ? '' : await changeTimer(ctx, person);
      return { watches: true, said: `${name} stays watched.${more}` };
    }
    store.leave(repo);
    await removeEntry(ctx);
    return helped
      ? { watches: true, said: `${name} stays watched, because you help it.` }
      : { watches: false, said: `${name} is not watched any more.` };
  }
  const answer = await person.choose({
    facts: [
      'It warns you when a new version looks unusual, because somebody may have taken over an account there.',
      'It uses public data of GitHub and npm, without a login and without AI.',
      `Its maintainers have to switch the watch on as well. For your own project: ${PRODUCT.bin} open`,
    ],
    ask: `Should this computer watch ${name}?`,
    choices: [
      { value: 'mine', label: 'Yes, it is my project' },
      { value: 'other', label: 'Yes, I use it or help it' },
      { value: 'no', label: 'No' },
    ],
  });
  if (answer === null || answer === 'no') return { watches: false, said: 'Nothing was changed.' };
  if (answer === 'mine') store.maintain(repo);
  store.choose(repo);
  const more = store.load().by_itself === null ? await askToLookByItself(ctx, person) : '';
  return { watches: true, said: `This computer watches ${name}.${more}` };
}

// ---------------------------------------------------------------- the timer

/** A yes to jobs brings the same look once an hour, so then there is nothing to choose. */
export function isTimerFree(ctx: Context): boolean {
  const config = ctx.configs.load();
  return ctx.deps.system !== undefined && !(config && saidYes(config));
}

const timerChoice = (ctx: Context): string | null => {
  if (!isTimerFree(ctx)) return null;
  return looksByItself(ctx) ? 'Yes, but look only when I ask' : 'Yes, and look once an hour by itself';
};

async function changeTimer(ctx: Context, person: Person): Promise<string> {
  if (!looksByItself(ctx)) return askToLookByItself(ctx, person);
  await watchOnlyWhenAsked(ctx);
  return '';
}

export const TIMER_LOOKS =
  'Your computer looks once an hour at public data of GitHub and npm. No AI is used.';

/** A yes of its own, which has nothing to do with jobs. Returns what went wrong. */
async function askToLookByItself(ctx: Context, person: Person): Promise<string> {
  if (!isTimerFree(ctx)) return '';
  const { where } = new Timer(ctx);
  const answer = await person.choose({
    facts: [
      TIMER_LOOKS,
      `For this, one entry is added to ${where}. It goes away when you watch nothing any more, or when you take this back.`,
    ],
    brief: [TIMER_LOOKS, 'One entry goes into the timer of your computer.'],
    ask: 'May this computer look by itself?',
    choices: yesNo('Yes, once an hour', 'No, only when I ask'),
  });
  if (answer === null) return '';
  if (answer === 'no') {
    await watchOnlyWhenAsked(ctx);
    return '';
  }
  person.tell('Trying it once, started by the timer. This can take a minute ...');
  const problem = await watchByItself(ctx, `watch ${AGAIN}`);
  return problem ? ` It cannot look by itself. ${problem}` : '';
}
const AGAIN = '<owner/name>';
