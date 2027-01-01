import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { KNOWN_AGENTS } from '../../src/agents.ts';
import { OLDEST_NODE } from '../../src/commands/system.ts';
import { ConfigSchema } from '../../src/config.ts';
import {
  agreed,
  answersOf,
  type Draft,
  draftOf,
  helpForm,
  NOTHING,
  nextPermission,
  nextQuestion,
  QUESTIONS,
  questionsFor,
  questionText,
  summaryOf,
  whatHappens,
  withParts,
} from '../../src/flow/questions.ts';
import { type Part, workerName } from '../../src/flow/setup.ts';
import { labelOf, pagesOf, ROWS, rowsOf } from '../../src/mcp/rows.ts';
import { afterReading, Program, sentencesOf } from './agent-program.ts';
import {
  type Answer,
  contribute,
  DETAILS,
  fakeAdapter,
  INIT,
  installAgent,
  installDocker,
  Person,
  REPO,
  ROOT,
  World,
  withRole,
  withTests,
  YES,
} from './helpers.ts';

/** One question at a time, only the ones that matter, and nobody hears about a program that they do not need. */

/** Every word for what only somebody who runs tests needs. */
const CONTAINER = /docker|podman|container|\bimages?\b|closed box/i;

const NO_AGENTS = { found: [], blocked: [], unusable: [], choices: [], only: null, containers: true };
const BASE: Draft = {
  ...NOTHING,
  ...{ where: 'any', help: ['review'], agent: 'claude-code', amount: { jobs: 1, minutes: 15 } },
  ...{ network: true, agent_use: true, attribution: true },
};

test('each question comes only when it matters after the answers before it', () => {
  const of = (over: Partial<Draft>): string => questionsFor({ ...BASE, ...over }).join(' ');
  assert.equal(of({}), 'where help agent amount network agent_use attribution');
  assert.equal(of({ help: ['write'] }), 'where help plans agent amount network agent_use attribution');
  assert.equal(
    of({ help: ['test'] }),
    'where help amount network attribution',
    'no assistant works, so none is allowed',
  );
  assert.equal(of({ help: ['review', 'test'] }), of({}), 'a switch, and no question of its own');
  assert.equal(of({ agent: 'later' }), 'where help agent amount network attribution');
  // Whoever has answered nothing yet sees the largest number first, and it only shrinks.
  assert.equal(questionsFor(NOTHING).length, 7);
});

test('an answer that did not matter before is asked for as soon as it does, and is never taken as a yes', () => {
  const tests = draftOf(
    ConfigSchema.parse({
      ...{
        version: 1,
        board: null,
        login: null,
        roles: ['test_run'],
        consent: { network: 1, attribution: 1 },
      },
    }),
  );
  assert.deepEqual([tests.help, tests.agent_use, nextQuestion(tests)], [['test'], null, null]);
  assert.equal(nextQuestion({ ...tests, help: ['review'] }), 'agent');
  const open: Draft = { ...tests, help: ['review'], agent: 'claude-code' };
  assert.deepEqual([nextQuestion(open), nextPermission(open)], [null, 'agent_use']);
  assert.throws(() => answersOf({ ...tests, help: ['review'] }), /still open/);

  const answers = answersOf({ ...BASE, help: ['test'], keep_images: true });
  assert.deepEqual([answers.adapter, answers.agentUse, answers.keepImages], [null, false, true]);
  assert.equal(answersOf({ ...BASE, keep_images: true }).keepImages, false, 'nothing is downloaded for them');
  const mixed = ConfigSchema.parse({ version: 1, board: null, login: null, roles: ['security'] });
  assert.equal(draftOf(mixed).help, null, 'a mix that only an editor can make is asked about, not guessed');
});

const MIXES: Part[][] = [
  ...[['review'], ['write'], ['test'], ['review', 'write'], ['review', 'test'], ['write', 'test']],
  ['review', 'write', 'test'],
] as Part[][];

test('every mix of the switches is saved as it was chosen and comes back the same, and no switch is no answer', () => {
  for (const help of MIXES) {
    const { roles } = answersOf({ ...BASE, help, plans: false });
    const saved = ConfigSchema.parse({ version: 1, board: null, login: null, roles });
    assert.deepEqual(draftOf(saved).help, help);
    assert.equal(roles.includes('implementer'), help.includes('write'), 'writing only where it is on');
    assert.equal(roles.includes('correctness'), help.includes('review'), 'and reviewing as well');
  }
  assert.equal(withParts(BASE, []), null);
  assert.throws(() => answersOf({ ...BASE, help: null }), /still open/);
});

