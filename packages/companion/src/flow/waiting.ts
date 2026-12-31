import { PRODUCT, renderDiff } from '@invitedhands/protocol';
import { allowsOpening } from '../background/open.ts';
import { ownChanges } from '../background/open-waiting.ts';
import { BoardError } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import type { HistoryEntry } from '../state/history.ts';
import { fullText } from '../terminal.ts';
import { findOpened, handOver, LAST_CLICK } from './hand-over.ts';
import { type Pull, pullOf } from './outcomes.ts';
import type { Person } from './person.ts';
import { isReady, NOT_SENT, preview } from './release.ts';

/** Finished changes of this person that need a click of theirs before a pull request is open. */

interface WaitingChange {
  task: string;
  name: string;
  pull: Pull;
}

/** `page`: where the last click is. `paste`: what to put there, when it did not fit into the address. */
export interface Opened {
  outcome: 'handed_over' | 'left_open';
  note: string;
  page?: string;
  paste?: string | null;
}

const MOST_ASKED = 20;
const MOST_SHOWN = 5;
const AGREED: Pull = {
  lines: ['Others checked it and agree. Nothing happens before you open the pull request.'],
  ...{ link: null, page: null, waits: true },
};
const SOON: Pull = {
  lines: ['Others checked it and agree. This computer opens the pull request for you.'],
  ...{ link: null, page: null, waits: false },
};

/** The oldest first, because it is ready first. */
export async function waitingChanges(ctx: Context, config: Config): Promise<WaitingChange[]> {
  if (config.consent.network === null) return [];
  const identity = await ctx.requireIdentity(config);
  const client = ctx.client(identity.board, identity);
  const waiting: WaitingChange[] = [];
  const isOpen = (entry: HistoryEntry): boolean => ctx.sent.find('pull_request', entry)?.reported === true;
  // Those that are open are left out first, or a few of them would hide one that waits.
  const left = ownChanges(ctx)
    .filter((entry) => !isOpen(entry))
    .reverse();
  for (const entry of left.slice(0, MOST_ASKED)) {
    if (waiting.length === MOST_SHOWN) break;
    try {
      if ((await findOpened(ctx, client, identity.enrolled.login, entry)) !== null) continue;
      if (!isReady(await client.task(entry.task_id))) continue;
    } catch (error) {
      // After a week, the board deletes work that came to nothing. The others are looked at all the same.
      if (error instanceof BoardError && error.status === 404) continue;
      throw error;
    }
    const known = pullOf(ctx, entry);
    waiting.push({
      task: entry.task_id,
      name: `${entry.owner}/${entry.name} #${entry.issue}`,
      pull: known ?? (allowsOpening(config) && ctx.deps.gh ? SOON : AGREED),
    });
  }
  return waiting;
}

/** Only a change of this very computer. A page or a form cannot take the place of a person who signs. */
async function openByHand(ctx: Context, person: Person, task: string): Promise<Opened> {
  if (!ownChanges(ctx).some(({ task_id }) => task_id === task))
    throw new CliError(EXIT.blocked, 'This computer has not written this change.');
  const identity = await ctx.requireIdentity(ctx.requireConfig());
  const client = ctx.client(identity.board, identity);
  const status = await client.task(task);
  if (!isReady(status)) return { outcome: 'left_open', note: `It is not ready. ${NOT_SENT}` };
  const shown = await preview(client, identity, status);
  const { mode } = shown.evidence.task.policy.submission;
  if (status.simulated || shown.report.gate!.simulated || mode === 'preview')
    return { outcome: 'left_open', note: `The project only wants previews. ${NOT_SENT}` };
  if (shown.person)
    return {
      outcome: 'left_open',
      note: `This project wants a person who signs or confirms something. That needs a terminal: ${PRODUCT.bin} submit ${task}`,
    };
  const text = [shown.title, '', shown.body, '', renderDiff(shown.evidence.changeset)].join('\n');
  const details = { label: 'Read the change and its text first', text: fullText(text) };
  const last = await handOver(ctx, person, client, identity, shown, { details });
  if (last === null) return { outcome: 'left_open', note: NOT_SENT };
  const [note, ...rest] = LAST_CLICK;
  person.tell(...rest);
  return { outcome: 'handed_over', note: note!, ...last };
}

const LONGEST_ADDRESS = 2000;

/** For the forms of an assistant: which one, everything that `openByHand` asks, and the way to the last click. */
export async function openFinished(ctx: Context, person: Person): Promise<Opened> {
  const config = ctx.requireConfig();
  const waiting = (await waitingChanges(ctx, config)).filter(({ pull }) => pull.waits);
  if (waiting.length === 0) return { outcome: 'left_open', note: 'No finished change waits for you.' };
  const task =
    waiting.length === 1
      ? waiting[0]!.task
      : await person.choose({
          facts: [],
          ask: 'Which change?',
          choices: waiting.map(({ task: value, name }) => ({ value, label: name })),
        });
  if (task === null) return { outcome: 'left_open', note: NOT_SENT };
  const opened = await openByHand(ctx, person, task);
  if (opened.page) await lastClick(ctx, person, opened.page, opened.paste ?? null);
  return opened;
}

/** The address and the text belong to the change, so the person gets them and not their assistant. */
async function lastClick(ctx: Context, person: Person, page: string, paste: string | null): Promise<void> {
  const answer = await person.choose({
    facts: LAST_CLICK,
    brief: [
      'Your change is in your own copy now. Press "Create pull request" on that page. Take away the tick at "Allow edits by maintainers", if there is one.',
    ],
    ...(page.length <= LONGEST_ADDRESS ? { link: { address: page, label: 'The page' } } : {}),
    ...(paste ? { details: { label: 'Show the text to paste there', text: paste } } : {}),
    ask: 'Open that page in your browser?',
    choices: [
      { value: 'open', label: 'Yes, open it' },
      { value: 'no', label: 'No, I open it myself' },
    ],
  });
  if (answer === 'open' && !(await ctx.deps.openBrowser(page)))
    person.tell('No browser could be opened. The page is in your list of jobs.');
}
