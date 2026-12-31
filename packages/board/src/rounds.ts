import {
  type AnswerRequest,
  asksAfter,
  type Counted,
  type EarlierAnswer,
  type Evidence,
  type Finding,
  type GateCheck,
  isAboutSecurity,
  isSerious,
  type NextStep,
  NOT_SOLVED_YET,
  namesOtherFile,
  objection,
  PLATFORM_LIMITS,
  type PointState,
  type Policy,
  type Predicate,
  type Role,
  type SaidByProject,
  suggestsAfter,
  type TestRun,
  type WentBack,
  type WhyAsked,
  type Work,
} from '@invitedhands/protocol';
import { isPlaceholder, KNOWS_WHY, oneLineOf } from './merged.ts';
import { fullHour } from './results.ts';
import type { Writer } from './rows.ts';

/**
 * A change goes back and forth: all reviews, one list, the next version by whoever is there, all reviews again. This is
 * what stays from one version to the next. Pure rules, so that the store only has to read and write.
 */

/** A serious problem that a reviewer found. */
export interface Point {
  /** Which review found it, since the last start. */
  review: number;
  /**
   * About safety, or it could be about code that is merged already. Only the maintainer, the next writer and the next
   * reviewers read it, and only a security review can settle it.
   */
  safety: boolean;
  finding: Finding;
  state: PointState;
  /** What a reviewer said when it was not solved. */
  note: string;
  /** In so many versions it was there. */
  times: number;
  /** Who found it, see `personKey`. Null when they have left. Nobody who works on the change ever learns it. */
  by: string | null;
}

/** `words` is null for "the tests are right". `person`: see `personKey`. Both names are null when they have left. */
export interface ProjectSaid extends SaidByProject {
  person: string | null;
  at: number;
}

export interface Rounds {
  /** Of the version that is being reviewed or written. Begins with 1 again after a new start. */
  review: number;
  /** Handed in so far, new starts included, and those that the automatic checks refused. */
  versions: number;
  /** How many there were when the project last said something. */
  answered: number;
  /** Since the last start. */
  points: Point[];
  /** What reviewers of the last round proposed, and who. */
  proposed: { next: NextStep; by: string | null }[];
  /** Whether whoever objects to the present version may say how to go on. */
  may_suggest: boolean;
  /** Why it began again. Only until somebody has handed in a version. */
  why: string[];
  /** What people of the project said about it, the oldest first. */
  said: ProjectSaid[];
  /** So many reviews of this start were over when the project last said something. */
  answered_at: number;
  /** Tests that worked before and failed with a version. */
  failed: { version: number; tests: string[] }[];
  /** One reviewer called a problem none while another still saw it. */
  disagreed: boolean;
  /** What the project reads first. Null while nobody asks it. */
  asks: Pick<WentBack, 'counted' | 'chosen' | 'test'> | null;
  /** The version before the present one, by its digest. The next reviewers see what is different. */
  previous: string | null;
  /** The last version before the newest start, for the maintainer. */
  given_up: { digest: string; points: Point[] } | null;
}

export const NO_ROUNDS: Rounds = {
  review: 1,
  versions: 1,
  answered: 0,
  points: [],
  proposed: [],
  may_suggest: false,
  why: [],
  said: [],
  answered_at: 0,
  failed: [],
  disagreed: false,
  asks: null,
  previous: null,
  given_up: null,
};

/** One review of the present version. */
export interface Reviewed {
  /** See `personKey`. */
  person: string;
  role: Role;
  predicate: Predicate;
}

const { maxFindings } = PLATFORM_LIMITS;
/** Of the oldest ones that are solved, nobody has to read more. */
const POINTS_KEPT = 100;
const VERSIONS_KEPT = 30;
/** Of the name of a test, like on the page of the maintainer. */
const NAME_SHOWN = 200;
/** Of what the project said, for whoever works on the change. The oldest is in it by then. */
const WORDS_SHOWN = 5;
/** For the evidence, which has everything that a reviewer of the last version was shown. */
const WORDS_KEPT = 30;

/** What the project explained, as the next ones read it. */
export const explainedIn = ({ said }: Pick<Rounds, 'said'>): string[] =>
  said.flatMap(({ words }) => words ?? []).slice(-WORDS_SHOWN);
