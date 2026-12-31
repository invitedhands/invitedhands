import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { generateKey, PRODUCT, signRequest } from '@invitedhands/protocol';
import { Context, type Deps } from '../../src/context.ts';
import {
  contribute,
  DAY,
  fakeAdapter,
  INIT,
  Person,
  proofOnScreen,
  REPO,
  reviewWaiting,
  World,
  YES,
} from './helpers.ts';

/** What somebody meets who has never used this program, and maybe no terminal either. */

test('the list of commands says where to begin and stands under its heading', async (t) => {
  const { text } = await new Person(t, 'ada').run([], [], false);
  const places = [
    'New here? To help others:      invitedhands setup',
    'To get help with your project: invitedhands open',
    'Help others:\n  setup ',
    'My project:\n  open ',
    'This computer:\n  doctor ',
    'For scripts, ',
  ].map((part) => text.indexOf(part));
  assert.ok(
    places.every((place, index) => place > (places[index - 1] ?? -1)),
    `${places}\n${text}`,
  );
});

test('a command that needs one more word shows what it can do, and a wrong word is named', async (t) => {
  const person = new Person(t, 'ada');
  const alone = await person.run(['policy'], [], false);
  assert.equal(alone.code, 0);
  assert.match(alone.text, /Usage:\n {2}invitedhands policy init/);
  const missing = await person.run(['terms'], [], false);
  assert.equal(missing.code, 2);
  assert.match(missing.text, /Write it like this: invitedhands terms <owner\/name>/);
  const extra = await person.run(['projects', 'list', 'acme/widgets', 'now'], [], false);
  assert.match(
    extra.text,
    /does not know what to do with "now"[\s\S]*Write it like this: invitedhands projects list/,
  );
});

test('a name without its owner gets the rule, an example and the whole command', async (t) => {
  const person = new Person(t, 'ada');
  await person.run(INIT, [], false);
  const { code, text } = await person.run(['projects', 'add', 'widgets'], [], false);
  assert.equal(code, 2);
  assert.match(
    text,
    /"widgets" is not the name of a project[\s\S]*https:\/\/github\.com\/octo-org\/octo-repo/,
  );
  assert.match(text, /For example: invitedhands projects add octo-org\/octo-repo/);
});

test('connecting asks for everything that was left out, and a script is told instead', async (t) => {
  const world = await World.create();
  const person = new Person(t, 'ada', { fetch: world.fetch, now: () => world.now });
  await person.run(INIT, [], false);
  const nowhere = await person.run(['connect']);
  assert.equal(nowhere.code, 3, nowhere.text);
  assert.match(nowhere.text, /There is no noticeboard yet/);
  const there = { board: world.config.origin };
  const script = await person.run(['connect'], [], false, there);
  assert.equal(script.code, 4, script.text);
  assert.match(script.text, /needs you at a terminal/);
  assert.equal(world.sent('POST', ''), 0);

  const { code, text } = await person.run(
    ['connect'],
    [
      [
        /at least a year old[\s\S]*A gist is a small page[\s\S]*1\. Sign in at GitHub[\s\S]*and nothing else[\s\S]*"Create secret gist"[\s\S]*Copy the address from your browser/,
        (seen) => {
          world.github.gists.set('e'.repeat(32), { owner: 'ada', text: proofOnScreen(seen) });
          return 'e'.repeat(32);
        },
      ],
      [/Your GitHub name is missing in that address/, `https://gist.github.com/ada/${'e'.repeat(32)}`],
    ],
    true,
    there,
  );
  assert.equal(code, 0, text);
  assert.match(text, /This computer is connected to .* as ada\.[\s\S]*Next: invitedhands work/);
});

test('another address is another noticeboard: it is shown, and nothing that was allowed or accepted goes along', async (t) => {
  const world = await World.create();
  const person = new Person(t, 'ada', { fetch: world.fetch, now: () => world.now });
  await person.run([...INIT, '--board', 'one.example'], [], false);
  const store = new Context(person.deps()).configs;
  const condition_digest = `sha256:${'a'.repeat(64)}`;
  const accepted = { ...REPO, contributions_per_month: 1, condition_digest, accepted_at: 1 };
  const before = store.update((old) => ({ ...old, commitments: [accepted] }));
  assert.equal(before.board, 'https://one.example');
  const move = ['connect', '--board', world.config.origin, '--login', 'ada'];
  const asks = /another noticeboard[\s\S]*Before: https:\/\/one\.example[\s\S]*Do you want to use this/;

  const script = await person.run(move, [], false);
  assert.equal(script.code, 4, script.text);
  assert.equal((await person.run(move, [[asks, 'no']])).code, 5);
  assert.deepEqual(person.config(), before);

  world.now += 1000;
  await person.run(move, [
    [asks, 'yes'],
    [/The noticeboard is contacted[\s\S]*Is this right\?/, { pick: /Yes, save it/ }],
    [/Copy the address from your browser/, ''],
  ]);
  const { board, commitments, consent, roles } = person.config();
  assert.deepEqual([board, commitments, roles], [world.config.origin, [], before.roles]);
  assert.deepEqual([consent.network, consent.attribution], [world.now, world.now], 'a yes of now');
});

