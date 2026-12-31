import {
  inOrder,
  MADE_LINKS,
  type Plan,
  type PlanPart,
  PlanPartSchema,
  PlanSchema,
  type Policy,
  planDigest,
  planIssues,
  planProblems,
} from '@invitedhands/protocol';
import type { z } from 'zod';
import { CliError, EXIT } from '../errors.ts';

/**
 * A suggested split while the maintainer reads and changes it. What they see is always what `planIssues` makes of the
 * plan as it is now, because exactly that is posted under their name.
 */

/** Where the text comes from. Only a plan by volunteers says so in every issue. */
type PlanOrigin = 'volunteers' | 'assistant';
export type PlanIssue = NonNullable<ReturnType<typeof planIssues>>[number];
export type PartFields = Omit<PlanPart, 'id' | 'after'>;

const FIELD: Record<string, string> = {
  title: 'The title',
  goal: 'What should be different',
  type: 'The kind of work',
  by: 'Who does it',
  decisions: 'What is already decided',
  acceptance_criteria: 'What must be true at the end',
  after: 'What it waits for',
  touches: 'The files',
  summary: 'The summary',
  parts: 'The parts',
};

/** GitHub gives a meaning to these. Inside backticks they are only characters. */
const SPECIAL = /[^\p{L}\p{M}\p{N} .,;:!?'"‘’“”()/%+=–—…°×€£`-]/u;
/** What belongs to the sentence around a name and not to the name. */
const AROUND = /^(["'“‘(]*)(.*?)([.,;:!?"'”’)]*)$/u;

/**
 * Puts names such as `max_files` between backticks, as GitHub needs them, so that nobody has to know that rule. The
 * person sees the result before anything is posted.
 */
export const plainWords = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(`[^`]+`)/)
    .map((piece, index) =>
      index % 2 === 1
        ? piece
        : piece
            .split(' ')
            .map((word) => {
              if ((!SPECIAL.test(word) && !MADE_LINKS.test(word)) || /^(?:[-=]>|[<>]=?)$/.test(word))
                return word;
              const [, before = '', name = '', after = ''] = AROUND.exec(word) ?? [];
              return name === '' || name.includes('`') ? word : `${before}\`${name}\`${after}`;
            })
            .join(' '),
    )
    .join('');

const listMark = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;
const entries = (lines: readonly string[]): string[] =>
  lines.map((line) => plainWords(line.replace(listMark, ''))).filter(Boolean);
const files = (lines: readonly string[]): string[] => [
  ...new Set(lines.map((line) => line.replace(listMark, '').replaceAll('`', '').trim()).filter(Boolean)),
];

const tidy = (fields: PartFields): PartFields => ({
  title: plainWords(fields.title),
  goal: plainWords(fields.goal),
  type: fields.type,
  by: fields.by,
  decisions: entries(fields.decisions),
  acceptance_criteria: entries(fields.acceptance_criteria),
  touches: files(fields.touches),
});

function whatIsWrong(issue: z.core.$ZodIssue, parts: readonly { title?: unknown }[] = []): string {
  const [first, second, third] = issue.path;
  const inPart = first === 'parts' && typeof second === 'number';
  const name = String(inPart ? (third ?? 'parts') : (first ?? ''));
  const title = inPart ? parts[second]?.title : undefined;
  const where = `${FIELD[name] ?? 'The plan'}${title ? ` of "${title}"` : ''}`;
  const are = name === 'parts' || name === 'touches';
  const what: Partial<Record<z.core.$ZodIssue['code'], string>> = {
    too_big: are ? 'are too many' : 'is too long',
    too_small: are ? 'are missing' : 'is missing',
  };
  return `${where} ${what[issue.code] ?? 'cannot be used'}${issue.code === 'custom' ? `: it ${issue.message}` : ''}.`;
}

/**
 * Takes over what an assistant or a server answered. Returns sentences when it is no plan. The names of files and
 * functions get their backticks here, because that is only a matter of form.
 */
export function readPlan(answer: unknown): Plan | string[] {
  const given = PlanSchema.safeParse(answer);
  if (given.success) return given.data;
  // Only the form of the text is repaired. Anything else that is wrong stays wrong.
  const loose = answer as { goal?: unknown; summary?: unknown; parts?: unknown } | null;
  const parts = Array.isArray(loose?.parts) ? (loose.parts as Record<string, unknown>[]) : [];
  const text = (value: unknown): unknown => (typeof value === 'string' ? plainWords(value) : value);
  const list = (value: unknown): unknown => (Array.isArray(value) ? value.map(text) : value);
  const repaired = PlanSchema.safeParse({
    ...loose,
    goal: text(loose?.goal),
    summary: text(loose?.summary),
    parts: parts.map((part) => ({
      ...part,
      title: text(part?.title),
      goal: text(part?.goal),
      decisions: list(part?.decisions),
      acceptance_criteria: list(part?.acceptance_criteria),
    })),
  });
  if (repaired.success) return repaired.data;
  return [...new Set(repaired.error.issues.map((issue) => whatIsWrong(issue, parts)))].slice(0, 10);
}

