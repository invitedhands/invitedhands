import type {
  AccountProof,
  Condition,
  GateCheck,
  NextStep,
  Participant,
  Reason,
  RepoRef,
  ReviewRole,
  Role,
  Said,
  TaskState,
  TaskType,
  TestProfile,
  WorkType,
} from '@invitedhands/protocol';
import type { ProjectSaid, Rounds } from './rounds.ts';

/** Rows as stored, and the plain values that travel between the store and the service. Everything is cloneable. */

/** A request whose signature the service has verified. The store decides what this device may do. */
export interface Caller {
  device_id: string;
  nonce: string;
  created: number;
  /** Made up by the board for one request that takes several steps. Never taken from what was sent. */
  request?: string;
}

/**
 * People are told apart by GitHub's permanent account number, because a login can be changed, given up and taken by
 * somebody else. Without a number, in simulated mode or for a login nobody has enrolled with, the login has to do.
 */
export const personKey = (login: string, account: number | null): string =>
  account === null ? `login:${login.toLowerCase()}` : `github:${account}`;
/** GitHub's number for the account. Null for simulated people, because nobody may take them for an account there. */
export const accountOf = ({ owner, standing }: Pick<DeviceRow, 'owner' | 'standing'>): number | null =>
  standing === 'verified' && owner.startsWith('github:') ? Number(owner.slice('github:'.length)) : null;

export interface DeviceRow {
  device_id: string;
  public_key: string;
  /** The person behind the device, see `personKey`. Every other table names people the same way. */
  owner: string;
  /** Their present GitHub login. This is what other people get to see. */
  login: string;
  standing: 'verified' | 'simulated';
  enrolled_at: number;
  revoked_at: number | null;
  /** The text at GitHub that names this key, and the version we read. Null for simulated people. */
  gist: string | null;
  gist_version: string | null;
  /** The day on which it asked something, noted again after a month at the earliest. */
  seen: number;
}

export interface RepoSummary {
  types: TaskType[];
  /** What a volunteer needs to run the tests. Null when nobody here is asked to run any. */
  test_profile: TestProfile | null;
  own_commands: boolean;
  submission_mode: 'preview' | 'verified_only';
  invitation: string | null;
  suggested_share_percent: number | null;
  condition: (Condition & { status: 'declared' | 'license_conflict' }) | null;
  max_active: number;
  /** Null in preview mode, where nothing is ever submitted. */
  weekly_cap: number | null;
  /** How many of our pull requests may wait for this maintainer. Null in preview mode. */
  max_open: number | null;
  /** Null unless the project wants pull requests checked that exist already. `max_per_week`: those without a label. */
  checks: { max_active: number; max_per_week: number } | null;
  /** Null unless the project wants volunteers to suggest how large issues can be split. */
  plans: { max_active: number } | null;
  /** Logins in lower case, when the maintainer lets only these people work here. */
  only: string[] | null;
  /** Every change here ends with a statement that only a person can make, see `needsPerson`. */
  needs_person: boolean;
  /** Issues on the list that nobody can start now, as far as GitHub's own list shows it. They are offered last. */
  taken?: number[];
  /** A label has more open issues than we look at. */
  more_open?: boolean;
}

/**
 * What somebody could start in a project: the sum of these. One number, because every index entry is a written row.
 * `by_licence`: only for those who named the project, see `RepoSummary.condition`.
 */
export const OFFERS = { blocked: -1, nothing: 0, issues: 1, pulls: 2, plans: 4, by_licence: 8 } as const;

export interface RepoFacts {
  owner: string;
  name: string;
  /** GitHub's number for this project, whatever its name. Null when nobody can see one with this name. */
  project_id: number | null;
  /** GitHub's number for the account that owns it. Left out when unknown. */
  owner_account?: number | undefined;
  accepting: boolean;
  /** Null when the repository no longer has a valid policy. */
  summary: RepoSummary | null;
  /** Without those that wait for a plan. Those that somebody can start now come first, see `RepoSummary.taken`. */
  issues: number[];
  /** Issues with a label that asks for a plan. */
  plans: number[];
  /** Pull requests with a label that asks for a check. */
  pulls: number[];
  /** One page of the open ones that the policy asks to check without a label. Null when it asks for none. */
  standing: { from: number; next: number | null; pulls: StandingPull[] } | null;
  /**
   * People whom the policy names, in small letters, and the accounts of those that we looked up just now. Null when there
   * is no policy to read.
   */
  named: { all: string[]; accounts: { login: string; id: number | null }[] } | null;
}

