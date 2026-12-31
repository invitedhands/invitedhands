import type { Changeset } from './changeset.ts';
import { checkEligibility, planRequested } from './eligibility.ts';
import type { PolicyResult } from './policy.ts';
import { sentencesOf } from './refused.ts';
import type { IssueSnapshot, RepoSnapshot } from './snapshot.ts';
import type { GateCheck } from './static-checks.ts';
import type { TaskEnvelope } from './task.ts';

/** Whether a change is still wanted, long after it was written: what GitHub says now, and who has left. */

const SET_ASIDE = 'withdrawn_objections';
/** Our own sentences only, because the maintainer reads them in a pull request and in the check of it. */
const SET_ASIDE_TEXT =
  /^(?:One objection was|\d{1,3} objections were) set aside, because (?:its author was blocked|its author left|their authors were blocked|their authors left|their authors were blocked or left)\. (?:One more review of the same kind was|For each of them one more review of the same kind was) made\.$/;

/**
 * Objections that count no more, for the list `freshness` of the evidence. Whoever runs the board can block a person,
 * and people can leave. Both can be right, but the maintainer has to know that somebody objected.
 */
export function setAside({ blocked, left }: { blocked: number; left: number }): GateCheck[] {
  const all = blocked + left;
  if (all === 0) return [];
  const why =
    blocked === 0
      ? 'left'
      : left === 0
        ? all === 1
          ? 'was blocked'
          : 'were blocked'
        : 'were blocked or left';
  const detail =
    all === 1
      ? `One objection was set aside, because its author ${why}. One more review of the same kind was made.`
      : `${all} objections were set aside, because their authors ${why}. For each of them one more review of the same kind was made.`;
  return [{ id: SET_ASIDE, status: 'note', detail }];
}

const OUTVOTED = 'objections_of_new_people';
const OUTVOTED_TEXT =
  /^(?:One objection|\d{1,3} objections) by somebody who is new here did not count, because (?:the reviewer|the project itself, for the account [a-z\d-]{1,39},) (?:who )?looked at the same after that (?:did not agree|and did not agree)\.$/;

/**
 * Whoever is new could stop every change with an objection. So somebody whom we know looks again, and decides.
 * `by_project`: this was somebody of the project, because no volunteer came. The maintainer has to know that.
 */
export function outvoted(count: number, by_project: string | null = null): GateCheck[] {
  if (count === 0) return [];
  const objections = count === 1 ? 'One objection' : `${count} objections`;
  const why = by_project
    ? `the project itself, for the account ${by_project.toLowerCase()}, looked at the same after that and did not agree`
    : 'the reviewer who looked at the same after that did not agree';
  return [
    {
      id: OUTVOTED,
      status: 'note',
      detail: `${objections} by somebody who is new here did not count, because ${why}.`,
    },
  ];
}

type Notes = readonly Pick<GateCheck, 'id' | 'detail'>[];
const noteIn = (freshness: Notes, wanted: string): string | null =>
  freshness.find(({ id }) => id === wanted)?.detail ?? null;

/** What the evidence says about objections that do not count, or null when there were none. */
export function setAsideIn(freshness: Notes): string | null {
  const said = [
    { detail: noteIn(freshness, SET_ASIDE), text: SET_ASIDE_TEXT },
    { detail: noteIn(freshness, OUTVOTED), text: OUTVOTED_TEXT },
  ].flatMap(({ detail, text }) =>
    detail === null ? [] : [text.test(detail) ? detail : 'At least one objection was set aside.'],
  );
  return said.length > 0 ? said.join(' ') : null;
}

const ACCOUNTS = 'accounts';
const ACCOUNTS_TEXT =
  /^(\d{1,2}) accounts: (\d{1,2}) with merged changes in established projects before, (\d{1,2}) of this project, (\d{1,2}) new$/;

/** Whose accounts worked on a change. `own`: the project's, or named in its policy. Together they are all of them. */
export interface Accounts {
  known: number;
  own: number;
  fresh: number;
}

export const accountsNote = ({ known, own, fresh }: Accounts): GateCheck => ({
  id: ACCOUNTS,
  status: 'pass',
  detail: `${known + own + fresh} accounts: ${known} with merged changes in established projects before, ${own} of this project, ${fresh} new`,
});

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const inWords = (count: number): string => WORDS[count] ?? String(count);

/**
 * What the maintainer reads about the people. Nobody can see whether two accounts are two people, so it never says that
 * they are. Null when the evidence does not say it, as in a simulation. Another version of the service can say it in
 * other words, and the maintainer has to know then that something is missing.
 */
