import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openCertificate, signCertificate } from '@invitedhands/protocol/certificate';
import { confirmAtGitHub } from '../../src/background/open-for-others.ts';
import { BoardClient } from '../../src/client.ts';
import { Context } from '../../src/context.ts';
import type { Candidate } from '../../src/flow/release.ts';
import { type Gh, signedIn } from '../../src/github-login.ts';
import { KeyStore } from '../../src/state/key-store.ts';
import { NoticeStore } from '../../src/state/notices.ts';
import { ANY, FakeGh, helper, MY_LOGIN, ONLY_MINE, OTHERS_TOO, YES_BY_ITSELF } from './by-itself.ts';
import {
  ASKING,
  contribute,
  fakeGit,
  INIT,
  othersAgree,
  Person,
  type Prepared,
  qualified,
  REPO,
  World,
  withRole,
} from './helpers.ts';
import { withGitHub } from './public-github.ts';

/** `author` wrote a change that three others agreed with, and did not come back. A day later, `opener` can open it. */

const HOUR = 60 * 60 * 1000;
const LOOK = 4 * HOUR;

async function leftAlone(
  t: TestContext,
  allowed = true,
  write = async (world: World): Promise<Person> => (await qualified(t, world)).author,
) {
  const world = await World.create();
  const author = await write(world);
  world.now += 25 * HOUR;
  const gh = new FakeGh(world);
  gh.account = { login: 'opener', id: 4712 };
  const git = { prepared: [] as Prepared[], pushed: 0, cleaned: 0 };
  const deps = { ...fakeGit(git), gh: ((args, input) => gh.run(args, input)) satisfies Gh };
  const { person, timer } = helper(t, world, 'opener', { deps });
  await person.join(world, [], [YES_BY_ITSELF, ANY, MY_LOGIN, allowed ? OTHERS_TOO : ONLY_MINE]);
  const next = async (): Promise<string> => {
    world.now += LOOK;
    await timer.start();
    return (await person.run(['schedule'], [], false)).text;
  };
  gh.requests.length = 0;
  const digest = author.history()[0]!.candidate!;
  const forOthers = () => new NoticeStore(person.paths).load().for_others;
  return { world, gh, git, person, timer, next, digest, forOthers };
}
type Left = Awaited<ReturnType<typeof leftAlone>>;

