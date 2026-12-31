import {
  type Known,
  type KnownDependency,
  type Listed,
  type NpmPackage,
  noteOwn,
  publishedOf,
  SIGNS,
  toAsk,
  toLookUp,
  type Unusual,
  unusual,
  type WatchedPackage,
  type WatchState,
} from '@invitedhands/interop/watch';
import type { Npm } from './npm.ts';
import type { Turn } from './project.ts';
import { inTurns } from './service.ts';
import type { AtNpm, Found, WatchFile } from './store.ts';

/** What npm says about the packages of one project. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** An alarm ends when nobody removed the version in this time. Only one on the list is named for longer. */
export const ALARM_DAYS = 7;
const AT_ONCE = 3;
/** Packages that are looked at completely before the next ones are asked about. The answers can be large. */
const GROUP = 20;
/** New dependencies that npm is asked about in one look at a project. The rest has its turn at the next one. */
const MOST_DEPENDENCIES = 150;
const KEEP_DEPENDENCY = 7 * DAY;
/** Somebody could publish it any time. */
const KEEP_UNKNOWN = DAY;
const MOST_KEPT_DEPENDENCIES = 5_000;
/** While somebody switches the watch off, a dependency about which npm says nothing is a sign after this time. */
const SUSPICIOUS_SILENCE = 3 * HOUR;
/** Enough to see that there are more. */
const MOST_UNUSUAL = 50;
/** What is kept of all packages of one project, in letters. 150 ordinary ones need a tenth of it. */
const MOST_KEPT = 1_000_000;
/** What is left of a package that has much more than usual, so that nobody can push out an alarm. */
const SHORT = { unusual: 5, signs: 5, also: 3, people: 50 };

type Silence = Found['silent']['npm'][number];
const keyOf = ({ name, brought_by }: Pick<Silence, 'name' | 'brought_by'>): string =>
  `${brought_by ?? ''} ${name}`;

/**
 * The packages to ask about, first the one that waited longest. A name can be in the files and belong to a stranger, or to
 * nobody. Then once a day is enough, unless npm gave no usable answer.
 */
function whoIsDue({ packages, at_npm, not_at_npm, silent }: Found, now: number): WatchedPackage[] {
  const asked = new Map([...at_npm, ...not_at_npm].map(({ name, asked_at }) => [name, asked_at]));
  const quiet = new Map(silent.npm.flatMap((one) => (one.brought_by ? [] : [[one.name, one.since]])));
  const when = ({ name }: WatchedPackage): number => asked.get(name) ?? quiet.get(name) ?? 0;
  return (packages ?? [])
    .filter((one) => one.own || quiet.has(one.name) || now - when(one) >= DAY)
    .sort((a, b) => when(a) - when(b));
}

interface Answered {
  name: string;
  /** `none`: npm gave no usable answer. */
  answer: 'known' | 'gone' | 'none';
  /** What to keep of it now. Null leaves everything as it was. */
  one: AtNpm | null;
  /** The dependencies of its versions for which npm gave no usable answer. */
  unanswered: string[];
}

export async function seeVersions(
  npm: Npm,
  dependencies: Dependencies,
  { state, found }: { state: WatchState; found: Found },
  turn: Turn,
): Promise<Found> {
  if (!found.packages) return found;
  const due = whoIsDue(found, turn.now);
  const ending =
    state.state === 'ending' || state.state === 'lost' || (state.state === 'on' && state.stricter);
  const answers: Answered[] = [];
  // Those of the project are looked at completely first. Many new names in the files must not delay that.
  for (const group of [due.filter(({ own }) => own), due.filter(({ own }) => !own)])
    for (let start = 0; start < group.length; start += GROUP) {
      const some = group.slice(start, start + GROUP);
      answers.push(...(await askAbout(some, { npm, dependencies, found, ending, turn })));
    }
  return keep(found, found.packages, answers, turn.now);
}

interface About {
  npm: Npm;
  dependencies: Dependencies;
  found: Found;
  ending: boolean;
  turn: Turn;
}