export function aboutAccounts(freshness: Notes): string | null {
  const said = noteIn(freshness, ACCOUNTS);
  if (said === null) return null;
  const found = ACCOUNTS_TEXT.exec(said);
  if (!found)
    return 'What the service knows about the accounts that worked on this stands in the evidence, in words that this version of the program cannot read.';
  const [all, known, own, fresh] = found.slice(1).map(Number) as [number, number, number, number];
  if (all === 0 || known + own + fresh !== all) return null;
  if (own === all)
    return `${inWords(all)} account${all === 1 ? '' : 's'} worked on this, and ${all === 1 ? 'it belongs' : 'all of them belong'} to your project or stand${all === 1 ? 's' : ''} in your policy. No stranger has looked at it.`;
  const parts = [
    ...(known > 0
      ? [
          `${known === all ? 'All' : inWords(known)} of the accounts had changes merged in established projects before`,
        ]
      : []),
    ...(own > 0
      ? [
          `${inWords(own).toLowerCase()} belong${own === 1 ? 's' : ''} to your project or stand${own === 1 ? 's' : ''} in your policy`,
        ]
      : []),
    ...(fresh > 0 ? [`${inWords(fresh).toLowerCase()} ${fresh === 1 ? 'is' : 'are'} new`] : []),
  ].join(', ');
  return `${inWords(all)} account${all === 1 ? '' : 's'} worked on this. We do not know these people, and cannot see whether they really are different ones. ${parts.charAt(0).toUpperCase()}${parts.slice(1)}.`;
}

export interface FreshnessInput {
  task: TaskEnvelope;
  changeset: Changeset | null;
  repo: RepoSnapshot | null;
  issue: IssueSnapshot | null;
  issue_digest: string | null;
  policy: PolicyResult;
  /** Current blob id at the default branch head for each path the candidate touches; null when it does not exist. */
  head_blobs: Record<string, string | null>;
  /** Our own pull request, which must not count as competition with itself. */
  own_pull_request: number | null;
  /** Also require that the policy allows real submission. */
  for_release: boolean;
  /** When the label was put on that this work began with. Left out or null when that is not known or it had none. */
  labelled_at?: number | null;
}

/** Re-checks consent and relevance against current upstream state. Run at every transition and again at release. */
export function checkFreshness(input: FreshnessInput): GateCheck[] {
  const checks: GateCheck[] = [];
  const add = (id: string, ok: boolean, detail: string): void => {
    checks.push({ id, status: ok ? 'pass' : 'fail', detail });
  };
  const { task, repo, issue, policy } = input;
  if (!repo || !issue || input.issue_digest === null) {
    return [
      { id: 'upstream_readable', status: 'missing', detail: 'could not read current repository state' },
    ];
  }
  const name = `${repo.owner}/${repo.name}`;
  const sameRepo = name.toLowerCase() === `${task.repository.owner}/${task.repository.name}`.toLowerCase();
  const sameIssue = issue.number === task.issue.number;
  add(
    'same_repository',
    sameRepo && sameIssue,
    sameRepo
      ? `${name}#${issue.number}${sameIssue ? '' : ' is another issue'}`
      : `the project is called ${name} now`,
  );
  const sameBranch = repo.default_branch === task.baseline.branch;
  add(
    'same_branch',
    sameBranch,
    sameBranch ? 'same main branch' : `the main branch of the project is ${repo.default_branch} now`,
  );
  if (!policy.ok) {
    add('policy_current', false, `the project has no policy that can be used now (${policy.reason})`);
    return checks;
  }
  const samePolicy = policy.digest === task.policy_digest;
  add('policy_current', samePolicy, samePolicy ? 'unchanged' : 'the project changed its policy');
  const others = issue.competing_pull_requests.filter((pull) => pull.number !== input.own_pull_request);
  // Off and on again between two looks at GitHub: the text is the same, and still it is another approval.
  const still = (approved_at: number | null): void => {
    const again = (approved_at ?? 0) > (input.labelled_at ?? Number.POSITIVE_INFINITY);
    add(
      'consent_current',
      !again,
      again ? 'the label was put on again, so it begins anew' : 'still approved',
    );
  };
  if (task.type === 'plan') {
    const request = planRequested(repo, issue, policy.policy);
    if (request.wanted) still(request.approved_at);
    else add('consent_current', false, sentencesOf(request.reasons).join('; '));
  } else {
    // Blockers, parts and somebody who wants to do it themselves decide whether work is handed out. Once there is a
    // finished change they do not count: anybody could end the work of other people with one comment.
    const { open_blockers: _blockers, parts: _parts, claimed: _claimed, ...begun } = issue;
    const eligibility = checkEligibility(repo, { ...begun, competing_pull_requests: others }, policy.policy);
    if (!eligibility.eligible) add('consent_current', false, sentencesOf(eligibility.reasons).join('; '));
    else if (eligibility.type !== task.type)
      add('consent_current', false, `the task is now of type ${eligibility.type}`);
    else still(eligibility.approved_at);
  }
  const sameText = input.issue_digest === task.issue.content_digest;
  add('issue_unchanged', sameText, sameText ? 'unchanged' : 'the issue was changed after its approval');
  if (input.changeset && task.type !== 'plan') {
    // A path that was never read is missing here, not null, and so never counts as unchanged.
    const moved = input.changeset.files.filter((file) => input.head_blobs[file.path] !== file.before);
    add(
      'files_unchanged_upstream',
      moved.length === 0,
      moved.length === 0
        ? 'touched files are unchanged on the default branch'
        : `somebody changed the same files in the project: ${moved
            .map((file) => file.path)
            .slice(0, 5)
            .join(', ')}`,
    );
  }
  if (input.for_release) {
    const wanted = policy.policy.submission.mode === 'verified_only';
    add(
      'submission_allowed',
      wanted,
      wanted ? 'pull requests are wanted' : 'the project only wants previews',
    );
  }
  return checks;
}
