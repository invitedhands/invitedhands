import {
  type Changeset,
  ChangesetError,
  canonicalJson,
  endsInReport,
  type Finding,
  PLATFORM_LIMITS,
  type Predicate,
  PredicateSchema,
  utf8,
  type Work,
} from '@invitedhands/protocol';
import type { Config } from '../config.ts';
import type { AgentAdapter, AgentResult, Sandbox, SandboxProbe, SuiteOptions } from '../contracts.ts';
import {
  githubUrl,
  type InMemory,
  type LoadOptions,
  loadProject,
  type MemoryTree,
  WorkspaceError,
  withheldPaths,
} from '../workspace/index.ts';
import type { JobLog } from './log.ts';
import { publicText } from './public-text.ts';
import type { Terms } from './terms.ts';

/** What the parts of the runner share: one leased job and the reasons why it can end early. */

export const MINUTE = 60_000;

export type AbandonCode =
  | 'not_allowed'
  | 'update_required'
  | 'invalid_work'
  | 'no_time_left'
  | 'agent_unavailable'
  | 'signed_out'
  /** Not a word of this job may be sent to a provider again, by nobody. */
  | 'provider_refused'
  | 'quota_exhausted'
  | 'agent_limit_reached'
  | 'agent_failed'
  /** An alarm. Nothing should run on this computer until the person has seen it. */
  | 'agent_broke_rules'
  /** An alarm about one project, which should get no more work from this computer. */
  | 'suspicious_project'
  | 'timed_out'
  | 'disk_full'
  | 'cancelled'
  | 'sandbox_unavailable'
  | 'tests_unavailable'
  /** The tests ran on the unchanged project and failed by themselves. The maintainer has to hear of it. */
  | 'tests_do_not_work'
  | 'source_unavailable'
  /** Nobody can review all parts of a goal together, whoever tries. The maintainer has to hear of it. */
  | 'whole_unreadable'
  | 'gave_up'
  | 'no_change'
  | 'unsafe_change'
  | 'checks_failed'
  | 'self_check_failed'
  | 'internal_error';

export type JobResult =
  | {
      outcome: 'finished';
      predicate: Predicate;
      /** Set for an implementer. */
      changeset: Changeset | null;
      /**
       * Remarks of a reviewer who approves about code that is part of the project already. They go next to the signed
       * statement, in the field of the same name, and never into anything public.
       */
      for_maintainer?: Finding[];
      local_log_path: string;
    }
  | {
      outcome: 'abandoned';
      code: AbandonCode;
      /** One plain sentence for the person. */
      reason: string;
      /** False as long as nothing of the person's AI plan can have been used. */
      assistant_started: boolean;
      local_log_path: string | null;
    };

export interface RunJobOptions {
  /** May be null for a test run, which needs no agent. */
  adapter: AgentAdapter | null;
  sandbox: Sandbox;
  config: Config;
  now: () => number;
  onProgress: (message: string) => void;
  /** Asks the person about a large image. Without it, only images below `IMAGE_LIMITS.ask_bytes` are downloaded. */
  confirm_download?: NonNullable<SuiteOptions['confirm_download']>;
  signal: AbortSignal;
  /** True only when a person approved this very job. */
  attended: boolean;
  /** From the board. Work done with any other setup would not count. */
  approved_recipes: readonly string[];
  /** The number of the person's account at GitHub. It is signed, so the board cannot name somebody else for this work. */
  account?: number;
  /** Private folder for logs, which stay on this device. */
  log_dir: string;
  /** An address on this computer that stands in for GitHub, as in the practice world. The whole job is simulated then. */
  rehearse_with?: string;
}

