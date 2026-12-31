import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '../../../packages/companion/src/context.ts';
import { planFromVolunteers } from '../../../packages/companion/src/maintainer/plan-source.ts';
import { examplePlan } from '../../../packages/companion/test/cli/plan-example.ts';
import { finding, signedPlan } from '../../../packages/companion/test/cli/signed-plan.ts';
import { BOARD, SplitProject } from '../../../packages/companion/test/cli/split-project.ts';

/** What a maintainer learns about a plan that volunteers wrote and read. GitHub and the board are made up. */

test('a maintainer learns that a reader objected to a plan, also when the reader named no single problem', async (t) => {
  const project = new SplitProject(t);
  const shown = async (plan: typeof project.plan): Promise<string> => {
    project.plan = plan;
    const ctx = new Context(project.person.deps());
    const where = { repo: { owner: 'acme', name: 'queue' }, issue: 40, board: BOARD, key: null };
    const state = await planFromVolunteers(ctx, where);
    assert.equal(state.kind, 'ready');
    return state.kind === 'ready' ? [...state.suggested.about, ...state.suggested.objections].join('\n') : '';
  };
  const agreed = await shown(await signedPlan(examplePlan()));
  assert.match(
    await shown(await signedPlan(examplePlan(), [finding('high', 'Too big.')])),
    /Too big/,
    'control',
  );
  // A verdict "fail" needs no finding, and the board signs "objections" for it.
  const objected = await shown(await signedPlan(examplePlan(), [], { result: 'objections' }));
  assert.notEqual(objected, agreed, 'it reads exactly like a plan to which nobody objected');
  assert.match(objected, /object/i);
});
