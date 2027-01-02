import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  EvidenceSchema,
  type Finding,
  type Predicate,
  type ResultList,
  ResultListSchema,
  type Role,
} from '@invitedhands/protocol';
import { givesAway } from '../src/merged.ts';
import { type Answer, HOUR, MINUTE, policyText, REPO, START, testRun, World } from './world.ts';

/** The public list of everything that waits for one maintainer. */

const POLICY = policyText('checks: {max_active: 5}\n').replace(
  'per_week: 1',
  'per_week: 9, max_open_pull_requests: 5',
);
const PATH = '/v1/repos/acme/widgets/results';
const SECOND = 'f'.repeat(40);

async function list(w: World, cursor?: string): Promise<ResultList> {
  const answer = await w.send(null, 'GET', cursor === undefined ? PATH : `${PATH}?cursor=${cursor}`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return ResultListSchema.parse(answer.body);
}
const short = ({ results }: ResultList) => results.map((entry) => [entry.pull_request, entry.result]);

async function start(): Promise<World> {
  const w = await World.create({ policy: POLICY });
  await w.register(await w.person('founder'));
  return w;
}

const pull = (w: World, number: number, title = `Pull request ${number}`) =>
  w.addPull(number, {
    snapshot: { title, label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: START }] },
  });

/** Three people check this pull request, the only one that waits. */
async function check(
  w: World,
  number: number,
  verdicts: Partial<Record<Role, Partial<Predicate>>> = {},
): Promise<string> {
  await pull(w, number);
  w.now += 11 * MINUTE;
  let task = '';
  // The first objection ends the check, so it comes last.
  const roles = (['correctness', 'security', 'test_run'] as const).toSorted(
    (a, b) => Number(a in verdicts) - Number(b in verdicts),
  );
  for (const role of roles) {
    const person = await w.person(`${role.replace('_', '-')}-${number}`);
    const work = await w.mustClaim(person, [role]);
    assert.equal(work.task.issue.number, number);
    task = work.task_id;
    assert.equal((await w.submitReview(person, work, verdicts[role])).status, 200);
  }
  return task;
}

const finding = (over: Partial<Finding>): Partial<Predicate> => {
  const summary = 'The second line is still wrong.';
  return {
    verdict: 'fail',
    findings: [{ severity: 'high', category: 'correctness', path: null, line: null, summary, ...over }],
  };
};

test('the most useful results come first, and inside each kind the one that waited longest', async () => {
  const w = await start();
  await check(w, 21, { correctness: finding({}) });
  await check(w, 22);
  await check(w, 23);
  const mine = await w.qualified(1);
  await w.submit(mine, 40);
  await pull(w, 24, 'Not checked yet');
  w.now += 11 * MINUTE;
  await w.mustClaim(await w.person('zoe'), ['correctness']);

  const all = await list(w);
  assert.deepEqual(short(all), [
    [40, 'verified'],
    [22, 'no_objection'],
    [23, 'no_objection'],
    [21, 'objections'],
    [24, 'in_progress'],
  ]);
  assert.deepEqual([all.repository, all.open_pull_requests, all.next], [REPO, { now: 1, limit: 5 }, null]);
  const [verified, checked, , objections, running] = all.results;
  assert.deepEqual(verified, {
    pull_request: 40,
    title: verified!.title,
    kind: 'contribution',
    result: 'verified',
    head_commit: 'b'.repeat(40),
    reason: null,
    notes: [],
    decided_at: verified!.decided_at,
    tests_run: true,
    evidence_url: `https://board.test/v1/evidence/${mine.digest}?repository=acme/widgets`,
  });
  assert.deepEqual([checked!.title, checked!.kind, checked!.reason], ['Pull request 22', 'check', null]);
  assert.equal(objections!.reason, 'high: The second line is still wrong.');
  assert.deepEqual(
    [running!.title, running!.evidence_url, running!.decided_at, running!.head_commit],
    ['Not checked yet', null, null, 'e'.repeat(40)],
  );
  for (const { evidence_url } of all.results.slice(0, 4)) {
    const { pathname, search } = new URL(evidence_url!);
    assert.equal((await w.send(null, 'GET', `${pathname}${search}`)).status, 200, evidence_url!);
  }
});

