import {
  type Changeset,
  candidateDigest,
  type Finding,
  isSerious,
  isTestPath,
  POLICY_PATH,
  type Policy,
  type Predicate,
  repoKey,
  statementsOf,
} from '@invitedhands/protocol';
import { ConfigSchema } from '../config.ts';
import type { AgentAdapter } from '../contracts.ts';
import { finding, type JobResult, MINUTE } from '../runner/job.ts';
import { runWith } from '../runner/run-job.ts';
import type { Terms } from '../runner/terms.ts';
import {
  githubUrl,
  type InMemory,
  loadProject,
  mainBranch,
  type Tree,
  WorkspaceError,
} from '../workspace/index.ts';
import { type PullFacts, readAgain } from './ask-github.ts';
import { aboutTheList, findLookFirst } from './look-first.ts';
import { describe, NO_ANSWERS, needYes, together, withoutAnswer } from './off-limits.ts';
import { NO_TESTS_NAMED, ownPolicy, whyBroken } from './policy.ts';
import { authorPrompt, readerPrompt, type ToRead } from './prompts.ts';
import { changeBetween } from './pull-change.ts';
import { isAccepted, readingsFor } from './readings.ts';
import {
  type FileYes,
  type HowOftenRead,
  MAX_TRIES,
  OWN_LIMITS,
  type OwnJob,
  OwnJobSchema,
  type OwnLimits,
  type OwnOptions,
  type OwnProgress,
  OwnProgressSchema,
  type OwnResult,
  type Reading,
} from './types.ts';
import { type Step, workFor } from './work.ts';

/**
 * Lets a maintainer's own AI do one job on their own project, until the result lies on this computer. Nothing is
 * uploaded here, and the board is never asked.
 *
 * It takes the words of a person and never a job that somebody sent. So nobody can send one that gets in here.
 */

type Written = NonNullable<OwnProgress['written']>;
type Stopped = Extract<OwnResult, { outcome: 'stopped' }>;
type Asked = Reading['asked'];

/** Ends a job. Whoever catches it knows what was done so far. */
class Ended extends Error {
  readonly code: Stopped['code'];
  readonly private_way: string | undefined;
  constructor(code: Stopped['code'], why: string, private_way?: string) {
    super(why);
    this.code = code;
    this.private_way = private_way;
  }
}

interface Run {
  job: OwnJob;
  options: OwnOptions;
  limits: OwnLimits;
  project: InMemory;
  branch: string;
  policy: Policy;
  pull: PullFacts | null;
  logs: string[];
  simulated: boolean;
  /** Somebody else wrote the issue or the pull request. */
  from_stranger: boolean;
  /** Files that the person does not want to be changed in this job. */
  no: readonly string[];
}

/** After these nobody should go on with what was done, because it may be what somebody wanted to be done. */
const THROWN_AWAY: ReadonlySet<string> = new Set([
  'agent_broke_rules',
  'suspicious_project',
  'provider_refused',
]);
/** The assistant wrote something that the project does not accept. It can do better when it hears why. */
const NOT_GOOD_ENOUGH: ReadonlySet<string> = new Set(['checks_failed', 'self_check_failed', 'unsafe_change']);
/** With a change that a reader objected to, this is no reason to have nothing at all. */
const INSISTS: ReadonlySet<string> = new Set(['gave_up', 'no_change']);

