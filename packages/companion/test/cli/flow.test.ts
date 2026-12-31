import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  buildFileChange,
  type Evidence,
  openRelease,
  type Release,
  type ReleaseResponse,
  signRelease,
  type Work,
} from '@invitedhands/protocol';
import type { JobResult } from '../../src/runner-port.ts';
import { NOBODY_ASKS } from '../../src/strangers.ts';
import {
  type Answer,
  cli,
  DAY,
  fakeGit,
  finished,
  NOW,
  Person,
  POLICY,
  type Prepared,
  qualified,
  REPO,
  World,
} from './helpers.ts';
import { copiesOf, withGitHub } from './public-github.ts';

const THREE: Answer[] = [
  [/1 of 3\. "I have read the complete change above\."/, 'yes'],
  [/2 of 3\. "I can explain what it does and why\."/, 'yes'],
  [/3 of 3\. "I will answer review comments/, 'yes'],
];
const forSigning = async (kind: string): Promise<World> => {
  const world = await World.create();
  world.addProject(REPO, POLICY.replace('verified_only', `verified_only, sign_off: ${kind}`));
  world.addIssue(1);
  return world;
};
/** Such a project wants a person who answers for the change. For all others see `hand-over.test.ts`. */
const signing = (): Promise<World> => forSigning('dco');
/** The author of a finished change, who has a copy of the project at GitHub, and Git here says nothing about them. */
async function ready(t: TestContext, world: World) {
  const git = { prepared: [] as Prepared[], pushed: 0, cleaned: 0 };
  copiesOf(world).set('widgets', { actions: false, created_at: '', parent: 'acme/widgets' });
  return { git, ...(await qualified(t, world, { ...fakeGit(git), fetch: withGitHub(world) })) };
}
const SEND: Answer = [/Send it to your copy/, { pick: /Yes, send it/ }];
const CERTIFY: Answer = [/Do you certify this/, 'yes'];
const AUTHOR: Answer[] = [
  [/Everybody can read them, for ever[\s\S]*Name:/, 'Ada Author'],
  [/Address:/, 'ada@example.invalid'],
];

test('from enrolment to a recorded pull request, with every step decided by a person', async (t) => {
  const world = await signing();
  const { git, author, task } = await ready(t, world);

  const status = await author.run(['status']);
  assert.match(status.text, /acme\/widgets #1: ready, others checked it and agree/);

  const { code, text } = await author.run(
    ['submit', task],
    [
      [
        /This is a preview\. Your change was not sent to the project\.[\s\S]*TWO[\s\S]*Do you want to send this/,
        'yes',
      ],
      ...THREE,
      CERTIFY,
      ...AUTHOR,
      [
        /The commit carries Ada Author <ada@example\.invalid>[\s\S]*"Signed-off-by" with it: yes[\s\S]*Send it to your copy/,
        () => {
          assert.deepEqual(
            [git.prepared.length, world.sent('POST', '/release')],
            [0, 0],
            'before the last yes',
          );
          return '1';
        },
      ],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /press "Create pull request"[\s\S]*Take away the tick at "Allow edits by maintainers"/);
  assert.match(text, /answer the comments there, as you said you would\. If you add a commit/);
  assert.ok(text.split('One click is left')[1]!.includes(NOBODY_ASKS), 'the comments come by mail');
  const head_ref = /author:(\S+)/.exec(text)![1]!;
  world.github.repo(REPO).pulls.set(77, {
    ...{ number: 77, state: 'open', author: 'author', head_ref, head_commit: 'b'.repeat(40) },
    ...{ head_owner: 'author', base_ref: 'main' },
  });
  // Nobody has to say which number it got.
  assert.match((await author.run(['status'], [], false)).text, /the maintainers have it as a pull request/);
  assert.equal(world.sent('POST', '/submitted'), 1);
  assert.deepEqual([git.pushed, git.cleaned], [1, 1]);
  assert.deepEqual([git.prepared[0]!.fork_name, git.prepared[0]!.sign_off], ['widgets', true]);

  const evidence = world.requests.filter((request) => request.path.startsWith('/v1/evidence/'));
  assert.ok(evidence.length > 0);
  for (const { signed, query } of evidence)
    assert.deepEqual(
      [signed, query],
      [true, '?repository=acme%2Fwidgets'],
      'it is not public before the release',
    );

  const release = world.requests.find((request) => request.path.endsWith('/release'))!;
  assert.deepEqual(JSON.parse(release.body), {
    sponsor: { read_diff: true, can_explain: true, will_respond: true },
    confirmed: [],
  });
});

test('each of the three statements needs its own yes, and one no sends nothing', async (t) => {
  const world = await signing();
  const { git, author, task } = await ready(t, world);
  for (let missing = 0; missing < 3; missing++) {
    const answers: Answer[] = [
      [/Do you want to send this/, 'yes'],
      ...THREE.slice(0, missing),
      [THREE[missing]![0], 'no'],
    ];
    const { code, text } = await author.run(['submit', task], answers);
    assert.equal(code, 5, text);
  }
  assert.equal(world.sent('POST', '/release'), 0, 'the board was never asked for permission');
  assert.equal(git.prepared.length, 0);
});

test('no option and no pipe can answer the statements', async (t) => {
  const world = await signing();
  const { author, task } = await qualified(t, world);
  for (const option of ['--yes', '--sponsor', '--read-diff', '--force'])
    assert.equal((await author.run(['submit', task, option])).code, 2);
  const { code, text } = await author.run(['submit', task], [], false);
  assert.equal(code, 0);
  assert.match(text, /only the preview\. Sending needs you at a terminal/);
  author.env = { ...author.env, CI: 'true' };
  assert.match((await author.run(['submit', task])).text, /Sending needs you at a terminal/);
  assert.equal(world.sent('POST', '/tasks/'), 0);
});

test('a no to the last question asks the board for nothing and makes no commit', async (t) => {
  const world = await signing();
  const { git, author } = await ready(t, world);
  // With only one change nobody has to say which.
  const { text } = await author.run(
    ['submit'],
    [[/send this/, 'yes'], ...THREE, CERTIFY, ...AUTHOR, [/Send it to your copy/, { pick: /Not now/ }]],
  );
  assert.match(text, /Your change was not sent to the project\./);
  assert.deepEqual([git.prepared.length, world.sent('POST', '/release')], [0, 0]);
});

test('a signed permission for another target is refused before a commit is made', async (t) => {
  const world = await signing();
  let change: Partial<Release> = {};
  const dishonest: typeof fetch = async (input, init) => {
    const response = await withGitHub(world)(input, init);
    if (!new URL(String(input)).pathname.endsWith('/release')) return response;
    const answer = (await response.json()) as ReleaseResponse;
    const { key } = world.config;
    const release = (await openRelease(answer.authorization, key.publicKey, NOW))!;
    return Response.json({ ...answer, authorization: await signRelease(key, { ...release, ...change }) });
  };
  const { git, author, task } = await ready(t, world);
  for (const [next, reason] of [
    [{ base_branch: 'release' }, /it names another branch/],
    [{ branch: `ai-contribution/issue-1-${'0'.repeat(12)}` }, /it names another branch/],
    [{ issue: 2 }, /it is for another issue/],
    [{ repository: { owner: 'acme', name: 'other' } }, /it is for another issue/],
    [{ submitter_login: 'mallory' }, /it is for another account/],
    [{ evidence_digest: `sha256:${'0'.repeat(64)}` }, /it names other evidence/],
    [{ sign_off: 'none' }, /the sign-off terms differ/],
  ] as [Partial<Release>, RegExp][]) {
    change = next;
    const answers: Answer[] = [[/send this/, 'yes'], ...THREE, CERTIFY, ...AUTHOR, SEND];
    const { code, text } = await author.run(['submit', task], answers, true, { fetch: dishonest });
    assert.notEqual(code, 0);
    assert.match(text, reason);
    assert.ok(!text.includes('\u001b'));
  }
  assert.equal(git.prepared.length, 0);
});

test('a Signed-off-by line needs a separate confirmation of the certificate', async (t) => {
  const world = await signing();
  const { git, author, task } = await ready(t, world);
  const before: Answer[] = [[/send this/, 'yes'], ...THREE];
  const refused = await author.run(
    ['submit', task],
    [...before, [/developercertificate\.org[\s\S]*certify/, 'no']],
  );
  assert.equal(refused.code, 5);
  assert.equal(git.prepared.length, 0);
  await author.run(['submit', task], [...before, CERTIFY, ...AUTHOR, SEND]);
  assert.equal(git.prepared[0]!.sign_off, true);
});

test('a contributor agreement needs its own yes and adds no line to the commit', async (t) => {
  const world = await forSigning('cla');
  const { git, author, task } = await ready(t, world);
  const before: Answer[] = [[/send this/, 'yes'], ...THREE];
  assert.equal((await author.run(['submit', task], [...before, [/Have you signed it/, 'no']])).code, 5);
  assert.equal(git.prepared.length, 0);
  await author.run(
    ['submit', task],
    [
      ...before,
      [/cannot do it and adds nothing for it[\s\S]*Have you signed it/, 'yes'],
      ...AUTHOR,
      [/"Signed-off-by" with it: no[\s\S]*Send it to your copy/, { pick: /Yes, send it/ }],
    ],
  );
  assert.equal(git.prepared[0]!.sign_off, true, 'the confirmation reaches the step that makes the commit');
});

test('sentences that the project wants confirmed are asked one by one and sent word for word', async (t) => {
  const world = await World.create();
  const { author, task } = await ready(t, world);
  const sentences = ['I ran the linter.', 'I own a \u001b[31mtest device.'];
  // The board does not send such sentences yet, so they are added to its answer here.
  const asking: typeof fetch = async (input, init) => {
    const answer = await withGitHub(world)(input, init);
    if (!new URL(String(input)).pathname.endsWith(`/tasks/${task}`)) return answer;
    return Response.json({ ...((await answer.json()) as object), confirmations: sentences });
  };
  const before: Answer[] = [
    [/send this/, 'yes'],
    ...THREE,
    [/1 of 2\. It is from the project.*:\s+\| I ran the linter/, 'yes'],
  ];
  const over = { fetch: asking };
  world.requests.length = 0;
  const refused = await author.run(['submit', task], [...before, [/2 of 2/, 'no']], true, over);
  assert.equal(refused.code, 5);
  assert.doesNotMatch(refused.text, /\u001b/);
  assert.equal(world.sent('POST', '/release'), 0);
  await author.run(
    ['submit', task],
    [...before, [/2 of 2[\s\S]*Is what the project wrote there true/, 'yes'], ...AUTHOR, SEND],
    true,
    over,
  );
  const sent = world.requests.find((item) => item.method === 'POST' && item.path.endsWith('/release'))!;
  assert.deepEqual(JSON.parse(sent.body).confirmed, sentences);
});

/** A change to a test that a program finds doubtful, but not wrong. */
async function doubtful(work: Work): Promise<JobResult> {
  const result = await finished(work, NOW);
  assert.ok(result.outcome === 'finished');
  const added = "import { test } from 'node:test';\nif (false) test('later', () => {});\n";
  const file = await buildFileChange('test/guide.test.js', null, added);
  if (result.changeset) result.changeset.files = [file!];
  return result;
}

test('what is only worth a look stops nothing and is said where a person decides', async (t) => {
  const world = await World.create();
  world.addProject(REPO, POLICY.replace('types: [documentation]', 'types: [tests]'));
  world.github.addIssue(REPO, {
    ...{ number: 1, title: 'Test the guide', body: '## Acceptance criteria\n\n- The guide has a test\n' },
    labels: ['ai-contribution-welcome', 'tests'],
    label_events: [{ label: 'ai-contribution-welcome', actor: 'maintainer', at: NOW - DAY }],
  });
  const { author, task } = await qualified(t, world, undefined, {
    profiles: async () => ['node-test'],
    run: doubtful,
  });
  const { code, text } = await author.run(['submit', task, '--preview']);
  assert.equal(code, 0, text);
  assert.match(text, /Worth a look: look whether these tests still check something/);
});

test('evidence can be verified offline, and only with a key from outside the file', async (t) => {
  const world = await World.create();
  const { author, task } = await qualified(t, world);
  // Before the release only the author gets it, so this keeps the answer to their own signed request.
  let evidence!: Evidence;
  const fetcher: typeof fetch = async (input, init) => {
    const answer = await world.fetch(input, init);
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    if (pathname.startsWith('/v1/evidence/')) evidence = (await answer.clone().json()) as Evidence;
    return answer;
  };
  await author.run(['submit', task, '--preview'], [], true, { fetch: fetcher });
  const file = path.join(author.home, 'evidence.json');
  writeFileSync(file, JSON.stringify(evidence));
  const maintainer = new Person(t, 'maintainer');
  const key = ['--board-key', world.config.key.publicKey];

  const good = await cli(maintainer.home, ['verify', file, ...key]);
  assert.equal(good.code, 0, good.out + good.err);
  assert.match(good.out, /The expected board signed the certificate/);
  assert.match(good.out, /with an assistant/);
  assert.match(good.out, /nobody can prove it/);

  // Any request would fail here.
  const verify = (...more: string[]) => maintainer.run(['verify', file, ...more], [], false);
  assert.deepEqual(await verify(...key), { code: 0, text: good.out });
  const without = await verify();
  assert.equal(without.code, 1);
  assert.match(without.text, /NOT PROVEN YET/);

  const other = (await World.create()).config.key.publicKey;
  assert.equal((await verify('--board-key', other)).code, 1);

  const changes: ((copy: Evidence) => void)[] = [
    (copy) => {
      copy.changeset.files[0]!.path = 'docs/other.md';
    },
    (copy) => {
      copy.attestations[1]!.owner = 'somebody';
    },
    (copy) => {
      copy.attestations.pop();
    },
    (copy) => {
      copy.gate.checks[0]!.detail = 'all good';
    },
  ];
  for (const change of changes) {
    const copy = structuredClone(evidence);
    change(copy);
    writeFileSync(file, JSON.stringify(copy));
    const { code, text } = await verify(...key);
    assert.equal(code, 1);
    assert.match(text, /DO NOT RELY ON THIS FILE/);
  }
});

test('check succeeds only for a genuine pull request', async (t) => {
  const key = (await World.create()).config.key.publicKey;
  const link = 'https://github.com/acme/widgets/pull/7';
  let description = 'Just a change.';
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'board.test') return new Response('{}', { status: 404 });
    assert.equal(url.hostname, 'api.github.com');
    const pull = {
      body: description,
      user: { login: 'x' },
      base: { ref: 'main', sha: 'a'.repeat(40), repo: { default_branch: 'main' } },
      head: { sha: 'b'.repeat(40) },
    };
    return Response.json(pull);
  };
  const person = new Person(t, 'maintainer', { fetch: fetcher });
  const trust = ['--board', 'https://board.test', '--board-key', key];
  const plain = await person.run(['check', link, ...trust]);
  assert.equal(plain.code, 1);
  assert.match(plain.text, /No verification code/);
  description = `Verification code: \`sha256:${'9'.repeat(64)}\``;
  const forged = await person.run(['check', link, ...trust, '--json']);
  assert.equal(forged.code, 1);
  assert.equal(JSON.parse(forged.text).status, 'forged');
  assert.equal((await person.run(['check', link, ...trust.slice(0, 2)])).code, 2, 'the key is required');
  const later = await person.run(['check', link, ...trust, '--board-key', `${'A'.repeat(43)}=`]);
  assert.match(later.text, /never issued/, 'a second key during a planned change is accepted');
  assert.equal((await person.run(['check', 'https://evil.example/pull/7', ...trust])).code, 2);
});