/** Somebody types their name and shows the gist, and the real board answers. GitHub is made up. */
async function connects(person: Person, world: World): Promise<{ code: number; text: string }> {
  const paste = (seen: string): string => {
    world.github.gists.set('e'.repeat(32), { owner: person.login, text: proofOnScreen(seen) });
    return `https://gist.github.com/${person.login}/${'e'.repeat(32)}`;
  };
  await person.run(INIT, [], false);
  return person.run(
    ['connect', '--board', world.config.origin],
    [[/looks once at your public pull requests[\s\S]*Copy the address from your browser/, paste]],
  );
}
const somebody = (t: TestContext, world: World, login = 'ada', deps: Partial<Deps> = {}): Person =>
  new Person(t, login, { fetch: world.fetch, now: () => world.now, deps });

const NEW_HERE = /You are in\. For the first weeks, the other people on each change are ones that the/;

function leftNothing(person: Person, text: string): void {
  assert.match(text, /Nothing of this is kept on this computer, and you can delete the gist\./);
  assert.ok(!existsSync(person.paths.key));
  assert.equal(person.config().login, null);
}

test('an account that is too young reads the day, nothing stays here, and on that day it is let in', async (t) => {
  const world = await World.create();
  world.github.opened.set('ada', '2026-05-02T15:00:00Z');
  world.github.past.set('ada', []);
  const person = somebody(t, world);
  const { code, text } = await connects(person, world);
  assert.equal(code, 6, text);
  assert.match(text, /less than a year old\. It can be connected from 3 May 2027 on/);
  assert.match(
    text,
    /If you have another account that is older, sign in to GitHub with that one and connect again/,
  );
  leftNothing(person, text);

  world.now = Date.parse('2027-05-03T00:00:00Z');
  const then = await connects(person, world);
  assert.equal(then.code, 0, then.text);
  assert.match(then.text, NEW_HERE);
});

test('an account that was shut out reads whom it can ask, and nothing stays here', async (t) => {
  const operator = (await generateKey()).key;
  const world = await World.create({ operator_key: operator.publicKey });
  const url = new URL('/v1/admin', world.config.origin);
  const body = JSON.stringify({ action: 'revoke_owner', login: 'ada' });
  const signed = await signRequest(operator, 'POST', url, body, world.now);
  const headers = { 'content-type': 'application/json', ...signed };
  assert.equal((await world.fetch(url, { method: 'POST', body, headers })).status, 200, 'control');

  const person = somebody(t, world);
  const { code, text } = await connects(person, world);
  assert.equal(code, 6, text);
  assert.match(text, /have shut this account out\. If you think that this is a mistake, write to them/);
  assert.doesNotMatch(text, /another GitHub name/, 'no hint at a way around it');
  leftNothing(person, text);
  // Whoever runs another board has nothing to do with our page at GitHub.
  assert.ok(!text.includes(PRODUCT.home), text);
  const ours = await connects(somebody(t, world, 'ada', { board: world.config.origin }), world);
  assert.ok(
    ours.text.includes(`write to them. In private: ${PRODUCT.home}/security/advisories/new`),
    ours.text,
  );
});

test('somebody new hears what the first weeks are like, and somebody with merged work from before does not', async (t) => {
  const world = await World.create();
  world.github.past.set('ada', []);
  const fresh = await connects(somebody(t, world), world);
  assert.equal(fresh.code, 0, fresh.text);
  assert.match(fresh.text, NEW_HERE);
  const known = await connects(somebody(t, world, 'grace'), world);
  assert.equal(known.code, 0, known.text);
  assert.doesNotMatch(known.text, NEW_HERE);
});

test('somebody new who wrote a change reads why nothing else to write comes, and that reviews still do', async (t) => {
  const world = await World.create();
  world.addIssue(2);
  world.github.past.set('ada', []);
  const person = await somebody(t, world).join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  await contribute(person, 'implementer');
  const { code, text } = await person.run(['work', '--role', 'implementer']);
  assert.equal(code, 0, text);
  assert.match(text, /still waits for its reviews[\s\S]*one after the other\. You can review meanwhile/);
  assert.equal(person.runs.length, 1);
});