test('running tests is off at the start, says what it does, and is only there where it can run', () => {
  const here = (containers: boolean, help: Part[] | null = null) =>
    helpForm({ ...BASE, help }, { ...NO_AGENTS, containers }, '').fields;
  assert.deepEqual(
    here(true).map(({ name, on }) => [name, on]),
    [
      ['review', true],
      ['write', true],
      ['test', false],
    ],
  );
  assert.match(here(true)[2]!.hint!, /Runs code of projects on this computer/);
  assert.deepEqual(
    here(false).map(({ name }) => name),
    ['review', 'write'],
  );
  assert.equal(here(false, ['test']).length, 3, 'whoever has it on can switch it off everywhere');
});

test('the last question names everything that a yes allows, in what a form shows at once', () => {
  const agents = KNOWN_AGENTS.map(({ id }) => id);
  const no = [null, false];
  let seen = 0;
  for (const help of MIXES)
    for (const agent of [...agents, 'simulated', 'later'])
      for (const plans of [true, false])
        for (const [network, agent_use, attribution] of [
          ...no.flatMap((a) => no.flatMap((b) => no.map((c) => [a, b, c]))),
        ] as (null | false)[][]) {
          const amount = { jobs: 50, minutes: 120 };
          const draft = { ...BASE, help, agent, plans, amount, network, agent_use, attribution } as Draft;
          const allowed = answersOf(agreed(draft));
          const pages = pagesOf(whatHappens(draft), ROWS - 1);
          assert.equal(pages.length, 1, `not seen at once: ${pages.flat().join(' ')}`);
          const text = pages[0]!.join(' ');
          const says = (given: boolean, words: string | RegExp): void =>
            assert.equal(new RegExp(words).test(text), given, `${words} in: ${text}`);
          says(allowed.network, 'The noticeboard is contacted');
          says(allowed.attribution, 'Your GitHub name is public');
          const plan = agent === 'simulated' ? '' : ' on your plan';
          says(allowed.agentUse, `${workerName(agent).slice(1)} .*${plan}, at most 50 jobs a week`);
          says(allowed.roles.includes('test_run'), /Tests run projects’ code on this computer/);
          if (allowed.agentUse) {
            says(allowed.roles.includes('implementer'), /writes/);
            says(allowed.roles.includes('correctness'), /reviews/);
            says(allowed.plans, /splits/);
          }
          seen++;
        }
  assert.ok(seen > 300);
});

test('no question of the setup needs more than one page of a form, and its answers have one row each', () => {
  const agents = {
    ...{ ...NO_AGENTS, containers: true },
    ...{ found: KNOWN_AGENTS.map(({ name }) => name), blocked: KNOWN_AGENTS.map(({ name }) => name) },
  };
  for (const help of MIXES)
    for (const name of QUESTIONS) {
      if (name === 'help') continue;
      const draft = { ...BASE, help, agent: 'simulated' };
      const { ask, about, only = about, choices } = questionText(name, draft, agents);
      const now = summaryOf(draft).find((item) => item.name === name)?.answer;
      const rows = rowsOf(`${now ? `Now: ${now}. ` : 'Question 1 of 5. '}${ask}`).length;
      assert.ok(pagesOf(only, ROWS - rows).length <= 1, `${name}: ${only.join(' ')}`);
      for (const { label } of choices) assert.equal(labelOf(label), label);
    }
  for (const help of MIXES)
    for (const { title, answer } of summaryOf({ ...BASE, help, plans: true, keep_images: true }))
      assert.equal(labelOf(`${title}: ${answer}`), `${title}: ${answer}`);
});

test('splitting large work is listed to change only once it is on', () => {
  const draft: Draft = { ...BASE, help: ['write'], agent: 'claude-code' };
  const listed = (plans: boolean) => summaryOf({ ...draft, plans }).some(({ name }) => name === 'plans');
  assert.deepEqual([listed(false), listed(true)], [false, true]);
  const named = summaryOf({ ...draft, plans: false }, { plansToo: true });
  assert.equal(named.find(({ name }) => name === 'plans')?.answer, 'no');
});

