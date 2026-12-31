import type { RepoRef, RepoSnapshot, TaskType } from '@invitedhands/protocol';
import type { CachedPort } from './port.ts';

/** What the reader of another format or platform provides. It never writes, signs in or runs anything. */

/** Repository files by path, as read at the default branch head. Null means the file does not exist. */
export type TextFiles = Readonly<Record<string, string | null>>;

export type RepositoryFacts = RepoSnapshot & {
  /** The files that our own policy names as guidelines. `resolveConsent` fills this in and ignores what it was given. */
  guidelines?: readonly string[];
};

/** A tightening of our policy. Every field can only make the outcome stricter. */
export interface Limits {
  types?: TaskType[];
  max_active?: number;
  max_files?: number;
  max_diff_lines?: number;
  protected_paths?: string[];
  /** A change must stay inside these globs, on top of whatever else is required. */
  allowed_paths?: string[];
  excluded_labels?: string[];
  sign_off?: 'dco' | 'cla';
}

/** One way an issue can be in scope: these task types, for issues with this label, inside these paths. */
export interface Route {
  types: TaskType[];
  label: string | null;
  within: string[] | null;
}

/** Rules that depend on who contributes, when, or to which issue, so a repository policy cannot express them. */
export type Condition =
  | { kind: 'issue_scope'; routes: Route[] }
  | { kind: 'provider'; allow: string[] | null; deny: string[] }
  | { kind: 'pace'; max_per_week: number; cooldown_hours: number }
  | { kind: 'contributor'; denied: string[]; vouched: string[] }
  /** The project's own rules ask a person to confirm this sentence. So nothing for it is finished in the background. */
  | { kind: 'sponsor_confirms'; types: TaskType[]; statement: string };

export type SourcedCondition = Condition & { source: string };

export interface Rules {
  limits: Limits;
  conditions: Condition[];
  /**
   * Set when the file invites agents, but not us. One sentence that says whom it invites. It is shown for a project that
   * does not have our own policy file, because only that one gives permission.
   */
  invites?: string;
}

export type Interpretation =
  | { kind: 'absent' }
  /** `reason` names the file, the rule and what the maintainer can change. */
  | { kind: 'forbids'; reason: string }
  | ({ kind: 'restricts' } & Rules);

export type Signal =
  | { state: 'free' }
  | { state: 'held'; reason: string }
  /** `on_platform` is true when there is a sign that this repository uses the platform. */
  | { state: 'unknown'; on_platform: boolean; reason: string };

/** A request on another platform. Something to show, and never something to work on under our rules. */
export interface Lead {
  /** `owner/name` of the project that asked. */
  project: string;
  /** Written by a stranger. Cleaned for display, but still only text to read. */
  title: string;
  url: string;
  /** The platform's own word, such as `docs` or `code`. */
  type: string | null;
  size: string | null;
  /** `reviewing`: the platform has not opened it for work yet. */
  state: 'open' | 'taken' | 'reviewing';
  updated_at: number;
}

export interface ReservationTarget {
  repo: RepoRef;
  issue: number;
  /** Labels on the issue now. */
  labels: string[];
  /** True when this platform's own file is present in the target repository. */
  marker_present: boolean;
}

export interface SourceContext {
  port: CachedPort;
  now: number;
}

export interface SourceAdapter {
  id: string;
  /** Read from the target repository in the board's normal query. Every one is present in `files`. */
  repo_files: readonly string[];
  /** Pure and total: no I/O, no clock, never throws, and a file that it cannot fully read forbids. */
  interpretRepository(files: TextFiles, repo: RepositoryFacts): Interpretation;
  /** What people can help with there. */
  listLeads?(port: CachedPort): Promise<Lead[]>;
  /** Whether somebody is on this issue there. At most one port request per call. */
  reservation?(ctx: SourceContext, target: ReservationTarget): Promise<Signal>;
}