/** Throws only for a fault in this program, and when this version of it was ended. */
export async function runOwn(given: OwnJob, options: OwnOptions): Promise<OwnResult> {
  const job = OwnJobSchema.parse(given);
  await options.refuseEndedVersion();
  const about = {
    repository: job.repository,
    request: job.request,
    logs: [] as string[],
    simulated: options.rehearse_with !== undefined,
  };
  // It was stored for a while, perhaps by an older version of this program.
  const begun = OwnProgressSchema.safeParse(options.progress).data;
  let progress = begun?.text_digest === job.text_digest ? begun : null;
  const save = (next: OwnProgress): void => {
    progress = next;
    options.save?.(next);
  };
  try {
    requireYes(job, options);
    const now = await readAgain(options.fetch, job);
    if (!now.ok) throw new Ended(now.code, now.why, now.private_way);
    // The digest is made from the source. The assistant gets what GitHub makes of it, so that must be the same too.
    const same = now.job.text_digest === job.text_digest && now.job.text === job.text;
    if (now.pull === null && !same) return { ...about, outcome: 'changed', before: job, now: now.job };
    const run = await getReady(now, { options, progress, logs: about.logs });
    const result = await (now.pull ? check(run, now.pull) : write(run, progress, save));
    return { ...about, ...result };
  } catch (error) {
    const ended = whyEnded(error, options.signal);
    if (!ended) throw error;
    const { code, message: why, private_way } = ended;
    if (code === 'quota_exhausted') return { ...about, outcome: 'waiting', why, progress };
    return {
      ...{ ...about, outcome: 'stopped', code, why, progress: THROWN_AWAY.has(code) ? null : progress },
      ...(private_way === undefined ? {} : { private_way }),
    };
  }
}

function whyEnded(error: unknown, signal: AbortSignal): Ended | null {
  if (signal.aborted) return new Ended('cancelled', 'The job was stopped.');
  if (error instanceof Ended) return error;
  return error instanceof WorkspaceError
    ? new Ended('source_unavailable', `The project could not be downloaded: ${error.message}.`)
    : null;
}

/** The yes for volunteering is another one, and it is never looked at here. */
function requireYes({ repository }: OwnJob, { yes, adapter, reader }: OwnOptions): void {
  if (repoKey(yes.repository) !== repoKey(repository))
    throw new Ended(
      'not_allowed',
      `You have not said yes to your own AI for ${repository.owner}/${repository.name}.`,
    );
  for (const { id, display_name } of reader ? [adapter, reader] : [adapter])
    if (!yes.assistants.includes(id))
      throw new Ended('not_allowed', `You have not said yes to ${display_name} for this project.`);
}

// ---------------------------------------------------------------- before the first run

async function getReady(
  { job, pull, from_stranger }: Pick<Run, 'job' | 'pull' | 'from_stranger'>,
  { options, progress, logs }: Pick<Run, 'options' | 'logs'> & { progress: OwnProgress | null },
): Promise<Run> {
  const { onProgress, run_tests } = options;
  const limits = { ...OWN_LIMITS, ...options.limits };
  onProgress('Downloading the project.');
  const at = pull
    ? { commit: pull.merge_base, branch: pull.branch }
    : (progress ?? (await mainBranch(placeOf(job, options))));
  // The rules of now, also for a job that was begun earlier.
  const project = await loadProject({
    ...placeOf(job, options),
    commit: at.commit,
    published: [POLICY_PATH],
    with_newest: true,
    skip_binary: !run_tests,
  });
  const has_file = (path: string): boolean => project.files.has(path);
  const type =
    job.type === 'bugfix' && ![...project.files.keys()].some(isTestPath) ? 'improvement' : job.type;
  const settings = { repository: job.repository, type, run_tests, limits, has_file };
  const policy = await ownPolicy(project.published.get(POLICY_PATH) ?? null, settings);
  if ('problem' in policy) throw new Ended('broken_settings', whyBroken(policy.problem));
  if (run_tests && type !== null && !policy.quality.require_independent_test_run) onProgress(NO_TESTS_NAMED);
  return {
    ...{ job: { ...job, type }, options, limits, project, branch: at.branch, policy, pull, logs, no: [] },
    from_stranger,
    simulated: options.rehearse_with !== undefined,
  };
}

const placeOf = ({ repository }: OwnJob, { signal, rehearse_with }: OwnOptions) => ({
  url: rehearse_with ?? githubUrl(repository),
  signal,
  allow_this_computer: rehearse_with !== undefined,
});

// ---------------------------------------------------------------- one run of an assistant

type Asking = Pick<Step, 'role' | 'changeset' | 'summary' | 'feedback'> & { read: ToRead };

