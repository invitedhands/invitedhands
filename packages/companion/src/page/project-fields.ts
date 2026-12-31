import type { Policy } from '@invitedhands/protocol';
import { repositoryOf } from '../discovery/scan.ts';
import { infoOf, type Setting } from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import type { Tests } from '../maintainer/basics.ts';
import type { Listed, ProjectSetup } from '../maintainer/project.ts';
import { isSwitch, TEST_PLAN, typeToSwitchOff, usualOf, valueText, WATCH_OFF } from '../maintainer/words.ts';
import type { PolicyProblem } from '../policy/check.ts';
import type { Choice } from '../terminal.ts';
import type { Place } from './app.ts';
import type { Fields } from './fields.ts';
import { type Html, html } from './html.ts';
import { button } from './views.ts';

/** The fields of the forms for a policy: their names, what stands in them, and how an answer is read. */

/** Shown in the "more" part of the form, for people who want to say more than the first questions ask. */
export const MORE: Setting[] = [
  'instructions.general',
  'instructions.bugfix',
  'instructions.tests',
  'instructions.documentation',
  'instructions.improvement',
  'instructions.reviews',
  'guidelines',
  'review_checklist.correctness',
  'review_checklist.security',
  'cra',
  'watch',
  'quality.security_reviewers',
  'quality.trusted_reviewers',
  'quality.final_checks',
  'quality.own_checks_after_days',
  'quality.suggest_restart_after',
  'quality.ask_me_after',
  'volunteers.only',
  ...TEST_PLAN,
  'tasks.eligible_labels',
  'tasks.excluded_labels',
  'tasks.type_labels.bugfix',
  'tasks.type_labels.tests',
  'tasks.type_labels.documentation',
  'tasks.type_labels.improvement',
  'submission.titles.bugfix',
  'submission.titles.tests',
  'submission.titles.documentation',
  'submission.titles.improvement',
  'submission.credit',
  'submission.sign_off',
  'submission.max_pull_requests_per_week',
  'checks.max_per_week',
  'changes.protected_paths',
  'changes.allowed_paths',
  'changes.max_files',
  'changes.max_diff_lines',
  'invitation.message',
  'invitation.suggested_share_percent',
];
export const TERMS: Setting[] = [
  'invitation.condition.terms',
  'invitation.condition.contributions_per_month',
  'invitation.condition.applies_to',
  'invitation.condition.alternative_url',
];

export const MORE_AND_TERMS = [...MORE, ...TERMS];

/** The two checks that a maintainer can give to people they name, and the field with the names for each. */
export const NAMES = { last_look: 'last_names', security: 'security_names' } as const;
export const TRUSTED = 'quality.trusted_reviewers';
/** More of an existing file or of an assistant are shown as well. */
export const FIRST_PLACES = 3;
/** Texts of the maintainer. Everything else with several lines is a list. */
export const PROSE: readonly Setting[] = ['about.purpose', 'about.threats'];
export const placeField = (index: number): string => `place-${index + 1}`;

export const asTyped = (setting: Setting, value: string): string =>
  infoOf(setting).form === 'lines' ? valueText(setting, value) : value;
export const valuesOf = (setup: ProjectSetup, setting: Setting): string[] =>
  setup.counted()[setting]?.map(({ value }) => value) ?? [];
/** A switch shows what applies, also when the file does not say it. */
export const shownText = (setup: ProjectSetup, setting: Setting): string =>
  (isSwitch(setting) ? [valuesOf(setup, setting)[0] ?? usualOf(setting)] : valuesOf(setup, setting))
    .map((value) => asTyped(setting, value))
    .join('\n')
    .trim();

export const shownNow = (setup: ProjectSetup, settings: readonly Setting[]): Map<Setting, string> =>
  new Map(settings.map((setting) => [setting, shownText(setup, setting)]));

/** The answer that fits what is there now. */
export function testsNow(setup: ProjectSetup): Tests {
  const profile = valuesOf(setup, 'quality.test_profile')[0] ?? 'docs-only';
  if (profile !== 'custom') return profile as Tests;
  const found = setup.foundTests?.['test_plan.tests']?.map(({ value }) => value).join('\n');
  return found !== undefined && found === valuesOf(setup, 'test_plan.tests').join('\n') ? 'found' : 'own';
}

export interface Shown {
  /** Says so next to the answer that is chosen. */
  recommend?: boolean;
  /** Shown only with the answers that it belongs to. */
  only?: 'if-tests' | 'if-sent' | 'if-checks';
  about?: string;
}

