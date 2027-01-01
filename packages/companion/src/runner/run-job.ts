import { settingsFiles } from '@invitedhands/github';
import {
  type Activity,
  ActivitySchema,
  type Changeset,
  candidateDigest,
  digestOf,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Policy,
  type Predicate,
  shorten,
  type TestProfile,
  taskDigest,
  toldIn,
  untested,
  type Work,
  WorkSchema,
} from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { AgentAdapter, SandboxProbe, SuiteOutcome } from '../contracts.ts';
import { ContainerSandbox } from '../sandbox/container.ts';
import { SandboxError } from '../sandbox/errors.ts';
import {
  collectChangeset,
  type InMemory,
  isAgentFile,
  type MemoryTree,
  sweepStaleRoots,
  withheldPaths,
} from '../workspace/index.ts';
import { answerOf, readGuidelines, runAgent } from './agent.ts';
import { whyNoTestsAlone, whyNotAlone, whyNotWithLogin } from './alone.ts';
import { ChangeAnswerSchema } from './answers.ts';
import {
  type AbandonCode,
  Abandoned,
  download,
  finding,
  type Job,
  type JobResult,
  MINUTE,
  predicateFor,
  type RunJobOptions,
  requireSmall,
  withChange,
} from './job.ts';
import { type JobLog, openJobLog } from './log.ts';
import { newMarker } from './marker.ts';
import { writePlan } from './plan.ts';
import { publicText } from './public-text.ts';
import { checkSettings } from './published.ts';
import { recipeFor } from './recipe.ts';
import { failedChecks, review, unsafeDocs } from './review.ts';
import { isFull, ROOM_FOR_A_JOB, ROOM_FOR_TESTS, whyNoRoom } from './room.ts';
import { describeRun, runSuites, testUnchanged } from './suites.ts';
import { BOARD, type Terms } from './terms.ts';
import { untilStopped } from './until-stopped.ts';

/** Does one leased job from start to finish and says what happened. It never uploads anything. */

export const runJob = (work: Work, options: RunJobOptions): Promise<JobResult> =>
  runWith(work, options, BOARD);

/** For `own/`, which has other terms. Everybody else takes `runJob`. */
export async function runWith(work: Work, options: RunJobOptions, terms: Terms): Promise<JobResult> {
  let log: JobLog | null = null;
  let job: Job | null = null;
  try {
    log = await openJobLog(options.log_dir, options.now());
    await sweepStaleRoots();
    job = await prepare(work, options, { log, terms });
    const { role } = job.work.lease;
    const result =
      role === 'implementer'
        ? await (work.task.type === 'plan' ? writePlan : implement)(job)
        : role === 'test_run'
          ? { predicate: await testRun(job), changeset: null }
          : { ...(await review(job, role)), changeset: null };
    // The statement names the fingerprint of the log, so nothing may be written there from now on.
    const activity = activityOf(
      job,
      await log.seal(terms.from_board && job.counted ? 'signed' : 'only_here'),
    );
    const predicate = { ...result.predicate, ...(activity ? { activity } : {}) };
    await log.section('result', JSON.stringify(predicate, null, 2));
    return { outcome: 'finished', ...result, predicate, local_log_path: log.path };
  } catch (error) {
    const { code, message } = describe(error, options.signal);
    // When the disk is full, the log cannot say so any more. The person still has to hear it.
    await log
      ?.section(`stopped: ${code}`, error instanceof Error ? (error.stack ?? message) : message)
      .catch(() => undefined);
    return {
      outcome: 'abandoned',
      code,
      reason: message,
      assistant_started: job?.assistant_started ?? false,
      local_log_path: log?.path ?? null,
    };
  } finally {
    await log?.close().catch(() => undefined);
  }
}

/** Null when tests were the work, or when the assistant used tools of its own. */
const activityOf = ({ counted }: Job, log: string): Activity | null =>
  counted ? (ActivitySchema.safeParse({ log, ...counted }).data ?? null) : null;

/** None of these says anything about the change or about the person who runs the tests. */
const SANDBOX_CODES: Record<SandboxError['code'], AbandonCode> = {
  unsupported_project: 'tests_unavailable',
  dependencies: 'tests_unavailable',
  no_time: 'timed_out',
  unavailable: 'sandbox_unavailable',
  engine: 'sandbox_unavailable',
  cancelled: 'cancelled',
};

