import { createHash } from 'node:crypto';
import { asCode, dayOf, emergency, howToAvoid } from '@invitedhands/interop/watch';
import { PRODUCT, type RepoRef, repoKey } from '@invitedhands/protocol';
import { ourProject } from '@invitedhands/protocol/versions';
import { Timer } from '../background/timer.ts';
import type { Context } from '../context.ts';
import { saidYes } from '../flow/setup.ts';
import { WAIT_DAYS } from '../program/lines.ts';
import { nameInRow } from '../repositories.ts';
import { StateError } from '../state/files.ts';
import { plural } from '../terminal.ts';
import { isOn, looksByItself, shownFor, shownHere, watchStore } from './here.ts';
import type { Shown, UnusualVersion } from './show.ts';
import { isAsked } from './store.ts';

/** What the watch says, in the same words for a terminal, an assistant and a page. */

const { bin } = PRODUCT;

/** One thing to read. */
export interface Item {
  project: RepoRef;
  kind: 'critical' | 'signed' | 'version' | 'go_on' | 'news';
  /** Belongs above everything else, wherever somebody looks first. */
  warns: boolean;
  lines: string[];
  link: string | null;
  /** "Was this you?" Only for a maintainer. */
  ask: boolean;
  /** What a yes is about. Null when it is not about one version. */
  version: Pick<UnusualVersion, 'name' | 'version' | 'listed' | 'signs'> | null;
}

/**
 * Stays the same as long as it says the same. The same version can look unusual today and stand on the list of malicious
 * ones tomorrow. Whoever read the first has not read the second.
 */
export const idOf = ({ project, kind, warns, version, lines }: Item): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        ...[repoKey(project), kind],
        version ? [version.name, version.version, warns, version.listed, version.signs] : lines,
      ]),
    )
    .digest('hex')
    .slice(0, 16);

/** After "That was me". Only about what warned others as well. */
export const toAvoid = ({ warns, version }: Item): string[] =>
  warns && version ? howToAvoid(version.signs) : [];

/** The most important first, over all projects. */
export function itemsOf(all: readonly Shown[]): Item[] {
  const items = all.flatMap(({ project, urgent, signed, alarms, notes, said, ask_to_go_on }): Item[] => {
    const plain = { project, warns: false, link: null, ask: false, version: null };
    const about = (version: UnusualVersion, warns: boolean): Item => ({
      ...{ project, kind: 'version', warns, version, ask: version.ask, link: version.link },
      lines: [version.title, ...version.reasons, ...(version.advice ? [version.advice] : [])],
    });
    return [
      ...urgent.map(
        ({ text, ask }): Item => ({ ...plain, kind: 'critical', warns: true, ask, lines: [text] }),
      ),
      ...signed.map(
        ({ id, version, at }): Item => ({
          ...{ ...plain, kind: 'signed', warns: true, ask: true },
          lines: [
            `Version ${version} of ${PRODUCT.name} was signed. This computer saw it on ${dayOf(at)}.`,
            `${WAIT_DAYS} days after they saw it, the computers of volunteers take it by themselves.`,
          ],
          version: { name: id, version, listed: false, signs: [] },
        }),
      ),
      ...alarms.map((version) => about(version, true)),
      ...notes.map((version) => about(version, false)),
      ...(ask_to_go_on ? [{ ...plain, kind: 'go_on' as const, lines: said.slice(0, 1) }] : []),
      ...said.slice(ask_to_go_on ? 1 : 0).map((text) => ({ ...plain, kind: 'news' as const, lines: [text] })),
    ];
  });
  const place = ({ kind, warns, version }: Item): number =>
    kind === 'critical' ? 0 : kind === 'signed' || version?.listed ? 1 : warns ? 2 : version ? 3 : 4;
  return items.sort((a, b) => place(a) - place(b));
}

const isWatchedNow = ({ state }: Shown): boolean => ['on', 'ending', 'lost'].includes(state);

// ---------------------------------------------------------------- at a terminal

const STATE: Record<Shown['state'], string> = {
  on: 'watched',
  ending: 'watched for some days more',
  lost: 'watched, but it cannot be seen any more',
  ended: 'not watched any more',
  off: 'not watched',
  unknown: 'not looked at yet',
};