/** An open pull request that nobody touched for a while, as the list of GitHub showed it. */
export interface StandingPull {
  number: number;
  created_at: number;
  head_commit: string;
  /** See `personKey`. */
  author: string;
  /** When we found another commit here than the time before. GitHub's own time of the last change can miss a push. */
  pushed_at?: number | undefined;
}

/** Somebody without an account, known only by where the request came from. */
export interface Stranger {
  address: string;
}

/** What `repositories.standing` holds. `next`: where to go on reading a list that is longer than one page. */
export interface StandingList {
  next: number | null;
  pulls: StandingPull[];
}

export interface RepoRow {
  key: string;
  owner: string;
  name: string;
  accepting: number;
  blocked: number;
  summary: string | null;
  issues: string;
  pulls: string;
  plans: string;
  checked_at: number;
  refresh_at: number;
  quiet_until: number;
  failures: number;
  offers: number;
  place: number;
  spot: number;
  /** Who put the label on, in small letters. Null until we have read the first issue. */
  asked_by: string | null;
  /** GitHub's number for the account of `asked_by`. Null when it was not read. */
  asked_by_account: number | null;
  since: number;
  /** JSON list of numbers that stand for people who finished something here, two at most. Only while it is new. */
  helpers: string;
  states_at: number;
  /** JSON, see `StandingList`. */
  standing: string;
  stopped_at: number | null;
  /** GitHub's number for the project that had this name when we last saw one. */
  project_id: number | null;
  /** See `RepoFacts`. Null until it was read. */
  owner_account: number | null;
}

/** Null when the project was never read, or is not read any more. */
export const summaryOf = ({ summary }: Pick<RepoRow, 'summary'>): RepoSummary | null =>
  summary === null ? null : (JSON.parse(summary) as RepoSummary);
export const standingOf = ({ standing }: Pick<RepoRow, 'standing'>): StandingList =>
  JSON.parse(standing) as StandingList;
/** For `issues`, `pulls` and `plans`. */
export const numbersOf = (list: string): number[] => JSON.parse(list) as number[];

export interface GivenBackRow {
  repo: string;
  number: number;
  owner: string;
  /** Of the approval that it ended. */
  epoch: number;
  at: number;
  reason: string;
  author: string | null;
  about_project: number;
  settled: number;
}

export interface IssueRow {
  repo: string;
  number: number;
  epoch: number;
  approval: string;
  abandoned: number;
  spent: number;
  head_commit: string | null;
  look_at: number;
  title: string | null;
  /** What the maintainer can do so that somebody can take it, as JSON, see `StoredRefusal`. */
  refusal: string | null;
  /** The task that ended in the newest plan for this issue. */
  plan_task: string | null;
  /** The commit that the first plan was written for. Set once there was one: its parts are recognised by it. */
  plan_since: string | null;
  /** The text of the issue that the newest plan was written for. */
  plan_digest: string | null;
  /** 1 when it was another text when we last looked. */
  plan_outdated: number;
  plan_checked_at: number;
  /** When somebody who is new here gave it up. 0 when nobody has. */
  dropped_at: number;
  /** JSON of an entry in `went_back`, when the project was asked about a change and nobody answered. */
  put_aside: string | null;
}

interface KnownIssue {
  /** Counts the approvals. */
  epoch: number;
  approval: string;
  spent: boolean;
  /** See `IssueRow`. Left out when nobody new gave it up. */
  dropped_at?: number;
}
export const knownIssue = (row: IssueRow | null | undefined): KnownIssue | null =>
  row
    ? {
        epoch: row.epoch,
        approval: row.approval,
        spent: row.spent === 1,
        ...(row.dropped_at > 0 ? { dropped_at: row.dropped_at } : {}),
      }
    : null;

