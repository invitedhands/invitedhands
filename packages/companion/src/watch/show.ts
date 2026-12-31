import {
  DAYS_TO_END,
  describeGaps,
  describeLeft,
  describeMore,
  describeMove,
  describeNothing,
  describeNotYet,
  describeOff,
  describeSwitch,
  describeUnusual,
  type Gaps,
  type Notice,
  type Said,
  type SignName,
  type Unusual,
  type WatchState,
  watchState,
} from '@invitedhands/interop/watch';
import { type RepoRef, repoKey } from '@invitedhands/protocol';
import { ourProject } from '@invitedhands/protocol/versions';
import { isWatched } from './project.ts';
import { isWanted, type Watched, type WatchFile } from './store.ts';
import { ALARM_DAYS, isListed } from './versions.ts';

/** What a person gets to see. All sentences come from `interop/src/watch/words.ts`. */

const DAY = 86_400_000;
/** One hour without an answer happens to everybody. */
const SAY_SILENCE = DAY;
const SAY_MOVE = 14 * DAY;

export interface UnusualVersion extends Notice {
  name: string;
  version: string;
  at: number;
  /** Ask a maintainer "Was this you?". Not for a version on the list, because a yes would change nothing there. */
  ask: boolean;
  /** GitHub's public list names it, so nobody guesses. */
  listed: boolean;
  /** Each kind once, always in the same order. */
  signs: SignName[];
}

/** A new version of our own program, which somebody signed. `id` stands for everything that the line says. */
interface SignedVersion {
  id: string;
  version: string;
  at: number;
}

export interface Shown {
  /** Under the name that it has now. */
  project: RepoRef;
  maintainer: boolean;
  state: WatchState['state'];
  /** What this computer looks at. A maintainer sees here when one is missing. */
  packages: string[];
  /** Above everything else. */
  urgent: Said[];
  alarms: UnusualVersion[];
  /** One sign that is no alarm. Only a maintainer gets these. */
  notes: UnusualVersion[];
  /** Always empty, except for whoever publishes this program. */
  signed: SignedVersion[];
  said: string[];
  /** Ask once: "Go on watching for yourself?" */
  ask_to_go_on: boolean;
}

/** From memory, so it costs nothing and works without the internet. */
export const stateOf = ({ remembered }: Watched, now: number): WatchState => {
  const answer = watchState({ now, project: null, file: null }, remembered);
  return 'ask' in answer ? { state: 'unknown' } : answer.state;
};

/** `mine`: projects of the person that the file does not know as theirs. Those where nobody asked for a watch are in it as well, as `off`. */
export function whatToShow(
  file: WatchFile,
  mine: readonly RepoRef[],
  now: number,
  signed: readonly SignedVersion[] = [],
): Shown[] {
  const own = new Set(mine.map(repoKey));
  return file.projects.filter(isWanted).map((project) => {
    const { asked, remembered } = project;
    const names = [asked, ...(remembered ? [remembered] : [])].map(repoKey);
    const maintainer = project.mine === true || names.some((name) => own.has(name));
    const isOurs = maintainer && names.includes(repoKey(ourProject()));
    const news = signed.filter(({ id }) => !project.was_me.some(({ name }) => name === id));
    return { ...show(project, maintainer, now), signed: isOurs ? news : [] };
  });
}

