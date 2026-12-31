import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Predicate } from '@invitedhands/protocol';
import { look } from '../../src/background/look.ts';
import { Context } from '../../src/context.ts';
import {
  contribute,
  DAY,
  finished,
  Person,
  type PersonOptions,
  reviewWaiting,
  type World,
} from './helpers.ts';

/** What the computer of a reviewer does after an objection. GitHub is made up here. */

const HOLE = 'Anybody can read the key.';
const AGAINST: Partial<Predicate> = {
  verdict: 'fail',
  findings: [{ severity: 'high', category: 'data_exposure', path: 'docs/guide.md', line: 2, summary: HOLE }],
};

async function objected(t: TestContext, over: Partial<Predicate> = AGAINST, refused = false) {
  const { world } = await reviewWaiting(t);
  const gitHub = {
    asked: [] as string[],
    status: 200,
    pulls: [] as { number: number; body: string; created_at?: string }[],
  };
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (refused && url.pathname.endsWith('/attestation'))
      return Response.json({ error: { code: 'conflict', message: 'Not needed any more.' } }, { status: 409 });
    if (url.hostname !== 'api.github.com' || !url.pathname.startsWith('/repos/')) return world.fetch(request);
    assert.equal(request.headers.get('authorization'), null);
    assert.equal(url.pathname, '/repos/acme/widgets/pulls');
    gitHub.asked.push(url.search);
    const created_at = new Date(world.now).toISOString();
    return Response.json(
      gitHub.pulls.map((pull) => ({ created_at, ...pull })),
      { status: gitHub.status },
    );
  };
  const options: PersonOptions = {
    fetch: fetcher,
    now: () => world.now,
    runner: { run: (work) => finished(work, world.now, over) },
  };
  const person = await new Person(t, 'grace', options).join(world);
  if (refused)
    await person.run(
      ['work', '--role', 'correctness'],
      [
        [/Do this job now\?/, 'yes'],
        [/Send .* to https/, { pick: /Yes, send/ }],
      ],
    );
  else await contribute(person, 'correctness');
  const { candidate } = person.history().at(-1)!;
  return { world, person, gitHub, digest: candidate! };
}
const code = (digest: string): string =>
  `Closes #1, which you approved for this.\n\nVerification code: \`${digest}\` (check it).`;
const nextDay = (world: World): void => {
  world.now += DAY + 1;
};

test('a change that was uploaded after an objection is found at GitHub, and the maintainers can be told', async (t) => {
  const { world, person, gitHub, digest } = await objected(t);
  assert.equal(gitHub.asked.length, 1, 'the first look is right after the job');
  await person.run(['status']);
  assert.equal(gitHub.asked.length, 1, 'once a day is enough');

  nextDay(world);
  gitHub.pulls = [
    { number: 8, body: 'Something else.' },
    { number: 7, body: code(digest) },
  ];
  const { text } = await person.run(['status']);
  assert.equal(gitHub.asked.length, 2);
  assert.match(
    text,
    /You objected to a change for acme\/widgets #1\. Exactly this change was uploaded all the same, and the pull request does not say that anybody objected\.\n {2}https:\/\/github\.com\/acme\/widgets\/pull\/7/,
  );
  assert.match(text, /We send nothing\. Copy it into the pull request:\n\n {4}I reviewed a change/);
  assert.ok(text.includes(digest));
  assert.ok(!text.includes(HOLE), 'what the objection says could show a hole to everybody');

  const again = (await person.run(['status'])).text;
  assert.match(again, /pull\/7/);
  assert.doesNotMatch(again, /I reviewed a change/, 'after that one line is enough');
  nextDay(world);
  await person.run(['status']);
  assert.equal(gitHub.asked.length, 2, 'it is found, so there is nothing more to look for');
});

test('an objection that the service did not take is looked after as well', async (t) => {
  const { world, person, gitHub, digest } = await objected(t, AGAINST, true);
  assert.equal(person.history().at(-1)!.outcome, 'upload_failed');
  nextDay(world);
  gitHub.pulls = [{ number: 7, body: code(digest) }];
  const { text } = await person.run(['status']);
  assert.match(
    text,
    /Your AI objected to a change for acme\/widgets #1, and the objection could not be sent/,
  );
});

test('a pull request that names the objection, and a changed version, are said in one quiet line', async (t) => {
  const cases = [
    [
      (digest: string) =>
        `${code(digest)}\n- One objection was set aside, because its author was blocked. One more review of the same kind was made.`,
      /The pull request says that an objection was set aside, so the maintainers know/,
    ],
    [() => code(`sha256:${'5'.repeat(64)}`), /A changed version was uploaded\. That is the normal way/],
  ] as const;
  for (const [body, expected] of cases) {
    const { world, person, gitHub, digest } = await objected(t);
    nextDay(world);
    gitHub.pulls = [{ number: 7, body: body(digest) }];
    const { text } = await person.run(['status']);
    assert.match(text, expected);
    assert.doesNotMatch(text, /I reviewed a change|does not say that anybody/);
  }
});

test('nobody looks without an objection, after 90 days, or offline, and an answer that fails is no news', async (t) => {
  const agreed = await objected(t, {});
  nextDay(agreed.world);
  await agreed.person.run(['status']);
  assert.equal(agreed.gitHub.asked.length, 0);

  const { world, person, gitHub, digest } = await objected(t);
  nextDay(world);
  await person.run(['status', '--offline']);
  assert.equal(gitHub.asked.length, 1);
  gitHub.status = 403;
  assert.equal((await person.run(['status'])).code, 0);
  assert.equal(gitHub.asked.length, 2);
  gitHub.status = 200;
  world.now += 91 * DAY;
  gitHub.pulls = [{ number: 7, body: code(digest) }];
  assert.doesNotMatch((await person.run(['status'])).text, /You objected/);
  assert.equal(gitHub.asked.length, 2);
});

test('a computer that helps by itself looks as well', async (t) => {
  const { world, person, gitHub, digest } = await objected(t);
  nextDay(world);
  gitHub.pulls = [{ number: 7, body: code(digest) }];
  const ctx = new Context(person.deps());
  const now = world.now;
  ctx.configs.update((config) => ({
    ...config,
    schedule: { ...config.schedule, enabled: true },
    consent: { ...config.consent, unattended: now },
  }));
  await look(ctx);
  assert.equal(gitHub.asked.length, 2);
  assert.match((await person.run(['status', '--offline'])).text, /You objected to a change/);
});
