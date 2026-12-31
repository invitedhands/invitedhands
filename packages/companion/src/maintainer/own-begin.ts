import type { AgentAdapter } from '../contracts.ts';
import { CliError, EXIT } from '../errors.ts';
import { SPENDING } from '../flow/offer-words.ts';
import type { Person } from '../flow/person.ts';
import { whileWanted } from '../flow/stop.ts';
import { type OwnJob, type OwnRequest, prepareLabelled, prepareOwn } from '../own/index.ts';
import { safe } from '../terminal.ts';
import type { OwnDesk } from './own-desk.ts';
import { allowLogin } from './own-settings.ts';
import { type OwnEntry, stateOf } from './own-store.ts';
import {
  askSentence,
  type Helper,
  leftOut,
  type Start,
  sentencePages,
  startBriefly,
  startLines,
  stateLine,
  textsOf,
} from './own-words.ts';

/** From what the person asked for to the jobs that they said yes to. No job starts without a yes to it. */

async function helperFrom(agent: AgentAdapter): Promise<Helper> {
  const { id, display_name, provider, support } = agent;
  const paid = (await agent.authStatus()).method === 'api_key' ? SPENDING[support.spend_stop] : null;
  return { id, display_name, provider, paid };
}

/** The one question before the start: all jobs, who does them, and what does not happen. */
export async function mayStart(
  desk: OwnDesk,
  person: Person,
  jobs: readonly OwnJob[],
  { left_out, more }: Pick<Start, 'left_out' | 'more'> = { left_out: [], more: false },
): Promise<boolean> {
  const agents = await desk.agents();
  const settings = desk.settingsOf('');
  const known = agents.filter(({ id }) => id === settings.writer);
  const helpers = await Promise.all((known.length > 0 ? known : agents).map(helperFrom));
  const start: Start = {
    ...{ project: desk.name, jobs, helpers, left_out, more },
    ...{ how_often_read: settings.how_often_read, run_tests: settings.run_tests },
    reader: agents.find(({ id }) => id === settings.reader)?.display_name ?? null,
  };
  const only = helpers.length === 1 ? helpers[0]! : null;
  const facts = startLines(start);
  const answer = await person.choose({
    ...{ facts, brief: startBriefly(start), more: facts },
    ...(jobs.length > 1 ? { details: { label: 'First read the text of each', text: textsOf(jobs) } } : {}),
    ask: only
      ? `Let ${only.display_name} work on ${desk.name} now?`
      : `Which one should work on ${desk.name} now?`,
    choices: [
      ...(only
        ? [{ value: 'yes', label: 'Yes, start' }]
        : helpers.map(({ id, display_name }) => ({ value: id, label: `Yes, start with ${display_name}` }))),
      { value: 'no', label: 'No' },
    ],
  });
  if (answer === null || answer === 'no') return false;
  desk.store.keepProject({ ...settings, writer: only ? only.id : answer, at: desk.ctx.deps.now() });
  return true;
}

/** Null when it cannot be done, and then the person has read why. */
async function prepare(
  desk: OwnDesk,
  person: Person,
  request: OwnRequest,
  is_no_hole = false,
): Promise<OwnJob | null> {
  const fetcher = desk.fetch(desk.store.project(desk.repository));
  const [found] = await prepareOwn(desk.repository, [request], { fetch: fetcher, is_no_hole });
  if (!found) return null;
  if (found.ok) return found.job;
  if (found.code !== 'sounds_like_a_hole' || is_no_hole) {
    desk.unable.push({ request, code: found.code });
    await desk.tell(person, safe(found.why, 500));
    return null;
  }
  const answer = await person.choose({
    facts: [
      '',
      safe(found.why, 500),
      'A pull request is public, so everybody could read about the hole before it is closed.',
      ...(found.private_way ? ['GitHub has a private way for that:', `  ${found.private_way}`] : []),
    ],
    ask: `Is it about a hole in the security of ${desk.name}?`,
    choices: [
      { value: 'yes', label: 'Yes. Stop here' },
      { value: 'no', label: 'No, go on' },
    ],
  });
  return answer === 'no' ? prepare(desk, person, request, true) : null;
}

/**
 * What the person asked for, up to the jobs that they said yes to. `handed_in`: by an assistant. Then a sentence can be
 * the words of a stranger, and the person reads all of it before it counts.
 */
