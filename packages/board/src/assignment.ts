import {
  type IssueSnapshot,
  type Policy,
  type ReviewRole,
  type Role,
  securityReviewers,
  type TestProfile,
  type WorkType,
} from '@invitedhands/protocol';
import { writersOf } from './rows.ts';

/** Who may sit where. Pure rules over rows, so that the store only has to fetch and commit. */

interface SeatTask {
  id: string;
  repo: string;
  issue: number;
  revision: number;
  overlap: number;
  part_of: number | null;
  /** See `TaskRow`. */
  built_by: string | null;
  /** JSON list of people who do not review it any more. */
  left_out: string;
  implementer_owner: string | null;
  /** JSON, see `Writer`. */
  writers: string;
  /** Login of who made the pull request, if it existed before, and the person behind it. */
  author: string | null;
  author_owner: string | null;
}

interface History {
  task_id: string;
  revision: number;
  role: Role;
  repo: string;
  issue: number;
  outcome: string | null;
  type: WorkType;
}

export interface Seat {
  seat: number;
  role: ReviewRole;
}

/**
 * Seat 0 is the implementer. Extra reviews that a policy asks for alternate between the two review roles. A single one
 * looks for safety, and the final check covers the rest. `extra` lists further ones that this change needs, in the
 * order in which the need arose. The final check is always one of those.
 */
export function reviewSeats(
  profile: TestProfile | null,
  reviews: number,
  extra: readonly ReviewRole[] = [],
): Seat[] {
  const roles: ReviewRole[] = reviews === 1 ? ['security'] : ['correctness', 'security'];
  if (asksForTests(profile)) roles.push('test_run');
  for (let count = 2; count < reviews; count++) roles.push(count % 2 === 0 ? 'correctness' : 'security');
  return [...roles, ...extra].map((role, index) => ({ seat: index + 1, role }));
}

/** An answer that cannot count, such as an inconclusive one, never makes a seat `taken`. */
export function freeSeats(
  task: { profile: TestProfile | null; reviews: number; extra_reviews: string },
  taken: ReadonlySet<number>,
): Seat[] {
  const extra = JSON.parse(task.extra_reviews) as ReviewRole[];
  return reviewSeats(task.profile, task.reviews, extra).filter(({ seat }) => !taken.has(seat));
}

/** Whether this person wrote any version of it, also one that was given up. */
export function madeIt(
  task: Pick<SeatTask, 'implementer_owner' | 'writers' | 'author' | 'author_owner'>,
  person: { owner: string; login: string },
): boolean {
  return (
    task.implementer_owner === person.owner ||
    writersOf(task).some(({ owner }) => owner === person.owner) ||
    task.author_owner === person.owner ||
    (task.author !== null && task.author === person.login.toLowerCase())
  );
}

/**
 * Whether this person was given the plan that this task is a part of, to write or to read, whatever they did with it.
 * They know what it is for, so they would see in a part what they expect. They may still do one.
 */
const knowsPlan = (task: Pick<SeatTask, 'repo' | 'part_of'>, history: History[]): boolean =>
  task.part_of !== null &&
  history.some((h) => h.type === 'plan' && h.repo === task.repo && h.issue === task.part_of);

/** Nobody says about the whole that their own part is harmless. */
const builtPart = ({ built_by }: Pick<SeatTask, 'built_by'>, owner: string): boolean =>
  built_by !== null && (JSON.parse(built_by) as string[]).includes(owner);

/**
 * Whether somebody whom the maintainer trusts may have the last look. `looked` are the people who did so or are at it.
 * Knowing the plan or an earlier attempt is no obstacle, as it is for the other reviews: this look comes on top of
 * them, and often only one person can do it.
 */
export const mayLookLast = (
  task: Pick<SeatTask, 'implementer_owner' | 'writers' | 'author' | 'author_owner'>,
  person: { owner: string; login: string },
  looked: readonly string[],
): boolean => !madeIt(task, person) && !looked.includes(person.owner);

/**
 * Whether somebody whom the maintainer named for the security review may do it. As for the last look, often only one
 * person can: so they get it again after they gave it back, and knowing the plan is no obstacle.
 */
export const maySecure = (
  task: SeatTask,
  person: { owner: string; login: string },
  history: History[],
): boolean =>
  !madeIt(task, person) &&
  !builtPart(task, person.owner) &&
  !history.some(
    (h) =>
      h.task_id === task.id && h.revision === task.revision && h.role === 'security' && h.outcome === null,
  );

/** `history` holds everything this person was ever given, on any device. */
export function maySit(
  task: SeatTask,
  role: ReviewRole,
  person: { owner: string; login: string },
  history: History[],
): boolean {
  if (madeIt(task, person) || knowsPlan(task, history)) return false;
  // All others called their serious problem none.
  if ((JSON.parse(task.left_out) as string[]).includes(person.owner)) return false;
  if (role === 'security' && builtPart(task, person.owner)) return false;
  if (history.some((h) => h.role === 'implementer' && h.repo === task.repo && h.issue === task.issue))
    return false;
  const here = history.filter((h) => h.task_id === task.id && h.revision === task.revision);
  if (here.some((h) => h.role === role)) return false;
  // A seat that was given back leaves other seats possible. One that was used does so only as the policy says.
  return here
    .filter((h) => h.outcome === null)
    .every((h) => task.overlap === 1 && (h.role === 'test_run') !== (role === 'test_run'));
}