async function askAbout(
  some: readonly WatchedPackage[],
  { npm, dependencies, found, ending, turn }: About,
): Promise<Answered[]> {
  const { now, isUsedUp } = turn;
  const since = now - ALARM_DAYS * DAY;
  const old = new Map(found.at_npm.map((one) => [one.name, one]));
  const silent = new Map(found.silent.npm.map((one) => [keyOf(one), one.since]));

  const asked = await inTurns(some, AT_ONCE, async ({ name, left_on }) => {
    if (isUsedUp()) return null;
    const before = old.get(name);
    const stricter = ending || left_on !== null;
    const answer = await npm.package(name, before?.stricter === stricter ? before.etag : null);
    return { name, before, stricter, answer };
  });
  const answers = asked.filter((one) => one !== null);

  const versions = answers.map(({ name, before, answer }): [string, string[]] => [
    name,
    answer && typeof answer === 'object' ? toLookUp(answer.found, since) : (before?.look_up ?? []),
  ]);
  const list = await npm.listed(new Map(versions));

  return inTurns(answers, AT_ONCE, async ({ name, before, stricter, answer }): Promise<Answered> => {
    if (answer === 'gone') return { name, answer, one: before ? allGone(before, now) : null, unanswered: [] };
    const listed: Listed =
      list.get(name) ?? new Map(before?.listed.map(({ version, link }) => [version, link]));
    if (answer === 'same' && before && isSame(listed, before))
      return { name, answer: 'known', one: { ...before, asked_at: now }, unanswered: [] };
    // Somebody put a version on the list, and what was read of it is not here any more.
    const fresh = answer === 'same' ? await npm.package(name) : answer;
    if (!fresh || typeof fresh === 'string') return { name, answer: 'none', one: null, unanswered: [] };
    const names = toAsk(fresh.found, since);
    const { known, unanswered, complete } = await dependencies.known(npm, names, turn);
    // Also one that was quiet before and that there was no time for now. Otherwise its silence would begin again.
    const still = names.filter((one) => {
      const quiet = silent.get(keyOf({ name: one, brought_by: name }));
      if (known.has(one) || (quiet === undefined && !unanswered.has(one))) return false;
      if (stricter && quiet !== undefined && now - quiet >= SUSPICIOUS_SILENCE) known.set(one, 'unanswered');
      return true;
    });
    const seen = summary(fresh.found, { known, listed, stricter, since });
    // The number of alarms without room ends with them, so it is counted again each time.
    const one = { ...seen, asked_at: now, etag: complete && seen.more === 0 ? fresh.etag : null };
    return { name, answer: 'known', one, unanswered: still };
  });
}

/** Puts the answers to what was known before. */
function keep(
  found: Found,
  packages: readonly WatchedPackage[],
  answers: readonly Answered[],
  now: number,
): Found {
  const names = new Set(packages.map(({ name }) => name));
  const all = new Map(found.at_npm.flatMap((one) => (names.has(one.name) ? [[one.name, one]] : [])));
  for (const { name, one } of answers) if (one) all.set(name, one);
  const published = [...all.values()].map((one) => one.published);
  const noted = noteOwn(packages, published, found.known_as, now);
  const own = new Set(noted.flatMap(({ name, own }) => (own ? [name] : [])));
  const at_npm = thatFit([...all.values()], own);

  const silent = new Map(found.silent.npm.map((one) => [keyOf(one), one]));
  const answered = new Set(answers.flatMap(({ name, answer }) => (answer === 'none' ? [] : [name])));
  for (const [key, { name, brought_by }] of [...silent])
    if (answered.has(brought_by ?? name) || !names.has(brought_by ?? name)) silent.delete(key);
  const before = new Map(found.silent.npm.map((one) => [keyOf(one), one.since]));
  const isQuiet = (name: string, brought_by: string | null): void => {
    const key = keyOf({ name, brought_by });
    silent.set(key, { name, brought_by, since: before.get(key) ?? now });
  };
  for (const { name, answer, unanswered } of answers) {
    if (answer === 'none') isQuiet(name, null);
    for (const one of unanswered) isQuiet(one, name);
  }
  // What had no room will be read again, and until then nobody here knows anything about it.
  const kept = new Set(at_npm.map(({ name }) => name));
  for (const name of all.keys()) if (!kept.has(name)) isQuiet(name, null);

  const unknown = new Map(
    found.not_at_npm.flatMap((one) => (names.has(one.name) ? [[one.name, one.asked_at]] : [])),
  );
  for (const { name, answer, one } of answers)
    if (answer === 'gone' && !one) unknown.set(name, now);
    else if (answer !== 'none') unknown.delete(name);
  return {
    ...found,
    ...{ packages: noted, at_npm },
    not_at_npm: [...unknown].map(([name, asked_at]) => ({ name, asked_at })),
    silent: { ...found.silent, npm: [...silent.values()] },
  };
}

const lettersOf = (one: AtNpm): number => JSON.stringify(one).length;

/**
 * Those of the project always stay, because otherwise whoever took one over could make its alarm disappear. The largest
 * ones are shortened until all fit. The others get the room that is left.
 */
function thatFit(all: readonly AtNpm[], own: ReadonlySet<string>): AtNpm[] {
  const [mine, others] = [true, false].map((isOwn) => all.filter(({ name }) => own.has(name) === isOwn)) as [
    AtNpm[],
    AtNpm[],
  ];
  let letters = mine.reduce((sum, one) => sum + lettersOf(one), 0);
  const kept = mine
    .sort((a, b) => lettersOf(b) - lettersOf(a))
    .map((one) => {
      if (letters <= MOST_KEPT) return one;
      const short = shortened(one);
      letters -= lettersOf(one) - lettersOf(short);
      return short;
    });
  const fitting = others.filter((one) => {
    const size = lettersOf(one);
    if (letters + size > MOST_KEPT) return false;
    letters += size;
    return true;
  });
  return [...kept, ...fitting];
}

