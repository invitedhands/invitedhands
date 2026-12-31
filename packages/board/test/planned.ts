import assert from 'node:assert/strict';
import {
  type Changeset,
  DEFAULT_PLAN_LABEL,
  type Finding,
  type IssueSnapshot,
  type Plan,
  PlanSchema,
  type Predicate,
  planChangeset,
  type TaskStatus,
  URI,
  type Work,
} from '@invitedhands/protocol';
import { DAY, HEAD, type Person, policyText, REPO, START, World, type WorldOptions } from './world.ts';

/** A project with one large issue, and a plan for it that volunteers wrote and read. */

export const POLICY = policyText('plans: {}\n');
export const LARGE = 10;
export const PATH = '/v1/repos/acme/widgets/plans';
export const PLANS = { plans: true };
/** Another platform, where people take issues with a comment in this repository. */
export const QUEUE = 'eliorpom-cmd/antipode';
export const named = (issue: number, over = {}) => ({ repositories: [REPO], issue, ...over });
export const message = (body: Record<string, unknown>): string => (body.error as { message: string }).message;

export const part = (id: string, after: string[] = []) => ({
  id,
  after,
  title: `Rewrite the page about ${id}`,
  type: 'documentation',
  by: 'volunteer',
  goal: `The page about ${id} is right again.`,
  decisions: ['The new word is `gadget`.'],
  acceptance_criteria: [`Nothing in it says \`${id}\` twice.`],
  touches: [`docs/${id}.md`],
});
export const planFor = (goal: string): Plan =>
  PlanSchema.parse({
    schema: URI.plan,
    goal,
    summary: 'Two pages side by side, then one look at all of them.',
    parts: [part('reading'), part('writing'), part('whole', ['reading', 'writing'])],
  });
export const change = (goal = 'The guide uses the new words.', commit = HEAD): Promise<Changeset> =>
  planChangeset(planFor(goal), commit);

export const asked = (at: number) => [{ label: DEFAULT_PLAN_LABEL, actor: 'maintainer', at }];
export const large = (w: World, number = LARGE, over: Partial<IssueSnapshot> = {}): IssueSnapshot =>
  w.addIssue(number, { labels: [DEFAULT_PLAN_LABEL], label_events: asked(START - DAY), ...over });

/** One project whose only work is a large issue. */
export async function start(policy = POLICY, options: Partial<WorldOptions> = {}): Promise<World> {
  const w = await World.create({ policy, ...options });
  w.github.repo(REPO).issues.clear();
  large(w);
  await w.register(await w.person('founder'));
  return w;
}

export const objection = (summary = 'Nobody updates the index.'): Partial<Predicate> => {
  const finding: Finding = { severity: 'high', category: 'scope', path: null, line: null, summary };
  return { verdict: 'fail', findings: [finding] };
};

export async function hand(w: World, by: Person, work: Work, goal?: string): Promise<TaskStatus> {
  const answer = await w.submitCandidate(by, work, await change(goal, work.task.baseline.commit));
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body;
}
export async function review(
  w: World,
  login: string,
  role: 'correctness' | 'security',
  over?: Partial<Predicate>,
): Promise<Person> {
  const person = await w.person(login);
  const work = await w.mustClaim(person, [role]);
  assert.equal(work.task.type, 'plan');
  assert.equal((await w.submitReview(person, work, over)).status, 200);
  return person;
}
/** Written by the first and read by the others, without an objection. */
export async function planned(
  w: World,
  logins: readonly [string, string, string] = ['Paula', 'rhea', 'silas'],
): Promise<{ paula: Person; rhea: Person; silas: Person; work: Work }> {
  const paula = await w.person(logins[0]);
  const work = await w.mustClaim(paula, ['implementer'], PLANS);
  await hand(w, paula, work);
  const rhea = await review(w, logins[1], 'correctness');
  return { paula, rhea, silas: await review(w, logins[2], 'security'), work };
}

/** An ordinary issue that is a part of the large one. */
export const addPart = (w: World, number: number, part_of: number | null = LARGE) =>
  w.addIssue(number, { part_of });