const full = ({ project, lines, link, ask }: Item): string[] => [
  `  ${lines[0]}`,
  ...lines.slice(1).map((line) => `    ${line}`),
  ...(link ? [`    ${link}`] : []),
  ...(ask
    ? [`    If that was not you, every hour counts: ${bin} emergency ${project.owner}/${project.name}`]
    : []),
];

/** Everything about one project. */
function projectLines(shown: Shown): string[] {
  const { project, maintainer, state } = shown;
  const items = itemsOf([shown]);
  const quiet = state === 'on' && items.length === 0 ? ', nothing unusual in the last seven days' : '';
  return [
    `${project.owner}/${project.name}${maintainer ? ', your project' : ''}: ${STATE[state]}${quiet}`,
    ...items.flatMap(full),
    ...(packagesText(shown) ?? []).map((line) => `  ${line}`),
  ];
}

/** Null when there is nothing that a maintainer could compare. */
export const packagesText = ({ maintainer, packages }: Shown): string[] | null =>
  maintainer && packages.length > 0
    ? [
        `Packages that are watched: ${packages.map(asCode).join(', ')}`,
        'Is one missing? Then its name is not in the files of the project, and nobody watches it.',
      ]
    : null;

export function allLines(all: readonly Shown[]): string[] {
  const isLeftOut = ({ state, maintainer, said }: Shown): boolean =>
    state === 'off' && !maintainer && said.length === 0;
  const shown = all.filter((one) => !isLeftOut(one));
  const others = all.length - shown.length;
  const first = (one: Shown): number => (itemsOf([one]).some(({ warns }) => warns) ? 0 : 1);
  return [
    ...shown.sort((a, b) => first(a) - first(b)).flatMap((one) => [...projectLines(one), '']),
    ...(others > 0
      ? [
          `${plural(others, 'project')} that you help ${others === 1 ? 'has' : 'have'} not switched the watch on, so nobody looks at the versions there.`,
        ]
      : []),
  ];
}

export function whenItLooks(ctx: Context): string {
  const config = ctx.configs.load();
  const helps = config !== null && saidYes(config);
  if (!helps && !looksByItself(ctx))
    return 'This computer does not look by itself. It looks when you ask it to.';
  if (new Timer(ctx).on) return 'This computer looks once an hour by itself.';
  const again = helps ? 'schedule on' : 'watch <owner/name>';
  return `The entry in the timer is missing, so this computer looks only when you ask it to. To add it again: ${bin} ${again}`;
}

/** What a person reads who takes back the yes to jobs. Nothing for somebody who never asked for the watch. */
export function watchAfterJobs(ctx: Context): string[] {
  try {
    if (!isOn(ctx) || !watchStore(ctx).load().projects.some(isAsked)) return [];
    return [`The watch for unusual versions stays. ${whenItLooks(ctx)}`];
  } catch {
    // The screens of the watch say when its file is damaged. Here, the yes to jobs is what matters.
    return [];
  }
}

/** Above everything else in `status` and `inbox`. An assistant that types there learns no more than from its tools. */
export function warningLines(ctx: Context): string[] {
  if (!isOn(ctx)) return [];
  if (!ctx.attended) {
    const lines = warningsForModel(ctx);
    return lines.length > 0 ? [...lines, ''] : [];
  }
  try {
    const items = itemsOf(shownHere(ctx)).filter(({ warns }) => warns);
    return items.length === 0
      ? []
      : ['Read this first:', ...items.flatMap(full), `  To answer, or to see all of it: ${bin} watch`, ''];
  } catch (error) {
    if (error instanceof StateError) return [error.message, ''];
    throw error;
  }
}

// ---------------------------------------------------------------- for a model

/** The same as `allLines` where no person sits. The person chose the names of the projects, or helps them. */
export function linesForModel(ctx: Context, all: readonly Shown[]): string[] {
  const states = all.map(
    ({ project, maintainer, state }) =>
      `${nameInRow(project)}${maintainer ? ', your project' : ''}: ${STATE[state]}`,
  );
  const warnings = warningsForModel(ctx);
  return [...warnings, ...(warnings.length > 0 ? [''] : []), ...states, ''];
}

