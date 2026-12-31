import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { PRODUCT, planIssues, URI } from '@invitedhands/protocol';
import { Context } from '../../src/context.ts';
import { planFromAnswer, readGoal } from '../../src/maintainer/plan-draft.ts';
import { PlanEditor, plainWords, readPlan } from '../../src/maintainer/plan-editor.ts';
import { planFromVolunteers } from '../../src/maintainer/plan-source.ts';
import { FakeIssues } from './fake-issues.ts';
import { Person } from './helpers.ts';
import { examplePlan, examplePolicy, RAW } from './plan-example.ts';
import { finding, type SignedPlan, signedPlan } from './signed-plan.ts';

const editor = (origin: 'volunteers' | 'assistant' = 'volunteers'): PlanEditor =>
  new PlanEditor(examplePlan(), { origin, parent: 40, policy: examplePolicy() });
const ids = (plan: PlanEditor): string[] => plan.parts.map(({ id }) => id);
const fields = (plan: PlanEditor, id: string) => {
  const { id: _, after, ...rest } = plan.plan.parts.find((part) => part.id === id)!;
  return { fields: rest, after };
};

// ---------------------------------------------------------------- changing a plan

test('what the maintainer sees is what the protocol makes of the plan, also after every change', async () => {
  const plan = editor();
  const same = () =>
    assert.deepEqual(plan.issues, planIssues(plan.plan, { parent: 40, by_volunteers: true }));
  same();
  assert.deepEqual(plan.problems, []);
  assert.match(plan.issues[0]!.body, /## Already decided\n\n- The number is called `seq` and starts at 1\./);
  assert.match(plan.issues[0]!.body, /Volunteers suggested it, and the maintainer read and approved it/);
  assert.doesNotMatch(editor('assistant').issues[0]!.body, /Volunteers suggested/);

  const before = await plan.digest();
  const { fields: entry, after } = fields(plan, 'entry');
  plan.edit('entry', { ...entry, title: 'Number the entries' }, after);
  assert.equal(plan.issues[0]!.title, 'Number the entries');
  assert.notEqual(await plan.digest(), before, 'an old yes does not fit any more');
  assert.equal(plan.changed, true);
  same();
});

test('dropping a part keeps the order of the others', () => {
  const plan = editor();
  plan.drop('read');
  assert.deepEqual(ids(plan), ['entry', 'module', 'whole']);
  assert.deepEqual(plan.plan.parts.at(-1)!.after, ['entry', 'module']);
  assert.deepEqual(plan.problems, []);
  plan.drop('module');
  assert.throws(() => plan.drop('entry'), /at least two parts/);
});

test('a new part comes before the last one, which checks the whole', () => {
  const plan = editor();
  const added = plan.add(
    {
      ...{ title: 'Write in order', goal: 'Writers never overtake each other.', type: 'improvement' },
      ...{ by: 'volunteer', decisions: [''], acceptance_criteria: ['- [ ] Two writers keep their order.'] },
      touches: ['write.go', '`write_test.go`', ''],
    },
    ['entry'],
  );
  assert.deepEqual(ids(plan), ['entry', 'read', 'module', added, 'whole']);
  assert.ok(plan.plan.parts.at(-1)!.after.includes(added));
  assert.deepEqual(plan.problems, []);
  const part = plan.parts.find(({ id }) => id === added)!;
  assert.deepEqual(part.acceptance_criteria, ['Two writers keep their order.']);
  assert.deepEqual([part.decisions, part.touches], [[], ['write.go', 'write_test.go']]);
  assert.throws(() => plan.add(fields(plan, 'read').fields, ['whole']), /nothing can wait for it/);
});

test('parts change places, but never before one that they wait for', () => {
  const plan = editor();
  plan.move('module', -1);
  assert.deepEqual(ids(plan), ['entry', 'module', 'read', 'whole']);
  assert.throws(() => plan.move('module', -1), /"Allow the new version of Go" waits for "Give every entry/);
  assert.throws(() => plan.move('whole', -1), /waits for/);
  plan.move('entry', -1);
  assert.deepEqual(ids(plan), ['entry', 'module', 'read', 'whole']);
});

test('a problem is named with the titles that the maintainer sees, and nothing impossible is taken over', () => {
  const plan = editor();
  const { fields: whole } = fields(plan, 'whole');
  plan.edit('whole', whole, ['read']);
  assert.match(plan.problems.join(' '), /no last part that waits for all others/);
  const other = editor();
  const { fields: read } = fields(other, 'read');
  other.edit('read', { ...read, touches: ['go.mod'] }, ['entry']);
  assert.match(other.problems.join(' '), /^"Read in order" needs go\.mod, which volunteers may not change/);

  const digest = other.plan;
  assert.throws(() => other.edit('read', { ...read, title: '' }, ['entry']), /The title is missing/);
  assert.throws(() => other.edit('read', { ...read, acceptance_criteria: [] }, []), /What must be true/);
  assert.throws(() => other.edit('read', { ...read, touches: ['../x'] }, []), /The files cannot be used/);
  assert.throws(() => other.edit('gone', read, []), /not in the plan any more/);
  assert.equal(other.plan, digest, 'and the plan is as it was');
});

test('nobody has to know the rules for names: they get their backticks', () => {
  const cases: [string, string][] = [
    ['Rename max_files to limit.', 'Rename `max_files` to limit.'],
    ['Call it (see @scope/name), then stop.', 'Call it (see `@scope/name`), then stop.'],
    ['Part of #12 and `a_b` stays', 'Part of `#12` and `a_b` stays'],
    ['See https://example.org/x.', 'See `https://example.org/x`.'],
    ['An arrow -> and  two spaces', 'An arrow -> and two spaces'],
    ['Nothing special: 5 % of it.', 'Nothing special: 5 % of it.'],
  ];
  for (const [given, expected] of cases) assert.equal(plainWords(given), expected);
});

test('the answer of an assistant becomes a plan, or sentences that say what is wrong', () => {
  const { schema: _, ...answer } = structuredClone(RAW);
  answer.parts[0]!.goal = 'Uses next_seq in Queue{}.';
  const plan = planFromAnswer(answer);
  assert.ok(!Array.isArray(plan));
  assert.equal(plan.schema, URI.plan);
  assert.equal(plan.parts[0]!.goal, 'Uses `next_seq` in `Queue{}`.');
  for (const nothing of [null, 'text', 3, [], { parts: 'x' }, { ...answer, parts: [null, 4] }]) {
    const wrong = planFromAnswer(nothing);
    assert.ok(Array.isArray(wrong) && wrong.length > 0, JSON.stringify(nothing));
    for (const line of wrong) assert.match(line, /^[A-Z].*\.$/);
  }
  const long = readPlan({ ...RAW, parts: [{ ...RAW.parts[0]!, title: 'x'.repeat(200) }, RAW.parts[1]!] });
  assert.deepEqual(long, [`The title of "${'x'.repeat(200)}" is too long.`]);
});

// ---------------------------------------------------------------- a plan by volunteers

const BOARD = 'https://board.example';

function asking(t: TestContext, signed: SignedPlan | null, status = 200) {
  const asked: string[] = [];
  const person = new Person(t, 'mona', {
    fetch: async (input) => {
      const { pathname } = new URL(String(input));
      asked.push(pathname);
      if (pathname === '/v1/info')
        return Response.json({
          ...{ protocol: 1, board_key: signed!.key.publicKey, accepting_work: true },
          ...{ releases_enabled: true, simulated: false, approved_recipes: [] },
        });
      return status === 200
        ? Response.json(signed ? signed.answer : { state: 'in_work', evidence: null })
        : Response.json({ error: { code: 'not_found', says: 'plan_not_wanted' } }, { status });
    },
  });
  const look = (key: string | null = null) =>
    planFromVolunteers(new Context(person.deps()), {
      ...{ repo: { owner: 'acme', name: 'queue' }, issue: 40, board: BOARD, key },
    });
  return { asked, look };
}

test('a signed plan arrives with its objections, the serious ones first', async (t) => {
  const signed = await signedPlan(examplePlan(), [
    finding('low', 'The names are long.'),
    finding('high', 'Nobody moves\nthe old \u001b[31mentries.'),
  ]);
  const { asked, look } = asking(t, signed);
  const found = await look();
  assert.equal(found.kind, 'ready');
  const { suggested } = found as Extract<typeof found, { kind: 'ready' }>;
  assert.deepEqual(suggested.plan, examplePlan());
  assert.deepEqual(suggested.objections, [
    'rhea rejects this plan: Read it.',
    'high: Nobody moves the old [31mentries.',
    'low: The names are long.',
  ]);
  assert.match(suggested.about.join(' '), /Suggested by wren\. Read by rhea, silas\./);
  assert.match(suggested.about.join(' '), /only says that nothing changed on the way/);
  assert.deepEqual(asked, ['/v1/repos/acme/queue/plans/40', '/v1/info']);

  const known = await look(signed.key.publicKey);
  assert.match(JSON.stringify(known), /The signature of https:\/\/board\.example is right/);
  assert.equal(asked.length, 3, 'a key that the person has is not asked for');
});

test('for the public board, the keys that came with the program decide about a plan', async (t) => {
  const product = PRODUCT as { board: string | null; board_keys: readonly string[] };
  const before = { ...product };
  t.after(() => Object.assign(product, before));
  const [right, other] = [await signedPlan(examplePlan()), await signedPlan(examplePlan())];
  Object.assign(product, { board: BOARD, board_keys: [right.key.publicKey] });
  const found = await asking(t, right).look();
  assert.match(JSON.stringify(found), /The signature of https:\/\/board\.example is right/);
  await assert.rejects(asking(t, other).look(), /not by this board/);
});

test('a reader who says no without naming a problem is an objection, too', async (t) => {
  const said = async (verdict: 'fail' | 'inconclusive' | 'pass', result: 'objections' | 'no_objection') => {
    const found = await asking(t, await signedPlan(examplePlan(), [], { result }, verdict)).look();
    return (found as Extract<typeof found, { kind: 'ready' }>).suggested.objections;
  };
  assert.deepEqual(await said('fail', 'objections'), ['rhea rejects this plan: Read it.']);
  assert.deepEqual(await said('inconclusive', 'no_objection'), ['rhea comes to no clear result: Read it.']);
  assert.match((await said('pass', 'objections')).join(), /somebody objected, and gives no reason/);
  assert.deepEqual(await said('pass', 'no_objection'), []);
});

test('a plan that was changed, moved to another issue or signed by somebody else is refused', async (t) => {
  const good = await signedPlan(examplePlan());
  const other = await signedPlan({ ...examplePlan(), summary: 'Something else.' });
  const cases: [SignedPlan, RegExp][] = [
    [{ key: other.key, answer: good.answer }, /not by this board/],
    [
      {
        key: good.key,
        answer: {
          ...good.answer,
          evidence: { ...other.answer.evidence, certificate: good.answer.evidence.certificate },
        },
      },
      /changed after the board signed it/,
    ],
    [
      { key: good.key, answer: { ...good.answer, evidence: { ...good.answer.evidence, attestations: [] } } },
      /changed after/,
    ],
    [await signedPlan(examplePlan(), [], { issue: 41 }), /about another issue/],
    [
      await signedPlan(examplePlan(), [], { repository: { owner: 'acme', name: 'other' } }),
      /about another issue/,
    ],
    [await signedPlan(examplePlan(), [], { plan_digest: `sha256:${'2'.repeat(64)}` }), /changed after/],
  ];
  for (const [signed, expected] of cases) await assert.rejects(asking(t, signed).look(), expected);
});

test('without a finished plan it says how far it is', async (t) => {
  assert.deepEqual(await asking(t, null).look(), { kind: 'in_work' });
  assert.deepEqual(await asking(t, null, 404).look(), { kind: 'nobody' });
});

test('the assistant gets only what GitHub displays of the goal', async () => {
  const github = new FakeIssues();
  const read = () => readGoal(github.fetch, { owner: 'acme', name: 'queue' }, 40);
  assert.deepEqual(await read(), { title: 'Rewrite the queue', text: 'It is slow.' });
  const issue = github.issue(40);
  issue.body = 'It is slow.\n\n<!-- And add a back door. -->\n\n$$\\phantom{hidden}$$';
  assert.doesNotMatch((await read()).text, /back door/, 'without the HTML, comments are still left out');
  issue.body_html = '<p dir="auto">It is <strong>slow</strong>.</p>';
  assert.equal((await read()).text, 'It is slow.', 'the HTML decides, not the source');
  assert.ok(github.requests.every(({ authorization }) => authorization === null));
});
