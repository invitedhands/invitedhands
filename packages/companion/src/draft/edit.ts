import { PolicySchema } from '@invitedhands/protocol';
import type { z } from 'zod';
import { imageName } from './image.ts';
import { defaultOf, infoOf, SETTING_NAMES, type Setting } from './settings.ts';
import { INSTALL_WITH, missingIn } from './tools.ts';
import type { Decision, Edited, Entry, PolicyDraft, ResolvedImage } from './types.ts';
import { simpleCommands } from './words.ts';

/** Changes to a draft. A draft is never changed in place, so a page can go back to an earlier one. */

const PLAN_SETTINGS = [
  'test_plan.image',
  'test_plan.prepare',
  'test_plan.tests',
  'test_plan.checks',
  'test_plan.timeout_minutes',
] as const;
/** How a project is tested. */
const TEST_SETTINGS: readonly Setting[] = ['quality.test_profile', ...PLAN_SETTINGS];
/** So many lines may a policy file have for protected paths. */
export const MAX_PROTECTED = 100;
const DIGEST = /@sha256:[0-9a-f]{64}$/;

export const valuesOf = (draft: PolicyDraft, setting: Setting): string[] =>
  draft[setting]?.map(({ value }) => value) ?? defaultOf(setting);

/** Otherwise the tests that the project itself runs on a pull request are enough for the maintainer. */
const volunteersTest = (draft: PolicyDraft): boolean =>
  valuesOf(draft, 'quality.require_independent_test_run')[0] !== 'false';

export function withEntries(draft: PolicyDraft, setting: Setting, entries: readonly Entry[]): PolicyDraft {
  const { [setting]: _, ...rest } = draft;
  return entries.length > 0 ? { ...rest, [setting]: entries } : rest;
}

function written(setting: Setting, value: string): unknown {
  const { holds } = infoOf(setting);
  if (holds === 'yes_no') return value === 'true' ? true : value === 'false' ? false : value;
  // Only plain numbers, so that "1e3" or "" stay text and are refused with a reason.
  return holds === 'number' && /^\d{1,9}$/.test(value) ? Number(value) : value;
}

/** The draft in the shape of the policy format. It can still be incomplete. */
export function toPolicy(draft: PolicyDraft): Record<string, unknown> {
  const policy: Record<string, unknown> = { version: 1, enabled: true };
  for (const setting of SETTING_NAMES) {
    const entries = draft[setting];
    if (!entries || entries.length === 0) continue;
    const values = entries.map(({ value }) => written(setting, value));
    const { form } = infoOf(setting);
    const parts = setting.split('.');
    const name = parts.pop()!;
    let group = policy;
    for (const part of parts) {
      group[part] ??= {};
      group = group[part] as Record<string, unknown>;
    }
    group[name] = form === 'one' ? values[0] : form === 'list' ? values : values.join('\n');
  }
  return policy;
}

interface Issue {
  setting: Setting | null;
  entry: number | null;
  why: string;
}

/** Rules about two settings together. A draft may break them while it is being written, and `writable` deals with it. */
const TOGETHER = new Set([
  'invitation.condition',
  'quality.test_profile',
  'test_plan',
  'test_plan.image',
  'test_plan.prepare',
  'test_plan.tests',
]);

/** What the format refuses about single values. */
export function policyIssues(draft: PolicyDraft): Issue[] {
  const image = draft['test_plan.image']?.[0];
  const full =
    image && !DIGEST.test(image.value)
      ? { ...image, value: `${image.value}@sha256:${'0'.repeat(64)}` }
      : image;
  const parsed = PolicySchema.safeParse(
    toPolicy(full ? withEntries(draft, 'test_plan.image', [full]) : draft),
  );
  if (parsed.success) return [];
  return parsed.error.issues
    .filter((issue) => !(issue.code === 'custom' && TOGETHER.has(issue.path.join('.'))))
    .map(located);
}

function located(issue: z.core.$ZodIssue): Issue {
  const path = issue.path.map(String);
  for (let length = path.length; length > 0; length--) {
    const setting = SETTING_NAMES.find((name) => name === path.slice(0, length).join('.'));
    if (!setting) continue;
    const next = path[length];
    return {
      setting,
      entry: next !== undefined && /^\d+$/.test(next) ? Number(next) : null,
      why: explained(issue),
    };
  }
  return { setting: null, entry: null, why: explained(issue) };
}

function explained(issue: z.core.$ZodIssue): string {
  if (issue.code === 'too_big') return `it is over the limit of ${issue.maximum}`;
  if (issue.code === 'too_small') return `it is under the limit of ${issue.minimum}`;
  if (issue.code === 'invalid_value') return `it must be one of: ${issue.values.join(', ')}`;
  if (issue.code === 'invalid_type')
    return `it must be ${issue.expected === 'boolean' ? 'true or false' : issue.expected === 'string' ? 'text' : 'a whole number'}`;
  if (issue.code === 'invalid_format') return 'it does not have the right form';
  return issue.message;
}