/** Tests that had failed when the project said that its tests are right. Null while it has not said so. */
export const rightTests = ({ said }: Pick<Rounds, 'said'>): string[] | null => {
  const right = said.filter(({ words }) => words === null);
  return right.length === 0 ? null : [...new Set(right.flatMap(({ tests }) => tests))].slice(-WORDS_SHOWN);
};
/**
 * What a job that was given out then has shown in any case. The project can say more while somebody works. A program
 * that asks for its job again reads that too, and no longer the oldest ones.
 */
export function surelyShown(
  { said }: Pick<Rounds, 'said'>,
  then: number,
): Pick<Work, 'explained' | 'tests_are_right'> {
  const before = { said: said.filter(({ at }) => at < then) };
  const [words, tests] = [explainedIn({ said }), rightTests({ said }) ?? []];
  const right = rightTests(before);
  return {
    explained: explainedIn(before).filter((one) => words.includes(one)),
    ...(right ? { tests_are_right: right.filter((test) => tests.includes(test)) } : {}),
  };
}

const isOpen = ({ state }: Point): boolean => state === 'open' || state === 'not_solved';
/** More is open than a round can ask about, so whoever approves this version says nothing about the rest. */
export const hasUnasked = ({ points }: Pick<Rounds, 'points'>): boolean =>
  points.filter(isOpen).length > maxFindings;
/** What the next reviewers have to say something about, in this order. */
export const openPoints = ({ points }: Pick<Rounds, 'points'>): Point[] =>
  points.filter(isOpen).slice(0, maxFindings);

/** What a writer or a reviewer reads about a point. It names nobody. */
export const asFinding = ({ finding, state, note }: Point): Finding =>
  state === 'not_solved'
    ? { ...finding, summary: `${NOT_SOLVED_YET}${note ? `${note} ` : ''}${finding.summary}`.slice(0, 600) }
    : finding;

const judges = (role: Role): boolean => role === 'correctness' || role === 'security';

/**
 * When more is open than a round can ask about, the places go in turn to everybody who found something, safety first.
 * Otherwise one review with twenty invented problems hides the real one of somebody else. This is settled at the end of
 * a round and not in `openPoints`: the answers of a review have only their order, and names go when somebody leaves.
 */
function inTurn(points: Point[]): Point[] {
  if (!hasUnasked({ points })) return points;
  const taken = new Map<string | null, number>();
  const turns = new Map<Point, number>();
  const open = points.filter(isOpen).sort((a, b) => Number(b.safety) - Number(a.safety));
  for (const point of open) {
    const turn = taken.get(point.by) ?? 0;
    taken.set(point.by, turn + 1);
    turns.set(point, turn);
  }
  const later = new Set(open.sort((a, b) => turns.get(a)! - turns.get(b)!).slice(maxFindings));
  return [...points.filter((point) => !later.has(point)), ...points.filter((point) => later.has(point))];
}

/** What one reviewer says about one point. */
interface Answer extends EarlierAnswer {
  person: string;
  role: Role;
}
/** The answers of one review, or null when it does not say something about each point. */
const answersOf = ({ person, role, predicate }: Reviewed, open: readonly Point[]): Answer[] | null =>
  judges(role) && open.length > 0 && predicate.earlier?.length === open.length
    ? predicate.earlier.map((one) => ({ ...one, person, role }))
    : null;

/** One "not solved" keeps a point open. Only when all say that it never was a problem, it counts as none. */
function answered(point: Point, answers: readonly Answer[]): Point {
  const not = answers.filter(({ state }) => state === 'not_solved').map(({ note }) => note.trim());
  if (not.length > 0) {
    const note = not.find((one) => one !== KNOWS_WHY) ?? not[0]!;
    return { ...point, state: 'not_solved', note, times: point.times + 1 };
  }
  // After two days a change goes back with the reviews that are there, and that can be a single one.
  if (answers.length === 0 || (point.safety && !answers.some(({ role }) => role === 'security')))
    return point;
  return { ...point, state: answers.every(({ state }) => state === 'was_none') ? 'was_none' : 'solved' };
}

const inOurWords = (summary: string): Finding => ({
  severity: 'high',
  category: 'other',
  path: null,
  line: null,
  summary: summary.slice(0, 600),
});