function show(watched: Watched, maintainer: boolean, now: number): Omit<Shown, 'signed'> {
  const { asked, remembered, packages, was_me, moved, go_on } = watched;
  const { owner, name } = remembered ?? asked;
  const project = { owner, name };
  const state = stateOf(watched, now);
  const reader = maintainer ? 'maintainer' : 'other';
  const own = new Set(packages?.flatMap((one) => (one.own ? [one.name] : [])));
  const found = watched.at_npm
    .filter((one) => own.has(one.name))
    .flatMap((one) => one.unusual)
    .filter((one) => isListed(one) || now - one.at < ALARM_DAYS * DAY)
    .filter((one) => isListed(one) || !was_me.some((me) => isAbout(me, one)))
    .sort((a, b) => b.at - a.at);
  const versions = (some: readonly Unusual[]): UnusualVersion[] =>
    some.map((one) => ({
      ...describeUnusual(one, reader),
      ...{ name: one.package, version: one.version, at: one.at },
      ask: maintainer && !isListed(one),
      listed: isListed(one),
      signs: [...new Set(one.signs.map(({ sign }) => sign))].sort(),
    }));

  const said: string[] = [];
  const urgent: Said[] = [];
  const about = describeSwitch(state, project, reader);
  if (about && isCritical(state, maintainer)) urgent.push(about);
  else if (about && !(state.state === 'ended' && go_on !== null)) said.push(about.text);
  if (state.state === 'off' && (maintainer || watched.chosen)) said.push(describeOff(project, reader));
  if (maintainer) urgent.push(...(packages ?? []).flatMap((one) => describeLeft(one, project) ?? []));
  if (moved && now - moved.at < SAY_MOVE) said.push(describeMove(moved.from, project));
  for (const { name, more } of watched.at_npm)
    if (own.has(name) && more > 0) said.push(describeMore(name, more));
  const gaps = describeGaps(project, gapsOf(watched, own, now));
  if (isWatched(state, go_on)) said.push(...gaps);
  else if (state.state === 'unknown') said.push(...(gaps.length > 0 ? gaps : [describeNotYet(project)]));
  if (packages && own.size === 0 && isAskedAbout(watched)) said.push(describeNothing(project));

  return {
    ...{ project, maintainer, state: state.state, packages: [...own].sort(), urgent, said },
    alarms: versions(found.filter(({ alarm }) => alarm)),
    notes: maintainer ? versions(found.filter(({ alarm }) => !alarm)) : [],
    ask_to_go_on: state.state === 'ended' && go_on === null,
  };
}

/** What this computer did not see of a project, and since when. */
function gapsOf(watched: Watched, own: ReadonlySet<string>, now: number): Gaps {
  const { looked_at, silent, at_npm, packages_since } = watched;
  const looked = looked_at ?? now;
  const isLong = (since: number, until: number): boolean => until - since >= SAY_SILENCE;
  // Of a package that npm never told anything about, nobody knows whether it belongs to the project.
  const strangers = new Set(at_npm.flatMap(({ name }) => (own.has(name) ? [] : [name])));
  const unanswered = silent.npm.filter(({ name, brought_by }) =>
    brought_by === null ? !strangers.has(name) : own.has(brought_by),
  );
  // More packages than one round has time for.
  const waiting = at_npm
    .filter(({ name }) => own.has(name) && !unanswered.some((one) => one.name === name))
    .map(({ name, asked_at }) => ({ name, brought_by: null, since: asked_at }));
  return {
    looked: isLong(looked, now) ? looked : null,
    github: silent.github !== null && isLong(silent.github, looked) ? silent.github : null,
    npm: [...unanswered, ...waiting].filter(({ since }) => isLong(since, looked)),
    // After that, a package that left would not be watched any more.
    packages: packages_since !== null && now - packages_since < DAYS_TO_END * DAY ? packages_since : null,
  };
}

/** Whether npm answered about every name in the files. */
function isAskedAbout({ packages, at_npm, not_at_npm }: Watched): boolean {
  const known = new Set([...at_npm, ...not_at_npm].map(({ name }) => name));
  return (packages ?? []).every(({ name }) => known.has(name));
}

const isAbout = (me: { name: string; version: string }, one: Unusual): boolean =>
  me.name === one.package && me.version === one.version;

const isCritical = (state: WatchState, maintainer: boolean): boolean =>
  (state.state === 'lost' && state.why === 'another') ||
  (maintainer && (state.state === 'ending' || (state.state === 'on' && state.unrest !== null)));