/**
 * Whether somebody has to run something. `docs-only` means that the project has no tests: both reviewers check already
 * that nothing but documentation changes, so nobody has to be found for the rest.
 */
export const asksForTests = (profile: TestProfile | null): boolean =>
  profile !== null && profile !== 'docs-only';

/**
 * The people whom the maintainer named, in lower case. A plan has no last look, and no security review of its own kind:
 * the maintainer reads all of it.
 */
export function namedIn(
  { quality, volunteers }: Pick<Policy, 'quality' | 'volunteers'>,
  isPlan = false,
): { trusted: string[] | null; security_by: string[] | null; invited: string[] | null } {
  const lower = (names: readonly string[]): string[] => names.map((name) => name.toLowerCase());
  const trusted = lower(quality.trusted_reviewers ?? []);
  const security_by = lower([...(securityReviewers({ quality }) ?? [])]);
  return {
    trusted: isPlan || trusted.length === 0 ? null : trusted,
    security_by: isPlan || security_by.length === 0 ? null : security_by,
    invited: volunteers ? [...new Set([...lower(volunteers.only), ...trusted, ...security_by])] : null,
  };
}

/** Who put on the newest of these labels that is there now, in small letters. Null when GitHub names nobody. */
export function whoAsked(
  { labels, label_events }: Pick<IssueSnapshot, 'labels' | 'label_events'>,
  wanted: readonly string[],
): string | null {
  const here = new Set(labels.map((name) => name.toLowerCase()));
  const counts = new Set(wanted.map((name) => name.toLowerCase()).filter((name) => here.has(name)));
  const [newest] = label_events
    .filter(({ label }) => counts.has(label.toLowerCase()))
    .sort((a, b) => b.at - a.at);
  return newest?.actor?.toLowerCase() ?? null;
}

/** What a volunteer needs to run the tests of this project, or null when the maintainer leaves them to the project. */
export const neededProfile = ({ quality }: Pick<Policy, 'quality'>): TestProfile | null =>
  quality.require_independent_test_run ? quality.test_profile : null;

/**
 * Whether the reviews wait until somebody ran the tests. A change that fails them would waste both reviews, which cost
 * an AI allowance, and nobody has tried it when the author ran nothing.
 */
export const testsComeFirst = (profile: TestProfile | null, author_tested: boolean): boolean =>
  asksForTests(profile) && !author_tested;

/**
 * Work in a project, with a key such as `owner/name`. `asked_by`: who put the label on, in small letters. Null when we
 * do not know it yet or when there is no label.
 */
export interface Asked {
  repo: string;
  asked_by: string | null;
}

/** The account or the organization that a project belongs to at GitHub. */
export const projectOwner = (repo: string): string => repo.slice(0, repo.indexOf('/'));

/**
 * The person whose turn it is. Anybody can have any number of projects, and any number of organizations as their
 * owners, so neither says how many people wait.
 */
export const askerOf = ({ repo, asked_by }: Asked): string => asked_by ?? projectOwner(repo);

/**
 * First a person and then one of their seats, each by chance. Otherwise more open changes in one project, or fewer in
 * all others, would make it more likely, and somebody who aims at it can arrange both.
 */
export function drawnFrom<T>(options: readonly T[], about: (option: T) => Asked): T {
  const people = [...Map.groupBy(options, (option) => askerOf(about(option))).values()];
  const theirs = people[randomIndex(people.length)]!;
  return theirs[randomIndex(theirs.length)]!;
}

/**
 * One of each person, then a second one of each, and so on. People keep the order in which they come first, so whoever
 * reads projects in random order and stops when there is enough favours nobody.
 */
export function inTurn<T>(
  options: readonly T[],
  whoOf: (option: T) => string | number,
  arrange = (theirs: T[]): readonly T[] => theirs,
): T[] {
  const people = [...Map.groupBy(options, whoOf).values()].map(arrange);
  const rounds = Math.max(0, ...people.map((theirs) => theirs.length));
  return Array.from({ length: rounds }, (_, round) =>
    people.flatMap((theirs) => theirs.slice(round, round + 1)),
  ).flat();
}

/** The same with everybody in random order. Nobody comes earlier because there is more of them. */
export function inRandomTurn<T>(options: readonly T[], whoOf: (option: T) => string | number): T[] {
  const people = shuffled([...Map.groupBy(options, whoOf).values()]);
  return inTurn(people.flat(), whoOf, shuffled);
}

/** Several people can ask for work in one project, and one person in several, so the smaller number counts. */
export function ownersOf(work: readonly Asked[]): number {
  return Math.min(new Set(work.map(({ repo }) => projectOwner(repo))).size, new Set(work.map(askerOf)).size);
}

/** Uniform and unpredictable: a volunteer must not be able to steer towards a target. */
export function randomIndex(length: number): number {
  const limit = Math.floor(2 ** 32 / length) * length;
  for (;;) {
    const value = crypto.getRandomValues(new Uint32Array(1))[0]!;
    if (value < limit) return value % length;
  }
}

export function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