/** What this review has against the version beyond the points that were known. */
function newProblems({ role, predicate }: Reviewed, repeats: boolean): Finding[] {
  if (role === 'implementer' || role === 'test_run' || objection(predicate) === null) return [];
  const { findings, checklist = [], earlier = [] } = predicate;
  const serious = findings.filter(isSerious);
  const named = serious.filter(
    (finding) => !isPlaceholder(finding) && !(repeats && finding.summary.startsWith(NOT_SOLVED_YET)),
  );
  const missing = checklist.flatMap(({ holds, note }, index) =>
    holds === 'no' ? [inOurWords(`Point ${index + 1} of the checklist does not hold: ${note}`)] : [],
  );
  const all = [...named, ...missing];
  const explained =
    all.length > 0 || serious.length > 0 || earlier.some(({ state }) => state === 'not_solved');
  return explained ? all : [inOurWords(`A reviewer ${objection(predicate)}.`)];
}

/** Who found something new in this version that is about safety. What the version before had already is no new try. */
export function whoFoundDanger(before: Rounds, reviews: readonly Reviewed[]): Set<string> {
  const open = openPoints(before);
  const found = reviews.filter((review) =>
    newProblems(review, answersOf(review, open) !== null).some(({ category }) => isAboutSecurity(category)),
  );
  return new Set(found.map(({ person }) => person));
}

/**
 * All who looked after them say that what some people called dangerous never was a problem, and fewer than two of those are
 * left. Two who say the same about the same place are one point here.
 */
export function wasNoDanger(before: Rounds, reviews: readonly Reviewed[]): boolean {
  const finders = (points: readonly Point[]): number =>
    new Set(
      points
        .filter(({ finding, state }) => isAboutSecurity(finding.category) && state !== 'was_none')
        .map(({ by }) => by),
    ).size;
  const left = finders(afterReviews(before, reviews, []).points);
  return left < 2 && left < finders(before.points);
}

const isSame = (one: Finding, other: Finding): boolean =>
  one.path === other.path && one.summary === other.summary;

/**
 * Names of tests, or commands of the project, that worked without the change and fail with it. A name comes from a
 * volunteer, and when the project calls that test right, everybody who works on the change reads it. So all of them are
 * cut in the same way, here, and the maintainer sees as much as anybody else.
 */
export function brokenTests({ baseline, candidate, commands = [] }: TestRun): string[] {
  const named = (names: string[]): string[] =>
    [...new Set(names.map((name) => name.slice(0, NAME_SHOWN)))].slice(0, maxFindings);
  const broken = commands.filter((entry) => entry.baseline === 'pass' && entry.candidate !== 'pass');
  if (broken.length > 0) return named(broken.map(({ run }) => run));
  const known = new Set(baseline?.failed_tests ?? []);
  return baseline === null || baseline.timed_out
    ? []
    : named(candidate.failed_tests.filter((name) => !known.has(name)));
}

/** Whether everybody may read this. `own`: the files of this version, or null for a plan, which names others anyway. */
const isForAll = ({ category, path, summary }: Finding, role: Role, own: readonly string[] | null): boolean =>
  role !== 'security' &&
  !isAboutSecurity(category) &&
  (own === null || !((path !== null && !own.includes(path)) || namesOtherFile(summary, own)));

/**
 * How the points stand after these reviews. `left_out`: who found something serious that all others call none, when
 * these are at least two. Otherwise one account could keep a reviewer out.
 */
function afterReviews(
  before: Rounds,
  reviews: readonly Reviewed[],
  own: readonly string[] | null,
): Pick<Rounds, 'points' | 'disagreed'> & { left_out: string[] } {
  const open = openPoints(before);
  const answers = reviews.flatMap((review) => {
    const given = answersOf(review, open);
    return given ? [given] : [];
  });
  const at = (index: number): Answer[] => answers.map((given) => given[index]!);
  const now = new Map(open.map((point, index) => [point, answered(point, at(index))]));
  const points = before.points.map((point) => now.get(point) ?? point);
  const looked = new Set(answers.flatMap((given) => given.map(({ person }) => person)));
  const left_out =
    looked.size < 2
      ? []
      : [...now.values()].flatMap(({ state, by }) => (state === 'was_none' && by ? [by] : []));
  const disagreed = open.some((_, index) => {
    const states = new Set(at(index).map(({ state }) => state));
    return states.has('was_none') && states.has('not_solved');
  });
  for (const review of reviews)
    for (const finding of newProblems(review, answersOf(review, open) !== null)) {
      if (points.some((point) => isOpen(point) && isSame(point.finding, finding))) continue;
      const safety = !isForAll(finding, review.role, own);
      points.push({
        ...{ review: before.review, safety, finding, state: 'open', note: '', times: 1 },
        by: review.person,
      });
    }
  const settled = points.filter((point) => !isOpen(point));
  const kept = new Set(settled.slice(0, Math.max(0, settled.length - POINTS_KEPT)));
  return {
    points: inTurn(points.filter((point) => !kept.has(point))),
    disagreed: before.disagreed || disagreed,
    left_out,
  };
}