test('a change whose writer does not come back is opened by somebody else, and it says who wrote it', async (t) => {
  const { world, gh, git, person, next, digest, forOthers } = await leftAlone(t);
  // Both had something merged there, so GitHub treats them alike.
  gh.known.add('opener').add('author');
  assert.match(await next(), /Pull request #77 was opened at acme\/widgets\. author wrote the change\./);

  const [opened] = gh.sent('POST', 'repos/acme/widgets/pulls');
  const { body, head } = opened!.body as Record<string, string>;
  assert.match(
    body!,
    /^[^\n]*for the account `author`\. The account `opener` opened it and did not write it/,
  );
  assert.match(head!, /^opener:/);
  const [prepared] = git.prepared;
  assert.equal(prepared!.written_by, 'author', 'the commit says it, too');
  assert.deepEqual(prepared!.author, { name: 'opener', email: '4712+opener@users.noreply.github.com' });
  assert.equal(world.sent('POST', '/submitted'), 1);
  const [kept] = forOthers().opened;
  assert.deepEqual([kept!.written_by, kept!.number, kept!.candidate], ['author', 77, digest]);

  await next();
  assert.deepEqual([git.pushed, gh.sent('POST', 'repos/acme/widgets/pulls').length], [1, 1]);

  const line =
    /somebody else wrote the change:\n {2}[^\n]*acme\/widgets #1, by author: https:\/\/github\.com\/acme\/widgets\/pull\/77/;
  for (const command of ['status', 'history'])
    assert.match((await person.run([command], [], false)).text, line, command);
  const status = await person.run(['status'], [], false);
  assert.match(status.text, /opened for you with your GitHub login, also those of changes that somebody/);
  await person.run(['history', '--delete', '--yes'], [], false);
  assert.doesNotMatch((await person.run(['history'], [], false)).text, line);
});

test('the same answers in the setup keep this yes', async (t) => {
  const { person, world } = await leftAlone(t);
  const before = person.config().consent;
  const { code, text } = await person.run([...INIT, '--board', world.config.origin], [], false);
  assert.equal(code, 0, text);
  assert.equal(typeof before.open_for_others, 'number');
  assert.deepEqual(person.config().consent, before);
});

test('its writer reads later that somebody else opened it, and nothing waits for them until that one is closed again', async (t) => {
  let look = async (): Promise<string> => '';
  const { world, next } = await leftAlone(t, true, async (there) => {
    const { person, timer } = helper(t, there, 'author');
    await person.join(there, [], [YES_BY_ITSELF, ANY]);
    await person.run(['projects', 'register', 'acme/widgets']);
    look = async () => {
      there.now += 25 * HOUR;
      await timer.start();
      return (await person.run(['history'], [], false)).text;
    };
    await look();
    await othersAgree(t, there, { fetch: there.fetch, now: () => there.now });
    assert.match(await look(), /It waits for you to open the pull request/);
    return person;
  });
  assert.match(await next(), /Pull request #77 was opened/);
  const text = await look();
  assert.match(text, /Pull request #77 is open\. Somebody else opened it, and it says that you wrote it\./);
  assert.doesNotMatch(text, /It waits for you/);
  assert.equal(world.sent('POST', '/submitted'), 1);
  assert.equal(await look(), text, 'and so it stays');

  // Whoever opened it closed it again. That says nothing about the change, so its writer can open it.
  const { pulls } = world.github.repo(REPO);
  pulls.set(77, { ...pulls.get(77)!, state: 'closed', closed_by: 'opener' });
  await world.lookAround();
  assert.match(await look(), /It waits for you to open the pull request/);
});

test('without a yes of its own, nobody opens the change of somebody else', async (t) => {
  const { world, gh, timer, next, digest } = await leftAlone(t, false);
  assert.doesNotMatch(await next(), /was opened|could not be opened/);
  assert.match((await timer.start([digest])).text, /This computer has not written this change\./);
  assert.deepEqual([world.sent('POST', '/openings'), gh.sent('POST', 'repos/').length], [0, 0]);
});

test('a change that this computer has not got from the service is not opened, whatever it is told', async (t) => {
  const { git, timer } = await leftAlone(t);
  const { code, text } = await timer.start([`sha256:${'0'.repeat(64)}`]);
  assert.notEqual(code, 0);
  assert.match(text, /This computer has not written this change\./);
  assert.equal(git.prepared.length, 0);
});

test('whoever switches this off and on again has not said yes to it any more', async (t) => {
  const { person } = await leftAlone(t);
  await person.run(['schedule', 'off'], [], false);
  assert.equal(person.config().consent.open_for_others, null);
});

/** `acme` owns the project and does both reviews of what `author` wrote. No volunteer sees it. */
async function onlyOwnChecks(t: TestContext, world: World): Promise<Person> {
  world.addProject(REPO, `${ASKING()}quality: {own_checks_after_days: 0}\n`);
  world.addIssue(1);
  world.github.repo(REPO).owned_by_person = true;
  const now = (): number => world.now;
  const author = await new Person(t, 'author', { fetch: world.fetch, now }).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  await contribute(author, 'implementer');
  const owner = new Person(t, 'acme', { fetch: withGitHub(world), now });
  await owner.join(world, withRole('review'));
  const { text } = await owner.run(['finish', 'acme/widgets', '1'], [[/Finish the checks of #1/, 'yes']]);
  assert.deepEqual(
    owner.runs.map(({ work }) => work.lease.role).toSorted(),
    ['correctness', 'security'],
    text,
  );
  return author;
}
/** A service that was taken over gives this change to everybody who asks. */
async function offersToAll(world: World, author: Person): Promise<void> {
  const { key } = (await new KeyStore(author.paths, () => world.now).load())!;
  const honest = world.fetch;
  const as_author = new BoardClient({
    ...{ origin: world.config.origin, key, fetch: honest, now: () => world.now },
  });
  const { task_id, candidate } = author.history()[0]!;
  world.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === '/v1/openings') {
      const opening = { task: await as_author.task(task_id), until: world.now + HOUR };
      return Response.json({ opening, reasons: [] });
    }
    if (pathname.startsWith('/v1/evidence/'))
      return Response.json(await as_author.evidence(candidate!, REPO));
    return honest(request);
  };
}

test('what only the project itself has reviewed is not opened, even when a service offers it', async (t) => {
  let author: Person | undefined;
  const left = await leftAlone(t, true, async (world) => {
    author = await onlyOwnChecks(t, world);
    return author;
  });
  assert.doesNotMatch(
    await left.next(),
    /was opened|could not be opened/,
    'control: an honest service does not offer it',
  );
  await offersToAll(left.world, author!);
  assert.match(await left.next(), /Nobody from outside the project has reviewed this change/);
  assert.deepEqual([left.git.pushed, left.gh.sent('POST', 'repos/').length], [0, 0]);
});

const REFUSED: [name: string, change: (left: Left) => void, why: RegExp, rests?: true][] = [
  [
    'the writer has no proof at GitHub',
    ({ world: { github } }) => {
      for (const [id, { owner }] of github.gists) if (owner === 'author') github.gists.delete(id);
    },
    /GitHub does not show who wrote this change and who checked it/,
  ],
  [
    'nobody at the project asks for it',
    ({ world }) => {
      world.github.repo(REPO).issues.get(1)!.labels = [];
    },
    /because the project does not ask for this/,
  ],
  [
    'it starts from a commit that is not in the project',
    ({ world }) => {
      world.github.repo(REPO).head = 'e'.repeat(40);
    },
    /because it starts from a commit that is not in the project/,
  ],
  [
    'GitHub would run it without asking, because only whoever opens it is known there',
    ({ gh }) => {
      gh.known.add('opener');
    },
    /You are known in this project, and not everybody who wrote this is/,
  ],
  [
    'whoever opens it has rights in the project, and GitHub would not ask about them',
    ({ gh }) => {
      gh.known.add('opener').add('author');
      gh.rights = ['triage'];
    },
    /You have rights in this project or belong to its organization/,
  ],
  [
    'whoever opens it belongs to the organization',
    ({ gh }) => {
      gh.known.add('opener').add('author');
      gh.member = true;
    },
    /You have rights in this project or belong to its organization/,
  ],
  [
    'the login may not see whether they belong to it',
    ({ gh }) => {
      gh.scopes = 'gist, repo';
    },
    /did not say whether you belong to the organization[^\n]*gh auth refresh --scopes read:org/,
    true,
  ],
  [
    'the project takes no copy',
    ({ gh }) => {
      gh.refuses = { part: 'forks', status: 404, message: 'Not Found' };
    },
    /GitHub made no copy of the project in your account/,
  ],
  [
    'programs start by themselves in the copy',
    ({ gh }) => {
      const created_at = '2025-01-01T00:00:00Z';
      gh.copies.set('widgets', { actions: true, created_at, parent: 'acme/widgets' });
    },
    /GitHub Actions\) are switched on in your copy/,
    true,
  ],
];
for (const [name, change, why, rests = false] of REFUSED)
  test(`nothing is sent and the turn is given back: ${name}`, async (t) => {
    const left = await leftAlone(t);
    const { world, gh, git, next, forOthers } = left;
    change(left);
    assert.match(await next(), why);
    assert.deepEqual([git.pushed, gh.sent('POST', 'repos/acme/widgets/pulls').length], [0, 0]);
    assert.equal(world.sent('POST', '/not-sent'), 1);
    const { failed } = forOthers();
    const asked = world.sent('POST', '/openings');
    await next();
    const again = world.sent('POST', '/openings') > asked;
    if (rests) assert.match(failed!.why, why);
    else assert.equal(failed, null);
    assert.equal(again, !rests, 'it rests for a day only when the reason is this computer');
  });

test('a statement with a setup that the certificate does not name counts for nothing', async (t) => {
  let author: Person | undefined;
  const { world, person } = await leftAlone(t, true, async (there) => {
    author = (await qualified(t, there)).author;
    return author;
  });
  const { key } = (await new KeyStore(author!.paths, () => world.now).load())!;
  const as_author = new BoardClient({
    ...{ origin: world.config.origin, key, fetch: world.fetch, now: () => world.now },
  });
  const { task_id, candidate } = author!.history()[0]!;
  const evidence = await as_author.evidence(candidate!, REPO);
  const ctx = new Context(person.deps());
  const { board_key } = (await ctx.requireIdentity(ctx.requireConfig())).enrolled;
  const confirm = (certificate: typeof evidence.certificate) =>
    as_author.task(task_id).then((status) =>
      confirmAtGitHub(ctx, signedIn(ctx), { board: world.config.origin, key: board_key, login: 'opener' }, {
        status,
        written_by: 'author',
        evidence: { ...evidence, certificate },
      } as Candidate),
    );
  await confirm(evidence.certificate);
  const signed = (await openCertificate(evidence.certificate, board_key))!;
  const another = await signCertificate(world.config.key, {
    ...signed,
    recipe_digest: `sha256:${'9'.repeat(64)}`,
    other_recipes: undefined,
  });
  await assert.rejects(confirm(another), /GitHub does not show who wrote this change and who checked it/);
});
