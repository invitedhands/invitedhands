import { PRODUCT } from '@invitedhands/protocol';
import type { Args } from '../command.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { atTerminal, type Typist } from '../flow/person.ts';
import { begin, beginLabelled } from '../maintainer/own-begin.ts';
import { changeSettings } from '../maintainer/own-settings.ts';
import { isOver, type OwnEntry, stateOf } from '../maintainer/own-store.ts';
import { stateLine } from '../maintainer/own-words.ts';
import { OwnWork } from '../maintainer/own-work.ts';
import { requestsIn } from '../maintainer/what-to-do.ts';
import { projectArgument } from './inbox.ts';

const { bin } = PRODUCT;

/** Null when the person typed nothing. */
async function askWhat(person: Typist, own: OwnWork): Promise<OwnEntry[] | null> {
  for (let problem: string[] | undefined; ; ) {
    const typed = await person.fill({
      facts: ['', `Your own AI in ${own.name}. The number of an issue, or one sentence.`],
      ...(problem ? { problem } : {}),
      fields: [{ name: 'what', label: 'What should it do?' }],
    });
    if (!typed?.what) return null;
    try {
      return await begin(own, person, requestsIn(typed.what));
    } catch (error) {
      if (!(error instanceof CliError) || error.exit !== EXIT.usage) throw error;
      problem = error.lines;
    }
  }
}

/** What is there already, and one question about it. With nothing there, it asks what to do. */
async function showList(ctx: Context, own: OwnWork, at_most: number | null): Promise<void> {
  const person = atTerminal(ctx);
  const startNew = async (): Promise<void> => {
    const entries = await askWhat(person, own);
    if (entries && entries.length > 0) await own.work(person, entries, at_most);
    else ctx.term.print('Nothing was started.');
  };
  for (;;) {
    const jobs = own.store.jobs(own.repository);
    if (jobs.length === 0) return startNew();
    const open = jobs.filter((entry) => !isOver(entry));
    const over = jobs.filter(isOver).slice(0, 10);
    if (over.length > 0) ctx.term.print('', 'Finished:', ...over.map((entry) => `  ${stateLine(entry)}`));
    const read = over.filter((entry) => stateOf(entry) === 'read');
    const waiting = own.store.waiting(own.repository);
    const decide = open.filter((entry) => stateOf(entry) !== 'goes_on');
    const picked = await person.choose({
      facts: [
        '',
        ...(waiting.length > 0 ? ['Waits:', ...waiting.map((entry) => `  ${stateLine(entry)}`)] : []),
      ],
      ask: `Your own AI in ${own.name}. What do you want?`,
      choices: [
        ...decide.map((entry) => ({ value: entry.id, label: stateLine(entry) })),
        ...(waiting.length > 0 ? [{ value: 'go_on', label: 'Go on with what waits' }] : []),
        ...read.map((entry) => ({ value: entry.id, label: `${stateLine(entry)}. Show it again` })),
        { value: 'new', label: 'Give it something new' },
        ...(waiting.length > 0 ? [{ value: 'away', label: 'Throw away what waits' }] : []),
        { value: 'close', label: 'Nothing, close this' },
      ],
    });
    if (picked === null || picked === 'close') return;
    if (picked === 'away') for (const entry of waiting) own.store.drop(entry);
    else if (picked === 'go_on') await own.work(person, waiting, at_most);
    else if (picked === 'new') await startNew();
    else if (!(await own.look(person, picked))) return;
  }
}

/** Null when nothing is there to start. */
async function chosen(ctx: Context, own: OwnWork, args: Args): Promise<OwnEntry[] | null> {
  const person = atTerminal(ctx);
  const label = args.text('label');
  const many = args.flag('labelled') || label !== null;
  if (many || args.flag('go-on')) {
    if (args.rest.length > 0 || (many && args.flag('go-on')))
      throw new CliError(EXIT.usage, 'Name issues, or use --labelled, or use --go-on. Only one of them.');
    if (!many) {
      const waiting = own.store.waiting(own.repository);
      if (waiting.length === 0) ctx.term.print('Nothing waits here.');
      return waiting.length === 0 ? null : waiting;
    }
    return beginLabelled(own, person, label ?? undefined);
  }
  return begin(own, person, requestsIn(args.rest.join(' '), args.flag('check')));
}

export async function runDo(ctx: Context, args: Args): Promise<ExitCode> {
  const work = new OwnWork(ctx, projectArgument(ctx, args.text('project') ?? undefined, 'do --project'));
  const at_most = args.number('at-most', 1, 1000);
  ctx.requireAttended('Letting your own AI work', 'page');
  if (args.flag('settings')) {
    ctx.term.print(...(await changeSettings(work, atTerminal(ctx))));
    return EXIT.ok;
  }
  const named = ['labelled', 'go-on', 'check'].some((flag) => args.flag(flag)) || args.text('label') !== null;
  if (args.rest.length === 0 && !named) {
    await showList(ctx, work, at_most);
    return EXIT.ok;
  }
  const entries = await chosen(ctx, work, args);
  if (entries === null) return EXIT.ok;
  if (entries.length === 0) {
    ctx.term.print('Nothing was started.');
    return work.unable.length > 0 ? EXIT.problem : EXIT.declined;
  }
  await work.work(atTerminal(ctx), entries, at_most);
  const ended = entries.map(({ id }) => work.store.job(id)).filter((entry) => entry !== null);
  if (ended.some((entry) => stateOf(entry) === 'goes_on'))
    ctx.term.print('', `To go on with what waits: ${bin} do --go-on`);
  return ended.some((entry) => stateOf(entry) === 'ended') ? EXIT.problem : EXIT.ok;
}