/** What this approval means for an issue or pull request. With one that is used up nobody works on it a second time. */
export function approvalOf(
  known: KnownIssue | null,
  approval: string,
): { epoch: number; isNew: boolean; isUsedUp: boolean } {
  const isNew = known?.approval !== approval;
  return { epoch: (known?.epoch ?? 0) + (isNew ? 1 : 0), isNew, isUsedUp: !isNew && known.spent };
}

/** When the label of this approval was put on. Null when the policy names the issue instead. */
export function labelledAt(approval: string): number | null {
  const at = /^(?:plan )?(\d+) /.exec(approval)?.[1];
  return at === undefined ? null : Number(at);
}

/** The people on the list of a project, and how many of them have added it. */
export interface PeopleHere {
  listed: number;
  joined: number;
}

export interface StoredRefusal {
  reason: Said;
  /** When it is looked at again although nobody did anything. Null when the maintainer has to act first. */
  again_at: number | null;
  /** Noted before it was read. Only when nobody comes back to say more, the reading did not finish. */
  noted?: true;
  /** When GitHub showed it to us. Left out for what we know without a look. */
  looked_at?: number;
}

/** A goal whose split volunteers suggested, as far as its parts were done here. */
export interface KnownGoal {
  since: string;
  /** Parts that somebody works on here, or whose pull request waits for the maintainer. */
  begun: number[];
  /** Parts whose pull request is merged. Their issue can still be open, or open again. */
  done: number[];
  /** Our merged pull requests. */
  pulls: number[];
  /** The people who made ours, see `personKey`. */
  builders: string[];
}

export interface PrivateNoteRow {
  repo: string;
  goal: number;
  at: number;
  device_id: string;
  part: number;
  /** 0 for a remark next to an approval. */
  objects: number;
  /** JSON list of sentences, never public. See `merged.ts`. */
  said: string;
  /** When somebody with a say in the project read it first. */
  read_at: number | null;
}

export interface TaskRow {
  id: string;
  repo: string;
  issue: number;
  epoch: number;
  type: WorkType;
  state: TaskState;
  open: number;
  version: number;
  fence: number;
  revision: number;
  implementer_device: string | null;
  implementer_owner: string | null;
  task_digest: string;
  candidate_digest: string | null;
  reviews: number;
  /** JSON list of roles. One more review for each objection whose author was revoked: that does not refute it. */
  extra_reviews: string;
  /** Objections to this candidate whose authors deleted their data. Nothing else of them is left. */
  set_aside: number;
  /**
   * JSON list of roles in which somebody objected to this candidate who is blocked now or has left. Whoever wrote the
   * change does not do these reviews again for the project.
   */
  left_objections: string;
  /** Reviews of this candidate that were given back or ran out of time. */
  unanswered: number;
  overlap: number;
  /** What a test run of it needs. Null when nobody is asked for one: in a plan, or as the maintainer decided. */
  profile: TestProfile | null;
  /** 1 while the reviews wait until somebody ran the tests, because the author did not. */
  tests_first: number;
  evaluate: number;
  checked_at: number;
  simulated: number;
  evidence_digest: string | null;
  pull_request: number | null;
  created_at: number;
  submitted_at: number | null;
  closed_at: number | null;
  /** Login in lower case. Only for a pull request that exists already. */
  author: string | null;
  /** The same person, see `personKey`. This still holds after the account got another name. */
  author_owner: string | null;
  head_commit: string | null;
  /** When the newest of the open review seats was added. */
  seats_since: number;
  /** Since when volunteers could take a pull request that was there already. Null for everything else. */
  open_since: number | null;
  /** When it is time to draw a reviewer again, see `draw.ts`. */
  draw_at: number;
  /** Of the pull request. Null until there is one. */
  title: string | null;
  /** 1 when our own pull request got other commits after it was checked. */
  pushed: number;
  /** JSON list of logins in lower case: who has the last look, and hardly ever another review here. Null when nobody has. */
  trusted: string | null;
  /** The same for the security review: nobody else does it, and they do no other review here. */
  security_by: string | null;
  /** JSON list of logins in lower case, when only these people may work here. The ones above are among them. */
  invited: string | null;
  /** 1 when the licence of the project asks its users for help. Then only those get this who named the project. */
  by_licence: number;
  /** The issue that this one is a part of. */
  part_of: number | null;
  /**
   * JSON list of the people who built the other parts, see `personKey`. Only for the last part: its security review is
   * about all of them, so none of these people may do it. Null for every other task.
   */
  built_by: string | null;
  /** See `NewWork`. */
  asked_by: string | null;
  /** See `RepoRow`. */
  asked_by_account: number | null;
  /** Who made the change is new here, or not. As it was when they got it. */
  author_is: Familiar;
  /** 1 when somebody new gave back a review of this candidate. Then the others are for people we know. */
  newcomer_left: number;
  /** From then on people of the project may finish the checks that no volunteer took. Null when its policy says never. */
  own_from: number | null;
  /**
   * When it last went a step further: a version came, a round of reviews was complete, or the project answered. A job that
   * somebody took and gave back is no step. Without one for `LIMITS.taskLifetimeMs` the work ends.
   */
  stepped_at: number;
  /** When it goes back whoever is still reviewing. Set with the first serious objection to this version. */
  decide_at: number | null;
  /** Since when it waits for a word from the project. No volunteer writes a version meanwhile. */
  asked_at: number | null;
  /** JSON, see `Writer`. */
  writers: string;
  /** JSON list of people who do not review this change any more, see `LIMITS.rounds`. */
  left_out: string;
  /** 1 when the writer said no to its pull request, or GitHub refused theirs. Then nobody else opens it. */
  only_writer: number;
}

