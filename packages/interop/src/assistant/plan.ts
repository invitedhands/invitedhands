import { type Plan, PlanSchema, URI } from '@invitedhands/protocol';
import type { PlanAnswer } from './forms.ts';
import { formPoints, type Point, wrong } from './points.ts';
import type { PlanSentence } from './words.ts';

/** What makes a plan impossible to carry out. Parts and files are counted from 1, because their names can be anything. */
export interface PlanProblem {
  /** Null for the plan as a whole. */
  part: number | null;
  /** The place in the list `touches` of that part. */
  touches?: number;
  sentence: PlanSentence;
  numbers?: Record<string, number>;
}

export interface PlanRules {
  /** May repair small things, such as a name without its backticks. Null when it is no plan. */
  read: (plan: unknown) => Plan | null;
  problems: (plan: Plan) => readonly PlanProblem[];
}

/** The plan, or what is wrong with it. `plan` can be set in both cases, so that its words are checked as well. */
export function checkPlan(answer: PlanAnswer, rules: PlanRules): { plan: Plan | null; points: Point[] } {
  const given = answer.plan ?? null;
  if ((given === null) === (answer.give_up_reason === null))
    return { plan: null, points: [wrong('plan', 'give_up_or_plan')] };
  if (given === null) return { plan: null, points: [] };
  const plan = rules.read(given);
  if (plan === null) return { plan, points: pointsOfForm(given) };
  return { plan, points: rules.problems(plan).map(pointOf) };
}

function pointOf({ part, touches, sentence, numbers }: PlanProblem): Point {
  const place = part === null ? 'plan' : `plan, parts ${part}${touches ? `, touches ${touches}` : ''}`;
  return { ...wrong(place, sentence), ...(numbers ? { numbers } : {}) };
}

function pointsOfForm(given: unknown): Point[] {
  const whole = typeof given === 'object' ? { ...given, schema: URI.plan } : given;
  const { error } = PlanSchema.safeParse(whole);
  const points = error ? formPoints(error, sentenceFor) : [];
  return points.length === 0
    ? [wrong('plan', 'form')]
    : points.map((point) => ({
        ...point,
        place: point.place === 'answer' ? 'plan' : `plan, ${point.place}`,
      }));
}

/** Everything in a plan is a sentence for an issue, except these two lists of names. */
const sentenceFor = ({ code, path }: { code?: string; path: readonly PropertyKey[] }) =>
  code === 'custom' && !path.includes('touches') && !path.includes('after') ? 'plan_text' : 'form';

/** Every text in a plan, with its place. Files are code, and everything else is read on a page. */
export function textsOf(plan: Plan): [place: string, text: string, kind: 'prose' | 'code'][] {
  return [
    ['plan, goal', plan.goal, 'prose'],
    ['plan, summary', plan.summary, 'prose'],
    ...plan.parts.flatMap((part, index): [string, string, 'prose' | 'code'][] => {
      const place = `plan, parts ${index + 1}`;
      return [
        [`${place}, id`, part.id, 'code'],
        [`${place}, title`, part.title, 'prose'],
        [`${place}, goal`, part.goal, 'prose'],
        [`${place}, decisions`, part.decisions.join('\n'), 'prose'],
        [`${place}, acceptance_criteria`, part.acceptance_criteria.join('\n'), 'prose'],
        [`${place}, touches`, part.touches.join('\n'), 'code'],
      ];
    }),
  ];
}
