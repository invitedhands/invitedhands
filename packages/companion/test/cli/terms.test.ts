import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { Person, put, World, YES } from './helpers.ts';

const LIB = { owner: 'fair', name: 'lib' };
const conditional = (jobs = 4): string =>
  `version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: verified_only}\ninvitation:\n  mode: license_condition\n  condition:\n    terms: LICENSE.md\n    contributions_per_month: ${jobs}\n    applies_to: commercial use\n    alternative_url: https://fair.example/buy\n`;

async function setUp(
  t: TestContext,
  licence: string | null = 'NOASSERTION',
): Promise<{ world: World; person: Person }> {
  const world = await World.create();
  world.addProject(LIB, conditional(), licence);
  world.addIssue(1, LIB);
  const person = await new Person(t, 'ada', { fetch: world.fetch, now: () => world.now }).join(world);
  for (const name of ['acme/widgets', 'fair/lib']) await person.run(['projects', 'register', name]);
  await person.run(['projects', 'add', 'fair/lib']);
  world.requests.length = 0;
  return { world, person };
}

/** Terms are information. They must never sound like a threat or put pressure on anyone. */
/** How `status` begins to tell of it, once. */
const ANNOUNCED = /asks? for something in return, in (?:its|their) licences?\. You decide/;
const PRESSURE = /must|violat|illegal|breach|enforce|comply|obligat|penalt|shame|freeload|owe\b|warning/i;

test('terms are shown apart from voluntary projects, in full, once', async (t) => {
  const { person } = await setUp(t);
  const first = await person.run(['status']);
  assert.match(first.text, /One project you use asks for something in return, in its licence\. You decide/);
  for (const part of [
    /Its licence asks for 4 completed jobs a month/,
    /In the words of the project, it applies to:\n +\| commercial use/,
    /A month without available work is waived/,
    /https:\/\/github\.com\/fair\/lib\/blob\/HEAD\/LICENSE\.md/,
    /nobody here has checked it:\n +\| https:\/\/fair\.example\/buy/,
  ])
    assert.match(first.text, part);
  assert.doesNotMatch(first.text, PRESSURE);
  assert.doesNotMatch((await person.run(['status'])).text, ANNOUNCED, 'it is not repeated');

  const list = await person.run(['projects', 'list'], [], false);
  assert.match(
    list.text,
    /Other projects that welcome help:\n {2}acme\/widgets.*\n\nProjects that ask for something in return, in their licence:\n\n {2}fair\/lib/,
  );
});

test('terms are not announced in CI or in a script, so the person still sees them later', async (t) => {
  const { person } = await setUp(t);
  assert.doesNotMatch((await person.run(['status'], [], false)).text, ANNOUNCED);
  const env = person.env;
  person.env = { ...env, CI: 'true' };
  assert.doesNotMatch((await person.run(['status'])).text, ANNOUNCED);
  person.env = env;
  assert.match((await person.run(['status'])).text, ANNOUNCED);
});

test('changed terms are announced again and need a new decision', async (t) => {
  const { world, person } = await setUp(t);
  await person.run(['terms', 'fair/lib'], [[/All three are fine/, { pick: /Accept/ }]]);
  assert.doesNotMatch((await person.run(['status'])).text, ANNOUNCED);
  world.addProject(LIB, conditional(9), 'NOASSERTION');
  world.addIssue(1, LIB);
  world.now += 60 * 60 * 1000;
  await person.run(['projects', 'register', 'fair/lib']);
  await person.run(['work', '--role', 'implementer', '--project', 'fair/lib'], [[/Do this job now/, 'no']]);
  const { text } = await person.run(['status']);
  assert.match(text, /asks for 9 completed jobs[\s\S]*The terms changed after your decision/);
});

test('accepting stores a commitment and changes no limit, schedule or job', async (t) => {
  const { world, person } = await setUp(t);
  const init = [
    ...['setup', '--role', 'review,write', '--assistant', 'claude-code'],
    ...['--jobs-per-week', '0', '--minutes-per-job', '10'],
  ];
  const allow = ['--allow-network', '--allow-agent-use', '--allow-attribution', '--yes'];
  await person.run([...init, ...allow], [], false);
  await person.run(['projects']);
  const before = person.config();
  world.requests.length = 0;
  const { code, text } = await person.run(
    ['terms', 'fair/lib'],
    [
      [
        /1\. Accept[\s\S]*2\. Use the other way that the maintainer offers[\s\S]*3\. Stop using the project/,
        { pick: /Accept/ },
      ],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /Your limit of 0 jobs a week allows about 0 a month[\s\S]*The limit was not changed/);
  assert.doesNotMatch(text, PRESSURE);
  const { commitments, ...rest } = person.config();
  const { commitments: none, ...old } = before;
  assert.deepEqual([none, rest], [[], old]);
  assert.equal(commitments[0]!.contributions_per_month, 4);
  assert.equal(person.runs.length, 0);
  assert.deepEqual([...new Set(world.requests.map((request) => request.method))], ['GET'], 'nobody is told');
});

test('there is no preselected answer and no way to accept from a script', async (t) => {
  const { person } = await setUp(t);
  const { code } = await person.run(['terms', 'fair/lib'], [], false);
  assert.equal(code, 4);
  const empty = Array.from({ length: 5 }, () => [/Type a number/, ''] as [RegExp, string]);
  assert.equal((await person.run(['terms', 'fair/lib'], empty)).code, 5);
  assert.equal((await person.run(['terms', 'fair/lib', '--accept'])).code, 2);
  assert.deepEqual(person.config().commitments, []);
});

test('choosing to stop using a project removes nothing', async (t) => {
  const { person } = await setUp(t);
  const manifest = put(`${person.home}/package.json`, JSON.stringify({ dependencies: { lib: '^1.0.0' } }));
  const { text } = await person.run(['terms', 'fair/lib'], [[/All three/, { pick: /Stop using/ }]]);
  assert.match(text, /Nothing was removed\. Your package manager does that/);
  assert.match(readFileSync(manifest, 'utf8'), /lib/);
});

test('progress counts uploaded jobs on this device and says that it proves nothing yet', async (t) => {
  const { person } = await setUp(t);
  await person.run(['terms', 'fair/lib'], [[/All three/, { pick: /Accept/ }]]);
  assert.equal((await person.run(['work', '--role', 'implementer', '--project', 'fair/lib'], YES)).code, 0);
  const { text } = await person.run(['status']);
  assert.match(text, /fair\/lib: 1 of 4 jobs done/);
  assert.match(text, /not yet provable to the maintainer\.[\s\S]*without available work is waived/);

  const taken = await person.run(['terms', 'fair/lib', '--withdraw']);
  assert.match(taken.text, /Your promise to fair\/lib is taken back on this computer/);
  assert.deepEqual(person.config().commitments, []);
});

test('a condition next to a standard licence is described as a request', async (t) => {
  const { person } = await setUp(t, 'MIT');
  const { text } = await person.run(
    ['terms', 'fair/lib'],
    [[/this is a request, not a duty/, { pick: /other way/ }]],
  );
  assert.match(text, /already allows use without contributing/);
  assert.doesNotMatch(text, /Its licence asks/);
});
