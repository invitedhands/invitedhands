import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalJson,
  type Evidence,
  generateKey,
  POLICY_PATH,
  signEnvelope,
  type TaskEnvelope,
} from '@invitedhands/protocol';
import { CheckAsks } from '../src/check-asks.ts';
import { checkEvidence } from '../src/evidence.ts';
import { checkPullRequestUrl, type PullCheckOptions, type PullCheckResult } from '../src/index.ts';
import {
  BASE,
  BOARD,
  bundleOf,
  CHANGE,
  certified,
  DECIDED,
  filePage,
  gistPage,
  gistPath,
  HEAD,
  type Made,
  messageFor,
  type Pages,
  pages,
  RECIPE,
  reported,
  rulesFile,
  signer,
  taskFor,
  team,
  userPath,
} from './signed-evidence.ts';

/** The whole check of a pull request, with reviews whose accounts GitHub shows. Nothing here uses the network. */

const board = (await generateKey()).key;
const [ann, bob, dana] = [await signer('ann'), await signer('bob'), await signer('dana')];

interface World {
  /** Of the author at GitHub. */
  user: { login: string; id: number };
  /** What GitHub says about the pull request. */
  merged: boolean | undefined;
  state: string;
  created_at: string;
  /** Where the branch of the project was when the pull request was opened, and what its files with rules say there. */
  opened_at: string;
  rules: Record<string, string>;
  /** The same for the main branch of now, for a pull request with a code. Left out: nothing changed. */
  rules_since: Record<string, string> | null;
  /** The project's own file on the main branch of now, for one without a code. */
  rules_now: string | null;
  /** What the pull request is meant for. The main branch is `main`. */
  target: string;
  /** Of the pull request, as GitHub lists them. */
  files: { path: string; op: string; sha: string }[];
  start: string;
  /** Of `docs/b.md`, which is new. */
  mode: string;
  /** Left out: the description names the code. */
  body: string | null;
  evidence: Evidence;
  /** What the service says about a pull request without a code. */
  report: Evidence | null;
  github: Pages;
  /** Instead of the answer to a request. */
  instead: (path: string, token: boolean) => Response | null;
}
interface Checked extends PullCheckResult {
  /** Which of the texts and accounts were asked for, and whether with the token. */
  asked: [path: string, token: boolean][];
}

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });

async function check(
  change: (world: World) => void | Promise<void> = () => {},
  options: Partial<PullCheckOptions> = {},
): Promise<Checked> {
  const world: World = {
    user: { login: 'dana', id: dana.proof.account },
    ...{ merged: false, state: 'open', created_at: new Date(DECIDED).toISOString() },
    ...{ opened_at: BASE, rules: { [POLICY_PATH]: rulesFile() }, rules_now: rulesFile('checks: {}\n') },
    ...{ rules_since: null, target: 'main' },
    files: CHANGE.files.map(({ path, op, after }) => ({ path, op, sha: after! })),
    ...{ start: BASE, mode: '100644' },
    body: null,
    evidence: await certified(board, await bundleOf()),
    report: null,
    github: pages(),
    instead: () => null,
  };
  await change(world);
  const message = await messageFor(world.evidence);
  const { files } = world;
  const stored: { path: string; text: string; sha: string }[] = [];
  const store = (texts: Record<string, string>): typeof stored =>
    Object.entries(texts).map(([path, text]) => {
      const known = stored.find((file) => file.text === text);
      const file = { path, text, sha: known?.sha ?? `${stored.length}f`.repeat(20) };
      stored.push(file);
      return file;
    });
  const [rules, since] = [store(world.rules), store(world.rules_since ?? world.rules)];
  const blob = { mode: '100644', type: 'blob' };
  const asked: Checked['asked'] = [];
  const answer = (path: string): Response => {
    if (path.startsWith('/v1/evidence/')) return json(world.evidence);
    if (path.startsWith('/v1/checks/')) return world.report ? json(world.report) : json(null, 404);
    if (path.includes('/compare/'))
      return json({
        total_commits: 1,
        // Compared with an older commit of its own, every change seems to start there.
        merge_base_commit: { sha: path.includes(`/compare/${BASE}...`) ? BASE : world.start },
        commits: [{ commit: { message } }],
        files: files.map(({ path: filename, op, sha }) => ({
          ...{ filename, sha, status: op === 'add' ? 'added' : 'modified' },
        })),
      });
    if (path.endsWith(`/trees/${HEAD}`))
      return json({
        truncated: false,
        tree: files.map(({ path, op, sha }) => ({
          ...{ path, sha, ...blob, mode: op === 'add' ? world.mode : '100644' },
        })),
      });
    if ([BASE, world.opened_at, 'main'].some((commit) => path.endsWith(`/trees/${commit}`))) {
      const files = path.endsWith(world.opened_at) ? rules : path.endsWith('/main') ? since : [];
      const settings = files.map(({ path, sha }) => ({ path, sha, ...blob }));
      return json({
        truncated: false,
        tree: [{ path: 'docs/a.md', sha: '1'.repeat(40), ...blob }, ...settings],
      });
    }
    const file = stored.find(({ sha }) => path.endsWith(`/git/blobs/${sha}`));
    if (file) return json(filePage(file.text));
    if (path.endsWith(`/contents/${POLICY_PATH}`))
      return world.rules_now === null ? json({}, 404) : json(filePage(world.rules_now));
    if (path.endsWith('/pulls/7'))
      return json({
        body: world.body ?? `Closes #7\nVerification code: \`${world.evidence.candidate_digest}\``,
        ...{ user: world.user, state: world.state, merged: world.merged, created_at: world.created_at },
        base: { ref: world.target, sha: world.opened_at, repo: { default_branch: 'main' } },
        head: { sha: HEAD },
      });
    if (path.endsWith('/issues/7/events')) return json([]);
    const page = world.github.get(path);
    return page === undefined ? json({ message: 'Not Found' }, 404) : json(page);
  };
  const result = await checkPullRequestUrl('https://github.com/org/project/pull/7', {
    ...{ board: BOARD, board_key: board.publicKey },
    fetch: (async (address: string, init?: RequestInit) => {
      const { pathname, host } = new URL(address);
      const token = new Headers(init?.headers).has('authorization');
      assert.ok(host === 'api.github.com' || !token, 'only GitHub gets the token');
      if (/^\/(gists|user)\//.test(pathname)) asked.push([pathname, token]);
      return world.instead(pathname, token) ?? answer(pathname);
    }) as typeof fetch,
    ...options,
  });
  return { ...result, asked };
}
const withReviews = async (made: Made): Promise<Evidence> => certified(board, await bundleOf(made));

test('a genuine pull request says who signed for it, as GitHub shows it', async () => {
  const { status, signers, problems, asked } = await check();
  assert.equal(status, 'genuine', problems.join());
  assert.match(signers!, /^Checked at GitHub, not with us: two accounts signed for exactly this change\./);
  assert.equal(asked.length, 6);
});

test('until a pull request is merged every proof has to be there, and nothing turns red after that', async () => {
  const gone = (merged: boolean | undefined, state = 'closed') =>
    check((world) => {
      world.github.delete(gistPath(bob));
      Object.assign(world, { merged, state });
    });
  // Whoever closes a pull request can open it again.
  for (const result of [await gone(false, 'open'), await gone(false), await gone(undefined)]) {
    const { status, summary, problems, certificate } = result;
    assert.equal(status, 'unconfirmed');
    assert.match(
      summary,
      /^Not confirmed\. .*when somebody leaves\. Ask for a new check, or read the change yourself\.$/,
    );
    assert.deepEqual(problems, ['the proof of `bob` is not at GitHub, or not any more']);
    assert.equal(certificate, null);
  }
  const merged = await gone(true);
  assert.equal(merged.status, 'genuine');
  assert.match(merged.signers!, /1 of 2 accounts confirmed.*which happens when somebody leaves/);
});

test('invented people never make an open pull request genuine, however long the board waits', async () => {
  const zoe = await signer('zoe');
  const seats = await team('xavier', 'yann');
  seats[0] = { ...seats[0]!, by: zoe };
  const nobody = async (world: World): Promise<void> => {
    world.evidence = await certified(board, await bundleOf({ seats }), { submitter_login: 'zoe' });
    world.user = { login: 'zoe', id: zoe.proof.account };
    world.github.clear();
    world.github.set('/repos/org/project/issues/7', {
      created_at: new Date(DECIDED - 30 * 24 * 60 * 60_000).toISOString(),
      user: { login: 'reporter', type: 'User' },
    });
    world.created_at = new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString();
  };
  const waited = await check(nobody);
  assert.equal(waited.status, 'unconfirmed');
  assert.deepEqual(
    waited.problems,
    ['zoe', 'xavier', 'yann'].map((name) => `the proof of \`${name}\` is not at GitHub, or not any more`),
  );
  const merged = await check(async (world) => {
    await nobody(world);
    world.merged = true;
  });
  // Merged or not: with nobody at all whom GitHub confirms, there is nothing to stand on.
  assert.deepEqual([merged.status, merged.signers, merged.certificate], ['unconfirmed', null, null]);
  assert.deepEqual(merged.problems, waited.problems);
});

test('the account and the text of a real person do not help with a key that is not theirs', async () => {
  const { key } = await generateKey();
  const seats = await team('ann', 'bob');
  seats[2] = { ...seats[2]!, by: { ...bob, key } };
  for (const merged of [false, true]) {
    const { status, summary, signers, certificate } = await check(async (world) => {
      world.evidence = await withReviews({ seats });
      world.merged = merged;
    });
    assert.equal(status, 'forged');
    assert.match(summary, /^Does not fit\. Do not rely on this\./);
    assert.deepEqual([signers, certificate], [null, null]);
  }
});

/** `finn` opens a change that `dana` wrote. No service of ours allows that yet. */
async function openedByFinn({
  login = 'finn',
  account,
  rules = '',
  writer = 'dana',
  change = () => {},
}: {
  login?: string;
  account?: number;
  rules?: string;
  writer?: string;
  change?: (world: World) => void;
} = {}): Promise<Checked> {
  const finn = await signer('finn');
  const task: TaskEnvelope = await taskFor({}, rules);
  return check(async (world) => {
    world.evidence = await certified(board, await bundleOf({ task }), {
      submitter_login: writer,
      opened_by: { login, account: account ?? finn.proof.account },
    });
    Object.assign(world, { rules: { [POLICY_PATH]: rulesFile(rules) } });
    world.user = { login: 'finn', id: finn.proof.account };
    change(world);
  });
}

test('somebody else than the writer may open it when the signed part says so, and the maintainer reads who did', async () => {
  const { status, summary, problems } = await openedByFinn();
  assert.equal(status, 'genuine', problems.join());
  assert.match(
    summary,
    /^Genuine\. .* `finn` opened it and did not write it\. `dana` wrote it\. Only the noticeboard says /,
  );
  assert.doesNotMatch(summary, /did one of the checks/);
  const reviewer = await openedByFinn({
    ...{ login: 'ann', account: ann.proof.account },
    change: (world) => {
      world.user = { login: 'ann', id: ann.proof.account };
    },
  });
  assert.match(reviewer.summary, /`ann` did one of the checks, too\./);
  const renamed = await openedByFinn({ login: 'finn-before' });
  assert.match(renamed.summary, /`finn` opened it/, 'the number counts, and the name comes from GitHub');
  const on_the_list = await openedByFinn({ rules: 'volunteers: {only: [dana, ann, bob, finn]}\n' });
  assert.equal(on_the_list.status, 'genuine', on_the_list.problems.join());
});

test('a certificate for somebody else to open it helps nobody but that account, and changes no other rule', async () => {
  const as = (login: string, id?: number) => (world: World) => {
    Object.assign(world, { user: id === undefined ? { login } : { login, id } });
  };
  const old = (world: World) => {
    world.created_at = new Date(DECIDED + 31 * 24 * 60 * 60_000).toISOString();
  };
  const cases: [string, Parameters<typeof openedByFinn>[0], string, RegExp][] = [
    ['the writer', { change: as('dana', dana.proof.account) }, 'altered', /opened by dana, and not by/],
    ['somebody with the name of now', { change: as('finn', 9999) }, 'altered', /opened by finn, and not by/],
    ['nobody knows the number', { change: as('finn') }, 'unconfirmed', /does not show who opened it/],
    ['the writer twice', { login: 'dana' }, 'forged', /one account as the writer and as somebody else/],
    [
      'the writer under another name',
      { account: dana.proof.account, change: as('finn', dana.proof.account) },
      'forged',
      /one account as the writer and as somebody else/,
    ],
    ['a famous writer', { writer: 'torvalds' }, 'unconfirmed', /the commit says that torvalds wrote it/],
    ['a signature', { rules: 'submission: {sign_off: dco}\n' }, 'unconfirmed', /wants a signature/],
    ['not invited', { rules: 'volunteers: {only: [dana, ann, bob]}\n' }, 'unconfirmed', /finn is not on the/],
    ['long ago', { change: old }, 'unconfirmed', /not opened within 30 days/],
  ];
  for (const [name, over, status, problem] of cases) {
    const result = await openedByFinn(over);
    assert.equal(result.status, status, name);
    assert.match(result.problems.join(), problem, name);
  }
  const merged = await openedByFinn({
    writer: 'dana-before',
    change: (world) => {
      world.merged = true;
    },
  });
  assert.equal(merged.status, 'genuine', 'whoever changes their name later turns nothing red');
  assert.match(merged.notes.join(), /the commit says that dana-before wrote it/);
});

test('a certificate from a later version of the board is no forgery', async () => {
  const later = async (more: Record<string, unknown>, key = board): Promise<Checked> =>
    check(async (world) => {
      const { payloadType, payload } = world.evidence.certificate;
      const facts = JSON.parse(Buffer.from(payload, 'base64').toString());
      world.evidence.certificate = await signEnvelope(key, payloadType, canonicalJson({ ...facts, ...more }));
    });
  const stranger = (await generateKey()).key;
  assert.equal((await later({ something_new: 1 })).status, 'genuine', 'one more field');
  assert.equal((await later({ something_new: 1 }, stranger)).status, 'forged');

  const other = { schema: 'urn:invitedhands:certificate:v2' };
  const { status, problems } = await later(other);
  assert.equal(status, 'unknown');
  assert.match(problems.join(), /a form that this version of the check does not know; try a newer one/);
  assert.equal((await later(other, stranger)).status, 'forged');
});

test('an existing version that GitHub does not know is gone and no failure', async () => {
  const { status } = await check((world) => {
    world.instead = (path) => (path === gistPath(bob) ? json({ message: 'No commit found' }, 422) : null);
  });
  assert.equal(status, 'unconfirmed');
});

test('when GitHub does not answer about somebody, nothing is claimed', async () => {
  for (const [name, answer] of [
    ['limited', () => json({}, 403)],
    ['broken', () => json({}, 500)],
    ['nonsense', () => json({ hello: 1 })],
    ['moved', () => new Response(null, { status: 301, headers: { location: 'https://elsewhere.example' } })],
  ] as const)
    for (const path of [gistPath(ann), userPath(ann)]) {
      const result = await check((world) => {
        world.instead = (asked) => (asked === path ? answer() : null);
      });
      assert.deepEqual([result.status, result.signers], ['unknown', null], name);
    }
});

test('a token that may see less than everybody else changes nothing', async () => {
  const token = { github_token: 'secret' };
  const seen = await check(() => {}, token);
  assert.deepEqual([seen.status, seen.asked.every(([, used]) => used)], ['genuine', true]);
  for (const status of [403, 404]) {
    const blind = await check((world) => {
      world.instead = (path, used) => (used && path.startsWith('/gists/') ? json({}, status) : null);
    }, token);
    assert.equal(blind.status, 'genuine', `${status}`);
    assert.equal(blind.asked.filter(([path, used]) => path.startsWith('/gists/') && !used).length, 3);
  }
});

test('real reviews of another change, project or issue prove nothing', async () => {
  const good = await bundleOf();
  const issue = await bundleOf({
    task: await taskFor({ issue: { number: 8, content_digest: `sha256:${'5'.repeat(64)}` } }),
  });
  const project = await bundleOf({
    task: await taskFor({ repository: { host: 'github.com', owner: 'org', name: 'other' } }),
  });
  for (const [name, other] of [
    ['issue', issue],
    ['project', project],
  ] as const) {
    const { status, problems } = await check(async (world) => {
      const { task_digest } = other;
      // The board signs the right place, and hands out the reviews of another one.
      world.evidence = await certified(board, other, {
        ...{ task_digest, issue: 7, repository: { owner: 'org', name: 'project' } },
      });
    });
    assert.deepEqual([status, problems], ['forged', ['the reviews are about something else']], name);
  }
  const { status, problems } = await check(async (world) => {
    const { attestations } = await bundleOf({ changeset: { ...CHANGE, files: CHANGE.files.slice(1) } });
    world.evidence = await certified(board, { ...good, attestations });
  });
  assert.equal(status, 'forged');
  assert.match(problems.join('; '), /is about another change/);
});

test('real reviews of another commit or pull request make no report', async () => {
  const other = { type: 'pull_request' as const, pull_request: { head_commit: 'd'.repeat(40), author: 'x' } };
  const content_digest = `sha256:${'5'.repeat(64)}`;
  const here = { head_commit: HEAD, author: 'x' };
  for (const [name, over] of [
    ['commit', other],
    ['pull request', { ...other, pull_request: here, issue: { number: 8, content_digest } }],
    ['branch', { ...other, pull_request: here, baseline: { branch: 'old', commit: BASE } }],
  ] as const) {
    const seats = (await team('ann', 'bob')).slice(1);
    for (const result of ['no_objection', 'objections'] as const) {
      const signed = seats.map((seat) =>
        result === 'objections' ? { ...seat, signed: { verdict: 'fail' as const } } : seat,
      );
      const bundle = await bundleOf({ seats: signed, task: await taskFor(over, 'checks: {}\n') });
      const report = await reported(board, bundle, { pull_request: 7, result });
      const { status, notes, objections, remarks } = await check((world) => {
        Object.assign(world, { body: 'just a fix', report });
      });
      assert.deepEqual([status, notes], ['no_code', ['the reviews are about something else']], name);
      assert.deepEqual([objections, remarks], [[], []], name);
    }
  }
});

test('an author with a new name is the same account, and nobody else can open the pull request', async () => {
  const id = dana.proof.account;
  const renamed = await check((world) => {
    world.user = { login: 'dana-new', id };
    world.github.set(userPath(dana), { ...(world.github.get(userPath(dana)) as object), login: 'dana-new' });
  });
  assert.equal(renamed.status, 'genuine', renamed.problems.join());
  for (const [name, user, status] of [
    ['somebody else', { login: 'mallory', id: 666 }, 'altered'],
    ['somebody who took the old name', { login: 'dana', id: 666 }, 'forged'],
  ] as const) {
    const result = await check((world) => {
      world.user = user;
    });
    assert.equal(result.status, status, name);
  }
  const unproven = await check((world) => {
    world.user = { login: 'dana-new', id };
    world.github.delete(gistPath(dana));
    world.merged = true;
  });
  assert.deepEqual([unproven.status, unproven.problems], ['altered', ['opened by dana-new, not by dana']]);
});

const existing = async (): Promise<Made> => ({
  seats: (await team('ann', 'bob')).slice(1),
  task: await taskFor(
    { type: 'pull_request', pull_request: { head_commit: HEAD, author: 'stranger' } },
    'checks: {}\n',
  ),
});

const askReport = async (change: (world: World) => void = () => {}): Promise<Checked> => {
  const report = await reported(board, await bundleOf(await existing()));
  return check((world) => {
    Object.assign(world, { body: 'just a fix', report, user: { login: 'stranger', id: 1 } });
    change(world);
  });
};
const RULE = 'quality: {independent_reviews: 3}\n';
const BAN = { 'AGENTS-CONTRIBUTING.md': 'This file cannot be understood.\n' };

test('a change counts only with the rules that the project had when the pull request was opened', async () => {
  const later = 'e'.repeat(40);
  const other = (change: (world: World) => void) => check(change);
  // The main branch went on before the pull request was opened, and its rules stayed the same.
  const moved = await other((world) => void Object.assign(world, { opened_at: later }));
  assert.equal(moved.status, 'genuine', moved.problems.join());
  const own = (text: string): Record<string, string> => ({ [POLICY_PATH]: text });
  for (const [name, wrong] of Object.entries<Partial<World>>({
    'one more review': { rules: own(rulesFile(RULE)) },
    // The service could name an old commit of the project, from a time with softer rules.
    'since a later commit': { opened_at: later, rules: own(rulesFile(RULE)) },
    'switched off': { rules: own(rulesFile().replace('enabled: true', 'enabled: false')) },
    'newer than this check': { rules: own(rulesFile('something_new: true\n')) },
    'no file': { rules: {} },
    'another file forbids it': { rules: { ...own(rulesFile()), ...BAN } },
  })) {
    const { status, summary, problems, signers, certificate } = await other(
      (world) => void Object.assign(world, wrong),
    );
    assert.equal(status, 'unconfirmed', name);
    assert.match(summary, /^Not confirmed\. The project may have changed its rules, or this check is older/);
    assert.deepEqual([problems.length, signers, certificate], [1, null, null]);
    assert.match(
      problems[0]!,
      /^the rules that were followed are not the ones in the files of this project$/,
    );
  }
});

test('the maintainer hears that the rules are other ones since the pull request was opened', async () => {
  const since = (change: Partial<World>) => check((world) => void Object.assign(world, change));
  const same = await since({});
  assert.deepEqual([same.status, same.notes], ['genuine', []]);
  const [stricter, off] = [{ [POLICY_PATH]: rulesFile(RULE) }, {}];
  for (const rules_since of [stricter, off, { [POLICY_PATH]: rulesFile(), ...BAN }]) {
    const { status, notes } = await since({ rules_since });
    // A project may change its rules at any time, so this is no reason to call an honest change something else.
    assert.equal(status, 'genuine');
    assert.deepEqual(notes, [
      'the project has other rules now than when this pull request was opened, and it follows the older ones',
    ]);
    assert.deepEqual((await since({ rules_since, merged: true })).notes, [], 'nobody decides any more');
  }
  const unknown = await since({ instead: (path) => (path.endsWith('/trees/main') ? json({}, 403) : null) });
  assert.deepEqual(
    [unknown.status, unknown.notes],
    ['genuine', ['whether the project has other rules by now is not known']],
  );
});

test('a change for another branch than the main one is not confirmed, because its rules can be old', async () => {
  const task = { baseline: { branch: 'v1', commit: BASE } };
  const evidence = await certified(board, await bundleOf({ task: await taskFor(task) }));
  const meant = (merged: boolean) =>
    check((world) => void Object.assign(world, { evidence, target: 'v1', merged }));
  const { status, problems, signers } = await meant(false);
  assert.deepEqual(
    [status, problems, signers],
    ['unconfirmed', ['it is meant for the branch v1, and not for main'], null],
  );
  assert.equal((await meant(true)).status, 'genuine', 'a main branch with a new name turns nothing red');
});

test('a change is compared with the branch of the project, not with the commit that the service names', async () => {
  // GitHub shows the commits of every copy below the name of the project, and one of them can bring more along.
  const { status, problems } = await check((world) => {
    Object.assign(world, { opened_at: 'e'.repeat(40), start: 'd'.repeat(40) });
  });
  assert.equal(status, 'altered');
  assert.deepEqual(problems, ['the branch does not start at the commit it was verified for']);
});

test('the rules of a very large project are read file by file', async () => {
  const large = (now: string | null) =>
    check((world) => {
      world.rules_now = now;
      world.instead = (path) =>
        path.endsWith(`/trees/${BASE}`)
          ? json({
              truncated: true,
              tree: [{ path: 'docs/a.md', sha: '1'.repeat(40), mode: '100644', type: 'blob' }],
            })
          : null;
    });
  assert.equal((await large(rulesFile())).status, 'genuine');
  assert.equal((await large(null)).status, 'unconfirmed');
});

test('a report counts with the rules of now, and other files about AI have no say in it', async () => {
  const fine = await askReport((world) => void Object.assign(world.rules, BAN));
  assert.equal(fine.status, 'checked');
  for (const rules_now of [rulesFile(), rulesFile(`checks: {}\n${RULE}`), null]) {
    const changed = await askReport((world) => void Object.assign(world, { rules_now }));
    assert.deepEqual([changed.status, changed.report, changed.signers], ['no_code', null, null]);
    assert.match(changed.summary, /^There is a report, but it does not count\. .*Ask for a new check/);
    const merged = await askReport((world) => void Object.assign(world, { rules_now, merged: true }));
    assert.equal(merged.status, 'checked', 'nobody decides any more');
  }
});

test('whoever opened a pull request does not count as one of its reviewers', async () => {
  const opened = (id: number, merged = false) =>
    askReport((world) => void Object.assign(world, { user: { login: 'new-name', id }, merged }));
  assert.equal((await opened(1)).status, 'checked', 'control');
  for (const merged of [false, true]) {
    const { status, notes, report } = await opened(bob.proof.account, merged);
    assert.deepEqual([status, report], ['no_code', null]);
    assert.deepEqual(notes, ['the account that opened it is one of those that reviewed it']);
  }
});

test('a report about a merged pull request cannot leave out its first commits', async () => {
  // The service names a commit of the pull request itself as the one where the change starts.
  const { status, notes } = await askReport((world) => {
    Object.assign(world, { merged: true, opened_at: 'e'.repeat(40), start: 'd'.repeat(40) });
  });
  assert.equal(status, 'no_code');
  assert.deepEqual(notes, ['the pull request holds something else than what was reviewed']);
});

test('a report is only about a pull request that holds exactly what was reviewed', async () => {
  const more = { path: '.github/workflows/nightly.yml', op: 'add', sha: '9'.repeat(40) };
  for (const [name, wrong] of Object.entries<(world: World) => void>({
    'one more file': (world) => void world.files.push(more),
    'one file less': (world) => void world.files.pop(),
    'another version': (world) => void Object.assign(world.files[0]!, { sha: '9'.repeat(40) }),
    'commits of somebody else before it': (world) => void Object.assign(world, { start: 'e'.repeat(40) }),
    'a link in place of a file': (world) => void Object.assign(world, { mode: '120000' }),
  })) {
    const { status, summary, notes, report } = await askReport(wrong);
    assert.deepEqual([status, report], ['no_code', null], name);
    assert.match(summary, /^There is a report\. Does not fit\. Do not rely on this\./);
    assert.deepEqual(notes, ['the pull request holds something else than what was reviewed']);
  }
});

test('a report about an existing pull request names who made it, and without proof it is none', async () => {
  const report = async (made: Made): Promise<Evidence> => reported(board, await bundleOf(made));
  const ask = async (made: Made, change: (world: World) => void = () => {}): Promise<Checked> => {
    const answer = await report(made);
    return check((world) => {
      Object.assign(world, { body: 'just a fix', report: answer, user: { login: 'stranger', id: 1 } });
      change(world);
    });
  };
  const fine = await ask(await existing());
  assert.equal(fine.status, 'checked', JSON.stringify(fine));
  assert.match(fine.signers!, /two accounts signed for exactly this change/);
  const gone = await ask(await existing(), (world) => void world.github.delete(gistPath(bob)));
  assert.deepEqual([gone.status, gone.report], ['no_code', null]);
  assert.match(
    gone.summary,
    /^There is a report, but GitHub does not show who made it, .* Ask for a new check/,
  );
  const later = await ask(await existing(), (world) => {
    world.github.delete(gistPath(bob));
    world.merged = true;
  });
  assert.equal(later.status, 'checked');
  assert.match(later.signers!, /1 of 2 accounts confirmed/);
  const wrong = await ask(await existing(), (world) => {
    world.github.set(gistPath(bob), gistPage(ann));
  });
  assert.equal(wrong.status, 'no_code');
  assert.match(wrong.summary, /^There is a report\. Does not fit\. Do not rely on this\./);
  assert.deepEqual(wrong.notes, ['what GitHub shows does not fit to the review of `bob`']);

  const made = await existing();
  const objections: Made = {
    ...made,
    seats: [{ ...made.seats![0]!, signed: { verdict: 'fail' } }, made.seats![1]!],
    gate: { decision: 'changes_requested' },
  };
  const against = await ask(objections);
  assert.equal(against.status, 'objections');
  assert.match(against.signers!, /one account objected to exactly this change\. `ann`/);
  const nameless = await ask(objections, (world) => void world.github.delete(gistPath(ann)));
  assert.deepEqual([nameless.status, nameless.signers], ['objections', null], 'the objection stands');
  assert.deepEqual(nameless.notes, ['the proof of `ann` is not at GitHub, or not any more']);
});

test('a simulation is one only where the demonstration runs', async () => {
  const pretend = await team('ann', 'bob');
  const seats = pretend.map((seat) => ({
    ...{ ...seat, signed: { mode: 'simulated' as const } },
    says: { standing: 'simulated' as const },
  }));
  const evidence = await withReviews({ seats, gate: { simulated: true } });
  const at = (board: string) =>
    check(
      (world) => {
        world.evidence = evidence;
      },
      { board },
    );
  const real = await at(BOARD);
  assert.equal(real.status, 'forged');
  const made = await existing();
  const report = await reported(
    board,
    await bundleOf({
      task: made.task!,
      ...{ seats: seats.slice(1), gate: { simulated: true } },
    }),
  );
  const reportAt = (board: string) =>
    check((world) => void Object.assign(world, { body: 'just a fix', report }), { board });
  assert.equal((await reportAt(BOARD)).status, 'no_code');
  assert.equal((await reportAt('http://127.0.0.1:8787')).status, 'checked');
  const demo = await at('http://127.0.0.1:8787');
  assert.deepEqual([demo.status, demo.asked], ['genuine', []]);
  assert.match(demo.signers!, /^This is a simulation\. The accounts in it are pretend/);
});

test('only the setups in the certificate count, whatever the statements name', async () => {
  const other = `sha256:${'e'.repeat(64)}`;
  const seats = (await team('ann', 'bob')).map((seat) => ({ ...seat, signed: { recipe_digest: other } }));
  const evidence = await withReviews({ seats });
  const { status, certificate } = await check((world) => {
    world.evidence = evidence;
  });
  assert.deepEqual([status, certificate], ['forged', null]);
  const offline = await checkEvidence(evidence, { boardKey: board.publicKey });
  assert.equal(offline.gate!.decision, 'changes_requested');
});

test('evidence that is not what was signed is not read, and a change that differs is still said to differ', async () => {
  const evidence = await certified(board, await bundleOf());
  const broken = { ...evidence, freshness: [{ id: 1 }] } as unknown as Evidence;
  const same = await check((world) => {
    world.evidence = broken;
  });
  assert.equal(same.status, 'unknown');
  assert.match(same.problems.join(), /does not belong to this certificate/);
  const differs = await check((world) => {
    world.evidence = broken;
    world.mode = '100755';
  });
  assert.equal(differs.status, 'altered', differs.problems.join());
});

test('a slash at the end of an address does not switch the public record off', async () => {
  for (const board of [BOARD, `${BOARD}/`]) {
    const asks = new CheckAsks(
      { owner: 'org', name: 'project', number: 7 },
      {
        ...{ board: BOARD, board_key: 'x' },
        record: { board, repository: 'org/record', keys: [] },
        fetch: (async () => new Response('', { status: 500 })) as typeof fetch,
      },
    );
    // Null would mean that no record is known.
    await assert.rejects(asks.isInRecord({ number: 1, digest: RECIPE }), /public record/);
  }
});

test('without the proof of the writer, the number that they signed has to be the one of who opened it', async () => {
  const opened = (user: unknown) =>
    check((world) => {
      world.github.delete(gistPath(dana));
      Object.assign(world, { merged: true, user });
    });
  const own = await opened({ login: 'dana', id: dana.proof.account });
  assert.equal(own.status, 'genuine', own.problems.join());
  const taken = await opened({ login: 'dana', id: 999 });
  assert.deepEqual(
    [taken.status, taken.problems],
    ['altered', ['opened by another account with the name dana than the one that wrote it']],
  );
  const unnumbered = await opened({ login: 'dana' });
  assert.deepEqual(
    [unnumbered.status, unnumbered.problems],
    ['unconfirmed', ['GitHub does not show who opened it']],
  );
  assert.equal((await opened(null)).status, 'altered');
});

test('when GitHub fails after a signed report was read, the answer is that nothing is known', async () => {
  for (const part of ['/compare/', '/git/trees/', '/gists/', `/contents/${POLICY_PATH}`]) {
    const { status, problems } = await askReport((world) => {
      world.instead = (path) => (path.includes(part) ? json({}, 500) : null);
    });
    assert.equal(status, 'unknown', part);
    assert.match(problems.join(), /whether somebody checked it is not known/, part);
  }
});