/** The next look reads the whole answer of npm again, because there is no `etag`, so nothing is lost with the lists. */
function shortened(one: AtNpm): AtNpm {
  const { unusual: worst, more } = theWorst(one.unusual, SHORT.unusual);
  const unusual = worst.map((version) => ({
    ...version,
    signs: version.signs.toSorted((a, b) => Number(isAlone(b)) - Number(isAlone(a))).slice(0, SHORT.signs),
    also: version.also.slice(0, SHORT.also),
  }));
  const there = new Set(unusual.map(({ version }) => version));
  return {
    ...one,
    ...{ etag: null, look_up: [], unusual, more: one.more + more },
    listed: one.listed.filter(({ version }) => there.has(version)),
    published: { ...one.published, people: one.published.people.slice(0, SHORT.people) },
  };
}
const isAlone = ({ sign }: Unusual['signs'][number]): boolean => SIGNS[sign].alarm === 'alone';

/** The list names it. Nobody guesses there, so it is said more plainly and for longer. */
export const isListed = ({ signs }: Unusual): boolean => signs.some(({ sign }) => sign === 'listed');

/** npm has removed the whole package. Somebody may have installed a bad version before that. */
const allGone = (before: AtNpm, now: number): AtNpm => ({
  ...before,
  ...{ asked_at: now, etag: null },
  unusual: before.unusual.filter(isListed).map((one) => ({ ...one, gone: true })),
  more: 0,
});

const isSame = (listed: Listed, before: AtNpm): boolean =>
  listed.size === before.listed.length && before.listed.every(({ version }) => listed.has(version));

function summary(
  found: NpmPackage,
  { known, listed, ...rules }: { known: Known; listed: Listed; stricter: boolean; since: number },
): Omit<AtNpm, 'asked_at' | 'etag'> {
  return {
    name: found.name,
    stricter: rules.stricter,
    look_up: toLookUp(found, rules.since),
    listed: [...listed].map(([version, link]) => ({ version, link })),
    published: publishedOf(found),
    ...theWorst(unusual(found, known, { ...rules, listed }), MOST_UNUSUAL),
  };
}

/** Whoever publishes a thousand odd versions must not hide the worst one behind them. */
function theWorst(all: readonly Unusual[], most: number): Pick<AtNpm, 'unusual' | 'more'> {
  const sorted = [...all].sort(
    (a, b) => Number(isListed(b)) - Number(isListed(a)) || Number(b.alarm) - Number(a.alarm) || b.at - a.at,
  );
  return {
    unusual: sorted.slice(0, most).sort((a, b) => a.at - b.at),
    more: sorted.slice(most).filter(({ alarm }) => alarm).length,
  };
}

/** What npm said about dependencies. The same names come at every look and in many projects, so it is kept for a while. */
export class Dependencies {
  readonly #known: Map<string, WatchFile['dependencies'][number]>;

  constructor(kept: WatchFile['dependencies'], now: number) {
    this.#known = new Map(
      kept
        .filter(({ facts, asked_at }) => now - asked_at < (facts ? KEEP_DEPENDENCY : KEEP_UNKNOWN))
        .map((one) => [one.name, one]),
    );
  }

  /** The newest ones. */
  get all(): WatchFile['dependencies'] {
    return [...this.#known.values()].slice(-MOST_KEPT_DEPENDENCIES);
  }

  /** `unanswered`: those for which npm gave no usable answer. `complete`: whether nothing is left to ask. */
  async known(
    npm: Npm,
    names: readonly string[],
    { now, isUsedUp }: Turn,
  ): Promise<{
    known: Map<string, KnownDependency | 'gone' | 'unanswered'>;
    unanswered: Set<string>;
    complete: boolean;
  }> {
    const missing = names.filter((name) => !this.#known.has(name)).slice(0, MOST_DEPENDENCIES);
    const unanswered = new Set<string>();
    await inTurns(missing, AT_ONCE, async (name) => {
      if (isUsedUp()) return;
      const answer = await npm.package(name);
      if (!answer || answer === 'same') return void unanswered.add(name);
      const facts = answer === 'gone' ? null : factsOf(answer.found);
      this.#known.set(name, { name, asked_at: now, facts });
    });
    const known = names.flatMap((name): [string, KnownDependency | 'gone'][] => {
      const there = this.#known.get(name);
      return there ? [[name, there.facts ?? 'gone']] : [];
    });
    return { known: new Map(known), unanswered, complete: known.length === names.length };
  }
}

/** Two people in common are not better than one, so a few names are enough. */
const factsOf = ({ first, maintainers }: NpmPackage): KnownDependency => ({
  first,
  maintainers: maintainers.slice(0, 50),
});