test('nobody is asked what has only one answer on this computer', async (t) => {
  const person = new Person(t, 'ada', { runner: { adapters: async () => [fakeAdapter()] } });
  installAgent(person.home);
  const short: Answer[] = [
    DETAILS,
    [/Question 1 of 4\. Whom/, { pick: /Wherever help is needed/ }],
    [/Question 2 of 4\. How[\s\S]*\[x\] Review changes[\s\S]*\[x\] Write changes/, ''],
    [/Question 3 of 4\. How many jobs a week/, { pick: /Two, at most 20/ }],
    [/Claude Code reviews and writes changes[\s\S]*Question 4 of 4\. Is this right\?/, { pick: /Stop/ }],
  ];
  const none = await person.run(['setup'], short);
  assert.equal(none.code, 5, none.text);
  assert.doesNotMatch(none.text.slice(none.text.indexOf('Question 3')), CONTAINER);
  assert.ok(!existsSync(person.paths.config), 'nothing is saved before the last yes');

  installDocker(person.home);
  const { code, text } = await person.run(
    ['setup'],
    [
      DETAILS,
      [/Question 1 of 4/, { pick: /Wherever help is needed/ }],
      [/Question 2 of 4[\s\S]*\[ \] Run tests\n +Runs code of projects on this computer/, '1,3'],
      [/Question 3 of 4/, { pick: /One, at most/ }],
      [/Tests run projects’ code on this computer[\s\S]*Question 4 of 4/, { pick: /Yes, start/ }],
    ],
  );
  assert.match(text, /There is no noticeboard yet/, `${code}`);
  assert.doesNotMatch(text, /Read on|[Aa]ddress of/);
  assert.deepEqual(person.config().roles, ['correctness', 'security', 'test_run']);
  const { network, agent_use, attribution } = person.config().consent;
  assert.ok(network && agent_use && attribution, 'each with its time');
});

test('one permission can be refused before anything is saved, and the last question says what that means', async (t) => {
  const person = new Person(t, 'ada', { runner: { adapters: async () => [fakeAdapter()] } });
  installAgent(person.home);
  const { text } = await person.run(
    ['setup'],
    [
      DETAILS,
      [/Whom would you like/, { pick: /Wherever help is needed/ }],
      [/How would you like/, ''],
      [/How many jobs a week/, { pick: /One, at most/ }],
      [/Is this right\?/, { pick: /Change/ }],
      [/What do you want to change/, { pick: /Your GitHub name is shown: yes/ }],
      [/May your GitHub name be shown\?/, 'no'],
      [/What do you want to change/, { pick: /Nothing more/ }],
      [/Without your GitHub name no job can start\.[\s\S]*Is this right\?/, { pick: /Yes, save it/ }],
    ],
  );
  const { network, attribution } = person.config().consent;
  assert.deepEqual([network !== null, attribution], [true, null], text);
  assert.match(text, /No job can start, because you said no to/);
});

test('changing the help to tests drops the assistant, and stopping there saves nothing', async (t) => {
  const person = new Person(t, 'ada');
  installAgent(person.home);
  await person.run(INIT, [], false);
  const before = person.config();
  const { code, text } = await person.run(
    ['setup'],
    [
      [/What do you want to change/, { pick: /You will/ }],
      [/\[x\] Review[\s\S]*\[x\] Write[\s\S]*\[x\] Run tests/, '3'],
      [/What do you want to change/, { pick: /Nothing more/ }],
      [/without an AI[\s\S]*Is this right\?/, { pick: /Stop/ }],
    ],
  );
  assert.equal(code, 5, text);
  assert.deepEqual(person.config(), before);
});

test('whoever only runs tests answers four questions and hears about no assistant', async (t) => {
  const person = new Person(t, 'ada');
  installAgent(person.home);
  installDocker(person.home);
  const { code, text } = await person.run(
    ['setup'],
    [
      DETAILS,
      [/Question 1 of 4/, { pick: /Wherever help is needed/ }],
      [/Question 2 of 4/, '3'],
      [/Question 3 of 4/, { pick: /Two, at most/ }],
      [/without an AI, at most two jobs[\s\S]*Is this right\?/, { pick: /Yes, start/ }],
    ],
  );
  assert.equal(code, 0, text);
  const { roles, adapter, consent } = person.config();
  assert.deepEqual([roles, adapter, consent.agent_use], [['test_run'], null, null]);
  assert.doesNotMatch(text.slice(text.indexOf('without an AI, at most')), /assistant|Work is done by/);

  const status = await person.run(['status', '--offline']);
  assert.match(status.text, /Done by: this program, in an isolated container\. No assistant is needed/);
  const doctor = await person.run(['doctor', '--offline']);
  assert.match(doctor.text, /OK: Assistant: none is needed/);
  assert.match(doctor.text, /NOT CHECKED: Isolated container/);
  assert.doesNotMatch(doctor.text, /Git:/, 'only a change that somebody writes needs it');
});