async function start(
  run: Run,
  { read, ...asking }: Asking,
): Promise<Extract<JobResult, { outcome: 'finished' }>> {
  const { job, options, limits, project, branch, policy, pull } = run;
  const { now, onProgress, confirm_download, signal, log_dir, sandbox, rehearse_with } = options;
  const adapter: AgentAdapter =
    asking.role === 'implementer' ? options.adapter : (options.reader ?? options.adapter);
  const until = now() + (limits.minutes + 1) * MINUTE;
  const work = await workFor(job, { ...asking, commit: project.commit, branch, policy, pull, until });
  const terms: Terms = {
    from_board: false,
    project,
    author: (...given) => authorPrompt(job.request.kind === 'issue' ? 'issue' : 'sentence', ...given),
    reader: (...given) => readerPrompt(read, ...given),
    asks: { not: [...run.no] },
  };
  const result = await runWith(
    work,
    {
      ...{ adapter, sandbox, now, onProgress, signal, log_dir, attended: true, approved_recipes: [] },
      config: configFor(options, limits),
      ...(confirm_download ? { confirm_download } : {}),
      ...(rehearse_with === undefined ? {} : { rehearse_with }),
    },
    terms,
  );
  if (result.local_log_path !== null) run.logs.push(result.local_log_path);
  if (result.outcome === 'abandoned') throw new Ended(result.code, result.reason);
  run.simulated ||= result.predicate.mode === 'simulated';
  return result;
}

/** Made for one run from the yes for the person's own project. Their settings for volunteering are not even read. */
const configFor = ({ yes, run_tests }: OwnOptions, { minutes, turns, usd }: OwnLimits) =>
  ConfigSchema.parse({
    ...{ version: 1, board: null, login: null },
    roles: ['implementer', 'final', 'security', ...(run_tests ? ['test_run'] : [])],
    budget: {
      ...{ max_minutes_per_job: minutes, max_turns_per_job: turns, max_estimated_usd_per_job: usd },
    },
    consent: { agent_use: yes.at },
  });

const NOTHING_TO_READ = { look_first: [], about_list: [], not_shown: [], tested: false };

// ---------------------------------------------------------------- reading

type Change = Pick<Written, 'changeset' | 'look_first' | 'look_first_is_complete' | 'tests_run_in'>;

const settingOf = ({ how_often_read = 'when_it_matters' }: OwnOptions): HowOftenRead => how_often_read;

const wantedFor = ({ policy, from_stranger, options }: Run, change: Change): Asked[] =>
  readingsFor(settingOf(options), change, { policy, from_stranger });

async function readOnce(
  run: Run,
  asked: Asked,
  change: Change & { summary: string | null },
  more: Pick<ToRead, 'not_shown' | 'tested'>,
): Promise<Reading> {
  run.options.onProgress(
    asked === 'safe'
      ? 'Reading it once more, and only for whether it is safe.'
      : 'Reading the change: is it right, and is it safe?',
  );
  const role = asked === 'safe' ? 'security' : 'final';
  const { look_first_is_complete: complete, tests_run_in } = change;
  const about_list = aboutTheList({ complete, tests_run_in });
  const { predicate, for_maintainer = [] } = await start(run, {
    ...{ role, changeset: change.changeset, summary: change.summary, feedback: [] },
    read: { kind: run.job.request.kind, look_first: change.look_first, about_list, ...more },
  });
  return {
    ...{
      asked,
      says: SAYS[predicate.verdict],
      assistant: predicate.agent.adapter,
      model: predicate.agent.model,
    },
    ...{ summary: predicate.summary, findings: predicate.findings, stays_here: for_maintainer },
    checklist: answersOf(run, role, predicate),
  };
}

const SAYS = { pass: 'no_objection', fail: 'objects', inconclusive: 'unsure' } as const;

function answersOf(
  { job, policy }: Run,
  role: 'final' | 'security',
  { checklist = [] }: Predicate,
): Reading['checklist'] {
  const statements = statementsOf({ policy, type: job.type ?? 'pull_request' }, role);
  return checklist.map(({ holds, note }, index) => ({ statement: statements[index] ?? '', holds, note }));
}

