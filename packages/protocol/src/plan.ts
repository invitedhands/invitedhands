import { z } from 'zod';
import { canonicalJson, digestOf, utf8 } from './canonical.ts';
import type { Changeset } from './changeset.ts';
import { checkPath } from './check-path.ts';
import { PLATFORM_LIMITS, URI } from './constants.ts';
import { buildFileChange } from './diff.ts';
import { looksSensitive } from './eligibility.ts';
import { acceptanceCriteria } from './issue-text.ts';
import { type DeviceKey, type Envelope, signEnvelope } from './keys.ts';
import { withLater } from './later.ts';
import { isDocPath, isTestPath, pathProblem } from './paths.ts';
import { type Policy, TASK_TYPES } from './policy.ts';
import { CommitSchema, DigestSchema, OwnerSchema, plainLine, RepoRefSchema } from './primitives.ts';
import { openSigned } from './signed.ts';
import { foldName } from './text.ts';

/**
 * A suggestion how to split work that is too large for one person. Volunteers write it, and the maintainer turns it
 * into issues under their own name. So the text may explain, but it cannot call people, link anywhere, close other
 * issues or pretend to be another section of the issue.
 */

/**
 * Names what is allowed, because GitHub gives a meaning to more characters than anybody remembers. Between single
 * backticks everything else is allowed too: GitHub shows code as it is, so `@scope/package` calls nobody there.
 */