/** Somebody else than the writer who may open, or could have opened, the pull request of a finished change. */
export interface OpeningRow {
  task_id: string;
  /** See `personKey`. */
  owner: string;
  device_id: string;
  at: number;
  until: number;
  /** When we saw that they closed the pull request again that they had opened. */
  closed_at: number | null;
  /** 1 when they gave their turn back before they had a permission. */
  passed_on: number;
  /** 1 when they said that they do not send it, or were blocked or left. Then no permission of theirs counts. */
  returned: number;
}

/** Somebody who wrote a version of a change. They stay here after a new start, and also when they leave. */
export interface Writer {
  /** See `personKey`. */
  owner: string;
  /** Null when this computer was removed. */
  device: string | null;
  /** Something of theirs can be in the version that counts now. */
  part: boolean;
  /** As it was when they got the job. */
  familiar: Familiar;
  /** When their version went back. Null while it is the newest one. */
  back_at: number | null;
}
export const writersOf = ({ writers }: Pick<TaskRow, 'writers'>): Writer[] => JSON.parse(writers) as Writer[];

/**
 * How well we know somebody in one project, as it was when they got the job. `own`: the project's own people, or named in
 * its policy. `known` and `new`: see `store/known.ts`.
 */
export type Familiar = 'own' | 'known' | 'new';

export interface ReportRow {
  repo: string;
  pull: number;
  head_commit: string;
  task_id: string;
  candidate_digest: string;
  listed: number;
  rank: number;
  decided_at: number;
  /** The target branch. With another one it is another change. */
  base_branch: string;
  title: string | null;
  reason: string | null;
  /** JSON list: what the automatic checks only suspect. */
  notes: string;
  /** See `ResultListSchema`. */
  tests_run: number | null;
}

/**
 * How a reviewer came to a seat. `chance`: drawn by lot, one of at least three. `chosen`: fewer could have had it,
 * so they could count on it. `few`: too few projects take part to draw anybody.
 * `again`: they reviewed the same author lately, and nobody else came for two days. `named`: by the maintainer, for the final check or for all
 * work in the project. `steps_in`: somebody of the project who is on the list, after two days without a draw. `own`: somebody of the project, because no volunteer took it.
 */