function describe(error: unknown, signal: AbortSignal): { code: AbandonCode; message: string } {
  if (signal.aborted) return { code: 'cancelled', message: 'The job was stopped.' };
  // The other reasons can hold words of an assistant, which must not decide what happens next.
  const ownWords = !(error instanceof Abandoned) || error.code === 'source_unavailable';
  if (ownWords && isFull(error)) return { code: 'disk_full', message: 'The disk of this computer is full.' };
  if (error instanceof Abandoned) return error;
  if (error instanceof SandboxError)
    return { code: SANDBOX_CODES[error.code], message: `The tests could not be run: ${error.message}` };
  // A short word such as `EINVAL`, which says at once where to look and nothing about the person.
  const code = error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? '') : '';
  const what = /^E[A-Z0-9]{2,20}$/.test(code) ? ` (${code})` : '';
  return {
    code: 'internal_error',
    message: `Something went wrong in this program${what}. The log has the details.`,
  };
}

/** Everything that can say no before any time or allowance is spent. */
async function prepare(
  input: Work,
  options: RunJobOptions,
  { log, terms }: Pick<Job, 'log' | 'terms'>,
): Promise<Job> {
  const started_at = options.now();
  const { data: work } = WorkSchema.safeParse(input);
  if (!work) throw new Abandoned('invalid_work', 'The board sent a job this version cannot read.');
  await checkWork(work);
  const refusal = whyNotThisJob(work, options);
  if (refusal) throw refusal;
  const { lease, candidate } = work;
  const adapter = lease.role === 'test_run' ? null : options.adapter;
  const wanted = wantsTests(work, options.config);
  const noRoom = await whyNoRoom(wanted ? ROOM_FOR_TESTS : ROOM_FOR_A_JOB);
  if (noRoom !== null) throw new Abandoned('disk_full', noRoom);
  const sandbox = await askSandbox(options, wanted);
  await log.section('sandbox', JSON.stringify(sandbox, null, 2));
  const simulated =
    adapter?.provider === 'simulated' || sandbox.kind === 'simulated' || options.rehearse_with !== undefined;
  const tests = wanted && mayTest(work, options, { sandbox, simulated, terms });
  const recipe_digest = terms.from_board ? await publishedSetup({ ...options, adapter }, simulated) : null;

  // Leave time to sign and upload before the lease ends.
  const deadline = Math.min(
    started_at + options.config.budget.max_minutes_per_job * MINUTE,
    lease.expires_at - 30_000,
  );
  if (deadline - started_at < MINUTE)
    throw new Abandoned('no_time_left', 'Too little time is left on the reservation to do this job.');
  const adapter_version = adapter ? await checkAgent(adapter, options) : 'none';

  const source = await getProject({ work, options, terms }, tests);
  await log.section('left out of the download', JSON.stringify(source.skipped, null, 2));
  // A made-up project often has no such file.
  const settings = options.rehearse_with === undefined || source.published.get(POLICY_PATH) != null;
  if (terms.from_board && settings) await checkSettings(work, source.published);
  if (candidate && (await candidateDigest(candidate.changeset)) !== candidate.digest)
    throw new Abandoned('invalid_work', 'The change does not match its own checksum.');
  return {
    ...{ work, options, log, terms, source, sandbox, tests },
    ...{ deadline, started_at, simulated, recipe_digest, adapter_version },
    told: await toldIn(work),
    assistant_started: false,
  };
}

/** What the person decided, and whether anybody is there who can do this. Nothing has to be asked for it. */
function whyNotThisJob(
  { task, lease: { role } }: Work,
  { config, adapter, attended }: RunJobOptions,
): Abandoned | null {
  const refuse = (why: string): Abandoned => new Abandoned('not_allowed', why);
  if (config.paused) return refuse('You paused all work.');
  if (!config.roles.includes(role)) return refuse(`You did not agree to do this kind of job (${role}).`);
  if (task.type === 'plan' && role === 'implementer' && !config.write_plans)
    return refuse('You did not agree to suggest how large work can be split.');
  if (role !== 'test_run') {
    if (config.consent.agent_use === null) return refuse('You have not agreed to let an assistant work.');
    if (!adapter) return new Abandoned('agent_unavailable', 'No assistant was chosen for this job.');
    if (adapter.support.attended === 'disabled')
      return new Abandoned('agent_unavailable', adapter.support.limits);
  }
  const alone = attended ? null : whyNotAlone(config, role === 'test_run' ? null : adapter);
  return alone === null ? null : refuse(`Your assistant does not work without you. ${alone}`);
}