// ---------------------------------------------------------------- a change

type Finished = Without<Extract<OwnResult, { outcome: 'written' | 'asks' }>>;
type Without<T> = T extends unknown ? Omit<T, 'repository' | 'request' | 'logs' | 'simulated'> : never;

async function write(
  run: Run,
  begun: OwnProgress | null,
  save: (progress: OwnProgress) => void,
): Promise<Finished & { simulated: boolean }> {
  const { job, project, branch, policy, options } = run;
  const { text_digest, title } = job;
  let progress: OwnProgress = begun ?? {
    text_digest,
    commit: project.commit,
    branch,
    tries: 0,
    written: null,
    files: NO_ANSWERS,
    objection: null,
  };
  const step = (next: Partial<OwnProgress>): void => {
    progress = { ...progress, ...next };
    save(progress);
  };
  const finish = (written: Written): Finished & { simulated: boolean } => ({
    ...{ ...written, outcome: 'written', title, text_digest, branch, commit: project.commit },
    ...{ tries: progress.tries, copy_of: job.copy_of, how_often_read: settingOf(options) },
    allowed_files: needYes(policy, written.changeset),
    accepted: isAccepted(written.readings, wantedFor(run, written)),
    credit: policy.submission.credit !== false,
    sign_off: policy.submission.sign_off,
    simulated: run.simulated,
  });
  if (options.files) step({ files: together(progress.files, options.files) });

  for (;;) {
    const { objection, tries, files } = progress;
    run.no = files.no;
    if (progress.written === null) {
      const made = await writeOnce(run, objection, tries + 1);
      if (Array.isArray(made)) step({ tries: tries + 1, objection: withReasons(objection, made) });
      else if (made === null) return finish(objection!.written!);
      else step({ tries: tries + 1, written: made });
      continue;
    }
    const { written } = progress;
    const open = ({ changeset }: Written): FileYes[] => withoutAnswer(needYes(policy, changeset), files);
    const unanswered = open(written);
    const refused = unanswered.filter(({ path }) => files.no.includes(path));
    if (refused.length > 0) {
      const before = objection?.written;
      const last = before && open(before).length === 0 ? before : null;
      if (tries < MAX_TRIES)
        step({
          written: null,
          objection: withReasons(objection && { ...objection, written: last }, refused.map(saidNo)),
        });
      else if (last) return finish(last);
      else throw new Ended('gave_up', NOT_WITHOUT);
      continue;
    }
    if (unanswered.length > 0) {
      const asks = describe(unanswered, written.look_first);
      return { outcome: 'asks', files: asks, progress, simulated: run.simulated };
    }
    const missing = wantedFor(run, written).find(
      (asked) => !written.readings.some((one) => one.asked === asked),
    );
    // Everybody looks first. Otherwise a change could go back for one thing after the other.
    if (missing !== undefined) {
      const reading = await readOnce(run, missing, written, { not_shown: [], tested: written.tested });
      step({ written: { ...written, readings: [...written.readings, reading] } });
      continue;
    }
    const against = written.readings.filter(({ says }) => says === 'objects');
    if (against.length === 0 || tries >= MAX_TRIES) return finish(written);
    step({ written: null, objection: { written, findings: against.flatMap(reasonsOf) } });
  }
}

const NOT_WITHOUT =
  'Your AI could not do this without a file that you want to keep as it is. You can do this one yourself.';
const saidNo = ({ path }: FileYes): Finding =>
  finding('high', 'scope', `The maintainer does not want ${path} to be changed. Do it without this file.`);

/** The last change that could be read stays, and so does what a reader said about it. */
const withReasons = (
  objection: OwnProgress['objection'],
  findings: Finding[],
): NonNullable<OwnProgress['objection']> => ({
  written: objection?.written ?? null,
  findings: [...findings, ...(objection?.written ? objection.findings : [])],
});

/** An objection without a finding still has words, and the author can learn only from what it gets to read. */
const reasonsOf = ({ findings, summary }: Reading): Finding[] =>
  findings.some(isSerious) ? findings : [finding('high', 'other', summary), ...findings];