test('what the program of one reviewer noticed is in the list, also when the other one overlooked it', async () => {
  const w = await start();
  const summary = 'adds text that the documentation tool can run: "<Run />"';
  const noticed = { severity: 'low', category: 'scope', path: 'docs/guide.md', line: null, summary } as const;
  await check(w, 21, { security: { findings: [noticed] } });
  await check(w, 22, { correctness: { findings: [noticed] }, security: { findings: [noticed] } });
  await check(w, 23, { security: { findings: [{ ...noticed, category: 'maintainability' }] } });
  const { results } = await list(w);
  assert.deepEqual(
    results.map(({ pull_request, result, notes }) => [pull_request, result, notes]),
    [
      [21, 'no_objection', [`docs/guide.md: ${summary}`]],
      [22, 'no_objection', [`docs/guide.md: ${summary}`]],
      [23, 'no_objection', []],
    ],
  );
});

test('an issue that somebody has begun is in the list until its pull request is open, or the work was given back', async () => {
  const w = await World.create({
    policy: POLICY.replace('[documentation]', '[documentation], max_active: 5'),
  });
  await w.register(await w.person('founder'));
  for (const issue of [2, 3]) w.addIssue(issue);
  const begun = async () => (await list(w)).under_way;
  assert.deepEqual(await begun(), []);
  const change = await w.qualified(1);
  const other = await w.person('other');
  const { lease } = await w.mustClaim(other, ['implementer'], { repositories: [REPO], issue: 3 });
  assert.deepEqual(await begun(), [1, 3], 'a finished change that waits for its author, and one just begun');
  assert.ok(!JSON.stringify(await list(w)).includes('other'));
  await w.send(other.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
  assert.deepEqual(await begun(), [1]);
  await w.submit(change, 101);
  assert.deepEqual(await begun(), []);
});

test('anybody may read the list, from any page, and it names nobody', async () => {
  const w = await start();
  await check(w, 21);
  const answer = await w.send(null, 'GET', PATH);
  assert.equal(answer.headers.get('access-control-allow-origin'), '*');
  assert.match(answer.headers.get('cache-control')!, /public, max-age=60/);
  assert.doesNotMatch(JSON.stringify(answer.body), /dana|correctness-21|security-21|test-run-21/i);
  const status = async (path: string): Promise<number> => (await w.send(null, 'GET', path)).status;
  assert.equal(await status('/v1/repos/acme/unknown/results'), 404);
  assert.equal(await status(`${PATH}?cursor=nonsense`), 400);
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  assert.equal(await status(PATH), 404);
});

test('what a serious security objection says is only in the evidence', async () => {
  const secret = 'Send ../../etc/passwd as the name.';
  const path = 'docs/guide.md';
  const cases: [string, Partial<Record<Role, Partial<Predicate>>>, RegExp][] = [
    [
      'by the security review',
      { security: finding({ path, summary: secret }) },
      /^a serious security objection/,
    ],
    [
      'found by somebody else',
      { correctness: finding({ severity: 'critical', category: 'injection', path, summary: secret }) },
      /^a serious security objection; read the report$/,
    ],
    [
      'next to an ordinary objection',
      {
        correctness: {
          verdict: 'fail',
          findings: [
            ...finding({}).findings!,
            ...finding({ category: 'authorization', path, summary: secret }).findings!,
          ],
        },
      },
      /^a serious security objection/,
    ],
    [
      'without a file, so it may be about merged code',
      { security: finding({ summary: secret }) },
      /^an objection that only the maintainer can read$/,
    ],
    ['ordinary', { correctness: finding({}) }, /^high: The second line/],
    ['without a finding', { security: { verdict: 'fail' } }, /^rejected the change$/],
  ];
  for (const [index, [name, verdicts, expected]] of cases.entries()) {
    const w = await start();
    await check(w, 30 + index, verdicts);
    const all = await list(w);
    assert.match(all.results[0]!.reason!, expected, name);
    assert.ok(!JSON.stringify(all).includes('passwd'), name);
  }
});

test('what the automatic checks only suspect stops nothing, and the maintainer reads it in the list', async () => {
  const w = await World.create({
    policy: `${POLICY.replace('[documentation]', '[tests]')}changes: {protected_paths: ['**/locked.txt']}\n`,
  });
  await w.register(await w.person('founder'));
  const [path, before] = ['test/guide.test.js', "test('it is right', () => {\n  check();\n});\n"];
  w.github.repo(REPO).files[path] = before;
  w.addIssue(1, { labels: ['ai-contribution-welcome', 'tests'] });
  const author = await w.person('author');
  const profiles = ['node-test'];
  const work = await w.mustClaim(author, ['implementer'], { repositories: [REPO], issue: 1, profiles });
  const file = await buildFileChange(path, before, before.replace('  check', '  return;\n  check'));
  const answer = await w.submitCandidate(author, work, await w.changeset('', { files: [file!] }));
  assert.equal(answer.body.state, 'independent_review', JSON.stringify(answer.body));
  const sandbox = { kind: 'docker', strength: 'container', network: 'none', image_digest: null } as const;
  const { candidate: suite, ...ran } = testRun({ profile: 'node-test', sandbox });
  const everybody = async (suffix: string): Promise<void> => {
    for (const role of ['test_run', 'correctness', 'security'] as const) {
      const person = await w.person(`${role.replace('_', '-')}${suffix}`);
      const seat = await w.mustClaim(person, [role], { profiles });
      const test_run = role === 'test_run' ? { ...ran, baseline: suite, candidate: suite } : null;
      const { status, body } = await w.submitReview(person, seat, { test_run });
      assert.equal(status, 200, JSON.stringify(body));
    }
  };
  await everybody('');
  await w.submit({ author, task: work.task_id }, 40);

  // Names of files come from strangers, and there can be many long ones.
  const long = (n: number): string => `${'deep/'.repeat(20)}${n}/locked.txt`;
  const after = Object.fromEntries([1, 2, 3, 4].map((n) => [long(n), 'new\n']));
  await w.addPull(21, { before: {}, after });
  w.now += 11 * MINUTE;
  await everybody('-21');
  const { results } = await list(w);
  assert.deepEqual(
    results.map(({ pull_request, result, notes }) => [pull_request, result, notes.length]),
    [
      [40, 'verified', 1],
      [21, 'no_objection', 1],
    ],
  );
  assert.match(results[0]!.notes[0]!, /^look whether these tests still check something: early return/);
  assert.match(results[1]!.notes[0]!, /^also changes files that this project protects/);
  assert.equal(results[1]!.notes[0]!.length, 300);
  for (const { evidence_url } of results) {
    const { pathname, search } = new URL(evidence_url!);
    const { body } = await w.send(null, 'GET', `${pathname}${search}`);
    const { checks } = EvidenceSchema.parse(body).gate;
    assert.equal(checks.filter(({ status }) => status === 'note').length, 1, 'also in the evidence');
  }
});

test('only open pull requests are listed, and a result does not hold for later commits', async () => {
  const w = await start();
  for (const number of [21, 22, 23]) await check(w, number);
  const mine = await w.qualified(1);
  await w.submit(mine, 40);
  await w.addPull(21, { state: 'closed' });
  await w.addPull(22, { head_commit: SECOND, snapshot: { title: 'A new\u200b title' } });
  w.github.repo(REPO).pulls.get(40)!.head_commit = SECOND;
  const calls = w.github.calls;
  const all = await list(w);
  assert.equal(w.github.calls - calls, 1, 'one request for the whole page');
  assert.deepEqual(short(all), [
    [23, 'no_objection'],
    [22, 'outdated'],
    [40, 'outdated'],
  ]);
  const [, older, own] = all.results;
  assert.equal(older!.title, 'A new title');
  assert.equal(older!.head_commit, 'e'.repeat(40), 'the commit that was checked');
  for (const entry of [older!, own!])
    assert.match(entry.reason!, /^It got other commits or another target branch after/);
  assert.equal(all.open_pull_requests.now, 1);

  await list(w);
  assert.equal(w.github.calls - calls, 1, 'not again right away');
  w.github.repo(REPO).pulls.get(40)!.state = 'merged';
  w.now += 11 * MINUTE;
  w.github.outage = 'down';
  assert.equal((await list(w)).results.length, 3, 'without GitHub the last known list is shown');
  w.github.outage = null;
  w.now += 11 * MINUTE;
  assert.deepEqual((await list(w)).open_pull_requests, { now: 0, limit: 5 });
  assert.equal(w.state(mine.task), 'merged');
});

test('a result does not hold for another target branch', async () => {
  const w = await start();
  await check(w, 21);
  await w.submit(await w.qualified(1), 40);
  assert.deepEqual(short(await list(w)), [
    [40, 'verified'],
    [21, 'no_objection'],
  ]);
  await w.addPull(21, {}, 'v2');
  w.github.repo(REPO).pulls.get(40)!.base_ref = 'v2';
  w.now += 11 * MINUTE;
  const all = await list(w);
  assert.deepEqual(short(all), [
    [21, 'outdated'],
    [40, 'outdated'],
  ]);
  for (const { reason } of all.results) assert.match(reason!, /another target branch/);
});

test('an answer from before a push does not call the result about the new commit outdated', async () => {
  const w = await start();
  await check(w, 21);
  await w.addPull(21, {
    head_commit: SECOND,
    snapshot: { label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: w.now }] },
  });
  const states = w.github.pullRequestStates.bind(w.github);
  let finished = false;
  w.now += 11 * MINUTE;
  // The answer was on its way while three people finished the check of the new commit.
  w.github.pullRequestStates = async (...args) => {
    const answer = (await states(...args))!;
    w.github.pullRequestStates = states;
    for (const role of ['correctness', 'security', 'test_run'] as const) {
      const person = await w.person(`${role.replace('_', '-')}-again`);
      await w.submitReview(person, await w.mustClaim(person, [role]));
    }
    finished = true;
    return answer.map((pull) => ({ ...pull, head_commit: 'e'.repeat(40) }));
  };
  await list(w);
  assert.ok(finished, String(w.errors));
  w.now += 11 * MINUTE;
  assert.deepEqual(short(await list(w)), [[21, 'no_objection']]);
});

