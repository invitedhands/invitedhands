import type {
  Activity,
  Changeset,
  CommandResult,
  Finding,
  NextStep,
  PlannedCommand,
  Policy,
  ReviewRole,
  SuiteResult,
  TestProfile,
  TestRun,
} from '@invitedhands/protocol';
import type { Tree } from './workspace/tree.ts';

/**
 * Seams inside the companion. Third-party agent adapters implement `AgentAdapter` and nothing else.
 *
 * An assistant gets no tool of its own. It can ask our program for its job and for files of the project, and hand in an
 * answer. An adapter gives it these functions with `startFunctions`, and nothing else.
 */

export const ADAPTER_CONTRACT_VERSION = 1;

export type SupportLevel =
  /** Exercised end to end against the real tool. */
  | 'verified'
  /** Implemented and tested against a fake of the documented interface only. */
  | 'untested_live'
  | 'disabled';

export interface AdapterSupport {
  attended: SupportLevel;
  unattended: SupportLevel;
  /** The kinds of login that may work while nobody is there. Missing when the login makes no difference. */
  unattended_logins?: readonly AuthStatus['method'][];
  /** Why `unattended` or `attended` is limited, in one plain sentence. */
  limits: string;
  metering: 'reported_after_run' | 'none';
  /** What actually stops spending. A client-side estimate is not a billing limit. */
  spend_stop: 'provider_enforced' | 'client_estimate' | 'time_only';
  allowance_readable: boolean;
  terms_url: string | null;
  terms_checked: string | null;
}

export interface Detection {
  installed: boolean;
  version: string | null;
  executable: string | null;
  /** Problems that make the installed version unusable. Empty means usable. */
  problems: string[];
}

export interface AuthStatus {
  state: 'signed_in' | 'signed_out' | 'unknown';
  method: 'plan' | 'api_key' | 'unknown';
}

/** Only an implementer changes files. All others, also ones that an adapter does not know yet, only read. */
export type AgentRole = 'implementer' | 'planner' | Exclude<ReviewRole, 'test_run'>;

export interface AgentJob {
  role: AgentRole;
  /** The project before the change. It can be only in memory. The assistant never learns where it is. */
  project: Tree;
  prompt: string;
  /** The random number in the borders around the words of strangers in `prompt`. */
  marker: string;
  /** What our program checks when the answer is handed in. */
  about: JobSubject;
  limits: { wall_clock_ms: number; max_turns: number; max_cost_usd: number | null };
  /** Nobody is at the computer, so a warning of the provider counts like the end of the allowance. */
  alone?: boolean;
}

/**
 * A person is asked about each file that is off limits, so a change may have such files in it. `not` are the ones that
 * this person wants to keep. Null in every job for a volunteer.
 */
export interface Asks {
  not: string[];
}

export type JobSubject =
  /**
   * Answered with a `ReviewAnswer`. `checklist` has the numbers of the statements that need an answer. For the other
   * two see `AssistantJob`.
   */
  | {
      kind: 'review';
      changeset: Changeset;
      checklist: number[];
      second_look?: { text: string; earlier: number[]; ask_next_step: boolean };
      may_change_its_mind?: boolean;
    }
  /** Answered with a `ChangeAnswer`. */
  | { kind: 'change'; commit: string; policy: Policy; asks: Asks | null }
  /** Answered with a `PlanAnswer`, whose plan keeps the rules already. */
  | { kind: 'plan'; policy: Policy }
  /** Any other question about a project. `form` is a JSON Schema, and whoever asked checks the answer. */
  | { kind: 'question'; form: Record<string, unknown> };

export interface AgentUsage {
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd_estimate: number | null;
  /** Where the numbers come from. Local arithmetic is never reported as provider data. */
  source: 'reported_by_agent' | 'none';
}

/**
 * What every assistant shows of a file in one go, line numbers included. Of a longer file some show only the first
 * page, and of a longer line only its beginning, so whatever has to be read is split first.
 */
export const READ_AT_ONCE = { lines: 800, bytes: 24_000, line_chars: 1500 } as const;

export interface AgentResult {
  outcome:
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'timed_out'
    | 'limit_reached'
    | 'quota_exhausted'
    | 'signed_out'
    /** It handed in something until there was no try left, and our own functions could never take it. */
    | 'not_usable'
    /** The agent had or used something that it must not have. Its work is worth nothing, whatever it says. */
    | 'broke_rules'
    /** The provider does not allow what was asked. Asking again can cost the person their account. */
    | 'refused'
    /**
     * The answer had something about the person in it, or a file of the project knew a secret of this run. A stranger
     * turned the agent around, so the project gets no more work from this computer.
     */
    | 'suspicious';
  /** Parsed final answer. Still untrusted: the caller validates it. */
  structured: unknown;
  /** Whether the assistant asked for the whole text of its job. */
  whole_job_read?: boolean;
  /** Places in the job that a review left open, in our own words. Then its verdict is never `pass`. */
  left_open?: string[];
  /** The first answer of a review was a "fail" that named nothing serious, so our program asked once more. */
  asked_back?: true;
  /** How it worked, counted by our program that answered it. */
  counted?: Omit<Activity, 'log'>;
  /** The same in full, one line for each call, for the log on this computer. */
  asked?: readonly string[];
  usage: AgentUsage;
  model: string | null;
  duration_ms: number;
  /** Short and free of prompts, code and secrets. */
  error: string | null;
}