test('what only somebody known can go on with stays open for somebody new, and the owner may do it with their own AI', async (t) => {
  const { world, person } = await reviewWaiting(t);
  for (const login of ['ivy', 'acme']) world.github.past.set(login, []);
  await contribute(person, 'correctness');
  const maintainer = somebody(t, world, 'olga');
  const inbox = async (): Promise<string> =>
    (await maintainer.run(['inbox', 'acme/widgets', '--board', world.config.origin], [], false)).text;
  world.now += 2 * DAY + 1000;
  assert.match(
    await inbox(),
    /Still missing: a look for security holes\. It has waited since 28 December 2026\. From 4 January 2027 on, your own AI can do it/,
  );

  const ivy = await somebody(t, world, 'ivy').join(world);
  const nothing = await ivy.run(['work', '--role', 'security', '--project', 'acme/widgets']);
  assert.match(nothing.text, /There is no job for you right now/);
  const owner = await somebody(t, world, 'acme').join(world);
  const { code, text } = await owner.run(['work', '--role', 'security', '--project', 'acme/widgets'], YES);
  assert.equal(code, 0, text);
  assert.equal(owner.history()[0]?.outcome, 'uploaded', 'their own computer is no stranger there');
});

test('leaving disconnects and removes in one run, with a yes for each', async (t) => {
  const world = await World.create();
  const person = await new Person(t, 'ada', { fetch: world.fetch, now: () => world.now }).join(world);
  const no = await person.run(
    ['uninstall'],
    [
      [/Delete it at the board as well\?/, 'no'],
      [/Remove these files\?/, 'no'],
    ],
  );
  assert.equal(no.code, 5, no.text);
  assert.equal(world.sent('DELETE', '/v1/devices/me'), 0);
  assert.ok(existsSync(person.paths.config));

  const yes = await person.run(
    ['uninstall'],
    [
      [/Without the key that is saved here[\s\S]*Delete it at the board as well\?/, 'yes'],
      [/Remove these files\?/, 'yes'],
    ],
  );
  assert.equal(yes.code, 0, yes.text);
  assert.equal(world.sent('DELETE', '/v1/devices/me'), 1);
  assert.ok(!existsSync(person.paths.configDir));
});

/** Several computers of one person, all connected. */
async function computersOf(t: TestContext, login: string, count: number) {
  const world = await World.create();
  const computers: Person[] = [];
  for (let one = 0; one < count; one++)
    computers.push(await new Person(t, login, { fetch: world.fetch, now: () => world.now }).join(world));
  return { world, computers };
}

