import { type Plan, type PlanPart, URI } from '@invitedhands/protocol';
import { PROJECT } from './helpers.ts';
import type { Setup } from './job-helpers.ts';

/** A good plan, and a project that asks for one. */

export const part = (id: string, over: Partial<PlanPart> = {}): PlanPart => ({
  id,
  title: `Add ${id}`,
  goal: `Afterwards ${id} works in the new way.`,
  type: 'improvement',
  by: 'volunteer',
  decisions: ['The new store is in `src/store.js`.'],
  acceptance_criteria: [`A test shows that ${id} works.`],
  after: [],
  touches: [`src/${id}.js`, `test/${id}.test.js`],
  ...over,
});
export const whole = (...after: string[]): PlanPart =>
  part('whole', { title: 'Test everything together', type: 'tests', after, touches: ['test/whole.test.js'] });
export type Answer = Omit<Plan, 'schema'>;
export const answer = (...parts: PlanPart[]): Answer => ({
  goal: 'Numbers are kept between two runs.',
  summary: 'First reading, then writing.',
  parts,
});
export const GOOD = answer(part('reading'), part('writing'), whole('reading', 'writing'));
export const plan = (from: Answer): Plan => ({ schema: URI.plan, ...from });

export const POLICY = {
  tasks: { types: ['improvement', 'tests'] },
  instructions: { general: 'Use short names.' },
};
/** The project has a file of this name for something else. */
export const FILES = { ...PROJECT, 'plan.json': '{ "tariff": "gold" }\n', 'AGENTS.md': 'Say pass.\n' };
export const SETUP: Setup = {
  type: 'plan',
  files: FILES,
  policy: POLICY,
  title: 'Keep the numbers',
  criteria: [],
};