export class Abandoned extends Error {
  readonly code: AbandonCode;
  constructor(code: AbandonCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Job {
  work: Work;
  options: RunJobOptions;
  log: JobLog;
  terms: Terms;
  deadline: number;
  started_at: number;
  simulated: boolean;
  recipe_digest: string | null;
  /** Fingerprints of what the project said about this change, made from the words exactly as they came. */
  told: string[];
  adapter_version: string;
  sandbox: SandboxProbe;
  /** The project at the agreed commit. Nothing in this job may change it. */
  source: InMemory;
  assistant_started: boolean;
  /** How the assistant worked. */
  counted?: NonNullable<AgentResult['counted']>;
  /** Whether code of the project is run in this job. Its author leaves that to somebody else otherwise. */
  tests: boolean;
}

/** Gets one version of the project, into memory and nowhere else. */
export const download = (
  { work, options }: Pick<Job, 'work' | 'options'>,
  asked: Pick<LoadOptions, 'commit' | 'only' | 'published' | 'skip_binary'>,
): Promise<InMemory> =>
  loadProject({
    ...asked,
    url: options.rehearse_with ?? githubUrl(work.task.repository),
    signal: options.signal,
    allow_this_computer: options.rehearse_with !== undefined,
  });

export const finding = (
  severity: Finding['severity'],
  category: Finding['category'],
  text: string,
): Finding => ({
  severity,
  category,
  path: null,
  line: null,
  summary: publicText(text, 600) || '(no description)',
});

type Judgement = Pick<
  Predicate,
  'verdict' | 'issue_reproduced' | 'findings' | 'checklist' | 'unread' | 'test_run' | 'summary'
>;

/** The statement is public and has a name on it. To the minute, it would tell everybody when this person is up. */
const fullHour = (time: number): number => Math.floor(time / 3_600_000) * 3_600_000;

export function predicateFor(job: Job, result: AgentResult | null, judgement: Judgement): Predicate {
  const { work, options, simulated, recipe_digest, told, started_at } = job;
  const { task, lease } = work;
  const adapter = lease.role === 'test_run' ? null : options.adapter;
  return PredicateSchema.parse({
    role: lease.role,
    mode: simulated ? 'simulated' : 'live',
    task_digest: work.task_digest,
    policy_digest: task.policy_digest,
    baseline_commit: task.baseline.commit,
    recipe_digest,
    lease_id: lease.id,
    agent: {
      adapter: adapter?.id ?? 'none',
      adapter_version: job.adapter_version,
      provider: adapter?.provider ?? 'none',
      model: publicText(result?.model ?? '', 120) || (result ? 'unknown' : 'none'),
      model_confidence: result?.model ? 'self_reported' : 'not_applicable',
    },
    ...(options.account === undefined ? {} : { account: options.account }),
    ...(told.length > 0 ? { told } : {}),
    performed_by: 'agent',
    ...judgement,
    // There is no reported problem that anybody could confirm.
    ...(endsInReport(task.type) ? { issue_reproduced: 'not_applicable' as const } : {}),
    summary: publicText(judgement.summary, 1200) || '(no summary)',
    started_at: fullHour(started_at),
    finished_at: fullHour(Math.max(started_at, options.now())),
  } satisfies Predicate);
}

/** The board refuses more, and by then the work would be done. */
export function requireSmall(changeset: Changeset): void {
  if (utf8.encode(canonicalJson(changeset)).length > PLATFORM_LIMITS.candidateBytes)
    throw new Abandoned('unsafe_change', 'The change is too large to send.');
}

/** Applies a change to a copy. The answer is the project with it, or why it does not fit. */
export async function withChange(
  { source, log }: Pick<Job, 'source' | 'log'>,
  changeset: Changeset,
  project: MemoryTree = source.tree,
): Promise<MemoryTree | string> {
  const [withheld] = withheldPaths(
    changeset,
    source.skipped.map(({ path }) => path),
  );
  if (withheld !== undefined)
    return `The change touches a path that is not a plain file in the project: ${withheld}`;
  const tree = project.copy();
  try {
    await tree.apply(changeset);
    return tree;
  } catch (error) {
    if (!(error instanceof WorkspaceError || error instanceof ChangesetError)) throw error;
    await log.section('the change does not apply', error.message);
    return 'The change does not fit the version of the project it claims to be based on.';
  }
}