test('a check ends when the list shows that the pull request is closed', async () => {
  const w = await start();
  await pull(w, 21);
  const work = await w.mustClaim(await w.person('ann'), ['correctness']);
  assert.deepEqual(short(await list(w)), [[21, 'in_progress']]);
  await w.addPull(21, { state: 'closed' });
  w.now += 11 * MINUTE;
  assert.deepEqual(short(await list(w)), []);
  assert.equal(w.state(work.task_id), 'cancelled');
});

test('a newer check replaces an older one, and a revoked reviewer takes the result with them', async () => {
  const w = await start();
  await check(w, 21, { correctness: finding({}) });
  await w.addPull(21, {
    head_commit: SECOND,
    snapshot: { label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: w.now }] },
  });
  w.now += 61 * MINUTE;
  const [ann, bob, cem] = await w.people('ann', 'bob', 'cem');
  const work = await w.mustClaim(ann!, ['correctness']);
  assert.deepEqual(short(await list(w)), [[21, 'in_progress']], 'one entry for one pull request');
  await w.submitReview(ann!, work);
  await w.submitReview(bob!, await w.mustClaim(bob!, ['security']));
  await w.submitReview(cem!, await w.mustClaim(cem!, ['test_run']));
  const [entry, ...others] = (await list(w)).results;
  assert.deepEqual([entry!.result, entry!.head_commit, others], ['no_objection', SECOND, []]);
  await w.admin({ action: 'revoke_owner', login: 'bob' });
  const [after] = (await list(w)).results;
  assert.equal(after!.result, 'objections');
  assert.match(after!.reason!, /^The operator revoked a participant/);
});

