import type { Listed } from './listed.ts';
import type { Dependency, NpmPackage, Version } from './npm.ts';

/**
 * What is unusual about a version, by comparing public facts. No sign proves an attack, and an attacker with patience
 * can avoid them all.
 */

/** The letters are short names for lists. `alarm`: whether a sign is one alone, or two kinds together are one. */
export const SIGNS = {
  young_dependency: { letter: 'A', alarm: 'alone' },
  new_script: { letter: 'D', alarm: 'alone' },
  not_confirmed: { letter: 'F', alarm: 'alone' },
  listed: { letter: 'H', alarm: 'alone' },
  many_versions: { letter: 'J', alarm: 'alone' },
  by_hand: { letter: 'B', alarm: 'together' },
  new_publisher: { letter: 'C', alarm: 'together' },
  other_dependency: { letter: 'G', alarm: 'together' },
  new_address: { letter: 'I', alarm: 'never' },
} as const;
export type SignName = keyof typeof SIGNS;
const KINDS = Object.keys(SIGNS) as SignName[];

export interface Sign {
  sign: SignName;
  /** Signs of the 30 days before count as well, so it can be an earlier version. */
  version: string;
  detail: Detail | null;
}
export type Detail =
  | {
      kind: 'dependency';
      name: string;
      from: Dependency['from'];
      /** Null when npm does not know it. */
      hours: number | null;
    }
  /** Nobody could look it up, because npm gave no usable answer. Whoever published it can bring that about. */
  | { kind: 'unanswered'; name: string }
  /** More new dependencies than anybody looks up. `count`: with those of the 30 days before. */
  | { kind: 'many'; count: number }
  /** How many versions came out within days. */
  | { kind: 'many_versions'; count: number }
  /** Where the list explains it. */
  | { kind: 'listed'; link: string }
  /** `another`: the versions before ran one as well. The text is only there to compare, and nobody shows it. */
  | { kind: 'script'; text: string; another: boolean }
  /** A workflow built it, but in this project, and the versions before name another one. */
  | { kind: 'elsewhere'; project: string | null }
  | { kind: 'publisher'; who: 'new_account' | 'new_workflow' | 'back_after_a_year' };

export interface Unusual {
  package: string;
  version: string;
  at: number;
  signs: Sign[];
  /** npm has removed it. Only a version on GitHub's list is still named then. */
  gone: boolean;
  /** Later versions that still bring the same dependency, or still run a script. */
  also: string[];
  /** Otherwise it is only a line in the maintainer's own list. */
  alarm: boolean;
}

export type KnownDependency = Pick<NpmPackage, 'first' | 'maintainers'>;
/**
 * What is known about each dependency. `gone`: npm does not know it. `unanswered`: npm was asked for a while and gave no
 * usable answer. Say that only while somebody is switching the watch off, because then it is a sign. In quiet times a
 * dependency without an answer is not in here.
 */
export type Known = ReadonlyMap<string, KnownDependency | 'gone' | 'unanswered'>;

const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
/** How long a sign adds to those of later versions, and how old a dependency is when it is an ordinary one. */
export const SIGN_DAYS = 30;
const YOUNG_DAYS = 7;
const AWAY_DAYS = 365;
/** Enough to see that there are more. */
const MOST_ALSO = 10;
/** Below that nobody knows yet what is usual for a package. */
const ENOUGH_VERSIONS = 5;
/**
 * New dependencies in 30 days. Otherwise one version with thousands of them makes every computer ask npm thousands of
 * times. In a year, the most in 183 well-known packages were 77.
 */
const MOST_NEW = 100;
/**
 * Versions within a week. Thousands of harmless ones could hide a bad one. Of 61 packages with very many versions, the
 * most that came out in a week were 539.
 */
const MOST_VERSIONS = 1000;
const WEEK = 7 * DAY;

/**
 * The dependencies about which npm has to be asked before `unusual` can judge the versions since then. Keep each answer
 * for some days, because the same names come at every look.
 */
export function toAsk(found: NpmPackage, since: number): string[] {
  const names = moments(found, since - SIGN_DAYS * DAY)
    .filter(({ new_in_30_days }) => new_in_30_days <= MOST_NEW)
    .flatMap(({ fresh }) => fresh.filter(({ from }) => from === 'npm').map(({ name }) => name));
  return [...new Set(names)];
}