/** Replaces a setting with what the maintainer wrote. No values means: back to the default. */
export function withSetting(draft: PolicyDraft, setting: Setting, values: readonly string[]): Edited {
  const { form } = infoOf(setting);
  if (form === 'one' && values.length > 1) return { ok: false, problem: 'only one value is possible here' };
  let wanted = values
    .map((value) => (form === 'lines' ? value.replace(/\r\n?/g, '\n') : value.trim()))
    .filter((value) => value.trim() !== '');
  if (setting === 'test_plan.image' && wanted[0]) {
    const image = imageName(wanted[0]);
    const digest = DIGEST.exec(wanted[0])?.[0] ?? '';
    // With a digest, the version may be missing. The format decides about such a name.
    if (image.ok) wanted = [image.name + digest];
    else if (digest === '') return image;
  }
  if (!wanted.every((value) => value.isWellFormed()))
    return { ok: false, problem: 'it holds half a character' };
  // What was already there keeps its source.
  const known = draft[setting] ?? [];
  return checked(
    draft,
    setting,
    wanted.map((value) => known.find((entry) => entry.value === value) ?? byMaintainer(value)),
  );
}

export const byMaintainer = (value: string): Entry => ({
  value,
  by: 'maintainer',
  reason: null,
  source: null,
});

function checked(draft: PolicyDraft, setting: Setting, entries: Entry[]): Edited {
  const next = withEntries(draft, setting, entries);
  const problem = policyIssues(next).find((issue) => issue.setting === setting);
  return problem ? { ok: false, problem: problem.why } : { ok: true, draft: next };
}

/** The maintainer said yes to a decision. */
export function accept(draft: PolicyDraft, decision: Decision): Edited {
  const { setting, value, reason, source } = decision;
  const known = draft[setting] ?? [];
  const wanted = (decision.entries ?? [{ value, reason, source }])
    .filter((item) => !known.some((entry) => entry.value === item.value))
    .map((item): Entry => ({ ...item, by: 'maintainer' }));
  if (wanted.length === 0) return { ok: true, draft };
  // What the program would take by default goes away with the first own answer, such as another label.
  return checked(draft, setting, infoOf(setting).form === 'one' ? wanted : [...known, ...wanted]);
}

/**
 * Fills what an assistant left open with what the program found itself. The test plan stays one piece, because commands
 * from two sources may not fit one image. Protected files are added, because more of them is never a risk.
 */
export function withDefaults(draft: PolicyDraft, defaults: PolicyDraft): PolicyDraft {
  // Checks alone say nothing about how the tests run.
  const planned = TEST_SETTINGS.some((setting) => setting !== 'test_plan.checks' && draft[setting]);
  const closed = planned || !volunteersTest(draft);
  let result = draft;
  for (const setting of SETTING_NAMES) {
    const found = defaults[setting] ?? [];
    const own = draft[setting] ?? [];
    if (found.length === 0 || (TEST_SETTINGS.includes(setting) && closed)) continue;
    // The time was found for the commands that were found with it.
    if (setting === 'test_plan.timeout_minutes' && draft['test_plan.checks']) continue;
    if (setting === 'changes.protected_paths') {
      const more = found.filter(({ value }) => !own.some((entry) => entry.value === value));
      result = withEntries(result, setting, [...own, ...more].slice(0, MAX_PROTECTED));
    } else if (own.length === 0) result = withEntries(result, setting, found);
  }
  return result;
}

/**
 * The name of an image whose digest is still missing. Ask before looking it up: that is a request to a registry. Null
 * as well when no volunteer runs anything, because then nobody needs the image.
 */
export function imageToResolve(draft: PolicyDraft): string | null {
  if (!volunteersTest(draft)) return null;
  const image = draft['test_plan.image']?.[0]?.value;
  return image && !DIGEST.test(image) ? image : null;
}

export function withImage(draft: PolicyDraft, resolved: ResolvedImage): Edited {
  if (!resolved.ok) return { ok: false, problem: resolved.problem };
  const old = draft['test_plan.image']?.[0] ?? byMaintainer(resolved.image);
  const wanted = imageName(old.value);
  const found = imageName(resolved.image);
  if (!wanted.ok || !found.ok || wanted.name !== found.name)
    return { ok: false, problem: 'this is the answer for another image' };
  return { ok: true, draft: withEntries(draft, 'test_plan.image', [{ ...old, value: resolved.image }]) };
}