test('doctor knows which Node.js is needed, and that a change cannot be sent without Git', async (t) => {
  const { engines } = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8')) as {
    engines: { node: string };
  };
  assert.equal(engines.node, `>=${OLDEST_NODE}`);
  const person = new Person(t, 'ada');
  await person.run(INIT, [], false);
  assert.match((await person.run(['doctor', '--offline'], [], false)).text, /OK: Git: is installed/);
});

/** All that the assistant of this person shows about helping the project, read to the end and then closed. */
async function offered(person: Person): Promise<string> {
  const program = await new Program(person).start();
  program.answers.push(afterReading(/^Not now/));
  await program.call('offer_contribution', { repository: 'acme/widgets' });
  await program.close();
  return sentencesOf(...program.forms);
}

/** A project with commands of its own, and one issue that is approved. */
async function withCommands() {
  const world = await World.create();
  const image = `docker.io/library/golang@sha256:${'1'.repeat(64)}`;
  world.addProject(
    REPO,
    `${withTests('test_profile: custom')}test_plan: {image: "${image}", tests: [go test ./...]}\ninvitation: {suggested_share_percent: 5}\n`,
  );
  world.addIssue(1);
  return { world, options: { fetch: world.fetch, now: () => world.now } };
}

/** The same, where `mona` has already handed in a change. */
async function changeWaiting(t: TestContext) {
  const { world, options } = await withCommands();
  const profiles = async () => ['docs-only' as const, 'custom' as const];
  const author = await new Person(t, 'mona', { ...options, runner: { profiles } }).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  const { text } = await author.run(['work', '--role', 'implementer'], YES);
  assert.match(text, /This project brings its own commands\. They run only in the isolated container/);
  return { world, options, profiles };
}

test('the whole way of somebody who only runs tests needs no assistant and never speaks of an AI plan', async (t) => {
  const { world, options, profiles } = await changeWaiting(t);
  const adapters = async () => assert.fail('nobody looks for an assistant');
  const person = new Person(t, 'ada', { ...options, runner: { profiles, adapters } });
  const setup = ['setup', '--role', 'test', '--jobs-per-week', '2', '--minutes-per-job', '15'];
  await person.run([...setup, '--allow-network', '--allow-attribution', '--yes'], [], false);
  await person.joinOnly(world);

  const offer = await offered(person);
  assert.match(offer, /this computer runs the tests of one small change.*nothing of an AI plan is used/);
  assert.doesNotMatch(offer, /uses your own AI plan|if you use your assistant/);

  const { code, text } = await person.run(
    ['work'],
    [
      [
        /Done by: this program, in an isolated container[\s\S]*removed after the job[\s\S]*Do this job/,
        'yes',
      ],
      [/Done by: this program, without an AI[\s\S]*Send this result/, { pick: /No, throw/ }],
    ],
  );
  assert.equal(code, 5, text);
  assert.doesNotMatch(text, /AI plan|Your provider|your own account|an assistant, none/);
});

test('without tests, nothing on the way speaks of containers, and nothing starts them', async (t) => {
  const { world, options, profiles } = await changeWaiting(t);
  await contribute(
    await new Person(t, 'grace', { ...options, runner: { profiles } }).join(world),
    'test_run',
  );
  const person = await new Person(t, 'ada', {
    ...options,
    runner: {
      profiles: async () => assert.fail('this starts the container program'),
      sandbox: async () => ({ probe: async () => assert.fail('this too') }) as never,
    },
  }).join(world, withRole('review,write'));
  installAgent(person.home);
  assert.deepEqual(person.config().roles, ['implementer', 'correctness', 'security']);
  const seen = [await offered(person)];
  assert.match(
    seen[0]!,
    /reviews or writes one small change.*Nothing of the project is run on this computer/,
  );
  const { code, text } = await person.run(['work'], YES);
  assert.equal(code, 0, text);
  assert.match(text, /works on a temporary copy of the project, which is deleted after the job\. Nothing of/);
  seen.push(text);
  for (const args of [['status'], ['doctor'], ['projects', 'list'], ['history'], ['uninstall']])
    seen.push((await person.run(args, [], false)).text);
  for (const part of seen) assert.doesNotMatch(part, CONTAINER);
});