export type Assigned = 'chance' | 'chosen' | 'few' | 'again' | 'named' | 'steps_in' | 'own';

/** A review that waits for this person, because they were drawn for it. */
export interface DrawnRow {
  task_id: string;
  seat: number;
  owner: string;
  at: number;
  how: Extract<Assigned, 'chance' | 'chosen'>;
}

export interface LeaseRow {
  task_id: string;
  seat: number;
  id: string;
  role: Role;
  device_id: string;
  owner: string;
  fence: number;
  granted_at: number;
  expires_at: number;
  /** Null for the implementer, who may choose. */
  assigned: Assigned | null;
  /** Whose AI they said they use. Null when they did not say. */
  provider: string | null;
  familiar: Familiar;
}

/** For `apart` below. These say nothing about what this person does for others, and never make them known. */
export const OWN_CHECK = 2;

export interface ParticipationRow {
  owner: string;
  task_id: string;
  revision: number;
  role: Role;
  repo: string;
  issue: number;
  epoch: number;
  granted_at: number;
  /**
   * `failed`: the automatic checks refused the change. `revoked`: they left or were blocked. `stopped`: the work ended
   * under them, because the project changed something for example. Null while somebody works on it, and also after that.
   */
  outcome: 'declined' | 'abandoned' | 'expired' | 'revoked' | 'stopped' | 'failed' | null;
  /** Set without an outcome when it was finished with a result that counts. */
  ended_at: number | null;
  /** Whose work was reviewed, see `personKey`. Never shown to the reviewer. */
  author: string | null;
  type: WorkType;
  /** 1 in a project of their own or with a list of people. It says nothing about them elsewhere. */
  apart: number;
}

/** Whether they gave the job back or let it run out. How we end one says nothing about them. */
export const endedByThem = (outcome: ParticipationRow['outcome']): boolean =>
  outcome !== null && outcome !== 'revoked' && outcome !== 'stopped';

export interface AttestationRow {
  task_id: string;
  lease_id: string;
  revision: number;
  seat: number;
  role: Role;
  device_id: string;
  owner: string;
  /** 1 when the seat is settled: a verdict that counts, or an objection. */
  fills: number;
  /** 1 when the statement speaks against the change. */
  objects: number;
  /** 1 when only the maintainer may read why it does. */
  withheld: number;
  assigned: Assigned | null;
  /** As in the lease. */
  provider: string | null;
  received_at: number;
  envelope: string;
  /** The random number of its entry in the public record. Null when there was no record. */
  nonce: string | null;
  familiar: Familiar;
}

/** What puts a statement into the public record. `leaf`: the entry, made with the number. */
export interface Arrival {
  nonce: string;
  leaf: string;
}

export interface ReleaseRow {
  repo: string;
  task_id: string;
  branch: string;
  base_branch: string;
  issued_at: number;
  expires_at: number;
  submitted_at: number | null;
  envelope: string;
  /** Who has it: the writer of the change, or somebody who opens it for them. Both are empty when they have left. */
  owner: string;
  device_id: string;
}

/** The pieces of a `Work` answer. Large documents stay serialised so that nobody parses them just to pass them on. */
export interface WorkParts {
  lease: { id: string; role: Role; fence: number; expires_at: number };
  task_id: string;
  task: string;
  task_digest: string;
  candidate: { digest: string; changeset: string } | null;
  feedback: string;
  /** Only for the final check, see `Decision`. */
  to_check: string | null;
  /** The next ones as in `Work`, and null when it leaves them out. */
  earlier: string | null;
  start_over: string | null;
  explained: string | null;
  tests_are_right: string | null;
  revision: number;
}

export interface ImplementationOption {
  repo: string;
  owner: string;
  name: string;
  issue: number;
  /** See `RepoRow`. */
  asked_by: string | null;
  asked_by_account: number | null;
  known: KnownIssue | null;
  /** See `RepoSummary`. */
  taken?: boolean;
}

