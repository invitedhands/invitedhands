import {
  ChangesetSchema,
  CommitSchema,
  DigestSchema,
  FindingSchema,
  PLATFORM_LIMITS,
  RepoRefSchema,
  TASK_TYPES,
} from '@invitedhands/protocol';
import { z } from 'zod';
import type { AgentAdapter, Sandbox, SuiteOptions } from '../contracts.ts';
import type { AbandonCode } from '../runner/job.ts';

/**
 * A maintainer's own AI on their own project. Everything here is made on this computer, because a person
 * typed a command or pressed a button. Nothing in it can come from the board, and nothing of it is a field in a job of
 * the board. Whatever has a schema can be stored and read again.
 */

/** One change and two improvements after an objection. */
export const MAX_TRIES = 3;

/** Left out: from the labels of the issue, and otherwise an improvement. */
const type = z.enum(TASK_TYPES).optional();

const OwnRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('issue'), number: z.int().positive(), type }),
  z.strictObject({
    kind: z.literal('sentence'),
    text: z.string().min(1).max(PLATFORM_LIMITS.issueBodyChars),
    type,
  }),
  /** Reads a pull request and says what it thinks. Nothing is changed. */
  z.strictObject({ kind: z.literal('check'), number: z.int().positive() }),
]);
export type OwnRequest = z.infer<typeof OwnRequestSchema>;

/** What the person sees before they say yes, and what the yes is for. */
export const OwnJobSchema = z.strictObject({
  repository: RepoRefSchema,
  /** The full name of the original, when this project is a copy. Then "issue 12" could mean either of them. */
  copy_of: z.string().max(200).nullable(),
  request: OwnRequestSchema,
  /** The first line of a sentence, or the title at GitHub. */
  title: z.string().max(1000),
  /** What the assistant gets to read, exactly as it gets it. */
  text: z.string().max(PLATFORM_LIMITS.issueBodyChars),
  criteria: z.array(z.string()).max(PLATFORM_LIMITS.criteria),
  /** Changes with every change to the words. For a pull request it does not count, because nothing is written. */
  text_digest: DigestSchema,
  /** Null for a pull request. */
  type: z.enum(TASK_TYPES).nullable(),
  /** The person has read that the words sound like a hole, and says that they are about none. */
  is_no_hole: z.boolean(),
  /** What the person should know first. */
  notes: z.array(
    z.enum([
      /** The issue also carries the label for volunteers, so both could work on it at the same time. */
      'volunteers_may_do_it',
      'somebody_is_assigned',
      /** There are comments, and the assistant does not get them. */
      'comments_are_left_out',
      'is_a_draft',
    ]),
  ),
});
export type OwnJob = z.infer<typeof OwnJobSchema>;

const OWN_REFUSALS = [
  /** There is no such project, issue or pull request, or it is not public. */
  'not_found',
  'archived',
  /** The project has another name at GitHub now. */
  'renamed',
  'closed',
  /** The number is a pull request, or it is an issue and a check was asked for. */
  'other_kind',
  'too_long',
  /** It cannot be read the way GitHub shows it, or it has characters that nobody can see. */
  'unreadable',
  /** It sounds like a hole, which must not become public before it is closed. `private_way` leads to GitHub's form. */
  'sounds_like_a_hole',
  /** The project's own file has a mistake, so nobody can tell which files are off limits. */
  'broken_settings',
  /** GitHub did not answer, or it answers no more questions for now. */
  'no_answer',
] as const;
export type OwnRefusal = {
  code: (typeof OWN_REFUSALS)[number];
  /** One plain sentence. */
  why: string;
  private_way?: string;
};
export type Prepared = { ok: true; job: OwnJob } | ({ ok: false } & OwnRefusal);

/** A file of the change that the maintainer should read before all others. */
const LookFirstSchema = z.strictObject({
  path: z.string().max(240),
  /** It runs by itself, decides what gets installed, or tells other AI programs what to do. */
  is_off_limits: z.boolean(),
  /** The workflows that run this file. `reaches_secrets` is also true when nobody can tell. */
  runs_in: z.array(z.strictObject({ workflow: z.string().max(240), reaches_secrets: z.boolean() })).max(20),
  /** For a file such as `package.json`: the workflows with secrets that install what it names. */
  installed_in: z.array(z.string().max(240)).max(20),
});
export type LookFirst = z.infer<typeof LookFirstSchema>;

/**
 * A setting of the maintainer. `when_it_matters`: a second reading, only for whether the change is safe, for issues and
 * pull requests of strangers, when the project says that much is at stake, and when the change touches what can run next to
 * secrets.
 */
