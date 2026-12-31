import type { RepoRef } from '@invitedhands/protocol';
import type { WatchedPackage } from './packages.ts';
import { DAY, type Sign, type SignName, type Unusual } from './signs.ts';
import { DAYS_TO_END, type WatchState } from './switch.ts';

/** All sentences of the watch. Names in them are text of strangers, so they are shown as code and cut. */

const MOST_LETTERS = 60;
export function asCode(text: string): string {
  const clean = text.replace(/[^\w@/.~+-]/g, '');
  return `\`${clean.length > MOST_LETTERS ? `${clean.slice(0, MOST_LETTERS)}…` : clean}\``;
}

const count = (number: number, one: string): string => `${number} ${one}${number === 1 ? '' : 's'}`;
/** By the clock of the computer that shows it: `3 March`. */
export const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });

const MOST_SIGNS = 5;
const PUBLISHERS = {
  new_account: 'It was published by an account that never published this package before.',
  new_workflow: 'It was published by a workflow that never published this package before.',
  back_after_a_year: 'It was published by an account that had not published this package for over a year.',
};

type Reader = 'maintainer' | 'other';

export function explainSign({ sign, detail }: Sign, reader: Reader = 'other'): string {
  // Whoever publishes with a workflow and once by hand is new there, too, and would think of a stranger.
  if (detail?.kind === 'publisher' && detail.who === 'new_account' && reader === 'maintainer')
    return 'It was published by an account that never published this package before. That can be your own one.';
  if (detail?.kind === 'publisher') return PUBLISHERS[detail.who];
  if (detail?.kind === 'listed') return "It is on GitHub's list of malicious versions.";
  if (detail?.kind === 'unanswered')
    return `It brings ${asCode(detail.name)}, and npm gives this computer no usable answer about that one.`;
  if (detail?.kind === 'many')
    return `It and the versions of the 30 days before bring ${detail.count} new packages, too many to look up.`;
  if (detail?.kind === 'many_versions')
    return `It is one of ${detail.count} versions that came out within a few days, too many to look through.`;
  if (detail?.kind === 'script')
    return detail.another
      ? 'It runs another script than before when it is installed.'
      : 'It runs a script when it is installed, and the version before it did not.';
  if (detail?.kind === 'elsewhere')
    return `It was built in ${detail.project ? asCode(detail.project) : 'another project'}, and the versions before it were not.`;
  if (detail) {
    const name = asCode(detail.name);
    if (detail.from === 'elsewhere') return `It brings ${name} from an address outside of npm.`;
    if (detail.from === 'copy') return `It brings its own copy of ${name}, which nobody can look up at npm.`;
    if (detail.hours === null) return `It brings ${name}, which npm does not know.`;
    const age = detail.hours < 48 ? count(detail.hours, 'hour') : count(Math.floor(detail.hours / 24), 'day');
    return `It brings ${name}, which was first published ${age} before.`;
  }
  if (sign === 'not_confirmed')
    return 'A person confirmed the versions before it with a second factor, and nobody confirmed this one.';
  if (sign === 'new_address')
    return 'Somebody who may publish it has another email address at npm than before.';
  return "It was published by hand. The versions before it came from the project's workflow.";
}

export interface Notice {
  title: string;
  reasons: string[];
  /** Null for a maintainer, who is asked "Was this you?" instead. */
  advice: string | null;
  link: string;
}

