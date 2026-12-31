import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Finding, Predicate } from '@invitedhands/protocol';
import { afterReading, content, Program, textOf } from './agent-program.ts';
import { type Answer, ASKING, contribute, finished, Person, REPO, World } from './helpers.ts';

/**
 * Reviewers find something serious in every version, so the project is asked. With the real board, a made-up GitHub and
 * no AI.
 */

const WRONG = 'The second line should stay as it is.';
const DANGEROUS = 'It shows the key to everybody.';
const ANSWER = ['answer', 'acme/widgets', '1'];

const against = (summary: string, category: Finding['category']): Partial<Predicate> => ({
  verdict: 'fail',
  findings: [{ severity: 'high', category, path: 'docs/guide.md', line: 2, summary }],
});

/** One version, and both reviewers object. `quality`: when the project is asked. */
async function wentBack(t: TestContext, quality = 'ask_me_after: 1', change = (list: string) => list) {
  const world = await World.create();
  world.addProject(REPO, `${ASKING()}quality: {${quality}}\n`);
  world.addIssue(1);
  world.github.repo(REPO).owned_by_person = true;
  const joined = (login: string, over: Partial<Predicate> = {}): Promise<Person> =>
    new Person(t, login, {
      ...{ fetch: world.fetch, now: () => world.now },
      runner: { run: (work) => finished(work, world.now, over) },
    }).join(world);
  const writer = await joined('mona');
  await writer.run(['projects', 'register', 'acme/widgets']);
  await contribute(writer, 'implementer');
  await contribute(await joined('ada', against(WRONG, 'correctness')), 'correctness');
  await contribute(await joined('grace', against(DANGEROUS, 'data_exposure')), 'security');
  const fetcher: typeof fetch = async (input, init) => {
    const answer = await world.fetch(input, init);
    if (!new URL(new Request(input, init).url).pathname.endsWith('/results')) return answer;
    return new Response(change(await answer.text()), answer);
  };
  const owner = await new Person(t, 'acme', { fetch: fetcher, now: () => world.now }).join(world);
  world.requests.length = 0;
  const inbox = async (): Promise<string> =>
    (await owner.run(['inbox', 'acme/widgets', '--board', world.config.origin], [], false)).text;
  const sent = (): unknown[] =>
    world.requests
      .filter(({ method, path }) => method === 'POST' && path.endsWith('/answers'))
      .map(({ body }) => JSON.parse(body));
  return { world, writer, owner, inbox, sent };
}