/** One question with its answers. The recommended or current one is chosen already. */
export const pick = (
  name: string,
  legend: string,
  choices: Choice<string | null>[],
  chosen: string | null | undefined,
  { recommend, only, about }: Shown = {},
): Html =>
  html`<fieldset${only ? html` class="${only}"` : null}><legend>${legend}</legend>${about ? html`<p class="hint">${about}</p>` : null}${choices.map(
    ({ value, label, hint }) =>
      html`<label class="choice"><input type="radio" name="${name}" value="${value ?? ''}" required${value === chosen ? html` checked` : null}> ${label}${recommend && value === chosen ? ' (recommended)' : null}${hint ? html`<br><span class="hint">${hint}</span>` : null}</label>`,
  )}</fieldset>`;

export const tick = (name: string, checked: boolean, label: Html | string): Html =>
  html`<label class="choice"><input type="checkbox" name="${name}" value="yes"${checked ? html` checked` : null}> ${label}</label>`;
/** A question with several answers. Each one is a field of its own, such as `want-work`. */
export const several = <T extends string>(
  prefix: string,
  legend: string,
  choices: Choice<T>[],
  chosen: readonly T[],
): Html =>
  html`<fieldset><legend>${legend}</legend>${choices.map(({ value, label, hint }) => tick(`${prefix}-${value}`, chosen.includes(value), hint ? html`${label}<br><span class="hint">${hint}</span>` : label))}</fieldset>`;
export const ticked = <T extends string>(fields: Fields, prefix: string, choices: Choice<T>[]): T[] =>
  choices.flatMap(({ value }) => (fields.get(`${prefix}-${value}`) === 'yes' ? [value] : []));

export const chosenFrom = <T extends string | null>(
  fields: Fields,
  name: string,
  choices: Choice<T>[],
): T => {
  const found = choices.find(({ value }) => (value ?? '') === fields.get(name));
  if (found) return found.value;
  throw new CliError(EXIT.usage, 'Please answer each question. Nothing was changed.');
};

/** Names of fields on the review. The server looks for the names it expects and never reads one apart. */
export const decisionField = (setting: string, value: string): string => `yes:${setting}:${value}`;
export const answerField = (ask: string): string => `answer:${ask}`;
export const takeField = ({ setting, entry }: Listed): string => `take:${setting}:${entry.value}`;
export const TAKE_ALL = 'take-idea';

export const OWN_COMMANDS: Setting[] = [
  'test_plan.image',
  'test_plan.tests',
  'test_plan.prepare',
  'test_plan.checks',
];

export interface Typed {
  value: string;
  problem: string;
}

/** What a view needs beside the setup: where it stands, and what the person typed. */
export interface Desk {
  place: Place;
  notice: string[];
  /** What the person typed and what is wrong with it, by the name of the field. */
  typed: ReadonlyMap<string, Typed>;
  /** The whole file as the person typed it, when it does not work. */
  text: { value: string; problems: PolicyProblem[] } | null;
  /** What the last try of the tests said. */
  tried: string[] | null;
  /** They have pressed something already. */
  begun: boolean;
  /** Their name at GitHub, if this computer knows it. */
  login: () => string;
  /** What this policy brings to an end. */
  ends: (next: Policy) => Promise<string[]>;
}

export const SWITCH_OFF = 'switch_off';
export const projectName = (setup: ProjectSetup): string => {
  const repo = repositoryOf(setup.folder);
  return repo ? `${repo.owner}/${repo.name}` : setup.name;
};
/** Stands right above the button that would do it. */
export const switchOff = (setup: ProjectSetup): Html | null =>
  setup.endsWatch
    ? html`<fieldset class="critical"><legend>This switches off the warning about unusual versions</legend>${WATCH_OFF.map((line) => html`<p>${line}</p>`)}<label class="field">${typeToSwitchOff(projectName(setup))}<input name="${SWITCH_OFF}" autocomplete="off"></label></fieldset>`
    : null;
/** Not the first button, because the Enter key presses that one. */
export const keepWatch = (setup: ProjectSetup): Html | null =>
  setup.endsWatch ? button('Leave the warning on', 'keep', 'watch') : null;

/** An image that an AI suggests. Its own words say that it is looked up as well, so that needs no second mark. */
export const imageIdea = (setup: ProjectSetup): string | undefined =>
  setup.waiting('idea').find(({ setting }) => setting === 'test_plan.image')?.entry.value;
