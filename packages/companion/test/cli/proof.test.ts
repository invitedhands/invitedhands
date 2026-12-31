import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { Statement } from '@invitedhands/protocol';
import { type Answer, INIT, Person, proofOnScreen, World, YES } from './helpers.ts';

/** The small text at GitHub that shows whose computer this is. GitHub and the board are both made up here. */

const GIST = 'a'.repeat(32);
const ADDRESS = `https://gist.github.com/ada/${GIST}`;
const ASKED = /Copy the address from your browser and paste it here/;

async function start(
  t: TestContext,
  gitHub?: (request: Request) => Response,
): Promise<{ world: World; person: Person; args: string[] }> {
  const world = await World.create();
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    return gitHub && new URL(request.url).hostname === 'api.github.com'
      ? gitHub(request)
      : world.fetch(request);
  };
  const person = new Person(t, 'ada', { fetch: fetcher, now: () => world.now });
  assert.equal((await person.run(INIT, [], false)).code, 0);
  return { world, person, args: ['connect', '--board', world.config.origin, '--login', 'ada'] };
}
const create = (world: World, change: (text: string) => string = (text) => text, owner = 'ada'): Answer => [
  ASKED,
  (seen) => {
    world.github.gists.set(GIST, { owner, text: change(proofOnScreen(seen)) });
    return ADDRESS;
  },
];
const keyFile = (person: Person) => JSON.parse(readFileSync(person.paths.key, 'utf8'));

test('a secret gist with three lines is enough, and the person learns that it has to stay', async (t) => {
  const { world, person, args } = await start(t);
  const { code, text } = await person.run(args, [create(world)]);
  assert.equal(code, 0, text);
  assert.match(
    text,
    /"Create secret gist"[\s\S]*no search finds it[\s\S]*becomes public when your work is used/,
  );
  assert.match(text, /Please keep the gist as long as you take part/);
  assert.doesNotMatch(text, /public gist|no longer needed/);
  const { owner_id } = (await world.github.readGist(GIST))!;
  assert.equal(keyFile(person).enrolled.account, owner_id);

  const left = await person.run(['disconnect', '--yes'], [], false);
  assert.match(left.text, /keep it until that is merged or closed\. Then you can delete it/);
});

test('a mistake in the gist is found before the board is asked, and the same address works after it', async (t) => {
  const { world, person, args } = await start(t);
  const { code, text } = await person.run(args, [
    create(world, (lines) => `Hello!\n${lines}`),
    [
      /is not exactly the three lines from here[\s\S]*Correct it at GitHub/,
      (seen) => {
        assert.equal(world.sent('POST', '/v1/devices'), 0, 'the board was not asked yet');
        assert.match(seen, /give the same address again/);
        const { owner, text: before } = world.github.gists.get(GIST)!;
        world.github.gists.set(GIST, { owner, text: before.replace('Hello!\n', '') });
        return ADDRESS;
      },
    ],
  ]);
  assert.equal(code, 0, text);
  assert.equal(world.sent('POST', '/v1/devices'), 1);
});

test('a gist of somebody else, and an address that is none, are asked for again', async (t) => {
  const { world, person, args } = await start(t);
  const { code, text } = await person.run(args, [
    create(world, undefined, 'mallory'),
    [/was not made by ada\.\n {2}Sign in to GitHub as ada/, 'https://github.com/ada'],
    [/That is not the address of a gist/, 'https://gist.github.com/mallory/bbbbbbbbbbbbbbbbbbbbbbbb'],
    [
      /belongs to mallory, not to ada/,
      () => {
        world.github.gists.set(GIST, { ...world.github.gists.get(GIST)!, owner: 'Ada' });
        return ADDRESS;
      },
    ],
  ]);
  assert.equal(code, 0, text);
});

test('when GitHub does not show the gist, the board decides alone', async (t) => {
  for (const status of [403, 404, 500]) {
    const { world, person, args } = await start(t, () => new Response(null, { status }));
    const { code, text } = await person.run(args, [create(world)]);
    assert.equal(code, 0, text);
    assert.equal(typeof keyFile(person).enrolled.account, 'number');
  }
});

test('a board that names another account than GitHub, or none, is not believed', async (t) => {
  for (const account of [999_999, undefined]) {
    const { world, person, args } = await start(t);
    const honest = world.fetch;
    world.fetch = async (input, init) => {
      const request = new Request(input, init);
      const answer = await honest(request);
      return new URL(request.url).pathname === '/v1/devices'
        ? Response.json({ ...((await answer.json()) as object), account })
        : answer;
    };
    const { code, text } = await person.run(args, [create(world)]);
    assert.equal(code, 6, text);
    assert.match(text, /different computer or GitHub account\. Nothing was saved/);
    assert.equal(keyFile(person).enrolled, null);
  }
});

test('every result names the account, and a computer from before that has to connect once more', async (t) => {
  const world = await World.create();
  const person = await new Person(t, 'ada', { fetch: world.fetch, now: () => world.now }).join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  const { code, text } = await person.run(['work', '--role', 'implementer'], YES);
  assert.equal(code, 0, text);
  const { account } = keyFile(person).enrolled;
  const sent = world.requests.find(({ path }) => path.endsWith('/candidate'))!;
  const { attestation } = JSON.parse(sent.body);
  const statement: Statement = JSON.parse(Buffer.from(attestation.payload, 'base64').toString());
  assert.equal(statement.predicate.account, account);

  const { account: _, ...enrolled } = keyFile(person).enrolled;
  writeFileSync(person.paths.key, JSON.stringify({ ...keyFile(person), enrolled }));
  const old = await person.run(['work'], []);
  assert.equal(old.code, 3, old.text);
  assert.match(old.text, /older version[\s\S]*First: invitedhands disconnect\. Then: invitedhands connect/);
  assert.match((await person.run(['status'])).text, /^Not ready yet\. An older version/m);
  assert.equal(person.runs.length, 1);
});