export const HOW_OFTEN_READ = ['when_it_matters', 'always_twice', 'always_once'] as const;
export type HowOftenRead = (typeof HOW_OFTEN_READ)[number];

/** A yes for one file that is off limits, and for exactly this content of it. `after`: as in the change. */
const FileYesSchema = z.strictObject({ path: z.string().max(240), after: CommitSchema.nullable() });
export type FileYes = z.infer<typeof FileYesSchema>;
/** What the person said to `asks`. It counts for this one job, and nobody keeps it for another one. */
export const FileAnswersSchema = z.strictObject({
  yes: z.array(FileYesSchema).max(PLATFORM_LIMITS.maxFiles * MAX_TRIES),
  /** The assistant writes the change again without these. */
  no: z.array(z.string().max(240)).max(PLATFORM_LIMITS.maxFiles * MAX_TRIES),
});
export type FileAnswers = z.infer<typeof FileAnswersSchema>;

const ReadingSchema = z.strictObject({
  /** `right_and_safe` is the usual one. `safe` comes after it when more is at stake. */
  asked: z.enum(['right_and_safe', 'safe']),
  /** `unsure`: the reader could not judge it, or the answer could not be read. That is no yes. */
  says: z.enum(['no_objection', 'objects', 'unsure']),
  assistant: z.string().max(60),
  model: z.string().max(120),
  summary: z.string().max(1200),
  findings: z.array(FindingSchema).max(PLATFORM_LIMITS.maxFindings),
  /** Its answers to the maintainer's own statements. Empty when there are none or not all were answered. */
  checklist: z.array(
    z.strictObject({
      statement: z.string(),
      holds: z.enum(['yes', 'no', 'not_applicable']),
      note: z.string(),
    }),
  ),
  /** What it says about code outside of the change. Everybody can use such a flaw today, so it stays on this computer. */
  stays_here: z.array(FindingSchema).max(PLATFORM_LIMITS.maxFindings),
});
export type Reading = z.infer<typeof ReadingSchema>;

const change = {
  /** Exactly this is shown, and later uploaded. */
  changeset: ChangesetSchema,
  look_first: z.array(LookFirstSchema).max(PLATFORM_LIMITS.maxFiles),
  /** False for most projects: a workflow with secrets starts something that nobody could follow. See `aboutTheList`. */
  look_first_is_complete: z.boolean(),
  /** Workflows that can use secrets and run tests. All code of the change runs there. */
  tests_run_in: z.array(z.string()).max(60),
  readings: z.array(ReadingSchema).max(2),
};

const WrittenSchema = z.strictObject({
  ...change,
  /** The words of the assistant. They never stand where somebody could take them for those of the maintainer. */
  summary: z.string().max(1200),
  /** Whether the project's tests ran on this computer. What failed before does not count. */
  tested: z.boolean(),
  written_by: z.strictObject({ assistant: z.string().max(60), model: z.string().max(120) }),
});

/** What is done so far. With it a job goes on later, and nothing of the allowance was used for nothing. */
export const OwnProgressSchema = z.strictObject({
  text_digest: DigestSchema,
  commit: CommitSchema,
  branch: z.string().max(250),
  /** How often the assistant has written the change. */
  tries: z.int().min(0),
  written: WrittenSchema.nullable(),
  files: FileAnswersSchema,
  /**
   * Why the last change was not good enough: a reader objected, or it broke a rule or a test of the project. `written`
   * is the last one that could be read, if there is any.
   */
  objection: z
    .strictObject({ written: WrittenSchema.nullable(), findings: z.array(FindingSchema) })
    .nullable(),
});
export type OwnProgress = z.infer<typeof OwnProgressSchema>;

const how_often_read = z.enum(HOW_OFTEN_READ);

const about = {
  repository: RepoRefSchema,
  request: OwnRequestSchema,
  /** On this computer. Each run of an assistant has its own. */
  logs: z.array(z.string()),
  /** Nothing real happened: a made-up assistant or project was used. */
  simulated: z.boolean(),
};

