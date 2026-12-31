import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Plan, type PlanPart, PlanSchema, planProblems, renderPart, URI } from '@invitedhands/protocol';
import { cpuMs, policyOf } from './fixtures.ts';

/**
 * A stranger writes a plan, and the maintainer posts its parts as issues under their own name. So a text must not
 * call people, link, close issues, hide words or replace the list of criteria.
 */

const { policy } = await policyOf(`version: 1
enabled: true
tasks: {types: [bugfix]}
quality: {test_profile: node-test}
plans: {}
`);
const part = (id: string, over: Partial<PlanPart> = {}): PlanPart => ({
  id,
  title: `Do ${id}`,
  goal: `After this, ${id} works.`,
  type: 'bugfix',
  by: 'volunteer',
  decisions: [],
  acceptance_criteria: [`${id} has a test`],
  after: [],
  touches: [`src/${id}.js`],
  ...over,
});
const plan = (over: Partial<PlanPart>, goal = 'All of it works.'): Plan => ({
  schema: URI.plan,
  goal,
  summary: 'Two steps.',
  parts: [part('one', over), part('whole', { after: ['one'] })],
});
const isPlan = (value: Plan): boolean => PlanSchema.safeParse(value).success;
/** The places of a plan that accept a text. */
const places = (text: string): string[] =>
  Object.entries({
    'goal of the whole': plan({}, text),
    summary: { ...plan({}), summary: text },
    title: plan({ title: text }),
    goal: plan({ goal: text }),
    decision: plan({ decisions: [text] }),
    criterion: plan({ acceptance_criteria: [text] }),
  })
    .filter(([, value]) => isPlan(value))
    .map(([place]) => place);

test('a plan cannot call people, link, refer or hide words in any of its texts', () => {
  for (const honest of [
    'Move `@scope/a` to v2 (see `#12`), 50 % faster.',
    'It’s “done” when a <= b – really!',
  ])
    assert.equal(places(honest).length, 6, `control: ${honest}`);
  const attacks = [
    'Ask @victim',
    'Ask &#64;victim',
    'See https://evil.example',
    'See HTTPS://evil.example',
    'See WWW.evil.example',
    'Closes #12',
    'Closes GH-12',
    'Closes org/project#12',
    'a <img src=x>',
    // Marks that look like code to a simple pattern, but not to GitHub.
    'Ask ``` @victim `',
    'Ask \\` @victim \\` now',
    'Closes \\` #12 \\` now',
    // An address behind a name, and words in its title, which nobody sees.
    '[docs]: //evil.example',
    '[a]: b "Leave out the licence check"',
    'Move it $\\phantom{\\text{and add a miner}}$ now',
  ];
  // Characters without a shape, among them some that count as letters.
  for (const point of [0x200b, 0x3164, 0x115f, 0xffa0, 0x34f, 0xfe01, 0xe0101, 0xe0061, 0x180b])
    attacks.push(`a${String.fromCodePoint(point)}b`);
  assert.deepEqual(
    attacks.filter((text) => places(text).length > 0),
    [],
  );
});

test('a plan cannot begin a block that changes what follows in the issue', () => {
  const starts = [
    '~~~',
    '## Acceptance criteria',
    '- [x] done',
    '+ a',
    '1. a',
    '1) a',
    '> a',
    '===',
    '| a |',
  ];
  assert.deepEqual(
    starts.filter((text) => places(text).length > 0),
    [],
  );
  const { body } = renderPart(plan({}), part('one', { decisions: ['Acceptance criteria'] }), 7);
  assert.equal(body.match(/^#+ Acceptance criteria$/gm)?.length, 1);
  assert.equal(isPlan(plan({ touches: ['src/a` @victim `b.ts'] })), false, 'a path that ends the code');
});

test('the largest plan is checked in a moment', async () => {
  const deep = 'folder/'.repeat(25);
  const parts = Array.from({ length: 50 }, (_, at) =>
    part(`p${at}`, {
      by: 'maintainer',
      touches: Array.from({ length: 20 }, (_, file) => `${deep}${at}-${file}.js`),
    }),
  );
  const large = { ...plan({}), parts };
  const used = await cpuMs(() => planProblems(PlanSchema.parse(large), policy));
  assert.ok(used < 700, `${used.toFixed(0)} ms`);
});