/** Who of this round wants this, when that is enough: more than half, and two accounts. */
function agreed(before: Rounds, reviews: readonly Reviewed[], step: NextStep['step']): NextStep[] | null {
  if (!before.may_suggest) return null;
  const looked = reviews.filter(({ role }) => judges(role));
  const accounts = new Set(looked.map(({ person }) => person));
  const wants = looked.filter(
    ({ predicate }) =>
      objection(predicate) !== null &&
      predicate.next_step?.step === step &&
      // The project has answered this. Otherwise strangers could ask the same thing again and again.
      !(
        rightTests(before) !== null &&
        step === 'ask_project' &&
        predicate.next_step.why === 'tests_do_not_fit'
      ),
  );
  const people = new Set(wants.map(({ person }) => person));
  const steps = wants.map(({ predicate }) => predicate.next_step!);
  if (people.size >= 2 && people.size * 2 > accounts.size) return steps;
  // With one reviewer in each round it takes two rounds in a row, and not twice the same person.
  if (accounts.size !== 1 || people.size !== 1) return null;
  const last = before.proposed.filter(({ next, by }) => next.step === step && by !== null && !people.has(by));
  return last.length > 0 ? [...last.map(({ next }) => next), ...steps] : null;
}

/** So many versions without a word from the project that it is asked. */
export function mustAsk({ versions, answered }: Rounds, policy: Policy): boolean {
  const after = asksAfter(policy);
  return after !== null && versions - answered >= after;
}