export const OwnResultSchema = z.discriminatedUnion('outcome', [
  /** The change is ready to be read. `accepted` is false when a reader still objects or could not judge it. */
  WrittenSchema.extend({
    ...about,
    outcome: z.literal('written'),
    title: z.string().max(1000),
    text_digest: DigestSchema,
    commit: CommitSchema,
    branch: z.string().max(250),
    tries: z.int().min(1),
    accepted: z.boolean(),
    how_often_read,
    /** Files of the change that are off limits, each with the yes for it. */
    allowed_files: z.array(FileYesSchema),
    /** As in the job. The pull request goes to the copy, and names no issue there. */
    copy_of: z.string().max(200).nullable(),
    /** From the project's own file: the line that names us, and what a person has to sign. */
    credit: z.boolean(),
    sign_off: z.enum(['none', 'dco', 'cla']),
  }),
  /**
   * The change is written and has files in it that are off limits. The person sees each of them, as it stands in
   * `progress.written.changeset`, and says yes or no to each. The job goes on with `progress` and the answers.
   */
  z.strictObject({
    ...about,
    outcome: z.literal('asks'),
    files: z.array(LookFirstSchema.extend({ after: CommitSchema.nullable() })).min(1),
    progress: OwnProgressSchema,
  }),
  z.strictObject({
    ...about,
    ...change,
    outcome: z.literal('checked'),
    title: z.string().max(1000),
    /** The opinion is about this commit and no later one. */
    head_commit: CommitSchema,
    commit: CommitSchema,
    accepted: z.boolean(),
    how_often_read,
    /** Files of the pull request that no reader has seen, such as pictures, and why. */
    not_looked_at: z.array(z.strictObject({ path: z.string(), why: z.string() })),
  }),
  /** Somebody changed the words after the yes. Nothing was started. `now` needs a new one. */
  z.strictObject({ ...about, outcome: z.literal('changed'), before: OwnJobSchema, now: OwnJobSchema }),
  /** The allowance of the plan is used up. It goes on with `progress`. */
  z.strictObject({
    ...about,
    outcome: z.literal('waiting'),
    why: z.string(),
    progress: OwnProgressSchema.nullable(),
  }),
  z.strictObject({
    ...about,
    outcome: z.literal('stopped'),
    code: z.string(),
    why: z.string(),
    private_way: z.string().optional(),
    /** Set when something is done already and it makes sense to go on with it. */
    progress: OwnProgressSchema.nullable(),
  }),
]);
type Result = z.infer<typeof OwnResultSchema>;
export type OwnResult =
  | Exclude<Result, { outcome: 'stopped' }>
  | (Extract<Result, { outcome: 'stopped' }> & {
      code: AbandonCode | OwnRefusal['code'] | 'too_large';
    });

/** The one question before the first job. It is another yes than the one for volunteering. */
interface OwnYes {
  repository: { owner: string; name: string };
  /** The `id` of each assistant that the person chose for this project. No other one is started. */
  assistants: readonly string[];
  at: number;
}

export interface OwnOptions {
  /**
   * `() => refuseEndedVersion(ctx)` of `program/here.ts`. It has no default, so that no command can forget it. What it
   * throws comes out of `runOwn` as it is.
   */
  refuseEndedVersion: () => Promise<void>;
  yes: OwnYes;
  adapter: AgentAdapter;
  /** Another assistant for the readings, if the person has one and named it in the yes. */
  reader?: AgentAdapter;
  sandbox: Sandbox;
  /** Runs the project's tests in a container on this computer. Only when the person chose that. */
  run_tests: boolean;
  limits?: Partial<OwnLimits>;
  /** Left out: `when_it_matters`. */
  how_often_read?: HowOftenRead;
  /** The answers to `asks`. */
  files?: FileAnswers;
  now: () => number;
  onProgress: (message: string) => void;
  confirm_download?: NonNullable<SuiteOptions['confirm_download']>;
  signal: AbortSignal;
  /** The private folder for logs. */
  log_dir: string;
  /** Asks GitHub in public. No login goes with it. */
  fetch: typeof fetch;
  /** What `waiting` or `stopped` gave back. */
  progress?: OwnProgress | null;
  /** Called after each step, so that a power failure costs one step at most. */
  save?: (progress: OwnProgress) => void;
  /** An address on this computer that stands in for GitHub, as in the practice world. The whole job is simulated then. */
  rehearse_with?: string;
}

export interface OwnLimits {
  /** The first three are for one run of an assistant, of which a job has between two and nine. */
  minutes: number;
  turns: number;
  /** An estimate by the assistant, not a bill. Null for no limit. */
  usd: number | null;
  /** For the change. What the file of the project says about its size is meant for volunteers. */
  files: number;
  lines: number;
}
export const OWN_LIMITS: OwnLimits = {
  ...{ minutes: 30, turns: 80, usd: 5 },
  ...{ files: PLATFORM_LIMITS.maxFiles, lines: PLATFORM_LIMITS.maxDiffLines },
};