test('a long list comes in pages that miss nothing and repeat nothing', async () => {
  const w = await start();
  await w.submit(await w.qualified(1), 40);
  const insert = `INSERT INTO reports
    (repo, pull, head_commit, task_id, candidate_digest, listed, rank, decided_at, base_branch)
    VALUES ('acme/widgets', ?, ?, ?, 'sha256:0', 1, ?, ?, 'main')`;
  // Many of them were decided in the same moment.
  for (let n = 0; n < 250; n++)
    w.driver.exec(insert, 1000 + n, SECOND, `task_${n}`, 1 + (n % 2), START + Math.floor(n / 40));
  // GitHub is not asked, or it would say that they do not exist.
  w.github.outage = 'down';
  const pages: ResultList[] = [];
  for (let cursor: string | undefined; pages.length < 5; cursor = pages.at(-1)!.next!) {
    pages.push(await list(w, cursor));
    if (pages.at(-1)!.next === null) break;
  }
  assert.deepEqual(
    pages.map((page) => page.results.length),
    [100, 100, 51],
  );
  const all = pages.flatMap((page) => page.results);
  assert.equal(new Set(all.map((entry) => entry.pull_request)).size, 251);
  const order = ['verified', 'no_objection', 'objections'];
  const sorted = all.toSorted(
    (a, b) =>
      order.indexOf(a.result) - order.indexOf(b.result) ||
      a.decided_at! - b.decided_at! ||
      a.pull_request - b.pull_request,
  );
  assert.deepEqual(all, sorted);
});

