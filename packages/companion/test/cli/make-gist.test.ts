import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Context } from '../../src/context.ts';
import type { Gh } from '../../src/github-login.ts';
import { content, Program, sentencesOf } from './agent-program.ts';
import { FakeGh } from './by-itself.ts';
import { type Answer, fakeAdapter, INIT, installAgent, Person, proofOnScreen, World } from './helpers.ts';

/** GitHub's own program `gh` creates the gist, after a yes to the exact lines. It is a stand-in, never the real one. */

const MAY: RegExp = /May "gh" create this gist as ada\?/;
const YES: Answer = [MAY, 'yes'];
const NO: Answer = [MAY, 'no'];
const BY_HAND = /Copy the address from your browser and paste it here/;
const LATER: Answer = [BY_HAND, ''];

async function somebody(t: TestContext, { online = (): boolean => true } = {}) {
  const world = await World.create();
  const gh = new FakeGh(world);
  gh.account = { login: 'ada', id: 4711 };
  const fetcher: typeof fetch = async (input, init) => {
    const { host, pathname } = new URL(input instanceof Request ? input.url : String(input));
    if (host === 'board.test' && pathname === '/v1/devices' && !online()) throw new TypeError('fetch failed');
    return world.fetch(input, init);
  };
  const person = new Person(t, 'ada', {
    ...{ fetch: fetcher, now: () => world.now },
    runner: { adapters: async () => [fakeAdapter()] },
    deps: { gh: ((args, input) => gh.run(args, input)) satisfies Gh, sleep: async () => undefined },
  });
  installAgent(person.home);
  await person.run(INIT, [], false);
  const connect = (answers: Answer[], named = ['--login', 'ada']) =>
    person.run(['connect', '--board', world.config.origin, ...named], answers);
  const made = () => gh.sent('POST', 'gists');
  return { world, gh, person, connect, made };
}

test('after a yes "gh" creates one secret gist with exactly the lines on the screen, and that is all', async (t) => {
  const { gh, person, connect, made } = await somebody(t);
  const { code, text } = await connect([YES]);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /This computer is connected to https:\/\/board\.test as ada\.[\s\S]*Please keep the gist/,
  );
  assert.match(text, /signed in as ada[\s\S]*This program does not see your login/);
  assert.deepEqual(made(), [
    {
      ...{ method: 'POST', path: 'gists' },
      body: { public: false, files: { 'invitedhands.txt': { content: proofOnScreen(text) } } },
    },
  ]);
  assert.deepEqual([...new Set(gh.requests.map(({ path }) => path))], ['user', 'gists']);
  assert.doesNotMatch(text, /paste it here/);
  assert.equal((await person.run(['status', '--offline'], [], false)).code, 0);
});

test('without a name "gh" says whose account it is, and a no leaves every other account open', async (t) => {
  const { connect, made } = await somebody(t);
  const { code, text } = await connect([YES], []);
  assert.equal(code, 0, text);
  assert.match(text, /is connected to https:\/\/board\.test as ada\./);
  assert.equal(made().length, 1);

  const other = await somebody(t);
  other.gh.account.login = 'ada-at-work';
  const byHand: Answer = [
    BY_HAND,
    (seen) => {
      other.world.github.gists.set('c'.repeat(32), { owner: 'ada', text: proofOnScreen(seen) });
      return `https://gist.github.com/ada/${'c'.repeat(32)}`;
    },
  ];
  const own = await other.connect([[/create this gist as ada-at-work\?/, 'no'], byHand], []);
  assert.equal(own.code, 0, own.text);
  assert.match(own.text, /connected to https:\/\/board\.test as ada\./);
  assert.equal(other.made().length, 0);
});

test('without a login in "gh", or with another name than the typed one, nobody hears of it', async (t) => {
  for (const change of [
    (gh: FakeGh) => Object.assign(gh, { signedIn: false }),
    (gh: FakeGh) => Object.assign(gh.account, { login: 'ada-at-work' }),
  ]) {
    const { gh, connect, made } = await somebody(t);
    change(gh);
    const { text } = await connect([LATER]);
    assert.doesNotMatch(text, /"gh"|ada-at-work/);
    assert.equal(made().length, 0);
  }
});

test('a no leads to the way by hand, and the question never comes back', async (t) => {
  const { world, connect, made } = await somebody(t);
  await connect([NO, LATER]);
  const byHand: Answer = [
    BY_HAND,
    (seen) => {
      world.github.gists.set('c'.repeat(32), { owner: 'ada', text: proofOnScreen(seen) });
      return 'c'.repeat(32);
    },
  ];
  const { code, text } = await connect([byHand]);
  assert.equal(code, 0, text);
  assert.equal(made().length, 0);
});