/**
 * The change, or the reasons why the project does not accept what was written. Null: the assistant sees nothing to
 * improve, and the change that a reader objected to is all there is.
 */
async function writeOnce(
  run: Run,
  objection: OwnProgress['objection'],
  time: number,
): Promise<Written | Finding[] | null> {
  const last = objection?.written ?? null;
  run.options.onProgress(
    time === 1
      ? 'Writing the change.'
      : `Writing it again, because something was not good enough (${time} of ${MAX_TRIES}).`,
  );
  try {
    const { changeset, predicate } = await start(run, {
      ...{ role: 'implementer', changeset: last?.changeset ?? null, summary: null },
      feedback: objection?.findings ?? [],
      read: { kind: run.job.request.kind, ...NOTHING_TO_READ },
    });
    if (last && (await isSame(last.changeset, changeset!))) return null;
    const { look_first, complete, tests_run_in } = await findLookFirst(
      changeset!,
      await withIt(run.project.tree, changeset!),
      run.policy,
      today(run),
    );
    return {
      ...{ changeset: changeset!, look_first, look_first_is_complete: complete, tests_run_in, readings: [] },
      ...{ summary: predicate.summary, tested: predicate.test_run !== null },
      written_by: { assistant: predicate.agent.adapter, model: predicate.agent.model },
    };
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
    const once_more = NOT_GOOD_ENOUGH.has(error.code) && time < MAX_TRIES;
    if (last && !once_more && (INSISTS.has(error.code) || NOT_GOOD_ENOUGH.has(error.code))) return null;
    if (once_more)
      return [finding('high', error.code === 'self_check_failed' ? 'tests' : 'scope', error.message)];
    throw error;
  }
}

const isSame = async (one: Changeset, other: Changeset): Promise<boolean> =>
  (await candidateDigest(one)) === (await candidateDigest(other));

/** The main branch, when the work began at another commit. */
const today = ({ project: { commit, newest } }: Run): Tree | undefined =>
  newest && newest.commit !== commit ? newest.tree : undefined;

async function withIt(tree: InMemory['tree'], changeset: Changeset): Promise<Tree> {
  const after = tree.copy();
  await after.apply(changeset);
  return after;
}

// ---------------------------------------------------------------- a pull request

type Checked = Omit<
  Extract<OwnResult, { outcome: 'checked' }>,
  'repository' | 'request' | 'logs' | 'simulated'
>;

async function check(run: Run, pull: PullFacts): Promise<Checked & { simulated: boolean }> {
  const { job, options, project, policy } = run;
  // Left out like in the version before, so that the two can be compared.
  const asked = { commit: pull.head_commit, skip_binary: !options.run_tests };
  const after = await loadProject({ ...placeOf(job, options), ...asked });
  const found = await changeBetween(project, after);
  if ('too_large' in found) throw new Ended('too_large', found.too_large);
  const { changeset, not_shown } = found;
  if (changeset === null)
    throw new Ended(
      'unreadable',
      'This pull request changes nothing that an assistant could read here, such as text or code.',
    );
  const found_first = await findLookFirst(changeset, after.tree, policy, today(run));
  const { look_first, complete: look_first_is_complete, tests_run_in } = found_first;
  const list = { look_first, look_first_is_complete, tests_run_in };
  const change = { changeset, ...list, summary: null };
  const more = { not_shown: not_shown.map(({ path, why }) => `${path}: ${why}`), tested: false };
  const wanted = wantedFor(run, change);
  const readings: Reading[] = [];
  for (const asked of wanted) readings.push(await readOnce(run, asked, change, more));
  return {
    ...{ outcome: 'checked', title: job.title, head_commit: pull.head_commit, commit: project.commit },
    ...{ changeset, ...list, readings, not_looked_at: not_shown },
    how_often_read: settingOf(options),
    accepted: isAccepted(readings, wanted) && not_shown.length === 0,
    simulated: run.simulated,
  };
}