/** It never says "hacked", and it names only what everybody can look up. */
export function describeUnusual(
  { package: name, version, gone, signs: all, also, alarm }: Unusual,
  reader: Reader = 'other',
): Notice {
  const listed = all.flatMap(({ detail }) => (detail?.kind === 'listed' ? detail.link : []))[0];
  const signs = all.filter(({ sign }) => sign !== 'listed');
  const sentences = signs.map((sign) => {
    const words = explainSign(sign, reader);
    return sign.version === version ? words : `About ${asCode(sign.version)}, a few days before: ${words}`;
  });
  // Two new scripts are one sentence.
  const different = [...new Set(sentences)];
  const reasons = different.slice(0, MOST_SIGNS);
  if (different.length > MOST_SIGNS)
    reasons.push(`And ${count(different.length - MOST_SIGNS, 'more sign')}.`);
  if (also.length > 0)
    reasons.push(
      `The same is in ${also.slice(0, 3).map(asCode).join(', ')}${also.length > 3 ? ' and later ones' : ''}.`,
    );
  if (listed)
    return {
      title: `${asCode(name)} ${asCode(version)} is on GitHub's list of malicious versions.`,
      reasons,
      advice: `${gone ? 'npm has removed it.' : 'Do not install it.'} If you installed it before, read there what it does.`,
      link: listed,
    };
  return {
    title: `${asCode(name)} ${asCode(version)} looks unusual.`,
    reasons,
    advice:
      alarm && reader === 'other' ? 'Wait a few days with this version. This can be a false alarm.' : null,
    link: `https://www.npmjs.com/package/${name}/v/${encodeURIComponent(version)}`,
  };
}

/** The other signs are no alarm alone, or nothing can be done about them. */
const AVOID: Partial<Record<SignName, string>> = {
  young_dependency: 'Wait 7 days before you use a package that is new.',
  new_script:
    'Work without a script that runs when somebody installs the package. Each new or changed one brings this warning once.',
  not_confirmed: 'Confirm every version at npm with your second factor, also those of your old lines.',
  many_versions: 'Publish fewer versions for trying something out.',
  by_hand: "Publish every version through the project's workflow.",
};

/** For a maintainer who said "That was me": what keeps others from being warned the next time. */
export function howToAvoid(signs: readonly SignName[]): string[] {
  const how = signs.flatMap((sign) => AVOID[sign] ?? []);
  const others =
    'Your yes counts on this computer only. Others who watch the project still get the warning for a few days.';
  return how.length > 0 ? [others, `To avoid it the next time: ${how.join(' ')}`] : [];
}

export interface Said {
  text: string;
  /** Somebody else may have done it. So a maintainer is asked "Was this you?", and shown what to do if it was not. */
  ask: boolean;
}
const said = (text: string, ask = false): Said => ({ text, ask });

/** For the maintainers of the project, and in quieter words for everybody else. Null when there is nothing to say. */
export function describeSwitch(state: WatchState, { owner, name }: RepoRef, reader: Reader): Said | null {
  const project = asCode(`${owner}/${name}`);
  const maintainer = reader === 'maintainer';
  if (state.state === 'ending') {
    if (!maintainer && !state.tell) return null;
    const { times, since } = state.unrest;
    const often = times > 1 ? ` It was switched off ${times} times since ${dayOf(since)}.` : '';
    return maintainer
      ? said(
          `CRITICAL: somebody switched off the watch for ${project} on ${dayOf(state.until - DAYS_TO_END * DAY)}. It stays on until ${dayOf(state.until)}.${often} If that was not you, your account may have been taken over.`,
          true,
        )
      : said(
          `The watch for ${project} ends on ${dayOf(state.until)}.${often} Until then one unusual sign is enough for an alarm.`,
        );
  }
  if (state.state === 'on' && state.unrest) {
    const { times, since } = state.unrest;
    if (!maintainer && times < 2) return null;
    const again = `The watch for ${project} is on again. It was switched off ${count(times, 'time')} since ${dayOf(since)}.`;
    return maintainer
      ? said(again, true)
      : said(`${again} For 14 days one unusual sign is enough for an alarm.`);
  }
  if (state.state === 'lost')
    return said(
      state.why === 'another'
        ? `CRITICAL: ${project} is not the project that you watched. Another one has its name now. Its packages stay watched until ${dayOf(state.until)}.`
        : `The project ${project} can no longer be seen. Its packages stay watched until ${dayOf(state.until)}.`,
    );
  return state.state === 'ended'
    ? said(`The watch for ${project} has ended. Go on watching for yourself?`)
    : null;
}