test('of two windows that begin at the same moment, one asks and the other leaves it to the person', async (t) => {
  const { gh, person, connect, made } = await somebody(t);
  const { keys } = new Context(person.deps());
  const real = gh.run.bind(gh);
  const asked: boolean[] = [];
  // Between the name that "gh" gives and the question, the second window asks.
  gh.run = async (args, input) => {
    const answer = await real(args, input);
    if (args.at(-1) === 'user') asked.push(keys.mayAskGh('ada'));
    return answer;
  };
  const { text } = await connect([LATER]);
  assert.deepEqual(asked, [true]);
  assert.doesNotMatch(text, MAY);
  assert.equal(made().length, 0);
});

test('when the noticeboard cannot be reached afterwards, the same gist is used the next time', async (t) => {
  let online = false;
  const { connect, made } = await somebody(t, { online: () => online });
  assert.notEqual((await connect([YES])).code, 0);
  online = true;
  const { code, text } = await connect([]);
  assert.equal(code, 0, text);
  assert.match(text, /is connected to/);
  assert.equal(made().length, 1, 'no second one');
});

test('a name and a gist of a try that failed go with "disconnect"', async (t) => {
  const { connect, person } = await somebody(t, { online: () => false });
  await connect([YES]);
  const { text } = await person.run(['disconnect'], [], false);
  assert.match(text, /Both are deleted[\s\S]*delete the gist at GitHub/);
  assert.equal(await new Context(person.deps()).keys.load(), null);
});

test('an answer that is not exactly what GitHub says counts as unsure, and nothing is created twice', async (t) => {
  type Made = Record<string, unknown>;
  const odd: ((made: Made) => [number, unknown])[] = [
    (made) => [201, { ...made, html_url: `https://evil.example/ada/${made.id}` }],
    (made) => [201, { ...made, html_url: `${made.html_url}?x=\u001b[31m` }],
    (made) => [
      201,
      { ...made, owner: { login: 'mallory' }, html_url: `https://gist.github.com/mallory/${made.id}` },
    ],
    (made) => [201, { ...made, id: '../../x' }],
    (made) => [201, { ...made, public: true }],
    () => [502, { message: 'evil words' }],
    () => [404, { message: 'Not Found' }],
  ];
  for (const afterGist of odd) {
    const { gh, connect, made } = await somebody(t);
    gh.afterGist = afterGist;
    const { text } = await connect([YES, LATER]);
    assert.match(text, /"gh" did not say that it worked\. Look at https:\/\/gist\.github\.com\/ada first/);
    assert.doesNotMatch(text, /evil|mallory|\u001b\[31m/);
    await connect([LATER]);
    assert.equal(made().length, 1);
  }
});

test('a gist that was deleted since is not created again by itself', async (t) => {
  let online = false;
  const { world, connect, made } = await somebody(t, { online: () => online });
  await connect([YES]);
  online = true;
  world.github.gists.clear();
  const { text } = await connect([LATER]);
  assert.match(
    text,
    /The gist that "gh" created is gone or was changed\. Please create a new one yourself\./,
  );
  assert.equal(made().length, 1);
});

for (const answer of [/^Yes, create it \(its address becomes public\)$/, /^No, I do it myself$/])
  test(`in the forms of an assistant only the person answers, and the model sees no address (${answer.source})`, async (t) => {
    const { world, person, made } = await somebody(t);
    const program = await new Program(person, { deps: { board: world.config.origin } }).start();
    program.answers.push(answer);
    if (/No/.test(answer.source)) program.answers.push(/^Not now$/);
    const calls = [await program.call('set_up_helping')];
    const [question] = program.forms;
    const lines = question!.message.split('\n');
    assert.equal(
      lines.slice(1).join('\n'),
      proofOnScreen(question!.message),
      'the exact lines, and nothing after',
    );
    assert.ok(lines.length === 4 && MAY.test(lines[0]!), question!.message);
    program.answers.push(/^Not now$/);
    const forms = program.forms.length;
    if (/No/.test(answer.source)) {
      calls.push(await program.call('set_up_helping'));
      for (const form of program.forms.slice(forms)) assert.doesNotMatch(sentencesOf(form), /"gh"/);
    }
    await program.close();
    assert.equal(content(calls[0]!).ready, /Yes/.test(answer.source));
    assert.equal(made().length, /Yes/.test(answer.source) ? 1 : 0);
    const read = program.output.filter((line) => !line.includes('requestedSchema')).join('\n');
    assert.doesNotMatch(read, /[0-9a-f]{32}/);
  });
