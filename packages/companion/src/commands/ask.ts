import { PRODUCT } from '@invitedhands/protocol';
import { linesOf } from '../client.ts';
import type { Command } from '../command.ts';
import type { Context } from '../context.ts';
import { Cancelled, CliError, EXIT, type ExitCode } from '../errors.ts';
import { atTerminal } from '../flow/person.ts';
import { offerListing, whereToList } from '../maintainer/listing.ts';
import { ASK_LOOK, lookAtNew } from '../maintainer/own-look.ts';
import { projectFolder } from '../maintainer/project.ts';
import { IssueRequest } from '../maintainer/request.ts';
import { type Suggested, usableAgents } from '../maintainer/suggest.ts';
import { copyText, fullText, safe } from '../terminal.ts';
import { projectArgument } from './inbox.ts';

const { bin } = PRODUCT;
const MOST_CRITERIA = 12;

/** Their own assistant, after a yes to this one run. False when the person writes it. */
async function writtenByAssistant(ctx: Context, request: IssueRequest): Promise<boolean> {
  const { term } = ctx;
  // The run uses the person's own money, so only they can approve it.
  const { agents } = ctx.attended ? await usableAgents(ctx) : { agents: [] };
  if (agents.length === 0) return false;
  const adapter =
    agents.length === 1
      ? agents[0]!
      : await term.choose(
          'Which one should write it down?',
          agents.map((agent) => ({ value: agent, label: agent.display_name })),
        );
  let outcome: Suggested = 'failed';
  try {
    outcome = await request.askAssistant(atTerminal(ctx), adapter);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    term.print('', ...error.lines);
  }
  if (outcome === 'failed') term.print('You can write it yourself.');
  return outcome === 'suggested';
}

async function writtenByHand({ term }: Context, request: IssueRequest): Promise<void> {
  const { kinds, wish } = request;
  const kind =
    kinds.length === 1 ? wish.kind : await term.choose('What is it about?', kinds, wish.kind, 'usual');
  term.print(
    '',
    'What must be true at the end? One statement in each line, such as "The list can be sorted by date".',
    'Somebody checks each one. Press Enter alone when you are done.',
  );
  const criteria: string[] = [];
  while (criteria.length < MOST_CRITERIA) {
    const item = await term.ask(`${criteria.length + 1}.`);
    if (item === '') break;
    criteria.push(item);
  }
  request.edit({ kind, criteria });
}

async function change({ term }: Context, request: IssueRequest): Promise<void> {
  const { wish } = request;
  const part = await term.choose('What do you want to change?', [
    { value: 'title', label: 'The title' },
    { value: 'what', label: 'What you want' },
    { value: 'why', label: 'Why' },
    { value: 'criteria', label: 'What must be true at the end' },
    { value: 'kind', label: 'What it is about' },
  ] as const);
  if (part === 'kind')
    return request.edit({ kind: await term.choose('What is it about?', request.kinds, wish.kind, 'kept') });
  if (part !== 'criteria') return request.edit({ [part]: await term.ask('New text:') });
  const none = wish.criteria.length === 0;
  const index = none
    ? 0
    : await term.choose('Which one?', [
        ...wish.criteria.map((item, value) => ({ value, label: safe(item, 200) })),
        { value: wish.criteria.length, label: 'Add another one' },
      ]);
  const text = await term.ask(none ? 'What must be true at the end?' : 'New text, or Enter to leave it out:');
  request.edit({ criteria: wish.criteria.toSpliced(index, 1, text) });
}

async function openForm({ term, deps }: Context, request: IssueRequest): Promise<void> {
  const { url, paste } = request.link;
  if (paste)
    term.print('', 'The text is too long for a link. Copy it from here:', '', copyText(request.body), '');
  const opened = await deps.openBrowser(url);
  term.print(
    '',
    opened ? 'GitHub opens in your browser. If you do not see it, open this address:' : 'Open this address:',
    `  ${url}`,
    '',
    'What you do there:',
    ...request.steps.map((step, index) => `  ${index + 1}. ${step}`),
    '',
    `See later what waits for you: ${bin} inbox ${request.name}`,
  );
}