/** Whether the container is good enough for this project. For somebody whose job it is to test, a no ends the job. */
function mayTest(
  { task, lease }: Work,
  { attended, onProgress }: RunJobOptions,
  { sandbox, simulated, terms }: Pick<Job, 'sandbox' | 'simulated' | 'terms'>,
): boolean {
  const profile = task.policy.quality.test_profile;
  const obstacle =
    whyNoTests(profile, sandbox, simulated) ?? (attended ? null : whyNoTestsAlone(profile, sandbox));
  if (obstacle === null) {
    if (sandbox.strength === 'container')
      onProgress('Note: this container engine runs as root. A rootless engine or gVisor is safer.');
    return true;
  }
  if (lease.role === 'test_run') throw new Abandoned('sandbox_unavailable', obstacle);
  const later = terms.from_board ? 'Somebody else tests it later. ' : '';
  onProgress(`The change will not be tested here. ${later}${obstacle}`);
  return false;
}

/** Null for a setup of one's own. */
async function publishedSetup(
  { adapter, sandbox, approved_recipes, onProgress }: RunJobOptions,
  simulated: boolean,
): Promise<string | null> {
  const digest = await recipeFor({ adapter, sandbox, simulated });
  if (digest === null)
    onProgress(
      'Note: this is not the published standard setup. The result can raise objections, but it cannot count as an approval or be accepted as a change.',
    );
  else if (!approved_recipes.includes(digest))
    throw new Abandoned(
      'update_required',
      'This version of the app does not use a setup the board accepts, so the work could not count. Update the app and try again.',
    );
  return digest;
}

async function getProject(
  { work, options, terms: { project } }: Pick<Job, 'work' | 'options' | 'terms'>,
  tests: boolean,
): Promise<InMemory> {
  const { commit } = work.task.baseline;
  if (project?.commit === commit) return project;
  options.onProgress('Downloading the project at the agreed commit.');
  const published = await settingsFiles();
  // Code that runs can need any file of the project. An assistant that only reads gets text.
  const asked = { commit, published, skip_binary: !tests };
  return download({ work, options }, asked).catch((error: Error) => {
    throw new Abandoned('source_unavailable', `The project could not be downloaded: ${error.message}`);
  });
}

/** Code of a project runs only for people who chose that, and never when the project leaves the tests to itself. */
function wantsTests({ task, lease }: Work, config: Config): boolean {
  const { require_independent_test_run, test_profile } = task.policy.quality;
  return (
    config.roles.includes('test_run') &&
    (lease.role === 'implementer' || lease.role === 'test_run') &&
    // A plan is only text.
    task.type !== 'plan' &&
    require_independent_test_run &&
    test_profile !== 'docs-only'
  );
}

/** Contacts no container engine for people who did not choose to run tests. */
async function askSandbox({ sandbox, ...options }: RunJobOptions, needed: boolean): Promise<SandboxProbe> {
  if (needed) options.onProgress('Checking that the test container is really isolated.');
  // A simulated sandbox must always be recognised as one.
  // The probe can take most of a minute.
  if (needed || !(sandbox instanceof ContainerSandbox))
    return untilStopped(sandbox.probe(), options.signal, stopped);
  return { available: false, kind: 'none', strength: 'none', notes: [], profiles: ['docs-only'] };
}

const stopped = (): Abandoned => new Abandoned('cancelled', 'The job was stopped.');

function whyNoTests(profile: TestProfile, probe: SandboxProbe, simulated: boolean): string | null {
  if (!probe.available) return `Tests need an isolated container. ${probe.notes.join(' ')}`;
  if (!probe.profiles.includes(profile))
    return `The tests of this project need more than this computer was shown to run safely (${profile}). ${probe.notes.slice(-2).join(' ')}`;
  return probe.strength === 'none' && !simulated
    ? 'The test container is not isolated, so no code was run.'
    : null;
}