/** The test that failed in most versions, when it was more than one. */
function sameTest(rounds: Rounds): { name: string; number: number } | null {
  const right = rightTests(rounds);
  const { failed } = rounds;
  const counts = new Map<string, number>();
  for (const name of failed.flatMap(({ tests }) => tests))
    if (!right?.includes(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  const [most] = [...counts].sort((a, b) => b[1] - a[1]);
  return most && most[1] > 1 ? { name: most[0], number: most[1] } : null;
}

/** What went wrong, as the project reads it first: what we counted, and then what the reviewers chose. */
export function whatWentWrong(
  rounds: Rounds,
  chosen: { steps: readonly NextStep[]; of: number; spoken: readonly NextStep[] } | null,
): NonNullable<Rounds['asks']> {
  const { points, versions, disagreed } = rounds;
  const test = sameTest(rounds);
  const again = Math.max(0, ...points.filter(isOpen).map(({ times }) => times));
  const counted: Counted[] = [
    ...(test
      ? [
          {
            says: 'same_test_failed' as const,
            with: { number: test.number, of: Math.max(test.number, versions) },
          },
        ]
      : []),
    ...(again > 1 ? [{ says: 'same_point_again' as const, with: { number: again } }] : []),
    ...(disagreed ? [{ says: 'reviewers_disagree' as const }] : []),
    ...(chosen === null ? [{ says: 'many_versions' as const, with: { number: versions } }] : []),
  ];
  return {
    counted,
    test: test && { name: test.name, path: null },
    chosen: chosen && chosenIn(chosen),
  };
}

function chosenIn({
  steps,
  of,
  spoken,
}: {
  steps: readonly NextStep[];
  of: number;
  spoken: readonly NextStep[];
}): WentBack['chosen'] {
  const reasons = steps.map(({ why }): WhyAsked => why ?? 'other');
  const count = (reason: WhyAsked): number => reasons.filter((one) => one === reason).length;
  const [reason] = [...new Set(reasons)].sort((a, b) => count(b) - count(a));
  const words = spoken.find(({ why }) => (why ?? 'other') === reason)?.reason.trim() || null;
  return { reason: reason!, how_many: count(reason!), of: Math.max(of, count(reason!)), words };
}

/**
 * The end of a round in which somebody found something serious: what goes along to the next version, and how it goes on.
 * `own`: the files of this version. Null for a plan: the maintainer reads all of it, so nobody asks them about it.
 */
export function endOfRound(
  before: Rounds,
  reviews: readonly Reviewed[],
  policy: Policy,
  own: readonly string[] | null,
): { rounds: Rounds; next: NextStep['step']; left_out: string[] } {
  const isPlan = own === null;
  const { left_out, ...found } = afterReviews(before, reviews, own);
  const tests = reviews.flatMap(({ role, predicate }) =>
    role === 'test_run' && predicate.test_run ? brokenTests(predicate.test_run) : [],
  );
  const failed = [
    ...before.failed,
    ...(tests.length > 0 ? [{ version: before.versions, tests: [...new Set(tests)] }] : []),
  ].slice(-VERSIONS_KEPT);
  const proposed = before.may_suggest
    ? reviews.flatMap(({ role, person, predicate }) =>
        judges(role) && predicate.next_step && predicate.next_step.step !== 'repair'
          ? [{ next: predicate.next_step, by: person }]
          : [],
      )
    : [];
  const now: Rounds = { ...before, ...found, failed, proposed, why: [], asks: null };
  const ask = isPlan ? null : agreed(before, reviews, 'ask_project');
  const over = isPlan ? null : agreed(before, reviews, 'start_over');
  if (ask || (!isPlan && mustAsk(now, policy))) {
    const looked = new Set(reviews.filter(({ role }) => judges(role)).map(({ person }) => person));
    // Everybody can read this, so nothing that somebody wrote in a review for safety is in it.
    const spoken = reviews.flatMap(({ role, predicate }) =>
      role === 'correctness' &&
      predicate.next_step?.step === 'ask_project' &&
      predicate.next_step.reason !== KNOWS_WHY
        ? [predicate.next_step]
        : [],
    );
    const asks = whatWentWrong(now, ask && { steps: ask, of: looked.size, spoken });
    return { rounds: nextReview({ ...now, asks }, policy, isPlan), next: 'ask_project', left_out };
  }
  if (over)
    return { rounds: { ...now, why: over.map(({ reason }) => reason) }, next: 'start_over', left_out };
  return { rounds: nextReview(now, policy, isPlan), next: 'repair', left_out };
}

function nextReview(rounds: Rounds, policy: Policy, isPlan: boolean): Rounds {
  const after = isPlan ? null : suggestsAfter(policy);
  const review = rounds.review + 1;
  return { ...rounds, review, may_suggest: after !== null && review > after + rounds.answered_at };
}

/**
 * The project said something. After that the change gets as many reviews again as at the beginning before reviewers can
 * ask once more, or say that it should start over.
 */
export const afterAnswer = (
  rounds: Rounds,
  { answer, words = null }: Pick<AnswerRequest, 'answer'> & { words?: string | null | undefined },
  who: Pick<ProjectSaid, 'by' | 'person' | 'at'>,
): Rounds => ({
  ...rounds,
  ...{
    answered: rounds.versions,
    answered_at: rounds.review - 1,
    may_suggest: false,
    proposed: [],
    asks: null,
  },
  said:
    answer === 'explain' || answer === 'test_is_right'
      ? [
          ...rounds.said,
          {
            ...who,
            words,
            tests: answer === 'test_is_right' && rounds.asks?.test ? [rounds.asks.test.name] : [],
          },
        ].slice(-WORDS_KEPT)
      : rounds.said,
});

/** After a new start the count begins again. `digest`: of the version that the maintainer can still read. */
export const afterStart = (rounds: Rounds, digest: string | null, why: readonly string[]): Rounds => ({
  ...rounds,
  ...{
    review: 1,
    points: [],
    proposed: [],
    may_suggest: false,
    previous: null,
    asks: null,
    disagreed: false,
    answered_at: 0,
  },
  why: why.slice(0, maxFindings),
  given_up: digest === null ? null : { digest, points: rounds.points },
});

/** A check that failed, as somebody reads it who has to repair the change. */
export const failedAsFindings = (checks: readonly GateCheck[]): Finding[] =>
  checks
    .filter(({ status }) => status === 'fail')
    .map(({ id, detail }) => ({
      ...inOurWords(`${id}: ${detail}`),
      category: id.includes('test') || id === 'regression_proof' ? 'tests' : 'other',
    }));

/**
 * What the next writer reads: failed checks, then what is serious and open, then small remarks as long as there is room.
 * The next reviewers are asked about each open point, so none of them is cut.
 */
export const listFor = (
  failed: readonly Finding[],
  rounds: Pick<Rounds, 'points'>,
  remarks: readonly Finding[],
): Finding[] => {
  const first = [...failed, ...openPoints(rounds).map(asFinding)];
  return [...first, ...remarks.slice(0, Math.max(0, maxFindings - first.length))];
};

/** What stands in the evidence about the versions before this one. Undefined for a change that never went back. */
export function earlierIn(
  before: Rounds,
  reviews: readonly Reviewed[],
  writers: readonly { owner: string; part: boolean }[],
): Evidence['earlier'] {
  if (before.versions < 2) return undefined;
  // This version has no objection any more, so nothing new is among them.
  const { points } = afterReviews(before, reviews, null);
  const parts = new Map<string, boolean>();
  for (const { owner, part } of writers) parts.set(owner, part || (parts.get(owner) ?? false));
  return {
    versions: before.versions - 1,
    writers: [...parts].map(([owner, part]) => ({ owner, part })).slice(0, 100),
    never_right: points
      .filter(({ state }) => state === 'was_none')
      .map(({ review, safety, finding }) => ({ review, said: safety ? null : oneLineOf(finding) }))
      .slice(0, 100),
    ...(before.said.length > 0
      ? { said: before.said.map(({ by, words, tests }) => ({ by, words, tests })) }
      : {}),
  };
}

/** What everybody can read about a change that went back. */
export function wentBack(
  { points, versions, review, asks }: Rounds,
  about: Pick<WentBack, 'issue' | 'title' | 'state' | 'put_aside_at'> & { since: number },
): WentBack {
  const safety = points.filter((one) => one.safety);
  return {
    ...about,
    ...{ versions, review },
    since: fullHour(about.since),
    points: points
      .filter((one) => !one.safety)
      .map((one) => ({ text: oneLineOf(one.finding), state: one.state }))
      .slice(-100),
    safety: {
      open: safety.filter(isOpen).length,
      solved: safety.filter((one) => !isOpen(one)).length,
    },
    ...(asks ?? { counted: [], chosen: null, test: null }),
  };
}

/** For the maintainer alone. */
export const wholePoints = (points: readonly Point[]) =>
  points.slice(-100).map(({ finding, safety, state }) => ({ text: oneLineOf(finding), safety, state }));

/** Whoever leaves takes their name along. The writers stay, or they could come back and review the change. */
export const withoutPerson = (rounds: Rounds, person: string): Rounds => {
  const nameless = (points: Point[]): Point[] =>
    points.map((point) => (point.by === person ? { ...point, by: null } : point));
  return {
    ...rounds,
    points: nameless(rounds.points),
    proposed: rounds.proposed.map((one) => (one.by === person ? { ...one, by: null } : one)),
    said: rounds.said.map((one) => (one.person === person ? { ...one, by: null, person: null } : one)),
    given_up: rounds.given_up && { ...rounds.given_up, points: nameless(rounds.given_up.points) },
  };
};

/**
 * With somebody who has just handed in a version. Of one computer only the newest ones stay, as many as `waitsToWrite`
 * asks about. So the list does not grow without end, and nobody who wrote something is ever missing.
 */
export function withWriter(writers: readonly Writer[], one: Writer, kept: number): Writer[] {
  const isSame = ({ owner, device }: Writer): boolean => owner === one.owner && device === one.device;
  const before = writers.filter(isSame);
  const old = before.slice(0, Math.max(0, before.length - (kept - 1)));
  const part = one.part || old.some((entry) => entry.part);
  const familiar = old.some((entry) => entry.part && entry.familiar === 'new') ? 'new' : one.familiar;
  return [...writers.filter((entry) => !old.includes(entry)), { ...one, part, familiar }];
}

/** The newest version went back. */
export const wentBackTo = (writers: readonly Writer[], now: number): Writer[] =>
  writers.map((one) => (one.back_at === null ? { ...one, back_at: now } : one));

/** Whether somebody new wrote a part of what counts now. All writers together are one person of a change. */
export const hasNewWriter = (writers: readonly Writer[]): boolean =>
  writers.some(({ part, familiar }) => part && familiar === 'new');

/** Whoever's versions of this change came back twice lets others go first for a day. */
export const waitsToWrite = (
  writers: readonly Writer[],
  person: string,
  { backOften, againMs }: { backOften: number; againMs: number },
  now: number,
): boolean => {
  const theirs = writers.filter(({ owner, back_at }) => owner === person && back_at !== null);
  return theirs.length >= backOften && Math.max(...theirs.map(({ back_at }) => back_at!)) > now - againMs;
};
