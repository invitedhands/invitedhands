import { PRODUCT } from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { AgentAdapter } from '../contracts.ts';
import { CliError, EXIT } from '../errors.ts';
import { alone } from '../flow/alone.ts';
import { askForImage } from '../flow/images.ts';
import type { Person } from '../flow/person.ts';
import { stopping, whenStopped } from '../flow/stop.ts';
import { type OwnJob, type OwnOptions, runMany } from '../own/index.ts';
import { refuseEndedVersion } from '../program/here.ts';
import type { RunnerPort } from '../runner-port.ts';
import { plural, safe } from '../terminal.ts';
import { mayStart } from './own-begin.ts';
import type { OwnDesk } from './own-desk.ts';
import { type OwnEntry, type OwnProject, stateOf } from './own-store.ts';
import { isStillTheirs } from './own-was-it-you.ts';
import { nameOf, stateLine } from './own-words.ts';

/** Runs what is not finished, one after the other. Each result is on the disk before the next one begins. */
export async function runWaiting(
  desk: OwnDesk,
  person: Person,
  entries: readonly OwnEntry[],
  at_most: number | null = null,
): Promise<void> {
  desk.requireMine(entries);
  const waiting = entries.filter((entry) => stateOf(entry) === 'goes_on');
  if (waiting.length === 0) return;
  const project = await agreedProject(desk, person, waiting);
  if (!project) return;
  const config = desk.ctx.configs.load();
  if (config?.paused)
    throw new CliError(EXIT.blocked, 'Nothing was started. You stopped everything on this computer.');
  if (!(await isStillTheirs(desk, person, project))) return;
  const agents = await desk.agents();
  await alone(desk.ctx, async () => {
    const chosen = chosenAgents(project, agents);
    const runner = await desk.ctx.deps.runner();
    // Without settings for volunteering there is no "stop everything" either.
    const watches = config ? [(stop: (why: string) => void) => whenStopped(desk.ctx, stop)] : [];
    const { signal, end } = stopping(person, ...watches);
    try {
      const options = { ...(await optionsFor(desk, person, project, config, runner)), ...chosen, signal };
      await oneByOne(desk, person, waiting, options, at_most);
    } finally {
      end();
      await runner.close({ keep_images: config?.keep_images ?? false }).catch(() => undefined);
    }
  });
}

/** The file with the yes can be gone or damaged. A yes that cannot be read is none, so it is asked again. */
async function agreedProject(
  desk: OwnDesk,
  person: Person,
  waiting: readonly OwnEntry[],
): Promise<OwnProject | null> {
  const known = desk.store.project(desk.repository);
  if (known) return known;
  const jobs = waiting.map(({ job }) => job);
  return (await mayStart(desk, person, jobs)) ? desk.store.project(desk.repository)! : null;
}

function chosenAgents(
  { writer, reader }: OwnProject,
  agents: readonly AgentAdapter[],
): Pick<OwnOptions, 'adapter' | 'reader'> {
  const find = (id: string): AgentAdapter => {
    const agent = agents.find((one) => one.id === id);
    if (agent) return agent;
    throw new CliError(
      EXIT.setup,
      `${safe(id, 60)} cannot be used on this computer right now.`,
      `To choose another one: ${PRODUCT.bin} do --settings`,
    );
  };
  return { adapter: find(writer), ...(reader ? { reader: find(reader) } : {}) };
}

/** Everything that is the same for each job, apart from who does it and what can stop it. */
async function optionsFor(
  desk: OwnDesk,
  person: Person,
  project: OwnProject,
  config: Config | null,
  runner: RunnerPort,
): Promise<Omit<OwnOptions, 'progress' | 'save' | 'files' | 'adapter' | 'reader' | 'signal'>> {
  const { deps, paths } = desk.ctx;
  return {
    refuseEndedVersion: () => refuseEndedVersion(desk.ctx),
    yes: {
      repository: project.repository,
      assistants: [project.writer, ...(project.reader ? [project.reader] : [])],
      at: project.at,
    },
    ...{ sandbox: await runner.sandbox(), run_tests: project.run_tests, now: deps.now },
    how_often_read: project.how_often_read,
    onProgress: (message) => person.tell(`  ${safe(message, 200)}`),
    confirm_download: askForImage(person, config?.keep_images ?? false, () => undefined),
    ...{ log_dir: paths.logs, fetch: desk.fetch(project) },
    ...(deps.rehearsal ? { rehearse_with: deps.rehearsal.read_from } : {}),
  };
}

async function oneByOne(
  desk: OwnDesk,
  person: Person,
  waiting: readonly OwnEntry[],
  options: Parameters<typeof runMany>[1],
  at_most: number | null,
): Promise<void> {
  const byJob = new Map(waiting.map((entry) => [entry.job, entry]));
  const change = (job: OwnJob, over: Partial<OwnEntry>): OwnEntry => {
    const next = desk.store.save({ ...byJob.get(job)!, ...over });
    byJob.set(job, next);
    return next;
  };
  const place = (index: number): string => (waiting.length > 1 ? `${index + 1} of ${waiting.length}: ` : '');
  const { why, left } = await runMany([...byJob.keys()], options, {
    onStart: (job, index) =>
      person.tell('', `${desk.name}, ${place(index)}${nameOf(job)}. ${person.howToStop}`),
    onResult: (job, result) => {
      const logs = [...new Set([...byJob.get(job)!.logs, ...result.logs])].slice(-200);
      const progress = 'progress' in result ? result.progress : null;
      person.tell(stateLine(change(job, { result, logs, progress })));
    },
    progressOf: (job) => byJob.get(job)?.progress ?? null,
    answersOf: (job) => byJob.get(job)?.files ?? null,
    save: (job, progress) => void change(job, { progress }),
    at_most,
  });
  if (why === 'allowance')
    person.tell('', 'The allowance of your plan is used up for now. Nothing is lost, and it goes on later.');
  else if (left.length > 0)
    person.tell(
      '',
      `${plural(left.length, 'job is', 'jobs are')} left. ${left.length === 1 ? 'It waits' : 'They wait'} here.`,
    );
}