/** The board is not trusted either: every digest it names is computed again. */
async function checkWork(work: Work): Promise<void> {
  const { task, lease, candidate } = work;
  const existing = task.type === 'pull_request';
  const problems = [
    (await taskDigest(task)) === work.task_digest ? '' : 'the task does not match its checksum',
    (await digestOf(task.policy)) === task.policy_digest ? '' : 'the policy does not match its checksum',
    task.policy.enabled ? '' : 'the project has paused contributions',
    allowsType(work) ? '' : 'the project does not allow this kind of task',
    existing && lease.role === 'implementer' ? 'a pull request that already exists is only checked' : '',
    task.type === 'plan' && lease.role === 'test_run' ? 'a plan has nothing that could be tested' : '',
    task.type === 'plan' && lease.role === 'final' ? 'the maintainer has the last look at a plan' : '',
    lease.role === 'final' && !task.policy.quality.trusted_reviewers
      ? 'the project names nobody for a final check'
      : '',
    lease.role === 'test_run' && !task.policy.quality.require_independent_test_run
      ? 'the project leaves the tests to itself'
      : '',
    lease.role === 'test_run' && untested(task.policy) ? 'the project names no tests' : '',
    lease.role === 'implementer' || candidate ? '' : 'there is nothing to review',
    !candidate || candidate.changeset.baseline_commit === task.baseline.commit
      ? ''
      : 'the change is based on another version of the project',
  ].filter(Boolean);
  if (problems.length > 0)
    throw new Abandoned('invalid_work', `This job was refused, because ${problems.join(' and ')}.`);
}

/** The policy's list of types is about changes that volunteers write. Checks and plans have their own switches. */
function allowsType({ task }: Work): boolean {
  const { type, policy } = task;
  if (type === 'pull_request') return policy.checks !== undefined;
  return type === 'plan' ? policy.plans !== undefined : policy.tasks.types.includes(type);
}

/** Returns the version of the agent, or says why it cannot be used. */
async function checkAgent(adapter: AgentAdapter, options: RunJobOptions): Promise<string> {
  const found = await adapter.detect();
  if (!found.installed || found.problems.length > 0)
    throw new Abandoned(
      'agent_unavailable',
      `${adapter.display_name} cannot be used: ${found.problems[0] ?? 'it is not installed'}.`,
    );
  if (options.signal.aborted) throw new Abandoned('cancelled', 'The job was stopped.');
  const unsafe = await adapter.whyUnsafe?.();
  if (unsafe) throw new Abandoned('agent_unavailable', `${adapter.display_name} gets no job: ${unsafe}.`);
  const auth = await adapter.authStatus();
  if (auth.state === 'signed_out')
    throw new Abandoned(
      'signed_out',
      `${adapter.display_name} is not signed in. Sign in with its own command first.`,
    );
  const alone = options.attended ? null : whyNotWithLogin(options.config, adapter, auth);
  if (alone !== null)
    throw new Abandoned('not_allowed', `${adapter.display_name} does not work without you. ${alone}`);
  return found.version ?? 'unknown';
}

async function implement(job: Job): Promise<{ predicate: Predicate; changeset: Changeset }> {
  const { work, source } = job;
  const { task, candidate } = work;
  const before = source.tree.copy((path) => !isAgentFile(path));
  // A second version goes on from the last one. What is handed in all the same is everything against the project itself.
  const project = candidate ? await withChange(job, candidate.changeset, before) : before;
  if (typeof project === 'string') throw new Abandoned('invalid_work', project);
  const marker = newMarker();
  const files = source.files.keys();
  const prompt = job.terms.author(work, await readGuidelines(job), { files, marker });
  const unchanged = job.tests ? await testUnchanged(job) : null;
  const { asks } = job.terms;
  const about = { kind: 'change', commit: task.baseline.commit, policy: task.policy, asks } as const;
  const question = { prompt, marker, about };
  const result = await runAgent(job, 'implementer', project, question, unchanged?.reserve_ms);
  const answer = answerOf(ChangeAnswerSchema, result);
  if (answer.give_up_reason) {
    const why = publicText(answer.give_up_reason, 400);
    throw new Abandoned('gave_up', `Your assistant did not change anything and gave this reason: ${why}`);
  }

  job.options.onProgress('Checking the change.');
  const after = answer.changeset ? await withChange(job, answer.changeset, project) : project;
  if (typeof after === 'string') throw new Abandoned('unsafe_change', after);
  const changeset = await checkedChange(job, before, after);
  const tested = unchanged ? await testOwnChange(job, changeset, unchanged.outcome) : null;
  const { summary } = answer;
  return {
    changeset,
    predicate: predicateFor(job, result, {
      verdict: 'pass',
      issue_reproduced:
        tested?.judged.issue_reproduced ?? (task.type === 'bugfix' ? 'not_attempted' : 'not_applicable'),
      findings: [],
      test_run: tested?.test_run ?? null,
      summary: tested ? summary : `${shorten(summary, 1000)} ${untestedNote(task.policy)}`,
    }),
  };
}