/** A pull request that may be waiting for a check. */
export interface PullOption {
  repo: string;
  owner: string;
  name: string;
  number: number;
  /** See `RepoRow`. */
  asked_by: string | null;
  known: (KnownIssue & { head_commit: string | null }) | null;
  /** It has a label that asks for a check. Whether the label counts is known only after reading it. */
  labelled: boolean;
  /**
   * Set when the policy asks for this one and its turn has come, whether it has a label or not. `since`: from when on
   * volunteers could take it, as far as we know.
   */
  standing: (StandingPull & { since: number }) | null;
}

/** Why a pull request is not checked now. It is left alone for a while. */
export interface PullRefusal {
  repo: string;
  number: number;
  reasons: Reason[];
  /** Set when this answer uses up the label: only putting it on again changes it. */
  used: { approval: string; epoch: number; head_commit: string } | null;
  /** Set when no label asked. Then it is worth another look after the next push. */
  seen: string | null;
  title: string | null;
}

export type ClaimPlan =
  | { kind: 'work'; work: WorkParts }
  | { kind: 'none'; reasons: Said[]; retry_after_s: number; stale: boolean }
  | {
      kind: 'version';
      task_id: string;
      /** The change waits for the project, and only its own people write this version. */
      by_project: boolean;
      /** As for a review. */
      asks: (Asker & { repository: RepoRef }) | null;
    }
  | {
      kind: 'review';
      task_id: string;
      seat: number;
      role: ReviewRole;
      facts_stale: boolean;
      assigned: Assigned;
      /** Whom GitHub has to show as somebody with a say in this project before they get it. */
      asks: (Asker & { repository: RepoRef }) | null;
    }
  | { kind: 'check'; options: PullOption[]; stale: boolean }
  | { kind: 'implement'; options: ImplementationOption[]; retry_after_s: number; stale: boolean };

/** Somebody who may have a say in a project. `about`: issues and pull requests that can show it. */
export interface Asker {
  by: Pick<DeviceRow, 'owner' | 'login'>;
  about: number[];
  /** The project that all of this is about, whoever has its name today. */
  project_id: number | null;
}

export interface NewWork {
  repo: string;
  issue: number;
  epoch: number;
  approval: string;
  envelope: string;
  task_digest: string;
  reviews: number;
  overlap: boolean;
  /** See `TaskRow`. */
  profile: TestProfile | null;
  /** All three see `TaskRow`. */
  trusted: string[] | null;
  security_by: string[] | null;
  invited: string[] | null;
  by_licence: boolean;
  /** Who put the label on, in small letters. Null when the policy alone asks for this. */
  asked_by: string | null;
  /** See `RepoRow`. */
  asked_by_account: number | null;
  /** See `TaskRow`. */
  own_from: number | null;
  max_active: number;
}

export interface NewTask extends NewWork {
  type: TaskType | 'plan';
  title: string;
  part_of: number | null;
  /** See `PartOffer`. Both are null for work that is no part of a plan by volunteers. */
  free_parts: number[] | null;
  built_by: string[] | null;
  weekly_cap: number | null;
  max_open: number | null;
}

/** Both texts are canonical JSON. */
export interface NewCandidate {
  digest: string;
  changeset: string;
  outline: string;
}

/** A change that went back, on the code that the project has now. `candidate`: null when it starts over. */
export interface NewerCode {
  envelope: string;
  task_digest: string;
  candidate: NewCandidate | null;
  own_from?: number | null;
}

/** The check of a pull request that exists already. `issue` is its number. */
export interface NewPullCheck extends NewWork {
  /** The largest number of such checks a week when no label asked for this one. */
  max_per_week: number | null;
  /** See `TaskRow`. */
  open_since: number;
  head_commit: string;
  title: string;
  author: string | null;
  author_owner: string | null;
  candidate: NewCandidate;
  static_checks: GateCheck[];
}

export type Grant = { work: WorkParts } | { refused: Said };