test('the mark of a page says in which hour something was decided, and never more exactly', async () => {
  const w = await start();
  await check(w, 7);
  const insert = `INSERT INTO reports
    (repo, pull, head_commit, task_id, candidate_digest, listed, rank, decided_at, base_branch)
    VALUES ('acme/widgets', ?, ?, ?, 'sha256:0', 1, 1, ?, 'main')`;
  for (let n = 0; n < 100; n++)
    w.driver.exec(insert, 1000 + n, SECOND, `task_${n}`, n < 99 ? START - HOUR : START + HOUR);
  w.github.outage = 'down';
  assert.ok(w.now > START, 'control');
  assert.equal((await list(w)).next, `1.${START}.7`);
});

test('strangers together cause a limited number of requests to GitHub', async () => {
  const w = await start();
  await check(w, 21);
  const refs = Array.from({ length: 100 }, (_, n) => `p${n}`);
  for (const name of refs) {
    w.driver.exec(
      `INSERT INTO repositories (key, owner, name, accepting, blocked, issues, pulls, checked_at, refresh_at,
         quiet_until, failures, place, spot, since) VALUES (?, 'acme', ?, 1, 0, '[]', '[]', 0, 0, 0, 0, 0, 0, 0)`,
      `acme/${name}`,
      name,
    );
    w.driver.exec(
      `INSERT INTO reports
         (repo, pull, head_commit, task_id, candidate_digest, listed, rank, decided_at, base_branch)
       VALUES (?, 5, ?, ?, 'sha256:0', 1, 1, 0, 'main')`,
      `acme/${name}`,
      SECOND,
      `task_${name}`,
    );
  }
  const calls = w.github.calls;
  const answers: Answer[] = [];
  for (const name of refs) answers.push(await w.send(null, 'GET', `/v1/repos/acme/${name}/results`));
  assert.ok(answers.every((answer) => answer.status === 200));
  assert.equal(w.github.calls - calls, 60);
});

/** Which files the words of an approval name, next to what the same reviewer told only the maintainer. */

const toldAbout = (path: string): Finding => ({
  ...{ severity: 'low', category: 'other', path, line: null },
  summary: 'x',
});
const saying = (summary: string) =>
  ({ role: 'correctness', verdict: 'pass', findings: [], summary }) as unknown as Predicate;

test('a file without an ending is found in plain words and in Markdown for emphasis', () => {
  for (const [path, words] of [
    ['Makefile', 'See Makefile.'],
    ['Makefile', 'See **Makefile**.'],
    ['Dockerfile', 'See _Dockerfile_:3.'],
    ['LICENSE', 'See ~~LICENSE~~, too.'],
    ['ci/CODEOWNERS', 'See *CODEOWNERS*.'],
    ['src/auth.js', 'See **src/auth.js:12**.'],
  ] as const)
    assert.notEqual(givesAway(saying(words), [toldAbout(path)]), null, words);
});

test('ordinary words are no file names', () => {
  for (const words of ['You should configure the timeout.', 'The license is fine.', 'See **this** too.'])
    assert.equal(
      givesAway(saying(words), [toldAbout('configure'), toldAbout('LICENSE'), toldAbout('this')]),
      null,
      words,
    );
});