/** Everything that is new since the agreed commit, after all checks for which no code has to run. */
async function checkedChange(job: Job, before: MemoryTree, after: MemoryTree): Promise<Changeset> {
  const { source } = job;
  const collected = await collectChangeset(before, after, job.work.task.baseline.commit);
  if (collected.kind === 'unchanged')
    throw new Abandoned('no_change', 'Your assistant finished without changing anything.');
  // Whoever writes a file that was not shown to them would silently replace it.
  const hidden = [...[...source.files.keys()].filter(isAgentFile), ...source.skipped.map(({ path }) => path)];
  const problems =
    collected.kind === 'refused'
      ? collected.problems
      : withheldPaths(collected.changeset, hidden).map(
          (path) => `${path}: this file was not shown to your assistant, so it must not be written`,
        );
  if (collected.kind === 'refused' || problems.length > 0)
    throw new Abandoned('unsafe_change', `The change was refused: ${problems.slice(0, 3).join('; ')}.`);
  const { changeset } = collected;
  requireSmall(changeset);
  const failed = [
    ...failedChecks(job, changeset).map((check) => check.detail),
    ...(await unsafeDocs(job, after, changeset)),
  ];
  if (failed.length > 0)
    throw new Abandoned(
      'checks_failed',
      `The change breaks the rules of the project: ${failed.join('; ').slice(0, 500)}.`,
    );
  return changeset;
}

const untestedNote = ({ quality }: Policy): string =>
  quality.require_independent_test_run
    ? 'The author ran no tests.'
    : "The author ran no tests. The project's own tests decide.";

async function testOwnChange(
  job: Job,
  changeset: Changeset,
  unchanged: SuiteOutcome,
): ReturnType<typeof runSuites> {
  const tested = await runSuites(job, changeset, unchanged);
  const { verdict, problems } = tested.judged;
  if (verdict === 'pass') return tested;
  const what =
    verdict === 'fail'
      ? 'The change did not pass its own tests'
      : 'The tests could not show whether the change works';
  throw new Abandoned('self_check_failed', `${what}: ${problems.join('; ').slice(0, 500)}.`);
}

async function testRun(job: Job): Promise<Predicate> {
  const { changeset } = job.work.candidate!;
  const checked = await withChange(job, changeset);
  if (typeof checked === 'string') {
    return predicateFor(job, null, {
      verdict: 'fail',
      issue_reproduced: 'not_attempted',
      findings: [finding('critical', 'correctness', checked)],
      test_run: null,
      summary: 'The change cannot be applied to the project, so no tests were run.',
    });
  }
  const code = await unsafeDocs(job, checked, changeset);
  if (code.length > 0) {
    return predicateFor(job, null, {
      verdict: 'fail',
      issue_reproduced: 'not_applicable',
      findings: code.map((problem) => finding('critical', 'scope', problem)),
      test_run: null,
      summary: 'The change to the documentation adds code, so no tests were run.',
    });
  }
  const { test_run, judged } = await runSuites(job, changeset);
  return predicateFor(job, null, {
    verdict: judged.verdict,
    issue_reproduced: judged.issue_reproduced,
    findings:
      judged.verdict === 'fail'
        ? judged.problems
            .slice(0, PLATFORM_LIMITS.maxFindings)
            .map((problem) => finding('high', 'tests', problem))
        : [],
    // Numbers that prove nothing stay out of the statement. The gate would compare them anyway, and count every
    // failure the project already had as a new one.
    test_run: judged.verdict === 'inconclusive' ? null : test_run,
    summary: describeRun(test_run, judged),
  });
}