export interface LeaseContext {
  task_id: string;
  role: Role;
  fence: number;
  task_digest: string;
  candidate_digest: string | null;
  envelope: string;
  /** The change under review, without its lines unless they were asked for. Null for its author, and once it is deleted. */
  change: string | null;
  /** When they got the job. Null when it is over. */
  granted_at: number | null;
  /** How many problems of the last version this review has to say something about. */
  open_points: number;
  /** What people of the project said about this change. */
  said: ProjectSaid[];
  public_key: string;
  /** GitHub's number for the account behind this computer. Null for simulated people. */
  account: number | null;
  /** What this lease already delivered, when the caller repeats a request whose answer got lost. */
  delivered:
    | ({ candidate_digest: string | null } & Pick<AttestationRow, 'envelope' | 'nonce' | 'received_at'>)
    | null;
}

/** Everything the gate needs about one task, read in one transaction. */
export interface Material {
  task: TaskRow;
  repository: { owner: string; name: string };
  /** GitHub's number for it. */
  project_id: number | null;
  /** When the label was put on that this work began with. */
  labelled_at: number | null;
  envelope: string;
  /** The change without its lines, for every check that only asks which files it touches. */
  outline: string | null;
  /** The whole change. Null unless a decision about its content is due. */
  changeset: string | null;
  /** What `staticChecks` said about exactly this change when it was uploaded. Comes with the whole change. */
  static_checks: GateCheck[] | null;
  implementer: Participant | null;
  implementer_login: string | null;
  /** Everybody else who wrote a version of it, in small letters. Without those who have left. */
  writers: { owner: string; part: boolean; familiar: Familiar }[];
  rounds: Rounds;
  /** Seats without a review that counts, whether somebody works on one or not. */
  open_seats: ReviewRole[];
  attestations: {
    envelope: string;
    lease_id: string;
    role: Role;
    public_key: string;
    /** See `personKey`. */
    person: string;
    by: Participant;
    /** Where anybody can read at GitHub that this account named this key. Null for simulated people. */
    proof: AccountProof | null;
    assigned: Assigned | null;
    fills: boolean;
    objects: boolean;
    withheld: boolean;
    familiar: Familiar;
  }[];
  /** When this version came. */
  open_since: number;
  /** How many volunteers took a check of this version and did not finish it. */
  gave_back: number;
  release: ReleaseRow | null;
  /** The present name of whoever has or had the last permission, in small letters. */
  released_to: string | null;
  /** The turns of everybody who got this change to open its pull request. */
  openings: OpeningRow[];
}

/** What a project's rules about people may ask. */
export interface ContributorFacts {
  login: string;
  /** When this person's pull requests in this project were opened, or permitted if that is not known yet. */
  pull_requests: number[];
}

export interface Decision {
  event: 'gate_qualified' | 'gate_changes_requested' | 'gate_rejected' | 'check_reported' | null;
  checks: GateCheck[];
  /** Reviews that the gate still asks for although every seat was used. The final check only once all others are there. */
  missing: ReviewRole[];
  /** Whose final check counts, as logins in lower case. */
  looked_last: string[];
  /** JSON of `to_check` in `Work`, when only the final check is missing. */
  to_check: string | null;
  /** Somebody objects, and others have not finished. Everybody looks first, and then it goes back once. */
  hold: boolean;
  /** What the round means for a change that goes back. Null for everything else. */
  round: { rounds: Rounds; next: NextStep['step']; left_out: string[] } | null;
  /** Two people found something dangerous in this version, or what they found in an earlier one was nothing. */
  danger: 'found' | 'was_none' | null;
  feedback: string;
  /** Sentences of the project that the person who submits has to confirm. */
  confirmations: string[];
  simulated: boolean;
  /**
   * `digest` covers the bundle without its certificate; `body` is the full document. `open`: readable by anybody at
   * once, not only by the device that made the change. `leaf`: its entry in the public record, when it is public now.
   */
  evidence: { digest: string; body: string; open: boolean; leaf: string | null } | null;
  /** The first objection against a pull request that existed before, for the list of the maintainer. */
  reason: string | null;
  /** Both for the same list, see `ResultListSchema`. */
  notes: string[];
  tests_run: boolean | null;
}