/** GitHub leads to the new place, and the watch goes on there. */
export function describeMove(from: RepoRef, to: RepoRef): string {
  const [before, now] = [from, to].map(({ owner, name }) => asCode(`${owner}/${name}`));
  return `The project ${before} is at ${now} now. The watch goes on there.`;
}

/** Without this sentence, a project that nobody looks at would seem to be a quiet one. */
export const describeOff = ({ owner, name }: RepoRef, reader: Reader): string =>
  reader === 'maintainer'
    ? `The watch for ${asCode(`${owner}/${name}`)} is off, so nobody looks at its new versions. You switch it on in your policy.`
    : `The maintainers of ${asCode(`${owner}/${name}`)} have not switched the watch on, so nobody looks at its new versions. This computer looks once a day whether they have.`;

/** The project asks for the watch, and there is nothing to look at. That must not look like "all is well". */
export const describeNothing = ({ owner, name }: RepoRef): string =>
  `The watch for ${asCode(`${owner}/${name}`)} is on, but this computer found no package of it at npm. Other places are not looked at yet.`;

/** When there are more alarms than anybody would read one by one. */
export const describeMore = (name: string, more: number): string =>
  `${count(more, 'more version')} of ${asCode(name)} ${more === 1 ? 'looks' : 'look'} unusual. Wait with every version of the last days.`;

/** Before the first answer. An empty list would look like "all is well". */
export const describeNotYet = ({ owner, name }: RepoRef): string =>
  `This computer has not looked at ${asCode(`${owner}/${name}`)} yet, so nothing is known about it here.`;

/** Since when something about a project was not seen. */
export interface Gaps {
  /** Nobody looked at the project at all. */
  looked: number | null;
  github: number | null;
  /** `brought_by`: the package of the project that brings it. Null for those of the project itself. */
  npm: readonly { name: string; brought_by: string | null; since: number }[];
  /** What left the project before that time is not known here. */
  packages: number | null;
}

/** Whoever sees nothing must not say that nothing happened. */
export function describeGaps({ owner, name }: RepoRef, { looked, github, npm, packages }: Gaps): string[] {
  const project = asCode(`${owner}/${name}`);
  const lines: string[] = [];
  if (looked !== null)
    lines.push(
      `This computer has not looked at ${project} since ${dayOf(looked)}. What happened after that is not in this list.`,
    );
  if (github !== null)
    lines.push(
      `GitHub has given this computer no usable answer about ${project} since ${dayOf(github)}. Until it does, nobody here sees whether the watch is switched off.`,
    );
  const oldest = [...npm].sort((a, b) => a.since - b.since);
  const others = (some: readonly unknown[]): string =>
    some.length > 1 ? ` and ${count(some.length - 1, 'other package')}` : '';
  const own = oldest.filter(({ brought_by }) => brought_by === null);
  if (own[0])
    lines.push(
      `This computer could not look at ${asCode(own[0].name)}${others(own)} at npm since ${dayOf(own[0].since)}. Until it can, nobody here sees new versions.`,
    );
  const brought = oldest.filter(({ brought_by }) => brought_by !== null);
  if (brought[0])
    lines.push(
      `A version of ${asCode(brought[0].brought_by ?? '')} brings ${asCode(brought[0].name)}${others(brought)}, and npm has given this computer no usable answer about that since ${dayOf(brought[0].since)}. Wait with this version.`,
    );
  if (packages !== null)
    lines.push(
      `${project} was changed so often that this computer knows its packages only since ${dayOf(packages)}. If one left the project before that, it is not watched here.`,
    );
  return lines;
}

/** For the maintainers of the project. Null when it is still among the files, or was never a package of theirs. */
export function describeLeft({ name, left_on, own }: WatchedPackage, project: RepoRef): Said | null {
  if (left_on === null || !own) return null;
  const until = dayOf(left_on + DAYS_TO_END * DAY);
  return said(
    `Going by its files, ${asCode(`${project.owner}/${project.name}`)} does not publish the package ${asCode(name)} any more. This computer noticed that on ${dayOf(left_on)}, and watches it until ${until}.`,
    true,
  );
}