export async function begin(
  desk: OwnDesk,
  person: Person,
  requests: readonly OwnRequest[],
  handed_in = false,
): Promise<OwnEntry[]> {
  const jobs: OwnJob[] = [];
  for (const request of requests) {
    if (handed_in && request.kind === 'sentence' && !(await isMeant(desk, person, request.text))) return [];
    const job = await prepare(desk, person, request);
    if (job) jobs.push(job);
  }
  if (jobs.length === 0 || !(await mayStart(desk, person, jobs))) return [];
  return entriesFor(desk, person, jobs);
}

/** For what an assistant wants to go on with. The first yes named these jobs, and this one says when. */
export async function mayGoOn(
  desk: OwnDesk,
  person: Person,
  entries: readonly OwnEntry[],
): Promise<OwnEntry[]> {
  const jobs = entries.map(({ job }) => job);
  return jobs.length > 0 && (await mayStart(desk, person, jobs)) ? [...entries] : [];
}

async function isMeant(desk: OwnDesk, person: Person, text: string): Promise<boolean> {
  const pages = sentencePages(text, desk.name);
  for (const [index, brief] of pages.entries()) {
    const last = index === pages.length - 1;
    const answer = await person.choose({
      ...{ facts: [], brief, more: [] },
      ask: askSentence(desk.name, index + 1, pages.length),
      choices: [
        { value: 'yes', label: last ? 'Yes, exactly this' : 'Read on' },
        { value: 'no', label: 'No' },
      ],
    });
    if (answer !== 'yes') return false;
  }
  return true;
}

/** Every open issue that has the label right now, after one question that shows them. Null when none is ready. */
export const beginLabelled = (desk: OwnDesk, person: Person, label?: string): Promise<OwnEntry[] | null> =>
  whileWanted(person, (signal) => everyLabelled(desk, person, label, signal));

async function everyLabelled(
  desk: OwnDesk,
  person: Person,
  label: string | undefined,
  signal: AbortSignal,
): Promise<OwnEntry[] | null> {
  const { gh } = desk.ctx.deps;
  const project = await allowLogin(
    desk,
    person,
    desk.settingsOf((await desk.agents())[0]!.id),
    'Only with a login does GitHub say whether the words of an issue were changed after somebody put the label on.',
  );
  if (!gh || !project.github_login)
    throw new CliError(
      EXIT.setup,
      'For a list by label, this program needs GitHub\'s own program "gh" with your login.',
      'You can name the issues instead, one after the other.',
    );
  const { SignedIn } = await import('../github-login.ts');
  const list = await prepareLabelled(desk.repository, {
    ...(label === undefined ? {} : { label }),
    ...{ reader: await new SignedIn(gh).reader(), fetch: desk.fetch(project), signal },
  });
  if (!list.ok) {
    desk.unable.push({ request: null, code: list.code });
    await desk.tell(person, safe(list.why, 500));
    return [];
  }
  if (list.jobs.length === 0) {
    const none = `No issue with the label ${list.labels.map((one) => safe(one, 60)).join(' or ')} is ready.`;
    await desk.tell(person, none, leftOut(list));
    return null;
  }
  return (await mayStart(desk, person, list.jobs, list)) ? entriesFor(desk, person, list.jobs) : [];
}

/** The same request can have been begun before. Then it goes on, unless a finished change waits to be read. */
async function entriesFor(desk: OwnDesk, person: Person, jobs: readonly OwnJob[]): Promise<OwnEntry[]> {
  const entries: OwnEntry[] = [];
  for (const job of jobs) {
    const before = desk.store.open(job);
    if (!before || stateOf(before) === 'changed') {
      if (before) desk.store.drop(before);
      entries.push(desk.store.add(job));
    } else if (stateOf(before) === 'goes_on') {
      entries.push(desk.store.save({ ...before, job, result: null }));
    } else {
      const answer = await person.choose({
        facts: ['', stateLine(before)],
        ask: `Your AI has already worked on this in ${desk.name}. What do you want?`,
        choices: [
          { value: 'read', label: 'Look at that first' },
          { value: 'new', label: 'Throw it away and start again' },
        ],
      });
      if (answer === 'new') {
        desk.store.drop(before);
        entries.push(desk.store.add(job));
      } else if (answer === 'read') entries.push(before);
    }
  }
  return entries;
}