const TO_READ = `The person reads all of it in a form, which show_warnings opens, or in a terminal of their own: ${bin} watch`;
const WAS_READ = 'The person has read that already. Do not bring it up again, but keep it in mind.';

const forModel = ({ project, kind, version, ask }: Item): string => {
  const name = nameInRow(project);
  if (kind === 'signed')
    return `Somebody signed a new version of ${name}, and the person has to say whether it was them.`;
  if (kind === 'critical')
    return `There is a warning about ${name} that has to be read now. Somebody may have taken over an account.`;
  if (version?.listed)
    return `A version from ${name} is on GitHub's list of malicious versions. Read which one before you install anything from there.`;
  return ask
    ? `A new version from ${name} looks unusual, and the person has to say whether it was them. If not, every hour counts.`
    : `A new version from ${name} looks unusual. This can be a false alarm. Wait some days with it.`;
};

/** A stranger chooses the name of a package, and could write an order into it. So none of them is in here. */
export function warningsForModel(ctx: Context): string[] {
  if (!isOn(ctx)) return [];
  try {
    const found = itemsOf(shownHere(ctx)).filter(({ warns }) => warns);
    const lines = [...new Set(found.map(forModel))];
    if (lines.length === 0) return [];
    const { read } = watchStore(ctx).load();
    return [...lines, found.every((item) => read.includes(idOf(item))) ? WAS_READ : TO_READ];
  } catch (error) {
    if (!(error instanceof StateError)) throw error;
    return [
      `This computer watches no project at the moment, because its own file about that cannot be read. To see where it is: ${bin} watch`,
    ];
  }
}

/** One line about the rest. A watch that saw nothing must not look like one that found nothing. */
export function quietLine(ctx: Context): string[] {
  if (!isOn(ctx)) return [];
  try {
    const shown = shownHere(ctx).filter((one) => isWatchedNow(one) || one.said.length > 0);
    if (shown.length === 0) return [];
    const news = shown.some(({ said }) => said.length > 0) ? ' There is something to read about that.' : '';
    return [
      `It watches ${plural(shown.filter(isWatchedNow).length, 'project')} for unusual versions.${news}`,
    ];
  } catch {
    // Said above everything else.
    return [];
  }
}

// ---------------------------------------------------------------- when an account was taken over

/**
 * Works without the internet, and also when nothing is known here. `about`: what somebody said no to. Without a
 * context it names no package, for a model.
 */
export function stepsFor(ctx: Context | null, repo: RepoRef | null, about: Item | null = null): Steps {
  if (repo === null) return emergency();
  const all = stepsWithNames(ctx, repo, about);
  return repoKey(repo) === repoKey(ourProject()) ? [all[0]!, END_KEY, ...all.slice(1)] : all;
}

type Steps = ReturnType<typeof emergency>;

/** Only for whoever publishes this program. Every computer that has it believes this key. */
const END_KEY: Steps[number] = {
  title: 'End the key for new versions',
  lines: [
    'Put in the USB stick with the key, or go to the computer where it lies, and take the four lines on paper.',
    'Open a terminal in the folder of the key: invitedhands-publisher on the stick, or .invitedhands-publisher in the home folder.',
  ],
  commands: ['node publisher.mjs end-key'],
  links: [],
};

function stepsWithNames(ctx: Context | null, repo: RepoRef, about: Item | null): Steps {
  if (ctx === null) return emergency(repo);
  const known = about?.kind === 'version' && about.version ? [about.version.name] : [];
  try {
    const shown = shownFor(ctx, repo);
    // The commands name the first one, so the one with a warning belongs there.
    known.push(...[...(shown?.alarms ?? []), ...(shown?.notes ?? [])].map(({ name }) => name));
    known.push(...(shown?.packages ?? []));
  } catch {
    // The steps matter more than the names in them.
  }
  const packages = [...new Set(known)];
  return packages.length > 0 ? emergency(repo, packages) : emergency(repo);
}

export const stepLines = (steps: Steps): string[] =>
  steps.flatMap(({ title, lines, commands, links }, index) => [
    `${index + 1}. ${title}`,
    ...lines.map((line) => `   ${line}`),
    ...commands.map((command) => `     ${command}`),
    ...links.map(({ label, address }) => `   ${label}: ${address}`),
    '',
  ]);