test('the list says what went wrong, and one sentence of the project lets it go on', async (t) => {
  const { owner, inbox, sent } = await wentBack(t);
  const list = await inbox();
  assert.match(
    list,
    /Volunteers are stuck here[\s\S]*in version 1, which waits for a word from this project\. Counted: Versions so far: 1, and something serious was open in each of them\. Serious points: 1, solved: 0\. Open objections about safety: 1\. Only this project can read them\. You need not answer\. On \d+ January 2027 it is put aside/,
  );
  assert.match(list, /invitedhands answer acme\/widgets 1/);
  assert.ok(!list.includes(DANGEROUS), 'everybody can read this list');

  const { code, text } = await owner.run(ANSWER, [
    [/What should happen with the change for #1\?/, { pick: /Say in one sentence what is meant/ }],
    [
      /will be in the pull request for good, with your GitHub name\.[\s\S]*What is meant/,
      'Only the second line is wrong, and it should say TWO.',
    ],
  ]);
  assert.equal(code, 0, text);
  assert.ok(
    text.includes(WRONG) && text.includes(DANGEROUS),
    'at their own terminal the project reads all of it',
  );
  assert.deepEqual(sent(), [
    {
      ...{ issue: 1, version: 1, answer: 'explain' },
      words: 'Only the second line is wrong, and it should say TWO.',
    },
  ]);
  assert.match(await inbox(), /volunteers go on with it[\s\S]*waits for somebody who fixes it/);
});

test('no answer is fine, and dropping it ends the work', async (t) => {
  const { owner, inbox, sent } = await wentBack(t);
  const { code, text } = await owner.run(ANSWER, [[/You need not answer/, { pick: /Not now/ }]]);
  assert.equal(code, 5, text);
  assert.deepEqual(sent(), []);
  await owner.run(ANSWER, [[/What should happen/, { pick: /Drop it/ }]]);
  assert.deepEqual(sent(), [{ issue: 1, version: 1, answer: 'drop' }]);
  assert.match(await inbox(), /Somebody of this project dropped it/);
  const late = await owner.run(ANSWER);
  assert.match(late.text, /No change for that issue went back, or it has ended/);
});

test('whoever does not want to wait steps in, also when nobody asks', async (t) => {
  const { owner, inbox, sent } = await wentBack(t, 'ask_me_after: never');
  assert.match(await inbox(), /You need not do anything\. To step in all the same/);
  await owner.run(ANSWER, [[/Volunteers go on with it by themselves/, { pick: /Start over/ }]]);
  assert.deepEqual(sent(), [{ issue: 1, version: 1, answer: 'start_over' }]);
  const old = await owner.run([...ANSWER, '--show']);
  assert.match(old.text, /The last version before it started over:[\s\S]*\+ TWO/);
});

test('the code and the words about safety are for a person of the project, and never for a model', async (t) => {
  const { owner, writer, sent } = await wentBack(t);
  const shown = await owner.run([...ANSWER, '--show']);
  assert.match(
    shown.text,
    /It is not finished[\s\S]*\+ TWO[\s\S]*about safety\. Only this project can read it/,
  );
  assert.ok(shown.text.includes(DANGEROUS));

  const stranger = await writer.run([...ANSWER, '--show']);
  assert.notEqual(stranger.code, 0);
  assert.notEqual((await writer.run(ANSWER)).code, 0, 'they hear it before any question');

  const program = await new Program(owner).start();
  program.answers.push(afterReading(/^Not now/));
  const reply = content(await program.call('decide_about_change', { repository: 'acme/widgets', issue: 1 }));
  assert.equal(reply.outcome, 'declined');
  for (const seen of [textOf(program.forms).replace(/\s+/g, ' '), JSON.stringify(reply)])
    assert.ok(!seen.includes(DANGEROUS) && !seen.includes('+ TWO'), seen);
  await program.close();

  owner.env = { ...owner.env, CLAUDECODE: '1' };
  for (const args of [ANSWER, [...ANSWER, '--show']]) {
    const { code, text } = await owner.run(args);
    assert.equal(code, 4, text);
    assert.ok(!text.includes(DANGEROUS) && !text.includes('TWO'), text);
  }
  assert.deepEqual(sent(), []);
});

test('whoever says that the test is right hears first that this is public, and can still say no', async (t) => {
  // Two versions would have to fail the same test. Only the list is changed here, the board takes the answer.
  const { owner, sent } = await wentBack(t, 'ask_me_after: 1', (text) => {
    const list = JSON.parse(text) as { went_back: object[] };
    const failed = {
      counted: [{ says: 'same_test_failed', with: { number: 2, of: 2 } }],
      test: { name: 'keeps the second line', path: null },
    };
    return JSON.stringify({ ...list, went_back: list.went_back.map((one) => ({ ...one, ...failed })) });
  });
  const right: Answer = [
    /The test may be right[\s\S]*keeps the second line[\s\S]*What the issue asks for[\s\S]* 1\. The test is right, go on/,
    { pick: /The test is right, go on/ },
  ];
  const asked = /for good, with your GitHub name\.[\s\S]*Say that the test is right\?/;
  assert.equal((await owner.run(ANSWER, [right, [asked, 'no']])).code, 5);
  assert.deepEqual(sent(), []);
  assert.equal((await owner.run(ANSWER, [right, [asked, 'yes']])).code, 0);
  assert.deepEqual(sent(), [{ issue: 1, version: 1, answer: 'test_is_right' }]);
});