/**
 * The versions since then that have a sign, oldest first. One of the 30 days before is among them when it is on the list,
 * at every look. `stricter`: one sign of any kind is enough, because somebody is switching the watch off.
 */
export function unusual(
  found: NpmPackage,
  known: Known,
  { since, stricter = false, listed }: { since: number; stricter?: boolean; listed?: Listed },
): Unusual[] {
  const partOf = versionsByPart(found);
  const earlier = new Earlier();
  const unusual: Unusual[] = [];
  for (const moment of moments(found, since - SIGN_DAYS * DAY)) {
    const { version } = moment;
    const own = signsOf(moment, known);
    if (own.length === 0) continue;
    const signs = [...own, ...earlier.stillCounting(version, own)];
    earlier.add(version, own);
    const same = own.flatMap((sign) => partOf.get(partIn(sign)) ?? []);
    const also = same.filter(({ at }) => at > version.at).map((later) => later.version);
    unusual.push({
      package: found.name,
      version: version.version,
      at: version.at,
      gone: false,
      signs,
      also: [...new Set(also)].slice(0, MOST_ALSO),
      alarm: stricter || isAlarm(signs),
    });
  }
  const crowded = withSigns(unusual, found, tooMany(found));
  const named = listed ? withSigns(crowded, found, signsOfList(listed)) : crowded;
  return named.filter(({ at, version }) => at >= since || listed?.has(version));
}

const signsOfList = (listed: Listed): Map<string, Sign> =>
  new Map(
    [...listed].map(([version, link]) => [
      version,
      { sign: 'listed', version, detail: { kind: 'listed', link } },
    ]),
  );

/** One for the whole week, at the first version that is one too many. A sign at each would be thousands of signs. */
function tooMany({ versions }: NpmPackage): Map<string, Sign> {
  const signs = new Map<string, Sign>();
  let last = Number.NEGATIVE_INFINITY;
  for (const [index, { version, at }] of versions.entries()) {
    const first = versions[index - MOST_VERSIONS];
    if (!first || at - first.at >= WEEK || at - last < WEEK) continue;
    last = at;
    const count = versions.filter((one) => Math.abs(one.at - at) < WEEK).length;
    signs.set(version, { sign: 'many_versions', version, detail: { kind: 'many_versions', count } });
  }
  return signs;
}

/** These need no comparison, so they also count for a new package, and say nothing about later versions. */
function withSigns(unusual: Unusual[], found: NpmPackage, signs: ReadonlyMap<string, Sign>): Unusual[] {
  const before = new Map(unusual.map((one) => [one.version, one]));
  const gone = new Set(found.gone.map(({ version }) => version));
  const named = [...found.versions, ...found.gone].flatMap(({ version, at }): Unusual[] => {
    const sign = signs.get(version);
    if (!sign) return [];
    const facts = { package: found.name, version, at, gone: gone.has(version), also: [], signs: [] };
    const other: Omit<Unusual, 'alarm'> = before.get(version) ?? facts;
    return [{ ...other, signs: [sign, ...other.signs], alarm: true }];
  });
  const there = new Set(named.map(({ version }) => version));
  return [...unusual.filter(({ version }) => !there.has(version)), ...named].sort((a, b) => a.at - b.at);
}

/** The newest sign of each kind so far, and for each part of a package, such as a dependency. */
class Earlier {
  readonly #newest = new Map<string, { sign: Sign; at: number }>();

  add({ at }: Version, signs: readonly Sign[]): void {
    for (const sign of signs) this.#newest.set(`${sign.sign} ${partIn(sign)}`, { sign, at });
  }