const HARMLESS =
  /^(?:[\p{L}\p{M}\p{N} .,;:!?'"‘’“”()/%+=–—…°×€£-]|(?<= )(?:[-=]>|[<>]=?)(?= )|(?<!`)`[^`]+`(?!`))+$/u;
/** A list, a heading or a line would begin a new block. */
const STARTS_TEXT = /^(?!\d{1,9}[.)](?:\s|$))[\p{L}\p{N}"“‘'(`]/u;
/** GitHub makes links of these although no character in them is special. */
export const MADE_LINKS = /:\/\/|www\.|\bGH-\d/i;

const isHarmless = (text: string): boolean =>
  HARMLESS.test(text) && STARTS_TEXT.test(text) && !MADE_LINKS.test(text.replace(/`[^`]*`/g, '`'));

const line = (max: number) =>
  plainLine(max)
    .trim()
    .min(1)
    .refine(isHarmless, 'must be plain sentences; put names, symbols and markup between `single backticks`');

const id = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
const once = (items: readonly string[]): boolean => new Set(items).size === items.length;

export const PlanPartSchema = z.strictObject({
  /** Only for `after`. The number on GitHub comes later. */
  id,
  title: line(120),
  /** What should be different afterwards, and why. */
  goal: line(1000),
  type: z.enum(TASK_TYPES),
  /** Some parts need files that volunteers may never change, such as the list of dependencies. */
  by: z.enum(['volunteer', 'maintainer']),
  /**
   * Choices that are made already, such as names that other parts rely on. Whoever does the part cannot ask, and parts
   * that are done side by side fit together only if these are fixed first.
   */
  decisions: z.array(line(300)).max(15),
  acceptance_criteria: z.array(line(300)).min(1).max(15),
  /** Parts that have to be finished first. */
  after: z
    .array(id)
    .max(PLATFORM_LIMITS.maxPlanParts - 1)
    .refine(once, 'names a part twice'),
  /** Files that will probably change. A folder ends with a slash. */
  touches: z
    .array(
      z
        .string()
        .refine(
          (path) => pathProblem(path.replace(/\/$/, '')) === null && !path.includes('`'),
          'unsafe path',
        ),
    )
    .min(1)
    .max(PLATFORM_LIMITS.maxFiles)
    .refine(once, 'names a file twice'),
});
export type PlanPart = z.infer<typeof PlanPartSchema>;

export const PlanSchema = z.strictObject({
  schema: z.literal(URI.plan),
  /** The whole in one sentence. Every part repeats it, because an agent sees only its own issue. */
  goal: line(300),
  /** For the maintainer, who reads this first and often nothing else. */
  summary: line(1000),
  parts: z.array(PlanPartSchema).min(2).max(PLATFORM_LIMITS.maxPlanParts),
});
export type Plan = z.infer<typeof PlanSchema>;

export const planDigest = (plan: Plan): Promise<string> => digestOf(PlanSchema.parse(plan));

/** A plan travels as a change that adds this one file, so that everything that protects a change protects it, too. */
export const PLAN_FILE = 'plan.json';

/** One field on each line. Every plan has exactly one such text, so nothing can hide in how it is written. */
export function planText(plan: Plan): string {
  const { parts, ...whole } = PlanSchema.parse(plan);
  const fields = (entries: object, indent: string): string =>
    Object.entries(entries)
      .map(([name, value]) => `${indent}${JSON.stringify(name)}: ${JSON.stringify(value)}`)
      .join(',\n');
  const list = parts.map((part) => `    {\n${fields(part, '      ')}\n    }`).join(',\n');
  return `{\n${fields(whole, '  ')},\n  "parts": [\n${list}\n  ]\n}\n`;
}

export async function planChangeset(plan: Plan, baseline: string): Promise<Changeset> {
  const file = await buildFileChange(PLAN_FILE, null, planText(plan));
  return { schema: URI.candidate, baseline_commit: baseline, files: [file!] };
}

/** The plan in a change, or null when the change is anything else than exactly one plan. */
export function planOf({ files }: Changeset): Plan | null {
  const [file, second] = files;
  if (!file || second || file.path !== PLAN_FILE || file.op !== 'add') return null;
  const text = file.hunks[0]!.add.join('\n');
  try {
    const plan = PlanSchema.safeParse(JSON.parse(text));
    return plan.success && planText(plan.data) === text ? plan.data : null;
  } catch {
    return null;
  }
}

/** What volunteers suggest for one issue. The maintainer decides about it, so objections are shown and stop nothing. */
const PlanReportSchema = z.strictObject({
  schema: z.literal(URI.planReport),
  repository: RepoRefSchema,
  issue: z.int().positive(),
  /** The text of the issue that the plan was made for. */
  issue_digest: DigestSchema,
  /** The state of the project that the plan was made for. */
  baseline_commit: CommitSchema,
  result: z.enum(['no_objection', 'objections']),
  /** Who wrote it and who read it. They review none of its parts. */
  written_by: OwnerSchema,
  read_by: z.array(OwnerSchema).max(10),
  plan_digest: DigestSchema,
  candidate_digest: DigestSchema,
  task_digest: DigestSchema,
  policy_digest: DigestSchema,
  /** Digest of the evidence bundle without this report. */
  evidence_digest: DigestSchema,
  issued_at: z.int(),
});
export type PlanReport = z.infer<typeof PlanReportSchema>;

const REPORT_TYPE = 'application/vnd.invitedhands.plan-report+json';

export function signPlanReport(key: DeviceKey, report: PlanReport): Promise<Envelope> {
  return signEnvelope(key, REPORT_TYPE, canonicalJson(PlanReportSchema.parse(report)));
}

export function openPlanReport(envelope: Envelope, boardKey: string): Promise<PlanReport | null> {
  return openSigned(withLater(PlanReportSchema, ['']), envelope, REPORT_TYPE, boardKey);
}

/**
 * One reason why a plan cannot be carried out. `part`, `other` and `place` repeat what the plan itself says there, so an
 * assistant that wrote it can be told where to look without a sentence that somebody else may have shaped.
 */
export interface PlanFault {
  code: keyof typeof FAULTS;
  part?: string;
  other?: string;
  place?: string;
}

const FAULTS = {
  too_long: () => 'the plan is too long for anybody to read; say less, or plan only the first half',
  same_id: () => 'two parts have the same id',
  unknown_part: ({ part, other }) => `${part} waits for ${other}, which is not in the plan`,
  circle: () => 'some parts wait for each other, so none of them could ever start',
  no_last_part: () => 'there is no last part that waits for all others and checks whether they fit together',
  sensitive: ({ part }) => `${part} looks security-sensitive, so it cannot become a public task`,
  criteria_unreadable: ({ part }) => `the acceptance criteria of ${part} cannot be read back from the issue`,
  type_not_accepted: ({ part, type }) => `${part} is of the kind ${type}, which this project does not accept`,
  too_many_files: ({ part, files, most }) => `${part} names ${files} files, and one change may have ${most}`,
  path_not_allowed: ({ part, place }) =>
    `${part} needs ${place}, which volunteers may not change; the maintainer has to do that part`,
  not_this_type: ({ part, type, place }) => `${part} is of the kind ${type}, and ${place} is something else`,
  no_test_named: ({ part }) =>
    `${part} fixes a bug and names no test file, and a fix has to be proven by a test`,
  same_file: ({ part, other, place }) =>
    `${part} and ${other} both change ${place}, so one has to wait for the other`,
} as const satisfies Record<string, (known: Known) => string>;

interface Known extends Omit<PlanFault, 'code'> {
  type?: string;
  files?: number;
  most: number;
}

const MAX_PROBLEMS = 20;

/** The same for a person. */
export function planProblems(plan: Plan, policy: Policy): string[] {
  const faults = planFaults(plan, policy);
  const problems = faults.slice(0, MAX_PROBLEMS).map(({ code, ...where }) => {
    const part = plan.parts.find(({ id }) => id === where.part);
    const known = { ...where, type: part?.type, files: part?.touches.length };
    return FAULTS[code]({ ...known, most: policy.changes.max_files });
  });
  const more = faults.length - MAX_PROBLEMS;
  return more > 0 ? [...problems, `${more} more problems`] : problems;
}

/** What makes a plan impossible to carry out. Whether it is a good plan is for people to say. */
export function planFaults(plan: Plan, policy: Policy): PlanFault[] {
  const faults = orderFaults(plan);
  if (utf8.encode(planText(plan)).length > PLATFORM_LIMITS.planBytes) faults.push({ code: 'too_long' });
  // Without an order the rest has no meaning.
  return faults.length > 0
    ? faults
    : [...plan.parts.flatMap((part) => partFaults(plan, part, policy)), ...sharedFiles(plan)];
}

function orderFaults({ parts }: Plan): PlanFault[] {
  const ids = new Set(parts.map(({ id }) => id));
  if (ids.size < parts.length) return [{ code: 'same_id' }];
  const unknown = parts.flatMap(({ id, after }) =>
    after
      .filter((earlier) => !ids.has(earlier))
      .map((other): PlanFault => ({ code: 'unknown_part', part: id, other })),
  );
  if (unknown.length > 0) return unknown;
  const order = inOrder(parts);
  if (order === null) return [{ code: 'circle' }];
  return finishedBefore(order).get(order.at(-1)!.id)!.size < parts.length - 1
    ? [{ code: 'no_last_part' }]
    : [];
}

function partFaults(plan: Plan, part: PlanPart, policy: Policy): PlanFault[] {
  const { by, type, touches } = part;
  const { title, body } = renderPart(plan, part, 1);
  const faults: PlanFault[] = [];
  const found = (code: PlanFault['code'], place?: string): void => {
    faults.push({ code, part: part.id, ...(place !== undefined && { place }) });
  };
  // The body begins with the goal, so this reads title and goal together as well.
  if (looksSensitive(`${title} ${body}`)) found('sensitive');
  const criteria = acceptanceCriteria(body);
  if (part.acceptance_criteria.some((text, index) => criteria[index] !== text)) found('criteria_unreadable');
  if (by === 'maintainer') return faults;

  if (!policy.tasks.types.includes(type)) found('type_not_accepted');
  if (touches.length > policy.changes.max_files) found('too_many_files');
  const files = touches.filter((path) => !path.endsWith('/'));
  const refused = touches.find((path) => {
    const verdict = checkPath(policy, path.replace(/\/$/, ''));
    // What is allowed inside a folder shows only with the files in it.
    return !verdict.allowed && !(path.endsWith('/') && verdict.rule === 'not_allowed');
  });
  if (refused !== undefined) found('path_not_allowed', refused);
  // The same rules decide about the finished change, when the work is done already.
  const fits = type === 'documentation' ? isDocPath : type === 'tests' ? isTestPath : null;
  const stray = fits && files.find((path) => !fits(path));
  if (stray) found('not_this_type', stray);
  if (type === 'bugfix' && files.length === touches.length && !files.some(isTestPath)) found('no_test_named');
  return faults;
}

/** Two people who change the same file at the same time get in each other's way. */
function sharedFiles({ parts }: Plan): PlanFault[] {
  const before = finishedBefore(inOrder(parts)!);
  const users = new Map<string, PlanPart[]>();
  const paths = parts.map((part) => part.touches.map((path) => foldName(path.replace(/\/$/, ''))));
  for (const [index, part] of parts.entries())
    for (const path of paths[index]!) {
      const known = users.get(path);
      if (known) known.push(part);
      else users.set(path, [part]);
    }
  const pairs = new Map<string, PlanFault>();
  for (const [index, part] of parts.entries())
    for (const path of paths[index]!) {
      const segments = path.split('/');
      // The file itself and every folder that it is in.
      for (let depth = segments.length; depth > 0; depth--) {
        const place = segments.slice(0, depth).join('/');
        for (const other of users.get(place) ?? []) {
          if (other === part || before.get(part.id)!.has(other.id) || before.get(other.id)!.has(part.id))
            continue;
          const [one, two] = [part.id, other.id].sort() as [string, string];
          pairs.set(`${one} ${two}`, { code: 'same_file', part: one, other: two, place });
        }
      }
    }
  return [...pairs.values()];
}

function finishedBefore(order: readonly PlanPart[]): Map<string, Set<string>> {
  const before = new Map<string, Set<string>>();
  for (const { id, after } of order)
    before.set(id, new Set(after.flatMap((earlier) => [earlier, ...before.get(earlier)!])));
  return before;
}

/** Every part after the ones it waits for, otherwise as written. Null when that is impossible. */
export function inOrder(parts: readonly PlanPart[]): PlanPart[] | null {
  const done = new Set<string>();
  const order: PlanPart[] = [];
  while (order.length < parts.length) {
    const next = parts.find(({ id, after }) => !done.has(id) && after.every((earlier) => done.has(earlier)));
    if (!next) return null;
    done.add(next.id);
    order.push(next);
  }
  return order;
}

/**
 * The issues for all parts, each after the ones it waits for, or null when this is no plan that can be carried out. An
 * edited plan is a new one, so it is read again here. Its text is what the maintainer has to see before they say yes.
 */
export function planIssues(
  plan: unknown,
  { parent, by_volunteers }: { parent: number; by_volunteers: boolean },
): { part: PlanPart; title: string; body: string }[] | null {
  const parsed = PlanSchema.safeParse(plan);
  if (!parsed.success) return null;
  const order = inOrder(parsed.data.parts);
  if (order === null) return null;
  return order.map((part) => {
    const { title, body } = renderPart(parsed.data, part, parent);
    return { part, title, body: by_volunteers ? `${body}\n\n${SUGGESTED}` : body };
  });
}

/** Whoever does or reviews a part should know that its words are not all the maintainer's. */
const SUGGESTED = '## About this split\n\nVolunteers suggested it, and the maintainer read and approved it.';

/** The text of the issue for one part, from a plan that was parsed. The order is set with GitHub's own "blocked by". */
export function renderPart(plan: Plan, part: PlanPart, parent: number): { title: string; body: string } {
  const body = [
    part.goal,
    '',
    `Part of #${parent}: ${plan.goal}`,
    '',
    `Probably changes ${part.touches.map((path) => `\`${path}\``).join(', ')}.`,
    ...(part.decisions.length > 0
      ? ['', '## Already decided', '', ...part.decisions.map((decision) => `- ${decision}`)]
      : []),
    '',
    '## Acceptance criteria',
    '',
    ...part.acceptance_criteria.map((criterion) => `- [ ] ${criterion}`),
  ];
  return { title: part.title, body: body.join('\n') };
}