/** Only for labels with names of their own, because the board finds the others by itself. It comes first, because the steps at GitHub are the last thing to read. */
async function offerToList(ctx: Context, request: IssueRequest): Promise<void> {
  if (!ctx.attended || !request.mustBeListed) return;
  const board = await whereToList(ctx, request.repo);
  if (board === null) return;
  try {
    await offerListing(ctx, request.repo, board);
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    ctx.term.print(...linesOf(error));
  }
}

/** Most mistakes with a label happen now, and without this the maintainer would learn of them days later. */
async function offerToLook(ctx: Context, { repo, wish }: IssueRequest): Promise<ExitCode> {
  const { term } = ctx;
  while (ctx.attended) {
    term.print('', ASK_LOOK);
    const answer = await term.choose(
      'Look now?',
      [
        { value: 'done', label: 'No, I am finished' },
        { value: 'look', label: 'Yes, the label is on' },
      ],
      'done',
    );
    if (answer === 'done') break;
    const { ready, lines } = await lookAtNew(ctx, repo, wish.title);
    term.print(...lines);
    if (ready) break;
  }
  return EXIT.ok;
}

/** `known`: the person typed all of it a moment ago, and GitHub's form shows it once more. */
export async function finishRequest(ctx: Context, request: IssueRequest, known: boolean): Promise<ExitCode> {
  const { term } = ctx;
  let opened = false;
  for (;;) {
    const { missing, warnings, tooBig, parts, wish } = request;
    if (known && missing.length === 0 && warnings.length === 0) {
      await offerToList(ctx, request);
      await openForm(ctx, request);
      return offerToLook(ctx, request);
    }
    // Text by an assistant may repeat what strangers wrote in files, so it is marked as text.
    term.print('', 'This is your request:', fullText(wish.title), '  |', fullText(request.body));
    for (const line of [...missing, ...warnings, ...(tooBig ? [tooBig] : [])])
      term.print('', safe(line, 500));
    if (parts.length > 0)
      term.print('Asking for one part at a time brings you more, because each one can be checked.');
    const ready = missing.length === 0;
    const answer = await term.choose<string | number>(
      'What now?',
      [
        ...(ready ? [{ value: 'open', label: "Open GitHub's form with this text" }] : []),
        ...parts.map((part, value) => ({ value, label: `Ask only for this part: ${safe(part.title, 150)}` })),
        { value: 'change', label: 'Change something' },
        { value: 'stop', label: opened ? 'Done' : 'Stop' },
      ],
      parts.length > 0 ? 0 : ready && warnings.length === 0 ? 'open' : undefined,
    );
    if (typeof answer === 'number') request.use(answer);
    if (answer === 'change') await change(ctx, request);
    if (answer === 'stop') {
      if (!opened) term.print('Nothing was opened, and nothing appears on GitHub.');
      return opened ? EXIT.ok : EXIT.declined;
    }
    if (answer !== 'open') continue;
    if (!opened) await offerToList(ctx, request);
    await openForm(ctx, request);
    opened = true;
    if (parts.length === 0 || !(await term.confirm('Do you want to ask for the next part now?')))
      return offerToLook(ctx, request);
    request.use(0);
  }
}

const ask: Command = {
  name: 'ask',
  summary: 'Ask for something in your project, such as a new feature.',
  usage: ['ask <owner/name>', 'ask'],
  about: [
    'You say in a sentence what you want. Your own AI writes it down so that somebody else can work on it, or you do.',
    "You read and change it. Then GitHub's own form opens with the text, and you create the issue there. This program",
    'needs no access to your project. Without a name it uses the project in this folder.',
  ],
  options: {},
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const repo = projectArgument(ctx, args.rest[0], 'ask');
    if (!term.interactive)
      throw new CliError(
        EXIT.usage,
        'The questions need a terminal.',
        `Use "${bin} open" for the same with buttons in your browser.`,
      );
    const request = await IssueRequest.begin(repo, projectFolder(ctx.deps.cwd, undefined));
    term.print(
      `Ask for something in ${request.name}`,
      'The result is an issue, which is a page on GitHub that describes one problem or wish. Nothing appears there before',
      'you create it yourself.',
      ...(request.note ? ['', request.note] : []),
    );
    request.start(await term.ask('\nWhat do you want? One sentence is enough:'));
    const byAssistant = await writtenByAssistant(ctx, request);
    if (!byAssistant) await writtenByHand(ctx, request);
    return finishRequest(ctx, request, !byAssistant);
  },
};

export const askCommands = [ask];
