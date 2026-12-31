import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type ClaimResponse, type RepoEntry, taskDigest } from '@invitedhands/protocol';
import { ConfigSchema } from '../../src/config.ts';
import { isNameTaken, nameTaken, SOME_NAME_TAKEN } from '../../src/names.ts';
import { addProject } from '../../src/repositories.ts';
import { NoticeStore } from '../../src/state/notices.ts';
import { content, Program } from './agent-program.ts';
import { helper, YES_BY_ITSELF } from './by-itself.ts';
import { type Answer, DAY, INIT, Person, POLICY, REPO, World } from './helpers.ts';
import { withGitHub } from './public-github.ts';

/** Who takes over the name of a project must not get the help that somebody meant for the old one (SEC-241). */

const NAME = 'acme/widgets';
const TAKEN = nameTaken(REPO);

interface Numbers {
  list?: number | undefined;
  task?: number | undefined;
}

/** The board with these numbers in its answers, or with none. Everything else is the real one, or `board`. */
const withNumbers =
  (numbers: Numbers, board: typeof fetch): typeof fetch =>
  async (input, init) => {
    const response = await board(input, init);
    const { pathname } = new URL(new Request(input, init).url);
    if (!response.ok) return response;
    if (pathname === '/v1/repositories') {
      const body = (await response.json()) as { repositories?: RepoEntry[] };
      const repositories = body.repositories?.map((entry) => ({ ...entry, number: numbers.list }));
      return Response.json(repositories ? { repositories } : body);
    }
    if (pathname === '/v1/claims') {
      const body = (await response.json()) as ClaimResponse;
      if (!body.work) return Response.json(body);
      delete body.work.task.repository.number;
      if (numbers.task !== undefined) body.work.task.repository.number = numbers.task;
      body.work.task_digest = await taskDigest(body.work.task);
      return Response.json(body);
    }
    return response;
  };

async function numbered(t: TestContext) {
  const world = await World.create();
  const numbers: Numbers = {};
  const person = new Person(t, 'ann', { fetch: withNumbers(numbers, world.fetch), now: () => world.now });
  await person.join(world);
  await person.run(['projects', 'register', NAME]);
  assert.equal((await person.run(['projects', 'add', NAME])).code, 0);
  const work = (answers: Answer[] = [], ...more: string[]) => person.run(['work', ...more], answers);
  const claims = (): number => world.sent('POST', '/v1/claims');
  return { world, person, numbers, work, claims };
}

test('the first number stays next to the name, and another one ends the jobs until the person chooses again', async (t) => {
  const { person, numbers, work, claims } = await numbered(t);
  numbers.list = 7;
  assert.doesNotMatch((await person.run(['projects'])).text, /belongs to another project/);
  assert.equal(person.config().projects[0]!.number, 7);

  numbers.list = 8;
  const { text } = await person.run(['projects']);
  assert.ok(text.includes(TAKEN), text);
  assert.match(text, /acme\/widgets +another project has this name now/);
  assert.equal(person.config().projects[0]!.number, 7, 'the one that the person chose');
  assert.ok((await person.run(['status'])).text.includes(TAKEN));

  const asked = await work([], '--project', NAME);
  assert.equal(asked.code, 4, asked.text);
  assert.ok(asked.text.includes(TAKEN), asked.text);
  assert.match((await work()).text, /takes no more jobs from the projects that you chose/);
  assert.equal(claims(), 0, 'the board is not even asked');

  await person.run(['projects', 'add', NAME]);
  const [chosen] = person.config().projects;
  assert.deepEqual([chosen!.number, chosen!.taken], [undefined, undefined]);
  assert.doesNotMatch((await person.run(['projects'])).text, /belongs to another project/);
  assert.equal(person.config().projects[0]!.number, 8);
  assert.match((await work([[/Do this job now/, 'no']])).text, /One job is offered to you/);
});

test('the number in the task counts, also when the list knows nothing or still has the old one', async (t) => {
  for (const list of [undefined, 7]) {
    const { world, person, numbers, work, claims } = await numbered(t);
    Object.assign(numbers, { list, task: 7 });
    world.addIssue(2);
    await work([[/Do this job now/, 'no']]);
    assert.equal(person.config().projects[0]!.number, 7, 'the first task brought it');
    numbers.task = 8;
    const { code, text } = await work();
    assert.equal(code, 0, text);
    assert.ok(text.includes(TAKEN), text);
    assert.match(text, /The offer was given back\. Nothing was started/);
    assert.equal(person.runs.length, 0);
    assert.equal(world.sent('POST', '/release'), 2, 'somebody else can have it at once');
    assert.equal(claims(), 2);
    assert.match((await work()).text, /takes no more jobs/);
    assert.equal(claims(), 2);
  }
});

