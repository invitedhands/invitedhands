import {
  type Evidence,
  type IssueSnapshot,
  ownChecksAfter,
  type Predicate,
  securityReviewers,
} from '@invitedhands/protocol';
import { z } from 'zod';

/**
 * Checks that somebody of the project made because no volunteer came. The board writes into a job who may do that and
 * from when on, so a board that lies could put a friend of the author there, or shorten the days. The label is public,
 * and GitHub sets the times. That nobody came stays the word of the board.
 */

type AskGitHub = (path: string) => Promise<unknown>;

const DAY = 24 * 60 * 60_000;
/** Templates and forms attach their labels within seconds, for whoever opens the issue. The same rule as on the board. */
const TEMPLATE_MS = 2 * 60_000;
/** Five pages of 100 events each. When all are full, it is not known. */
const PAGES = 5;

const time = z.iso.datetime().transform((text) => Date.parse(text));
const ActorSchema = z.object({ login: z.string(), type: z.string().optional() }).nullish();
const IssueSchema = z.object({ created_at: time, user: ActorSchema });
const EventsSchema = z.array(
  z.object({
    event: z.string(),
    created_at: time,
    actor: ActorSchema,
    label: z.object({ name: z.string() }).nullish(),
    // Null or left out for a person at GitHub's own pages. Only an app is named here.
    performed_via_github_app: z.unknown().optional(),
  }),
);
type Issue = z.infer<typeof IssueSchema>;
interface Label {
  by: string;
  at: number;
}

/** Labels that ask for this work and that a person put on who may do that. */
function labelsThatAsk({ task }: Evidence, issue: Issue, events: z.infer<typeof EventsSchema>): Label[] {
  const { tasks, checks } = task.policy;
  const wanted = task.pull_request ? (checks?.eligible_labels ?? []) : tasks.eligible_labels;
  const names = new Set(wanted.map((name) => name.toLowerCase()));
  const approvers = tasks.approvers.map((name) => name.toLowerCase());
  const owner = task.repository.owner.toLowerCase();
  const author = issue.user?.login.toLowerCase();
  return events.flatMap(({ event, created_at: at, actor, label, performed_via_github_app: app }) => {
    if (event !== 'labeled' || !label || !names.has(label.name.toLowerCase())) return [];
    if (actor?.type !== 'User' || app != null) return [];
    const by = actor.login.toLowerCase();
    if (approvers.length > 0 && !approvers.includes(by)) return [];
    return by === author && by !== owner && at < issue.created_at + TEMPLATE_MS ? [] : [{ by, at }];
  });
}

async function eventsOf(place: string, ask: AskGitHub): Promise<z.infer<typeof EventsSchema> | null> {
  const all: z.infer<typeof EventsSchema> = [];
  for (let page = 1; page <= PAGES; page++) {
    const answer = await ask(`${place}/events?per_page=100&page=${page}`);
    if (answer === null) return null;
    const events = EventsSchema.parse(answer);
    all.push(...events);
    if (events.length < 100) return all;
  }
  return null;
}

/** What decides whether the policy asks by itself for a check of a pull request. */
export interface AskedPull {
  draft?: boolean | undefined;
  /** Left out when GitHub does not show it. */
  author_kind?: IssueSnapshot['author_kind'];
}

/** The same rule as for the request itself. What is not known does not count. */
function asksByPolicy({ task }: Evidence, pull: AskedPull | undefined): boolean {
  const wanted = task.policy.checks?.pull_requests;
  if (task.pull_request === undefined || wanted === undefined || wanted === 'labelled') return false;
  if (pull?.draft !== false || pull.author_kind === undefined || pull.author_kind === 'bot') return false;
  return wanted === 'all' || pull.author_kind !== 'member';
}

/**
 * Why GitHub does not confirm that these accounts could do that. Empty when it does. `until`: when the pull request was
 * opened, or now for one that was there before. The days have to be over by then, unless everybody got their check like
 * a volunteer.
 */
export async function ownProblems(
  evidence: Evidence,
  /**
   * Who did what, in small letters and with the name of today. `late`: whether one of them finished what nobody took.
   */
  {
    checks,
    reviewers = checks,
    late,
  }: {
    checks: readonly { owner: string; role: Predicate['role']; early?: true }[];
    reviewers?: readonly {
      owner: string;
      role: Predicate['role'];
      own?: true;
      early?: true;
      named?: true;
    }[];
    late: boolean;
  },
  until: number,
  ask: AskGitHub,
  pull?: AskedPull,
): Promise<string[]> {
  if (checks.length === 0 && reviewers.length === 0) return [];
  const { task } = evidence;
  const { owner, name } = task.repository;
  const place = `/repos/${owner}/${name}/issues/${task.issue.number}`;
  const [found, events] = await Promise.all([ask(place), eventsOf(place, ask)]);
  const needsAsked = reviewers.some(
    ({ role, own, named: isNamed }) => !own && !isNamed && role !== 'implementer' && role !== 'final',
  );
  if ((checks.length > 0 || needsAsked) && (found === null || events === null))
    return ['GitHub does not show who asked for this work'];
  const issue = found === null ? null : IssueSchema.parse(found);
  const labels = issue === null || events === null ? [] : labelsThatAsk(evidence, issue, events);
  // Named in the policy, or a pull request that waited for long: then nobody put a label on.
  const by_policy =
    labels.length === 0 &&
    (task.policy.tasks.eligible_issues.includes(task.issue.number) || asksByPolicy(evidence, pull));
  const waits = (ownChecksAfter(task.policy) ?? Number.POSITIVE_INFINITY) * DAY;
  const starts = issue === null ? [] : by_policy ? [issue.created_at] : labels.map(({ at }) => at);
  const { trusted_reviewers: trusted = [], security_reviewers: secure = [] } = task.policy.quality;
  const asked = [owner.toLowerCase(), ...labels.map(({ by }) => by)];
  const listed = new Set([...trusted, ...secure].map((one) => one.toLowerCase()));
  const of_project = new Set([...asked, ...listed]);
  // Where the policy names people for the security review, nobody else does it, whoever they are.
  const named = securityReviewers(task.policy, task.type === 'plan');
  // A malicious board can omit the owner or a label actor from `own_checks.people` so their review looks independent.
  const unmarked = reviewers.filter(
    ({ owner: one, role, own, named: isNamed }) =>
      !own && !isNamed && role !== 'implementer' && role !== 'final' && asked.includes(one),
  );
  // Before the days are over, a name on a list is not enough for a review.
  const wrong = checks.filter(({ owner: one, role, early }) =>
    role === 'security' && named
      ? !named.has(one)
      : !of_project.has(one) || (early === true && listed.has(one) && !asked.includes(one)),
  );
  return [
    ...[...new Set(unmarked.map((check) => check.owner))].map(
      (one) => `${one} belongs to this project, so their check is not an independent review`,
    ),
    ...[...new Set(wrong.map((check) => check.owner))].map(
      (one) => `GitHub does not show that ${one} may do checks for this project`,
    ),
    ...(!late || starts.some((at) => at + waits <= until)
      ? []
      : ['by the times at GitHub, volunteers did not have the days that the policy gives them']),
  ];
}
