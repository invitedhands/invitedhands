import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { buildFileChange, type Work } from '@invitedhands/protocol';
import type { Gh } from '../../../packages/companion/src/github-login.ts';
import {
  ANY,
  FakeGh,
  helper,
  MY_LOGIN,
  ONLY_MINE,
  OTHERS_TOO,
  YES_BY_ITSELF,
} from '../../../packages/companion/test/cli/by-itself.ts';
import {
  contribute,
  fakeGit,
  finished,
  othersAgree,
  Person,
  type Prepared,
  qualified,
  World,
  wentBack,
} from '../../../packages/companion/test/cli/helpers.ts';

/**
 * A pull request that this program opens for somebody else. GitHub asks the project before it runs the code of somebody
 * from outside, and looks only at whoever opened it. So the account of a volunteer must never be the way around that
 * question. https://docs.github.com/en/actions/how-tos/manage-workflow-runs/approve-runs-from-forks
 */

const HOUR = 60 * 60 * 1000;

/** `known`: who had something merged in the project. `more`: what GitHub says at these addresses. */
function atGitHub(world: World, known: string[], more: Record<string, unknown>) {
  const gh = new FakeGh(world);
  for (const login of known) gh.known.add(login);
  const run: Gh = async (args, input) => {
    const answer = args.includes('GET') ? more[args.at(-1)!] : undefined;
    return answer === undefined
      ? gh.run(args, input)
      : { code: 0, out: `HTTP/2.0 200 X\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(answer)}` };
  };
  const git = { prepared: [] as Prepared[], pushed: 0, cleaned: 0 };
  return { gh, git, deps: { ...fakeGit(git), gh: run } };
}

/** What came of a finished change that nobody opened for a day, and that `opener` may open. */
async function opensIt(
  t: TestContext,
  known: string[],
  write: (world: World) => Promise<unknown>,
  more: Record<string, unknown> = {},
) {
  const world = await World.create();
  await write(world);
  world.now += 25 * HOUR;
  const { gh, git, deps } = atGitHub(world, known, more);
  gh.account = { login: 'opener', id: 4712 };
  const { person, timer } = helper(t, world, 'opener', { deps });
  await person.join(world, [], [YES_BY_ITSELF, ANY, MY_LOGIN, OTHERS_TOO]);
  world.now += 4 * HOUR;
  await timer.start();
  const { text } = await person.run(['schedule'], [], false);
  return { text, pushed: git.pushed, opened: gh.sent('POST', 'repos/acme/widgets/pulls').length };
}

/** Goes on with the version before, and adds a file. */
const goesOn = (world: World) => ({
  run: async (work: Work) => {
    const result = await finished(work, world.now);
    const more = await buildFileChange('docs/more.md', null, 'More.\n');
    const last = work.candidate?.changeset;
    assert.ok(result.outcome === 'finished' && more && last, 'control: it begins with the first version');
    return { ...result, changeset: { ...last, files: [...last.files, more] } };
  },
});

/** `mona` writes, `critic` objects, and `author` goes on with what `mona` wrote. */
async function twoWriters(t: TestContext, world: World, writes?: () => Promise<unknown>): Promise<void> {
  const options = { fetch: world.fetch, now: () => world.now };
  await wentBack(t, world);
  if (writes) await writes();
  else
    await contribute(
      await new Person(t, 'author', { ...options, runner: goesOn(world) }).join(world),
      'implementer',
    );
  await othersAgree(t, world, options);
}

test('control: when both had something merged there and nobody has rights, it is opened', async (t) => {
  const { text, opened } = await opensIt(t, ['opener', 'author'], (world) => qualified(t, world));
  assert.equal(opened, 1, text);
});

const BELONGS: [who: string, more: Record<string, unknown>][] = [
  [
    'may write there',
    {
      'repos/acme/widgets': {
        ...{ name: 'widgets', owner: { login: 'acme' }, private: false },
        permissions: { push: true },
      },
    },
  ],
  [
    'belongs to the organization',
    {
      'user/memberships/orgs/acme': { state: 'active', role: 'member' },
      'orgs/acme/members/opener': {},
    },
  ],
];
for (const [who, more] of BELONGS)
  test(`whoever ${who} opens nothing for somebody from outside, also when they had something merged`, async (t) => {
    const { text, opened, pushed } = await opensIt(
      t,
      ['opener', 'author'],
      (world) => qualified(t, world),
      more,
    );
    assert.deepEqual([opened, pushed], [0, 0], text);
  });

test('the code of somebody new does not go out under a known name because somebody known wrote the last version', async (t) => {
  const { text, opened, pushed } = await opensIt(t, ['opener', 'author'], (world) => twoWriters(t, world));
  assert.deepEqual([opened, pushed], [0, 0], text);
});

/** The same two writers. The computer of `author` works by itself and opens what is its own. */
async function opensOwn(t: TestContext, more: Record<string, unknown>) {
  const world = await World.create();
  const { gh, git, deps } = atGitHub(world, ['author', 'mona'], more);
  const { person, timer } = helper(t, world, 'author', { deps, runner: goesOn(world) });
  const look = async (): Promise<void> => {
    world.now += 4 * HOUR;
    await timer.start();
  };
  await twoWriters(t, world, async () => {
    await person.join(world, [], [YES_BY_ITSELF, ANY, MY_LOGIN, ONLY_MINE]);
    await look();
    assert.equal(person.history().at(-1)?.outcome, 'uploaded', 'control: the second version is theirs');
  });
  await look();
  const { text } = await person.run(['schedule'], [], false);
  return { text, pushed: git.pushed, opened: gh.sent('POST', 'repos/acme/widgets/pulls').length };
}

test('control: two writers from outside, both known there, and the last one opens it', async (t) => {
  const { text, opened } = await opensOwn(t, {});
  assert.equal(opened, 1, text);
});

for (const [who, more] of BELONGS)
  test(`whoever ${who} opens no own change by itself when somebody else wrote a part of it`, async (t) => {
    const { text, opened, pushed } = await opensOwn(t, more);
    assert.deepEqual([opened, pushed], [0, 0], text);
  });
