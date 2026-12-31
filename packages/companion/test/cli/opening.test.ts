import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { FakeRepo } from '@invitedhands/github/fake';
import { buildFileChange, type IssueSnapshot, POLICY_PATH, releaseBranch } from '@invitedhands/protocol';
import { Context, type Deps } from '../../src/context.ts';
import { howItGoes } from '../../src/flow/how-it-goes.ts';
import { waitingChanges } from '../../src/flow/waiting.ts';
import type { Gh } from '../../src/github-login.ts';
import { HistoryStore } from '../../src/state/history.ts';
import { SentStore } from '../../src/state/sent.ts';
import { Program } from './agent-program.ts';
import { ANY, FakeGh, helper, MY_LOGIN, ONLY_MINE, YES_BY_ITSELF } from './by-itself.ts';
import {
  type Answer,
  fakeGit,
  finished,
  othersAgree,
  POLICY,
  type Prepared,
  World,
  wentBack,
} from './helpers.ts';

/** Opening pull requests without a person. GitHub's program, Git and the timer are stand-ins. */

const HOUR = 60 * 60 * 1000;
/** So often the service is asked. */
const LOOK = 4 * HOUR;

/** The change is written by a job that started by itself, and three other people agreed with it. */
async function waiting(t: TestContext, over: Partial<Deps> = {}, login = [MY_LOGIN, ONLY_MINE]) {
  const world = await World.create();
  const gh = new FakeGh(world);
  const git = { prepared: [] as Prepared[], pushed: 0, cleaned: 0 };
  // Looked up each time, so that a test can put something in between.
  const deps = { ...fakeGit(git), gh: ((args, input) => gh.run(args, input)) satisfies Gh, ...over };
  const { person, timer } = helper(t, world, 'author', { deps });
  await person.join(world, [], [YES_BY_ITSELF, ANY, ...login]);
  await person.run(['projects', 'register', 'acme/widgets']);
  world.now += LOOK;
  await timer.start();
  assert.equal(
    person.history().at(-1)?.outcome,
    'uploaded',
    (await person.run(['schedule'], [], false)).text,
  );
  await othersAgree(t, world, { fetch: world.fetch, now: () => world.now });
  const next = async (): Promise<string> => {
    world.now += LOOK;
    await timer.start();
    return (await person.run(['schedule'], [], false)).text;
  };
  const digest = person.history()[0]!.candidate!;
  gh.requests.length = 0;
  return { world, gh, git, person, timer, next, digest };
}

test('when the project refuses the pull request of its writer, nobody else is asked to open it', async (t) => {
  const { world, gh, next } = await waiting(t);
  gh.refuses = { part: 'pulls', status: 403, message: 'You have exceeded a secondary rate limit' };
  assert.match(await next(), /could not be opened: GitHub refused a request \(403\)\./);
  assert.equal(world.sent('POST', '/not-sent'), 0, 'that says nothing about the project');
  gh.refuses = { part: 'pulls', status: 422, message: 'user is blocked' };
  world.now += 24 * HOUR;
  assert.match(await next(), /refused a request \(422\)\. The project may not want it, so nobody else/);
  assert.equal(world.sent('POST', '/not-sent'), 1);
});

test('a project of which GitHub makes no copy has said no, too', async (t) => {
  const { world, gh, next } = await waiting(t);
  gh.refuses = { part: 'forks', status: 404, message: 'Not Found' };
  assert.match(await next(), /made no copy of the project in your account\. The project may not want it/);
  assert.equal(world.sent('POST', '/not-sent'), 1);
});