export interface AgentRun {
  result: Promise<AgentResult>;
  cancel(): Promise<void>;
}

export interface AgentAdapter {
  readonly contract_version: typeof ADAPTER_CONTRACT_VERSION;
  readonly id: string;
  readonly display_name: string;
  readonly provider: string;
  readonly support: AdapterSupport;
  /** Looks for the executable and its version. Must not read credentials, sessions or settings. */
  detect(): Promise<Detection>;
  /** Uses only the tool's own status command. Called only after the user selects this adapter. */
  authStatus(): Promise<AuthStatus>;
  /**
   * Tries the agent's program once with made-up files, before it gets a job. One sentence when it did more than it was
   * told to, and null when all is well. Uses no login and reaches no provider.
   */
  whyUnsafe?(): Promise<string | null>;
  start(job: AgentJob): AgentRun;
}

export interface SandboxProbe {
  available: boolean;
  kind: TestRun['sandbox']['kind'];
  strength: TestRun['sandbox']['strength'];
  /**
   * What this computer was shown to run safely. `custom`, `npm-test` and `python-pytest` need more than the others: a
   * network that reaches package registries and nothing else.
   */
  profiles: readonly TestProfile[];
  /** What was actually checked, or why it is unavailable. */
  notes: string[];
}

/** One command of the maintainer on one version of the project. */
export interface CommandOutcome extends PlannedCommand {
  outcome: CommandResult['candidate'];
  /** How it ended by itself. Null when it was stopped, because of its time or its memory. */
  exit_code: number | null;
  duration_ms: number;
}

export interface SuiteOutcome {
  /** With the profile `custom`, this counts commands: one that passes is a passed test. */
  result: SuiteResult;
  /** The commands in `SuiteOptions.plan`, all of them and in the same order. Empty without a plan. */
  commands: CommandOutcome[];
  network: TestRun['sandbox']['network'];
  image_digest: string | null;
  tool_versions: Record<string, string>;
  /** Kept on this device only. */
  log: string;
}

export interface SuiteOptions {
  /** For everything together, except for downloading an image. */
  wall_clock_ms: number;
  /** What the maintainer wrote in `test_plan`. With a built-in profile it holds only checks and the time limit. */
  plan?: {
    /** Null for the image of the built-in profile. */
    image: string | null;
    prepare: readonly string[];
    commands: readonly PlannedCommand[];
    /** For all tests and checks together, once through. `prepare` has a limit of its own, of the same length. */
    command_ms: number;
  };
  on_progress?: (message: string) => void;
  /**
   * Asked before an image above `IMAGE_LIMITS.ask_bytes` is downloaded. Sizes in bytes: the download, and roughly what
   * it takes on the disk. Without this, or with the answer false, the image is not downloaded and the job ends.
   */
  confirm_download?: (image: { name: string; bytes: number; disk_bytes: number }) => Promise<boolean>;
}

export interface Sandbox {
  /** Runs a real probe: proves that the network is off, the root is read-only and the host home is invisible. */
  probe(): Promise<SandboxProbe>;
  /** Runs a profile, and the maintainer's own commands, over copies of `tree`. */
  run(profile: TestProfile, tree: Tree, options: SuiteOptions, signal?: AbortSignal): Promise<SuiteOutcome>;
}

/** Our functions put the change together from the edits of the assistant. */
export interface ChangeAnswer {
  summary: string;
  give_up_reason: string | null;
  changeset: Changeset | null;
}

/** What a planner answers. The plan is whatever came back: the caller reads it with the rules for plans. */
export interface PlanAnswer {
  plan: unknown;
  give_up_reason: string | null;
}

export interface ReviewAnswer {
  verdict: 'pass' | 'fail' | 'inconclusive';
  issue_reproduced: 'yes' | 'no' | 'not_applicable' | 'not_attempted';
  /** `already_there`: the reviewer says that the change neither brought the flaw nor made it worse. */
  findings: (Finding & { already_there?: boolean | undefined })[];
  /** One entry for each statement on the maintainer's checklist, by its number from 1. */
  checklist: { number: number; holds: 'yes' | 'no' | 'not_applicable'; note: string }[];
  /** One entry for each serious problem so far, by its number. Only for a later version. */
  earlier?: { number: number; state: 'solved' | 'not_solved' | 'was_none'; note: string }[] | undefined;
  next_step?: (Omit<NextStep, 'why'> & { why?: NextStep['why'] | undefined }) | undefined;
  summary: string;
}