  /** A dependency that was taken out again says nothing about the versions after that. */
  stillCounting(version: Version, own: readonly Sign[]): Sign[] {
    const parts = ['', ...partsOf(version)];
    return KINDS.filter((kind) => !own.some(({ sign }) => sign === kind)).flatMap((kind) => {
      const [newest] = parts
        .flatMap((part) => this.#newest.get(`${kind} ${part}`) ?? [])
        .filter(({ at }) => at >= version.at - SIGN_DAYS * DAY)
        .sort((a, b) => b.at - a.at);
      return newest ? [newest.sign] : [];
    });
  }
}

function isAlarm(signs: readonly Sign[]): boolean {
  const kinds = [...new Set(signs.map(({ sign }) => sign))].map((sign) => SIGNS[sign].alarm);
  return kinds.includes('alone') || kinds.filter((alarm) => alarm === 'together').length > 1;
}

/** What a sign is about, when that is a part of the version. The other signs are about how it came to npm. */
function partIn({ detail }: Sign): string {
  if (detail?.kind === 'dependency') return `${detail.from} ${detail.name}`;
  if (detail?.kind === 'unanswered') return `npm ${detail.name}`;
  return detail?.kind === 'script' ? `script ${detail.text}` : '';
}
const partsOf = ({ brings, scripts }: Version): string[] => [
  ...brings.map(({ name, from }) => `${from} ${name}`),
  ...scripts.map((text) => `script ${text}`),
];

function versionsByPart({ versions }: NpmPackage): Map<string, Version[]> {
  const found = new Map<string, Version[]>();
  for (const version of versions)
    for (const part of partsOf(version)) {
      const there = found.get(part);
      if (there) there.push(version);
      else found.set(part, [version]);
    }
  return found;
}

/**
 * A version, and what npm had before it. All of it is noted on the way through the versions once. Whoever stole a
 * password could publish thousands, and looking back from each of them would take minutes.
 */
interface Moment {
  version: Version;
  /** The last three before it, oldest first. */
  near: Version[];
  /** The last three before it with the same first number, newest first. */
  line: Version[];
  /** The last one before it that ran the same script, for each of its scripts. */
  ran: ReadonlyMap<string, Version>;
  /** The last one before it by the same publisher. */
  same_publisher: Version | null;
  /** Whether a workflow published any before it. */
  had_workflow: boolean;
  /** The last one that is more than 30 days older, or else the first of all. */
  settled: Version | null;
  /** What no version before brought. */
  fresh: Dependency[];
  /** How many that are, with those of the 30 days before. */
  new_in_30_days: number;
}

/** All lines of a package together, so that nobody can hide in an old one or behind another tag. */
function moments({ versions }: NpmPackage, since: number): Moment[] {
  const brought = new Set<string>();
  const lastRan = new Map<string, Version>();
  const lastBy = new Map<string, Version>();
  const lines = new Map<string, Version[]>();
  const news: { at: number; count: number }[] = [];
  let [oldest, new_in_30_days, settledAt] = [0, 0, -1];
  let had_workflow = false;
  return versions.flatMap((version, index) => {
    const month = version.at - SIGN_DAYS * DAY;
    const publisher = `${version.by.kind} ${version.by.id}`;
    const line = lines.get(lineOf(version)) ?? [];
    while (versions[settledAt + 1]!.at < month) settledAt++;
    const fresh = version.brings.filter(({ key }) => !brought.has(key));
    if (index > 0) {
      news.push({ at: version.at, count: fresh.length });
      new_in_30_days += fresh.length;
    }
    while (news[oldest] && news[oldest]!.at < month) new_in_30_days -= news[oldest++]!.count;
    const moment: Moment = {
      ...{ version, line, had_workflow, fresh, new_in_30_days },
      near: versions.slice(Math.max(0, index - 3), index),
      ran: new Map(version.scripts.flatMap((text) => entryOf(lastRan, text))),
      same_publisher: lastBy.get(publisher) ?? null,
      settled: index === 0 ? null : versions[Math.max(0, settledAt)]!,
    };

    for (const { key } of version.brings) brought.add(key);
    for (const text of version.scripts) lastRan.set(text, version);
    lastBy.set(publisher, version);
    lines.set(lineOf(version), [version, ...line].slice(0, 3));
    had_workflow ||= version.by.kind === 'workflow';
    const isUsual = index >= ENOUGH_VERSIONS || version.at - versions[0]!.at >= SIGN_DAYS * DAY;
    return index > 0 && isUsual && version.at >= since ? [moment] : [];
  });
}

const entryOf = <K, V>(all: ReadonlyMap<K, V>, key: K): [K, V][] =>
  all.has(key) ? [[key, all.get(key)!]] : [];

/** The last ones before it, or null when there are fewer. */
const last = ({ near }: Moment, count: 2 | 3): Version[] | null =>
  near.length >= count ? near.slice(-count) : null;

function signsOf(moment: Moment, known: Known): Sign[] {
  const { version, near, fresh, new_in_30_days: count } = moment;
  const signs: Sign[] = [];
  const add = (sign: SignName, detail: Detail | null = null): void => {
    signs.push({ sign, version: version.version, detail });
  };
  if (count > MOST_NEW && fresh.length > 0) add('young_dependency', { kind: 'many', count });
  else
    for (const one of fresh) {
      const judged = judgeDependency(one, moment, known);
      if (judged) add(judged.sign, judged.detail);
    }
  const before = near.at(-1);
  for (const text of version.scripts)
    if (!ranBefore(text, moment))
      add('new_script', { kind: 'script', text, another: (before?.scripts.length ?? 0) > 0 });
  if (!version.confirmed && last(moment, 2)?.every(({ confirmed }) => confirmed)) add('not_confirmed');
  const outside = notItsWorkflow(moment);
  if (outside) add('by_hand', outside === 'by_hand' ? null : outside);
  const who = newPublisher(moment);
  if (who) add('new_publisher', { kind: 'publisher', who });
  if (version.new_address) add('new_address');
  return signs;
}

function judgeDependency(
  { name, from }: Dependency,
  moment: Moment,
  known: Known,
): { sign: SignName; detail: Detail } | null {
  const detail = { kind: 'dependency', name, from, hours: null } as const;
  if (from === 'elsewhere') return { sign: 'young_dependency', detail };
  // Nobody can look up a copy at npm.
  if (from === 'copy') return { sign: 'other_dependency', detail };
  const facts = known.get(name);
  if (!facts) return null;
  if (facts === 'gone') return { sign: 'young_dependency', detail };
  if (facts === 'unanswered') return { sign: 'other_dependency', detail: { kind: 'unanswered', name } };
  const age = moment.version.at - facts.first;
  if (age >= SIGN_DAYS * DAY) return null;
  return {
    sign: age < YOUNG_DAYS * DAY && !sharePeople(facts, moment) ? 'young_dependency' : 'other_dependency',
    detail: { ...detail, hours: Math.max(0, Math.floor(age / HOUR)) },
  };
}

/** Whether somebody of the project is behind the dependency. Whoever joined in the last 30 days does not count yet. */
const sharePeople = (dependency: KnownDependency, { settled }: Moment): boolean =>
  settled?.maintainers.some((name) => dependency.maintainers.includes(name)) ?? false;

/** A script from years ago must not hide a new one, and some projects have one in only a part of their versions. */
function ranBefore(script: string, { version, ran, near }: Moment): boolean {
  const earlier = ran.get(script);
  return earlier !== undefined && (near.includes(earlier) || earlier.at >= version.at - AWAY_DAYS * DAY);
}

const lineOf = ({ version }: Version): string => version.split('.', 1)[0]!;

/**
 * Published by hand after three versions from a workflow, in the package or in this line of it. Many projects publish
 * their old lines by hand, so it stays usual there while the same account does it.
 *
 * A stolen key is enough for a proof that some workflow built it: that of a project of the thief, which the version then
 * has to name as its home. A workflow that npm itself trusts cannot be brought along like that.
 */
function notItsWorkflow(moment: Moment): 'by_hand' | Detail | null {
  const { version, line } = moment;
  if (version.by.kind === 'workflow') return null;
  const [newest] = line;
  if (newest && !newest.built_by_workflow && newest.by.id === version.by.id) return null;
  const three = [last(moment, 3), line.length === 3 ? line : null].find((some) =>
    some?.every((earlier) => earlier.built_by_workflow),
  );
  if (!three) return null;
  if (!version.built_by_workflow) return 'by_hand';
  const sameHome = three.some(({ project }) => project === version.project);
  return sameHome ? null : { kind: 'elsewhere', project: version.project };
}

function newPublisher({
  version: { by, at },
  same_publisher: before,
  had_workflow,
}: Moment): Extract<Detail, { kind: 'publisher' }>['who'] | null {
  if (before) return at - before.at > AWAY_DAYS * DAY ? 'back_after_a_year' : null;
  if (by.kind === 'account') return 'new_account';
  // The first one is a good step. An attacker gains nothing by it, because by hand there would be no sign either.
  return had_workflow ? 'new_workflow' : null;
}