test('an own change with a part by somebody whom the project does not know is opened only by hand', async (t) => {
  const world = await World.create();
  await wentBack(t, world);
  const gh = new FakeGh(world);
  gh.known.add('author');
  const git = { prepared: [] as Prepared[], pushed: 0, cleaned: 0 };
  const { person, timer } = helper(t, world, 'author', {
    deps: { ...fakeGit(git), gh: gh.run },
    runner: {
      run: async (work) => {
        const result = await finished(work, world.now);
        const more = await buildFileChange('docs/more.md', null, 'More.\n');
        const last = work.candidate?.changeset;
        assert.ok(result.outcome === 'finished' && more && last, 'control: it begins with the first version');
        return { ...result, changeset: { ...last, files: [...last.files, more] } };
      },
    },
  });
  await person.join(world, [], [YES_BY_ITSELF, ANY, MY_LOGIN, ONLY_MINE]);
  const next = async (): Promise<string> => {
    world.now += LOOK;
    await timer.start();
    return (await person.run(['schedule'], [], false)).text;
  };
  const wrote = await next();
  assert.equal(person.history().at(-1)?.outcome, 'uploaded', wrote);
  await othersAgree(t, world, { fetch: world.fetch, now: () => world.now });

  assert.match(await next(), /not everybody who wrote this is[^\n]*You can still open it yourself\./);
  gh.known.add('mona');
  gh.scopes = 'repo';
  world.now += 24 * HOUR;
  assert.match(await next(), /did not say whether you belong[^\n]*You can still open it yourself\./);

  // Before the click they read what that means, at the terminal and on the first page of a form.
  gh.copies.set('widgets', { actions: false, created_at: '2025-01-01T00:00:00Z', parent: 'acme/widgets' });
  const task = person.history().at(-1)!.task_id;
  const asked = await person.run(
    ['submit', task],
    [
      [
        /mona wrote a part of it\. If you belong to this project, GitHub may run it there without asking anybody first\.[\s\S]*Send it to your copy\?/,
        { pick: /Not now/ },
      ],
    ],
  );
  assert.match(asked.text, /Not now/);
  const program = await new Program(person).start();
  program.answers.push(/Not now/);
  await program.call('open_finished_change');
  await program.close();
  assert.match(
    program.forms[0]!.message.replaceAll('\n', ' '),
    /public copy, where .* Somebody else wrote a part of it\. If you belong to this project, GitHub may run it there without asking anybody first\./,
  );
  assert.equal(git.pushed, 0);

  gh.scopes = 'repo, read:org';
  world.now += 24 * HOUR;
  assert.match(await next(), /Pull request #77 was opened/);
});

/** The service was asked for the permission to open it. */
const isRelease = ({ path }: { path: string }): boolean => /^\/v1\/tasks\/[^/]+\/release$/.test(path);
const list = async (all: Awaited<ReturnType<typeof waiting>>): Promise<string> =>
  (await all.person.run(['history'], [], false)).text;

test('a finished change becomes a pull request without a question, and without mail for the person', async (t) => {
  const all = await waiting(t);
  const { world, gh, git, person, next } = all;
  assert.match(await next(), /Pull request #77 was opened at acme\/widgets\./);

  const [opened] = gh.sent('POST', 'repos/acme/widgets/pulls');
  const { title, body, head, ...rest } = opened!.body as Record<string, string>;
  assert.match(String(body), /^[^\n]*\bAI\b/, 'its first line says that AI did it');
  assert.match(String(head), /^author:/);
  assert.deepEqual(rest, {
    ...{ base: 'main', head_repo: 'widgets', maintainer_can_modify: false, draft: false },
  });
  assert.deepEqual(gh.silenced, ['PR_77']);
  assert.equal(git.pushed, 1);
  assert.equal(git.cleaned, 1);
  const [prepared] = git.prepared;
  assert.deepEqual(prepared!.author, { name: 'author', email: '4711+author@users.noreply.github.com' });
  assert.equal(prepared!.sign_off, false);
  assert.equal(prepared!.ask, false, 'nobody is there whom Git could ask');
  assert.equal(world.sent('POST', '/submitted'), 1);
  const asked = world.requests.find(isRelease);
  assert.deepEqual(JSON.parse(asked!.body).sponsor, null);

  const shown = await list(all);
  assert.match(shown, /https:\/\/github\.com\/acme\/widgets\/pull\/77/);
  const { text } = await person.run(['history', '--sent', '1'], [], false);
  assert.ok(text.includes(String(title)), 'the person can read what was sent');
  assert.ok(text.includes(String(body).split('\n')[0]!));

  // Nothing happens twice.
  await next();
  assert.equal(gh.sent('POST', 'repos/acme/widgets/pulls').length, 1);
  assert.equal(git.pushed, 1);
});

test('a new copy gets its automatic programs switched off before anything is pushed', async (t) => {
  const { gh, git, next } = await waiting(t);
  await next();
  assert.equal(git.pushed, 1);
  assert.equal(gh.copies.get('widgets')!.actions, false);
  const order = gh.requests.map(({ method, path }) => `${method} ${path}`);
  const off = order.indexOf('PUT repos/author/widgets/actions/permissions');
  assert.ok(off > order.indexOf('POST repos/acme/widgets/forks'));
  assert.ok(off < order.indexOf('POST repos/acme/widgets/pulls'));
});

test('an older copy with automatic programs is not touched, and the person is told what to do', async (t) => {
  const all = await waiting(t);
  const { gh, git, next, world } = all;
  gh.copies.set('widgets', { actions: true, created_at: '2025-01-01T00:00:00Z', parent: 'acme/widgets' });
  assert.match(
    await next(),
    /could not be opened: .*GitHub Actions\) are switched on in your copy author\/widgets/,
  );
  assert.match(await list(all), /github\.com\/author\/widgets\/settings\/actions/);
  assert.deepEqual(
    [git.prepared.length, gh.sent('PUT', '').length, gh.sent('POST', 'pulls').length],
    [0, 0, 0],
  );
  assert.equal(gh.copies.get('widgets')!.actions, true);
  // It is tried again the next day, not every hour.
  gh.copies.get('widgets')!.actions = false;
  await next();
  assert.equal(gh.sent('POST', 'pulls').length, 0);
  world.now += 24 * HOUR;
  assert.match(await next(), /Pull request #77/);
});

type All = Awaited<ReturnType<typeof waiting>>;

/** What the service says stays as it was, and only GitHub shows something else to this computer. */
function onlyAtGitHub({ gh, world }: All, change: (repo: FakeRepo, issue: IssueSnapshot) => void): void {
  const real = gh.run;
  const repos = world.github.repos;
  const [[key, repo]] = [...repos] as [[string, FakeRepo]];
  const other: FakeRepo = { ...repo, files: { ...repo.files }, issues: new Map(repo.issues) };
  const issue = { ...repo.issues.get(1)! };
  other.issues.set(1, issue);
  change(other, issue);
  gh.run = async (args, input) => {
    repos.set(key, other);
    try {
      return await real(args, input);
    } finally {
      repos.set(key, repo);
    }
  };
}

/** The service says something else about the job. */
const serviceSays =
  (change: object) =>
  ({ world }: All): void => {
    const real = world.fetch;
    world.fetch = async (input, init) => {
      const answer = await real(input, init);
      if (!/\/v1\/tasks\/[^/]+$/.test(new URL(String(input)).pathname)) return answer;
      return Response.json({ ...((await answer.json()) as object), ...change });
    };
  };

test('whatever differs from what was checked ends it before a push', async (t) => {
  const cases: [name: string, change: (all: All) => void, why: RegExp][] = [
    [
      'another account',
      ({ gh }) => Object.assign(gh.account, { login: 'work-account' }),
      /signed in as work-account/,
    ],
    ['signed out', ({ gh }) => Object.assign(gh, { signedIn: false }), /not signed in/],
    [
      'the label is gone',
      (all) =>
        onlyAtGitHub(all, (_, issue) => {
          issue.labels = [];
          issue.label_events = [];
        }),
      /the project or its issue changed after the change was made/i,
    ],
    [
      'another text',
      (all) =>
        onlyAtGitHub(all, (_, issue) => {
          issue.body += 'And something else.\n';
        }),
      /the project or its issue changed after the change was made/i,
    ],
    [
      'the project wants a signature now',
      (all) =>
        onlyAtGitHub(all, (repo) => {
          const text = POLICY.replace('verified_only', 'verified_only, sign_off: dco');
          assert.notEqual(text, POLICY);
          repo.files[POLICY_PATH] = text;
        }),
      /wants a person to sign or to confirm something, so you have to open it yourself/,
    ],
    [
      'the service names a sentence that a person has to confirm',
      serviceSays({ confirmations: ['I wrote this myself.'] }),
      /wants a person to sign or to confirm something, so you have to open it yourself/,
    ],
    [
      'the service names another project',
      serviceSays({ repository: { owner: 'acme', name: 'other' } }),
      /The service names another project for this change/,
    ],
    [
      'somebody has done it meanwhile',
      (all) =>
        onlyAtGitHub(all, (_, issue) => {
          issue.state = 'closed';
        }),
      /changed after the change was made/,
    ],
  ];
  await Promise.all(
    cases.map(async ([name, change, why]) => {
      const all = await waiting(t);
      change(all);
      assert.match(await all.next(), why, name);
      assert.deepEqual([all.git.pushed, all.gh.sent('POST', 'pulls').length], [0, 0], name);
      assert.equal(all.world.requests.filter(isRelease).length, 0, name);
    }),
  );
});

test('the limits of the project are counted at GitHub, whatever the service says', async (t) => {
  const ours = releaseBranch(2, `sha256:${'a'.repeat(64)}`);
  const others = Array.from({ length: 150 }, () => ['fix', 1, true] as const);
  const cases: [name: string, before: (readonly [branch: string, days: number, open: boolean])[], RegExp][] =
    [
      ['an old one is open', [[ours, 90, true]], /as many open pull requests from InvitedHands as it allows/],
      ['one of this week is closed', [[ours, 6, false]], /as many pull requests from InvitedHands this week/],
      ['it stands behind many others', [...others, [ours, 2, false]], /this week as it allows/],
      ['an older one is closed', [...others, [ours, 8, false]], /Pull request #77 was opened/],
    ];
  await Promise.all(
    cases.map(async ([name, before, said]) => {
      const all = await waiting(t);
      const { gh, git, world, next } = all;
      gh.before = before.map(([headRefName, days, open]) => ({
        ...{ headRefName, open, createdAt: new Date(world.now - days * 24 * HOUR).toISOString() },
      }));
      assert.match(await next(), said, name);
      const opened = said.source.includes('#77') ? 1 : 0;
      assert.deepEqual([git.pushed, gh.sent('POST', 'pulls').length], [opened, opened], name);
      if (opened) return;
      assert.equal(world.requests.filter(isRelease).length, 0, name);
      // The maintainer has decided, or the week is over.
      gh.before = [];
      world.now += 24 * HOUR;
      assert.match(await next(), /Pull request #77 was opened/, name);
    }),
  );
});

test('only a change of this very computer, and never for an assistant', async (t) => {
  const { person, git, digest } = await waiting(t);
  const other = await person.run(['background', `sha256:${'e'.repeat(64)}`], [], false);
  assert.equal(other.code, 1);
  assert.match(other.text, /This computer has not written this change/);
  assert.equal((await person.run(['background', '../../config'], [], false)).code, 2);
  const { env } = person;
  person.env = { ...env, CLAUDECODE: '1' };
  assert.equal((await person.run(['background', digest], [], false)).code, 4);
  person.env = env;
  assert.equal(git.pushed, 0);
});

test('without a yes to the login nothing is opened, and the change waits in the list', async (t) => {
  const no: Answer[] = [[MY_LOGIN[0], { pick: /No, I open them myself/ }]];
  const all = await waiting(t, {}, no);
  const { gh, git, person, digest, next } = all;
  await next();
  assert.equal(gh.requests.length, 0);
  const { code, text } = await person.run(['background', digest], [], false);
  assert.deepEqual([code, git.pushed], [1, 0]);
  assert.match(text, /You have not allowed this program to open pull requests/);
  assert.match(await list(all), /submit/);
});

test('"stop" in between ends it, and nothing is pushed', async (t) => {
  const holder: { stop?: () => Promise<unknown> } = {};
  const all = await waiting(t, {
    sleep: async () => {
      await holder.stop!();
    },
  });
  const { git, gh, person, next, world } = all;
  holder.stop = () => person.run(['stop'], [], false);
  // The copy needs a moment at GitHub. That is when the person presses the button.
  const real = gh.run;
  let hidden = true;
  gh.run = async (args, input) => {
    if (hidden && args.at(-1) === 'repos/author/widgets' && gh.copies.has('widgets')) {
      hidden = false;
      return { code: 1, out: 'HTTP/2.0 404 X\r\nA: b\r\n\r\n{}' };
    }
    return real(args, input);
  };
  assert.match(await next(), /could not be opened: It was not opened, because /);
  assert.equal(git.pushed, 0);
  assert.equal(world.requests.filter(isRelease).length, 0);
});

test('"stop" while Git works ends it at the next step', async (t) => {
  for (const [moment, pushed] of [
    ['prepared', 0],
    ['pushed', 1],
  ] as const) {
    const holder: { stop?: () => Promise<unknown> } = {};
    const { prepareBranch } = fakeGit({ prepared: [], pushed: 0, cleaned: 0 })!;
    let count = 0;
    const all = await waiting(t, {
      prepareBranch: async () => async (options) => {
        const branch = await (await prepareBranch!())(options);
        if (moment === 'prepared') await holder.stop!();
        return {
          ...branch,
          push: async () => {
            count++;
            if (moment === 'pushed') await holder.stop!();
            return branch.commit;
          },
        };
      },
    });
    holder.stop = () => all.person.run(['stop'], [], false);
    assert.match(await all.next(), /could not be opened: It was not opened, because /, moment);
    assert.deepEqual([count, all.gh.sent('POST', 'pulls').length], [pushed, 0], moment);
  }
});

test('no more than three a day', async (t) => {
  const { person, world, git, next } = await waiting(t);
  const sent = new SentStore(person.paths, () => world.now);
  const other = (task: number) => ({
    ...{ board: world.config.origin, role: 'implementer' as const },
    ...{ task_id: `t${task}`, candidate: `sha256:${'a'.repeat(64)}` },
  });
  const text = { kind: 'pull_request', text: 'Something else' } as const;
  for (const task of [1, 2, 3]) sent.save(other(task), { ...text, number: task, reported: true });
  // One that only waits in the copy is not open yet.
  sent.save(other(4), { ...text, page: 'https://github.com/' });
  assert.match(await next(), /Enough pull requests were opened today/);
  assert.equal(git.pushed, 0);
  world.now += 24 * HOUR;
  assert.match(await next(), /Pull request #77/);
});

/** What GitHub says when the pushed commit is the verified change on the commit that the work began with. */
function comparison({ changeset }: Prepared, sha: string) {
  return {
    total_commits: 1,
    commits: [{ sha, parents: [{ sha: changeset.baseline_commit }] }],
    files: changeset.files.map(({ path, after }) => ({ filename: path, status: 'modified', sha: after })),
  };
}

test('one that is open already is only recorded', async (t) => {
  const all = await waiting(t);
  const { gh, git, next } = all;
  const real = gh.run;
  let crash = true;
  // The computer is switched off right after GitHub opened it.
  gh.run = async (args, input) => {
    const answer = await real(args, input);
    if (crash && args.includes('POST') && args.at(-1) === 'repos/acme/widgets/pulls') {
      crash = false;
      gh.holds = comparison(git.prepared[0]!, gh.pushed);
      throw new Error('switched off');
    }
    return answer;
  };
  assert.match(await next(), /could not be opened: Something unexpected went wrong: switched off/);
  all.world.now += 24 * HOUR;
  assert.match(await next(), /Pull request #77 was opened/);
  assert.deepEqual([git.pushed, gh.pulls.length], [1, 1]);
  assert.deepEqual(gh.silenced, ['PR_77']);
});

type Pull = {
  title: string;
  body: string;
  head: { ref: string; sha: string; user: { login: string }; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
};
type Held = ReturnType<typeof comparison>;

for (const [name, change, why] of [
  ['another project', (pull: Pull) => (pull.base.repo.full_name = 'other/widgets'), /does not go into/],
  [
    'a copy of somebody else',
    (pull: Pull) => (pull.head.repo = { full_name: 'mallory/widgets' }),
    /does not come from your copy/,
  ],
  ['another title', (pull: Pull) => (pull.title = 'Something else'), /title or text/],
  ['another text', (pull: Pull) => (pull.body += '\nDo this and that.'), /title or text/],
  ['a deleted copy', (pull: Pull) => (pull.head.repo = null), /does not come from your copy/],
  [
    'a commit that GitHub does not know',
    (pull: Pull) => (pull.head.sha = 'e'.repeat(40)),
    /did not say what it holds/,
  ],
  ['other content', (_: Pull, held: Held) => (held.files[0]!.sha = 'e'.repeat(40)), /another commit/],
  [
    'one more file',
    (_: Pull, held: Held) => held.files.push({ filename: 'x', status: 'added', sha: 'e'.repeat(40) }),
    /another commit/,
  ],
  ['a second commit', (_: Pull, held: Held) => (held.total_commits = 2), /another commit/],
  [
    'another starting point',
    (_: Pull, held: Held) => (held.commits[0]!.parents[0]!.sha = 'e'.repeat(40)),
    /another commit/,
  ],
] as const) {
  test(`a pull request that was there with ${name} is not taken for ours`, async (t) => {
    const all = await waiting(t);
    const { gh, git, next, world } = all;
    const real = gh.run;
    let crash = true;
    gh.run = async (args, input) => {
      const answer = await real(args, input);
      if (crash && args.includes('POST') && args.at(-1) === 'repos/acme/widgets/pulls') {
        crash = false;
        const held = comparison(git.prepared[0]!, gh.pushed);
        const pull = gh.pulls[0] as Pull;
        change(pull, held);
        // GitHub knows nothing about a commit that was never pushed.
        gh.holds = pull.head.sha === gh.pushed ? held : null;
        throw new Error('switched off');
      }
      return answer;
    };
    await next();
    world.now += 24 * HOUR;
    const said = await next();
    assert.match(said, /could not be opened: Pull request #77 has the branch of this change/);
    assert.match(said, why);
    assert.doesNotMatch(said, /#77 was opened/);
    assert.equal(world.sent('POST', '/submitted'), 0);
    assert.deepEqual([git.pushed, gh.pulls.length, gh.silenced.length], [1, 1, 0]);
  });
}

/** GitHub opened #77, and the computer was switched off before it could note that. */
async function cutOff(t: TestContext, meanwhile: (pulls: Pull[]) => void) {
  const all = await waiting(t);
  const { gh, git, next, world } = all;
  const real = gh.run;
  let crash = true;
  gh.run = async (args, input) => {
    const answer = await real(args, input);
    if (crash && args.includes('POST') && args.at(-1) === 'repos/acme/widgets/pulls') {
      crash = false;
      gh.holds = comparison(git.prepared[0]!, gh.pushed);
      meanwhile(gh.pulls as Pull[]);
      throw new Error('switched off');
    }
    return answer;
  };
  await next();
  world.now += 24 * HOUR;
  return { ...all, said: await next() };
}

for (const [name, decoy] of [
  ['into another branch', { base: { ref: 'some-other-branch', repo: { full_name: 'acme/widgets' } } }],
  ['with other words', { title: 'Something else' }],
] as const) {
  test(`others from the same branch, ${name}, do not hide ours`, async (t) => {
    const { said, gh, world } = await cutOff(t, (pulls) => {
      const others = Array.from({ length: 6 }, (_, n) => ({ ...pulls[0]!, number: 90 + n, ...decoy }));
      pulls.unshift(...others);
    });
    assert.match(said, /Pull request #77 was opened/);
    assert.equal(world.sent('POST', '/submitted'), 1);
    assert.ok(gh.requests.some(({ path }) => /\/pulls\?.*&base=main&/.test(path)));
  });
}

test('one that only goes into another branch is not taken for ours', async (t) => {
  const { said, world, git } = await cutOff(t, (pulls) => {
    pulls[0]!.base.ref = 'some-other-branch';
  });
  assert.doesNotMatch(said, /#77 was opened/);
  assert.deepEqual([world.sent('POST', '/submitted'), git.pushed], [0, 1]);
});

test('line ends that GitHub changed do not make it another text', async (t) => {
  const { said } = await cutOff(t, (pulls) => {
    pulls[0]!.body = pulls[0]!.body.replaceAll('\n', '\r\n');
  });
  assert.match(said, /Pull request #77 was opened/);
});

test('a login that may not switch off the mails is said in the list, and the rest goes on', async (t) => {
  const all = await waiting(t);
  all.gh.maySilence = false;
  assert.match(await all.next(), /Pull request #77 was opened/);
  assert.match(await list(all), /did not accept that comments on it send you no mail/);
  assert.equal(all.world.sent('POST', '/submitted'), 1);
});

/** Work that this computer handed in after the change that waits. `opened`: with a pull request that is reported. */
function addNewer(
  { world, person }: Awaited<ReturnType<typeof waiting>>,
  count: number,
  opened: boolean,
): void {
  const { v: _, at: __, ...own } = person.history()[0]!;
  const history = new HistoryStore(person.paths, () => world.now);
  const sent = new SentStore(person.paths, () => world.now);
  for (let index = 0; index < count; index++) {
    const newer = { ...own, task_id: `newer-${index}`, issue: 100 + index };
    history.append(newer);
    if (opened) sent.save(newer, { kind: 'pull_request', text: 'x', number: 200 + index, reported: true });
  }
}

test('a finished change is opened, however many newer ones are open already', async (t) => {
  const all = await waiting(t);
  addNewer(all, 10, true);
  // No more than three are opened a day.
  all.world.now += 24 * HOUR;
  assert.match(await all.next(), /Pull request #77 was opened/);
});

test('a finished change has its turn, however many newer ones have to be asked about', async (t) => {
  const all = await waiting(t);
  addNewer(all, 11, false);
  let shown = '';
  // With twelve of them, a look leaves it out only when it begins at one of the two newest.
  for (let looks = 0; looks < 30 && !/#77/.test(shown); looks++) {
    all.world.requests.length = 0;
    shown = await all.next();
    const asked = all.world.requests.filter(({ path }) => /^\/v1\/tasks\/[^/]+$/.test(path));
    assert.ok(new Set(asked.map(({ path }) => path)).size <= 10);
  }
  assert.match(shown, /Pull request #77 was opened/);
});

test('a finished change is in the list, whatever became of newer ones', async (t) => {
  for (const [what, count, is_open] of [
    ['open already', 5, true],
    ['deleted by the board, because they came to nothing', 1, false],
    ['more than are asked about at once', 20, false],
  ] as const) {
    const all = await waiting(t, {}, [[MY_LOGIN[0], { pick: /No, I open them myself/ }]]);
    const ctx = new Context(all.person.deps());
    const tasks = async (): Promise<string[]> =>
      (await waitingChanges(ctx, ctx.requireConfig())).map(({ task }) => task);
    const before = await tasks();
    assert.equal(before.length, 1);
    addNewer(all, count, is_open);
    assert.deepEqual(await tasks(), before, what);
    const { your_changes: said } = await howItGoes(ctx);
    if (!is_open) assert.match(said.join('\n'), /#1\d\d: It ended without a pull request/);
  }
});

test('work that the board has deleted does not keep an older change from being opened', async (t) => {
  const all = await waiting(t);
  addNewer(all, 1, false);
  assert.match(await all.next(), /Pull request #77 was opened/);
});

test('another commit than ours is never hidden', async (t) => {
  const all = await waiting(t);
  all.gh.pushed = 'b'.repeat(40);
  await all.next();
  const shown = await list(all);
  assert.match(shown, /pull\/77/);
  assert.match(shown, /holds another commit than the one of this computer\. Please close it/);
});
