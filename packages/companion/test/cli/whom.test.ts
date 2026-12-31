import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { ConfigSchema } from '../../src/config.ts';
import { whomText } from '../../src/flow/setup.ts';
import { content, Program, typed } from './agent-program.ts';
import {
  type Answer,
  DETAILS,
  fakeAdapter,
  installAgent,
  NOW,
  Person,
  POLICY,
  REPO,
  World,
  YES,
} from './helpers.ts';

/** "Whom would you like to help?": wherever help is needed, or only projects of one's own choice. */

const OTHER = { owner: 'octo', name: 'tools' };
const setUp = (whom: RegExp, more: Answer[] = []): Answer[] => [
  DETAILS,
  [/Whom would you like to help\?/, { pick: whom }],
  [/How would you like to help\?/, ''],
  [/How many jobs a week/, { pick: /Two, at most/ }],
  [/Is this right\?/, { pick: /Yes, start/ }],
  ...more,
];

async function somebody(t: TestContext) {
  const world = await World.create();
  world.addProject(OTHER, POLICY);
  const person = new Person(t, 'ada', {
    ...{ fetch: world.fetch, now: () => world.now },
    runner: { adapters: async () => [fakeAdapter()] },
  });
  installAgent(person.home);
  const asked = (): unknown[] =>
    world.requests
      .filter(({ path }) => path === '/v1/claims')
      .map(({ body }) => (JSON.parse(body) as { repositories: unknown }).repositories);
  return { world, person, asked };
}

test('whoever helps only projects of their choice names them right after the questions', async (t) => {
  const { person } = await somebody(t);
  const { code, text } = await person.run(
    ['setup'],
    setUp(/Only projects that I choose/, [
      [/Which projects would you like to help\?[\s\S]*Names of projects/, 'widgets'],
      [
        /"widgets" is not the name of a project[\s\S]*Names of projects/,
        'acme/widgets, https://github.com/octo/tools',
      ],
    ]),
  );
  assert.equal(code, 0, text);
  assert.match(text, /Chosen: acme\/widgets, octo\/tools\./);
  const { wherever, projects } = person.config();
  assert.deepEqual([wherever, projects.map(({ owner, name }) => ({ owner, name }))], [false, [REPO, OTHER]]);
  assert.match((await person.run(['status', '--offline'])).text, /Helps: only the projects that you chose/);
});

test('without a name no job starts, and it says how to choose one', async (t) => {
  const { world, person, asked } = await somebody(t);
  const { text } = await person.run(['setup'], setUp(/Only projects/, [[/Names of projects/, '']]));
  assert.match(text, /You have not chosen a project yet, so no job can start\.[\s\S]*projects add/);
  await person.joinOnly(world);
  world.requests.length = 0;
  const work = await person.run(['work'], []);
  assert.equal(work.code, 4, work.text);
  assert.match(work.text, /You have not chosen a project yet/);
  assert.deepEqual(asked(), [], 'the noticeboard was not asked for a job from anywhere');
});

test('with "wherever", the chosen projects are asked first, and then all others', async (t) => {
  const { world, person, asked } = await somebody(t);
  await person.run(['setup'], setUp(/Wherever help is needed/));
  await person.joinOnly(world);
  await person.run(['projects', 'add', 'octo/tools'], [], false);
  assert.match(
    (await person.run(['status', '--offline'])).text,
    /Helps: the projects that you chose first, then wherever help is needed/,
  );
  world.requests.length = 0;
  const { text } = await person.run(['work'], []);
  assert.match(text, /Asking for one job in: octo\/tools\. If nothing waits there, wherever help is needed/);
  assert.deepEqual(asked(), [[OTHER], []]);
  world.requests.length = 0;
  await person.run(['work', '--project', 'octo/tools'], []);
  assert.deepEqual(asked(), [[OTHER]], 'a named project is the only one');
});

test('in the forms of an assistant it is the same, and only the person can answer', async (t) => {
  const { person } = await somebody(t);
  await person.run(['setup'], setUp(/Wherever help is needed/));
  const program = await new Program(person).start();
  const change = (more: object = {}) => program.call('change_settings', { setting: 'where', ...more });
  program.answers.push(/^Only projects that I choose$/, typed({ projects: 'widgets' }), /^Yes$/);
  program.answers.push(typed({ projects: 'acme/widgets' }));
  assert.match(
    JSON.stringify(content(await change())),
    /You help: only projects that you choose.*Chosen: acme\/widgets/,
  );
  assert.match(program.forms[0]!.message, /^Now: wherever help is needed\. Whom would you like to help\?/);
  assert.match(program.forms[2]!.message, /^That did not work\. Try again\?/);
  for (const { message } of program.forms) assert.ok(message.split('\n').length <= 4, message);
  assert.deepEqual([person.config().wherever, person.config().projects.length], [false, 1]);

  const forms = program.forms.length;
  assert.match(JSON.stringify(await change({ answer: 'any' })), /[Uu]nrecognized|isError":true|"error"/);
  assert.equal(program.forms.length, forms, 'an answer in the arguments is refused');
  assert.equal(person.config().wherever, false);
  await program.close();
});

test('settings from before the question mean what they meant', () => {
  const old = (projects: object[]) => ConfigSchema.parse({ version: 1, board: null, login: null, projects });
  assert.equal(whomText(old([])), 'wherever help is needed');
  assert.equal(whomText(old([{ ...REPO, reason: 'manual' }])), 'only the projects that you chose');
});

test('the first look in a new month says once what came of the one before', async (t) => {
  const { world, person } = await somebody(t);
  await person.join(world);
  await person.run(['projects', 'register', 'acme/widgets'], []);
  const { code, text } = await person.run(['work', '--role', 'implementer'], YES);
  assert.equal(code, 0, text);
  const status = async (): Promise<string> => (await person.run(['status', '--offline'])).text;
  assert.doesNotMatch(await status(), /your computer helped/, 'not in the same month');
  world.now = NOW + 10 * 24 * 60 * 60 * 1000;
  assert.match(await status(), /In December your computer helped 1 project\. Thank you\./);
  assert.doesNotMatch(await status(), /your computer helped/, 'only once');
});