test('whoever writes without running tests gets work in a project that has some, and hears who runs them', async (t) => {
  const { world, options } = await withCommands();
  const person = await new Person(t, 'ada', {
    ...options,
    runner: { profiles: async () => assert.fail('this starts the container program') },
  }).join(world, withRole('review,write'));
  await person.run(['projects', 'register', 'acme/widgets']);
  const { code, text } = await person.run(['work', '--role', 'implementer'], YES);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /No tests were run on this computer\. Somebody else runs them first, and the reviews start after they passed\./,
  );
  assert.doesNotMatch(text, CONTAINER);
  assert.doesNotMatch(text, /go test/, 'commands that never start here are not shown');

  const later = (await person.run(['status'], [], false)).text;
  assert.match(
    later,
    /other people are checking it\n {4}It waits for somebody who can run the tests of this project\. The reviews start after they passed\.\n/,
  );
  assert.doesNotMatch(later, CONTAINER);
});

test('without permission for the assistant only tests are left, and every place says so', async (t) => {
  const person = new Person(t, 'ada');
  installAgent(person.home);
  const no = INIT.filter((arg) => arg !== '--allow-agent-use');
  const LIMITED = /Only tests can be run here, because you have not allowed your assistant to work on jobs/;
  assert.match((await person.run(no, [], false)).text, LIMITED);
  assert.match((await person.run(['status', '--offline'])).text, LIMITED);
  const plain = withRole('review,write').filter((arg) => arg !== '--allow-agent-use');
  assert.match(
    (await person.run(plain, [], false)).text,
    /No job can start, because you said no to: letting your assistant work on jobs/,
  );
});

test('a job that ends before the assistant starts says that nothing of the plan was used', async (t) => {
  const world = await World.create();
  world.addProject(
    { owner: 'acme', name: 'widgets' },
    'version: 1\nenabled: true\ntasks: {types: [documentation]}\n',
  );
  world.addIssue(1);
  const reason = 'The tests of this project fail without any change. Your assistant was not started.';
  const ended = (assistant_started: boolean) =>
    new Person(t, 'ada', {
      fetch: world.fetch,
      now: () => world.now,
      runner: {
        run: async () => ({ outcome: 'abandoned', reason, local_log_path: null, assistant_started }),
      },
    }).join(world);
  const START: Answer[] = [[/Do this job now/, 'yes']];
  const person = await ended(false);
  await person.run(['projects', 'register', 'acme/widgets']);
  const { code, text } = await person.run(['work'], START);
  assert.equal(code, 1);
  assert.match(
    text,
    /ended without a result: The tests of this project fail[\s\S]*Nothing of your AI plan was used\. The job still counts/,
  );
  assert.match(
    (await person.run(['history'])).text,
    /ended without result, and your AI plan was not used: The tests/,
  );
});

test('in a script, tests need their own word, and an assistant only where one works', async (t) => {
  const person = new Person(t, 'ada', { runner: { adapters: async () => [fakeAdapter()] } });
  const rest = ['--jobs-per-week', '1', '--minutes-per-job', '15', '--yes'];
  const run = (...args: string[]) => person.run(['setup', ...args, ...rest], [], false);
  assert.match((await run('--role', 'review')).text, /--assistant is needed too/);
  assert.match(
    (await run('--role', 'all')).text,
    /--role takes one or more of these[^:]*: review, write, test/,
  );
  assert.match(
    (await run('--role', 'review', '--assistant', 'none', '--keep-downloads')).text,
    /works only when --role names "test"/,
  );
  assert.ok(!existsSync(person.paths.config));
  assert.equal((await run('--role', 'test', '--keep-downloads')).code, 0);
  assert.deepEqual([person.config().roles, person.config().keep_images], [['test_run'], true]);
});

test('a limit that is too short to write with tests is said before it is chosen, and wherever it applies', async (t) => {
  const about = (over: Partial<Draft>): string =>
    questionText('amount', { ...BASE, ...over }, NO_AGENTS).about.join(' ');
  assert.match(about({ help: ['write', 'test'] }), /takes more than 10 minutes\. The tests need their time/);
  for (const help of [['write'], ['review', 'test']] as Part[][])
    assert.doesNotMatch(about({ help }), /minutes/);

  const person = new Person(t, 'ada');
  installAgent(person.home);
  const TOO_SHORT =
    /Your limit of 10 minutes for one job is too short to write a change whose tests run here/;
  const saved = async (minutes: string, setup = INIT): Promise<string> => {
    const args = setup.map((arg) => (arg === '15' ? minutes : arg));
    return `${(await person.run(args, [], false)).text}${(await person.run(['status', '--offline'])).text}`;
  };
  assert.equal((await saved('10')).split(TOO_SHORT).length, 3, 'after saving and in the status');
  for (const fine of [await saved('11'), await saved('10', withRole('review,write'))])
    assert.doesNotMatch(fine, TOO_SHORT);
});
