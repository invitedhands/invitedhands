import type { TaskType } from '@invitedhands/protocol';
import type { Setting } from './settings.ts';

/**
 * A maintainer describes a project once. This library reads the project, proposes values and writes the file. It never
 * runs anything, never opens a network connection by itself and never writes to disk.
 */

/** A place in the project. `quote` is part of exactly this line. */
export interface Source {
  path: string;
  line: number;
  quote: string;
}

/** One value of one setting, with the reason why it is there. */
export interface Entry {
  value: string;
  /** `files`: this program found it. `assistant`: proposed by the maintainer's agent. `maintainer`: their own answer. */
  by: 'files' | 'assistant' | 'maintainer';
  reason: string | null;
  /** Null for a suggestion that nothing in the project says. */
  source: Source | null;
  /**
   * The project itself says exactly this, in a file that speaks for it. Only `checkDraft` sets it, for what an assistant
   * proposed. Missing means no: the maintainer should read it as an idea of the assistant, also when it has a source.
   */
  literal?: boolean;
}

/**
 * The policy while it is being written: every setting with its entries. A setting with a single value has one entry, and
 * a missing one keeps its default. Numbers and yes/no are written as text, so that all settings can be shown the same way.
 */
export type PolicyDraft = { readonly [S in Setting]?: readonly Entry[] };

export type CommandKind = 'install' | 'test' | 'lint' | 'format' | 'types' | 'security' | 'build' | 'other';

/** When a command of the policy runs. Only before the tests are there packages from the network. */
export type CommandStage = 'prepare' | 'tests' | 'checks';

export interface FoundCommand {
  /** As it would be written into the policy. */
  run: string;
  kind: CommandKind;
  source: Source;
  from: 'ci' | 'script';
  /** Why it cannot be part of the policy. Null when nothing speaks against it. */
  problem: string | null;
  /** The time limit that CI sets for it. All commands of one job share the same one. */
  limit: { minutes: number; source: Source } | null;
  /** Files of the project that decide its result although its text does not name them. */
  files: FileBehind[];
}

/** `source` is the line that names the file, such as a script in package.json. */
export interface FileBehind {
  path: string;
  source: Source | null;
}

export interface FoundTool {
  name: string;
  kind: CommandKind;
  source: Source;
}

export type DocumentKind =
  | 'contributing'
  | 'pull_request_template'
  | 'issue_template'
  | 'code_owners'
  | 'style_guide'
  | 'architecture'
  | 'agent_instructions'
  | 'security_policy'
  /** A policy about AI in the project's own words. See `foundDecisions`. */
  | 'ai_policy'
  | 'readme';

/** Counted in the last commits. Names and addresses of the authors are never read out. */
export interface CommitStyle {
  read: number;
  /** Subjects such as `fix: ...` or `feat(parser): ...`. */
  conventional: number;
  /** How often each conventional word occurs. */
  words: Record<string, number>;
  signed_off: number;
  /** Up to five subjects, newest first. */
  examples: string[];
}

/** What a project says about itself, as facts with a place. */
export interface Survey {
  documents: { path: string; kind: DocumentKind }[];
  commands: FoundCommand[];
  /** Ready-made steps in GitHub workflows, such as `github/codeql-action/analyze`. */
  actions: { uses: string; source: Source }[];
  /**
   * What starts a GitHub workflow on a pull request, when that workflow runs at least one command. One that runs tests
   * comes first. Null when there is none, or when it cannot be read.
   */
  on_pull_request: Source | null;
  /**
   * Whether it runs one of the test commands that were found, on every pull request. Not when it does so only for some
   * files, or under a condition, or goes on when they fail: then a volunteer has to run them.
   */
  tests_pull_requests: boolean;
  /** Files of the project that its workflows run, without those that nobody may change in any project. */
  workflow_files: FileBehind[];
  tools: FoundTool[];
  versions: { language: string; version: string; source: Source }[];
  /** What it has to keep working on, in words such as "Node.js 20 and newer". */
  supports: { value: string; source: Source }[];
  /** The path of a page with this name. Whether it is up to date, only the maintainer knows. */
  threat_model: string | null;
  manifests: string[];
  /** Why the profile `npm-test` cannot run the tests of this project. Null when it can. */
  npm_test: string | null;
  languages: { name: string; files: number }[];
  test_folders: string[];
  /** Files that nobody edits by hand, and folders where a mistake is hard to undo. As patterns for `protected_paths`. */
  protect: { glob: string; reason: string; source: Source | null }[];
  labels: { name: string; type: TaskType | null; source: Source }[];
  licence: { path: string; name: string | null } | null;
  sign_off: { kind: 'dco' | 'cla'; source: Source } | null;
  commits: CommitStyle | null;
  /** How much was read. Every `note` is a sentence for the maintainer. */
  coverage: { files: number; bytes: number; complete: boolean; notes: string[] };
}

/** A value that would allow more than our careful defaults. It counts only after the maintainer said yes. */
export interface Decision {
  setting: Setting;
  /** As it is shown. Several values that belong to one question are joined with commas. */
  value: string;
  /** The single values with their sources, when one question is about several. */
  entries?: readonly Entry[];
  /** What applies until then. */
  now: string[];
  question: string;
  /** Who raises it. */
  by: 'files' | 'assistant';
  reason: string | null;
  source: Source | null;
}

/** Something only the maintainer knows. The answer goes into `setting`, or is only for them to think about. */
export interface Question {
  question: string;
  why: string;
  setting: Setting | null;
}

export interface Dropped {
  /** The setting, or the part of the answer. */
  what: string;
  value: string;
  why: string;
}

export interface CheckedDraft {
  draft: PolicyDraft;
  decisions: Decision[];
  /** At most five. */
  questions: Question[];
  dropped: Dropped[];
}

export type Edited = { ok: true; draft: PolicyDraft } | { ok: false; problem: string };

export type ResolvedImage =
  | {
      ok: true;
      /** The full name with version and digest, as the policy needs it. */
      image: string;
      /** For example `linux/amd64` and `linux/arm64`. Empty when the registry does not say. */
      platforms: string[];
      /** What the maintainer should know, such as a missing processor type. */
      notes: string[];
    }
  | { ok: false; problem: string };