test('from one computer somebody deletes all of theirs, and a script says how many are left', async (t) => {
  const { world, computers } = await computersOf(t, 'ada', 3);
  const [first, second, third] = computers as [Person, Person, Person];
  const script = await first.run(['disconnect', '--yes'], [], false);
  assert.match(script.text, /Still connected with your account: 2 other computers\./);
  const { code, text } = await second.run(
    ['disconnect'],
    [
      [/Delete this computer \(ada\) at https:\/\/board\.test\?/, 'yes'],
      [/You have connected 1 other computer with this account\. Delete that one, too\?/, 'yes'],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /deleted all computers of your account/);
  assert.equal(world.sent('DELETE', '/v1/devices/me'), 1);

  // Whoever comes back to the last one learns what happened, and the gist from before is enough.
  const work = await third.run(['work'], []);
  assert.match(work.text, /does not know this computer any more[\s\S]*invitedhands connect/);
  const status = await third.run(['status'], []);
  assert.match(status.text, /Not ready yet\. The board does not know this computer any more/);
  assert.match(status.text, /Connected: no\. To connect: invitedhands connect/);
  assert.match((await third.run(['status', '--offline'], [])).text, /Connected: to/);
  const doctor = await third.run(['doctor'], []);
  assert.match(doctor.text, /Connection[^\n]*does not know this computer any more/);
  const gist = [...world.github.gists.keys()].at(-1)!;
  const again = await third.run(
    ['connect', '--login', 'ada'],
    [[/The gist from before still counts[\s\S]*paste it here/, `https://gist.github.com/ada/${gist}`]],
  );
  assert.equal(again.code, 0, again.text);
  assert.match(again.text, /This computer is connected to/);
  assert.match((await third.run(['connect'], [])).text, /already connected/);
});

test('a computer that the board has forgotten can still be disconnected', async (t) => {
  const { computers } = await computersOf(t, 'ada', 2);
  const [first, second] = computers as [Person, Person];
  await first.run(['disconnect', '--everywhere', '--yes'], [], false);
  const { code, text } = await second.run(['disconnect'], [[/Delete this computer/, 'yes']]);
  assert.equal(code, 0, text);
  assert.match(text, /did not know this computer any more/);
  assert.ok(!existsSync(second.paths.key));
});

test('with a wrong clock nobody is told that the board has forgotten them', async (t) => {
  const world = await World.create();
  let off = 0;
  const person = new Person(t, 'ada', { fetch: world.fetch, now: () => world.now + off });
  await person.join(world);
  off = 25 * 60_000;
  assert.match((await person.run(['connect'], [])).text, /already connected/);
  const { code, text } = await person.run(['disconnect', '--yes'], [], false);
  assert.notEqual(code, 0);
  assert.match(text, /clock of this computer is wrong by about 25 minutes/);
  assert.ok(existsSync(person.paths.key));
});

/** As if a public board existed, whose address and keys come with the program. */
function withPublicService(t: TestContext, board: string, board_keys: string[]): void {
  const product = PRODUCT as { board: string | null; board_keys: readonly string[] };
  const before = { ...product };
  t.after(() => {
    Object.assign(product, before);
  });
  Object.assign(product, { board, board_keys });
}

test('a check needs the address and the key of the board only as long as the program does not know them', async (t) => {
  const world = await World.create();
  const asked: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    asked.push(new URL(String(input)).origin);
    return Response.json({}, { status: 404 });
  };
  const maintainer = new Person(t, 'mona', { fetch: fetcher, now: () => world.now });
  const check = ['check', 'https://github.com/acme/widgets/pull/7'];
  const before = await maintainer.run(check, [], false);
  assert.equal(before.code, 2);
  assert.match(before.text, /Add --board <url> and --board-key <key>/);
  assert.deepEqual(asked, []);

  const { origin, key } = world.config;
  withPublicService(t, origin, [key.publicKey]);
  assert.equal((await maintainer.run(check, [], false)).code, 6, 'GitHub is asked, and gives no answer here');
  assert.deepEqual([...new Set(asked)], ['https://api.github.com']);
  const other = await maintainer.run([...check, '--board', 'https://other.example'], [], false);
  assert.match(other.text, /public key of the board is missing/, 'the keys belong to one address');
});

test('a board that cannot be reached is named with what to do, before and after the setup', async (t) => {
  const board = 'https://board.test';
  let answer: () => Response = () => {
    throw new TypeError('fetch failed');
  };
  const person = new Person(t, 'ada', { fetch: async () => answer(), now: () => Date.now() });
  const run = async (...args: string[]): Promise<string> =>
    (await person.run(args, [], false, { board })).text;
  assert.match(await run('doctor'), /NOT CHECKED: Board: not asked before the setup/);

  await person.run(INIT, [], false);
  assert.match(
    await run('connect'),
    /The noticeboard https:\/\/board\.test cannot be reached\. Is this computer online\? If it is, try again later\./,
  );

  // What a free host says itself when there was too much to do today. Nothing of its page is shown.
  for (const status of [429, 500, 503]) {
    answer = () => new Response('<h1>Error 1027</h1>', { status, headers: { 'retry-after': '3600' } });
    const text = await run('connect');
    assert.match(
      text,
      new RegExp(`cannot answer right now \\(${status}\\)\\. Nothing is wrong with this computer`),
    );
    assert.doesNotMatch(text, /1027/);
  }
  // The usual one is asked although this computer is not connected yet.
  assert.match(await run('doctor'), /PROBLEM: Board: The noticeboard cannot answer right now \(503\)/);
});

test('a signed-out assistant is said by setup and by doctor', async (t) => {
  const authStatus = async () => ({ state: 'signed_out', method: 'unknown' }) as const;
  const person = new Person(t, 'ada', { runner: { adapters: async () => [fakeAdapter({ authStatus })] } });
  const setup = await person.run(INIT, [], false);
  assert.match(setup.text, /^Sign in to Claude Code first\./m);
  const { code, text } = await person.run(['doctor', '--offline'], [], false);
  assert.match(text, /^PROBLEM: Assistant: Sign in to Claude Code first, then run: invitedhands doctor$/m);
  assert.notEqual(code, 0);
});

test('doctor says in one readable line that the assistant is missing', async (t) => {
  const detect = async () => ({
    ...{ installed: false, version: null, executable: null },
    problems: ['claude was not found'],
  });
  const person = new Person(t, 'ada', { runner: { adapters: async () => [fakeAdapter({ detect })] } });
  await person.run(INIT, [], false);
  const { text } = await person.run(['doctor', '--offline'], [], false);
  assert.match(text, /^PROBLEM: Assistant: Claude Code is not installed: claude was not found$/m);
});