export class PlanEditor {
  readonly origin: PlanOrigin;
  /** The issue that says what the whole is for. */
  readonly parent: number;
  readonly policy: Policy;
  #plan: Plan;
  /** The person changed something. */
  changed = false;

  constructor(plan: Plan, about: { origin: PlanOrigin; parent: number; policy: Policy }) {
    this.#plan = PlanSchema.parse(plan);
    this.origin = about.origin;
    this.parent = about.parent;
    this.policy = about.policy;
  }

  get plan(): Plan {
    return this.#plan;
  }

  digest(): Promise<string> {
    return planDigest(this.#plan);
  }

  /** Exactly what is posted, in the order in which it is posted. Empty while the order is impossible. */
  get issues(): PlanIssue[] {
    const by_volunteers = this.origin === 'volunteers';
    return planIssues(this.#plan, { parent: this.parent, by_volunteers }) ?? [];
  }

  /** In the order in which they can be done, or as written while that is impossible. */
  get parts(): PlanPart[] {
    return inOrder(this.#plan.parts) ?? this.#plan.parts;
  }

  /** Why it cannot be carried out as it is. */
  get problems(): string[] {
    return planProblems(this.#plan, this.policy).map((problem) => this.#withTitles(problem));
  }

  /** The person knows the parts by their titles. The short names exist only inside the plan. */
  #withTitles(problem: string): string {
    const titles = new Map(this.#plan.parts.map(({ id, title }) => [id, title]));
    const text = problem
      .split(/(\s|,)/)
      .map((word) => (titles.has(word) ? `"${titles.get(word)}"` : word))
      .join('');
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  }

  #find(id: string): PlanPart {
    const part = this.#plan.parts.find((item) => item.id === id);
    if (part) return part;
    throw new CliError(EXIT.usage, 'This part is not in the plan any more. Nothing was changed.');
  }

  #use(change: Partial<Plan>): void {
    const checked = PlanSchema.safeParse({ ...this.#plan, ...change });
    if (!checked.success)
      throw new CliError(
        EXIT.usage,
        `${whatIsWrong(checked.error.issues[0]!, change.parts)} This was not changed.`,
      );
    this.#plan = checked.data;
    this.changed = true;
  }

  editWhole({ goal, summary }: Pick<Plan, 'goal' | 'summary'>): void {
    this.#use({ goal: plainWords(goal), summary: plainWords(summary) });
  }

  /** `after` holds the parts that have to be finished first. */
  edit(id: string, fields: PartFields, after: readonly string[]): void {
    this.#find(id);
    const wanted = after.filter((earlier) => earlier !== id);
    const part = this.#checked({ id, ...tidy(fields), after: wanted });
    this.#use({ parts: this.#plan.parts.map((item) => (item.id === id ? part : item)) });
  }

  #checked(part: PlanPart): PlanPart {
    const read = PlanPartSchema.safeParse(part);
    if (read.success) return read.data;
    throw new CliError(EXIT.usage, `${whatIsWrong(read.error.issues[0]!)} This was not changed.`);
  }

  /** What waited for it now waits for what it waited for, so that the order of the others stays. */
  drop(id: string): void {
    const gone = this.#find(id);
    if (this.#plan.parts.length <= 2)
      throw new CliError(EXIT.usage, 'A split needs at least two parts. Nothing was changed.');
    this.#use({
      parts: this.#plan.parts
        .filter((item) => item !== gone)
        .map((item) =>
          item.after.includes(id)
            ? { ...item, after: [...new Set(item.after.flatMap((one) => (one === id ? gone.after : [one])))] }
            : item,
        ),
    });
  }

  /** Before the last part, which checks the whole and so has to wait for this one, too. */
  add(fields: PartFields, after: readonly string[]): string {
    const { parts } = this.#plan;
    const ids = new Set(parts.map((part) => part.id));
    let number = parts.length + 1;
    while (ids.has(`part-${number}`)) number++;
    const id = `part-${number}`;
    const last = this.parts.at(-1)!;
    if (after.includes(last.id))
      throw new CliError(
        EXIT.usage,
        `"${last.title}" checks the whole at the end, so nothing can wait for it. Nothing was added.`,
      );
    const part = this.#checked({ id, ...tidy(fields), after: [...after] });
    this.#use({
      parts: parts.flatMap((item) =>
        item.id === last.id ? [part, { ...item, after: [...item.after, id] }] : [item],
      ),
    });
    return id;
  }

  /** One place earlier or later. A part never comes before one that it waits for. */
  move(id: string, by: -1 | 1): void {
    const order = this.parts;
    const from = order.indexOf(this.#find(id));
    const other = order[from + by];
    if (!other) return;
    const [first, second] = by === -1 ? [other, order[from]!] : [order[from]!, other];
    if (second.after.includes(first.id))
      throw new CliError(
        EXIT.usage,
        `"${second.title}" waits for "${first.title}". Change that first if they can be done in another order.`,
      );
    const parts = [...order];
    parts[from] = other;
    parts[from + by] = order[from]!;
    this.#use({ parts });
  }
}