export interface Written {
  /** What the file can say today, so that it always works. */
  draft: PolicyDraft;
  /** True while the test plan is only a comment in the file. */
  plan_waits: boolean;
  /** Kinds of work that wait for something. */
  waiting: string[];
  points: string[];
}

/** Leaves out what cannot work yet, and says what is missing. The file then never promises more than it can keep. */
export function writable(draft: PolicyDraft): Written {
  if (volunteersTest(draft)) return withWorkingPlan(draft);
  const { draft: result } = withWorkingPlan(typedTests(draft));
  const missing = TEST_SETTINGS.filter((setting) => !result[setting] && draft[setting]?.some(isTyped));
  const points =
    missing.length > 0
      ? [`No volunteer runs anything, so these settings are not in the file: ${missing.join(', ')}.`]
      : [];
  // Nothing has to run here, so no kind of work waits for it.
  const types = draft['tasks.types'] ?? [];
  return { draft: withEntries(result, 'tasks.types', types), plan_waits: false, waiting: [], points };
}

const isTyped = ({ by }: Entry): boolean => by === 'maintainer';

/** Tests that nobody runs are only worth a line when the maintainer wrote them down. */
function typedTests(draft: PolicyDraft): PolicyDraft {
  if (TEST_SETTINGS.some((setting) => draft[setting]?.some(isTyped))) return draft;
  return TEST_SETTINGS.reduce((result, setting) => withEntries(result, setting, []), draft);
}

function withWorkingPlan(draft: PolicyDraft): Written {
  const points: string[] = [];
  const has = (setting: Setting): boolean => (draft[setting]?.length ?? 0) > 0;
  const image = draft['test_plan.image']?.[0]?.value;
  let result = draft;
  let profile = valuesOf(draft, 'quality.test_profile')[0]!;
  const leaveOut = (settings: readonly Setting[]): void => {
    for (const setting of settings) result = withEntries(result, setting, []);
  };
  if (profile === 'custom') {
    if (!image) points.push('The test plan needs a container image, such as golang:1.25.');
    else if (!DIGEST.test(image))
      points.push(`The exact version of the image ${image} is missing. It has to be looked up once.`);
    if (!has('test_plan.tests') && !has('test_plan.checks'))
      points.push('The test plan needs at least one command.');
  } else if (profile === 'docs-only') {
    if (PLAN_SETTINGS.some(has)) points.push('Your commands only run with the test profile "custom".');
  } else {
    const own = (['test_plan.image', 'test_plan.prepare', 'test_plan.tests'] as const).filter(has);
    if (own.length > 0)
      points.push(
        `The test profile ${profile} brings its own image and tests, so ${own.join(', ')} is left out.`,
      );
    leaveOut(own);
  }
  const plan_waits =
    points.length > 0 && (profile === 'custom' || profile === 'docs-only') && PLAN_SETTINGS.some(has);
  if (profile === 'custom' && points.length > 0) {
    profile = 'docs-only';
    leaveOut(['quality.test_profile']);
  }
  if (profile === 'docs-only') leaveOut(PLAN_SETTINGS);
  const waiting = valuesOf(draft, 'tasks.types').filter((type) =>
    type === 'bugfix' && profile === 'custom'
      ? !has('test_plan.tests')
      : profile === 'docs-only' && type !== 'documentation',
  );
  if (waiting.length > 0) {
    result = withEntries(
      result,
      'tasks.types',
      (draft['tasks.types'] ?? []).filter(({ value }) => !waiting.includes(value)),
    );
    points.push(
      profile === 'custom'
        ? 'Bug fixes need a command under test_plan.tests that runs your tests.'
        : `Accepting ${waiting.join(', ')} needs tests that run.`,
    );
  }
  return { draft: result, plan_waits, waiting, points };
}

/** What still has to be done before everything in this draft can work. */
export function openPoints(draft: PolicyDraft): string[] {
  const { points } = writable(draft);
  if (!volunteersTest(draft)) return points;
  const text = draft['test_plan.image']?.[0]?.value;
  const image = text ? imageName(text) : null;
  const official = image?.ok && image.repository.startsWith('library/') ? image.repository.slice(8) : '';
  const prepare = valuesOf(draft, 'test_plan.prepare');
  const missing = [...valuesOf(draft, 'test_plan.tests'), ...valuesOf(draft, 'test_plan.checks')].flatMap(
    (run) => {
      const simple = (simpleCommands(run) ?? []).map((words) => words.join(' '));
      const name = missingIn(official, simple, prepare);
      if (!name) return [];
      const install = Object.hasOwn(INSTALL_WITH, name)
        ? ` Add this under prepare: ${INSTALL_WITH[name]}`
        : '';
      return [`"${run}" needs ${name}, which the image ${official} does not have.${install}`];
    },
  );
  return [...points, ...missing];
}