test('with the numbers of the board itself: the project is given up, and a stranger takes its name', async (t) => {
  const world = await World.create();
  const person = new Person(t, 'ann', { fetch: world.fetch, now: () => world.now });
  await person.join(world);
  await person.run(['projects', 'register', NAME]);
  await person.run(['projects', 'add', NAME]);
  assert.match((await person.run(['work'], [[/Do this job now/, 'no']])).text, /One job is offered to you/);
  const { number } = person.config().projects[0]!;
  assert.ok(number, 'the board sends one');

  world.addProject(REPO, POLICY);
  world.github.repo(REPO).project_id = 9000;
  world.addIssue(1);
  world.addIssue(2);
  world.now += 2 * DAY;
  // The board has not looked since, so its list still has the old number. The task has the new one.
  const { text } = await person.run(['work']);
  assert.ok(text.includes(TAKEN), text);
  assert.equal(person.runs.length, 0);
  assert.deepEqual([person.config().projects[0]!.number, person.config().projects[0]!.taken], [number, true]);
});

test('a computer that helps by itself starts nothing there, and says why without a name', async (t) => {
  for (const [numbers, claims] of [
    [{ list: 8 }, 0],
    [{ list: 7, task: 8 }, 1],
  ] as const) {
    const world = await World.create();
    const now: Numbers = { list: 7 };
    const { person, timer } = helper(t, world, 'writer', {
      fetch: withNumbers(now, withGitHub(world)),
    });
    assert.equal((await person.run([...INIT], [], false)).code, 0);
    await person.run(['projects', 'add', NAME]);
    await person.joinOnly(world, [YES_BY_ITSELF, [/Which projects may it help\?/, { pick: /Only/ }]]);
    await person.run(['projects', 'register', NAME]);
    await person.run(['projects']);
    assert.equal(person.config().projects[0]!.number, 7);
    Object.assign(now, numbers);
    world.now += 4 * 3_600_000;
    world.requests.length = 0;
    await timer.start();
    assert.equal(world.sent('POST', '/v1/claims'), claims);
    assert.equal(person.runs.length, 0);
    assert.equal(new NoticeStore(person.paths).load().background.said, SOME_NAME_TAKEN);
    assert.doesNotMatch(SOME_NAME_TAKEN, /acme/);
  }
});

test('an accepted condition is asked again when the name belongs to another project', async (t) => {
  const { world, person, numbers } = await numbered(t);
  const lib = { owner: 'fair', name: 'lib' };
  const condition =
    'terms: LICENSE.md, contributions_per_month: 4, applies_to: commercial use, alternative_url: "https://fair.example/buy"';
  world.addProject(
    lib,
    `version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: verified_only}\ninvitation: {mode: license_condition, condition: {${condition}}}\n`,
    'NOASSERTION',
  );
  await person.run(['projects', 'register', 'fair/lib']);
  numbers.list = 7;
  const terms = (answers: Answer[] = []) => person.run(['terms', 'fair/lib'], answers);
  await terms([[/All three/, { pick: /Accept/ }]]);
  assert.equal(person.config().commitments[0]!.number, 7);
  assert.match((await terms([[/All three/, { pick: /Accept/ }]])).text, /You accepted this on this computer/);
  numbers.list = 8;
  // The same words, and another project.
  const { text } = await terms([[/All three/, { pick: /Accept/ }]]);
  assert.match(text, /You have not decided yet/);
  const [promise, ...others] = person.config().commitments;
  assert.deepEqual([promise!.number, promise!.taken, others], [8, undefined, []]);
});

test('an assistant hears it, and only the person can choose the new project', async (t) => {
  const { person, numbers } = await numbered(t);
  numbers.list = 7;
  await person.run(['projects']);
  numbers.list = 8;
  await person.run(['projects']);
  const program = await new Program(person).start();
  const going = content(await program.call('how_is_it_going', {}));
  assert.ok((going.first as string[]).includes(TAKEN), JSON.stringify(going));
  const without = await program.call('choose_project', { repository: NAME });
  assert.doesNotMatch(JSON.stringify(without), /one of the chosen projects already/);
  await program.close();
  assert.equal(person.config().projects[0]!.taken, true, 'nobody answered');
});

test('what somebody promised to the old project is not a promise to the new one', () => {
  const kept = { ...REPO, number: 7, taken: true as const };
  const promised = {
    ...{ ...kept, contributions_per_month: 2, accepted_at: 1 },
    condition_digest: `sha256:${'a'.repeat(64)}`,
  };
  const config = ConfigSchema.parse({
    ...{ version: 1, board: null, login: null, consent: undefined },
    projects: [{ ...kept, reason: 'manual' }],
    commitments: [promised],
  });
  assert.equal(isNameTaken(config, { owner: 'ACME', name: 'Widgets' }), true);
  const again = addProject(config, { ...REPO, number: 8 }, 'manual');
  assert.deepEqual([again.projects.length, again.projects[0]!.number, again.commitments], [1, 8, []]);
  assert.equal(isNameTaken(again, REPO), false);
  const only = { ...config, projects: [] };
  assert.equal(isNameTaken(only, REPO), true, 'a promise alone counts as well');
});
