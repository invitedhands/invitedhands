import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { checkPullRequestUrl, UpstreamError } from '@invitedhands/github';
import type { FakePull } from '@invitedhands/github/fake';
import {
  type CheckReport,
  digestOf,
  type Evidence,
  EvidenceSchema,
  openCheckReport,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Predicate,
  type RepoEntry,
  type Role,
  readShown,
  type Work,
} from '@invitedhands/protocol';
import { Projects } from '../src/consent.ts';
import { GITHUB_REQUESTS, LIMITS } from '../src/index.ts';
import { PullRequests } from '../src/pulls.ts';
import {
  andQuality,
  DAY,
  HEAD,
  HOUR,
  MINUTE,
  type Person,
  policyText,
  REPO,
  SPONSOR,
  START,
  World,
  type WorldOptions,
} from './world.ts';

/** Independent checks of pull requests that exist already. GitHub is made up in all of them. */

const CHECKS = policyText('checks: {}\n');
const FIRST = 'e'.repeat(40);
const SECOND = 'f'.repeat(40);
const LABEL = 'ai-check-welcome';
/** What the first look costs: the policy, then the facts. */
const LOOK = 4;
const NEW = { asked_by: null, labelled: true, known: null, standing: null };

/** A project that wants checks, with one labelled pull request by Dana and no issue to work on. */
/** A project without tests. */
const ONLY_PAGES = CHECKS.replace('node-test', 'docs-only');

async function start(options: WorldOptions = {}, pull: Partial<FakePull> | null = {}): Promise<World> {
  const w = await World.create({ policy: CHECKS, ...options });
  w.github.repo(REPO).issues.clear();
  if (pull) await w.addPull(7, pull);
  await w.register(await w.person('founder'));
  return w;
}

const labelledAt = (at: number, actor: string | null = 'maintainer') => ({
  snapshot: { label_events: [{ label: LABEL, actor, at }] },
});
const message = (body: Record<string, unknown>): string => (body.error as { message: string }).message;
const report = (w: World, commit = FIRST, number = 7) =>
  w.send<Record<string, unknown>>(null, 'GET', `/v1/checks/acme/widgets/${number}/${commit}`);
const entry = async (w: World): Promise<RepoEntry> =>
  (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body.repositories[0]!;

/** Three new people fill the seats. */
async function check(
  w: World,
  prefix = 'r',
  verdicts: Partial<Record<Role, Partial<Predicate>>> = {},
): Promise<{ task: string; people: Person[] }> {
  const people = await w.people(`${prefix}-1`, `${prefix}-2`, `${prefix}-3`);
  let task = '';
  for (const [index, role] of (['correctness', 'security', 'test_run'] as const).entries()) {
    const work = await w.mustClaim(people[index]!, [role]);
    task = work.task_id;
    const answer = await w.submitReview(people[index]!, work, verdicts[role]);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }
  return { task, people };
}

/** What the maintainer's own program says about the pull request. `shown`: whether GitHub still shows the proofs. */
const toolOf =
  (w: World, shown = () => true) =>
  () =>
    checkPullRequestUrl('https://github.com/acme/widgets/pull/7', {
      board: w.config.origin,
      board_key: w.keys.board.publicKey,
      fetch: async (input, init) => {
        const url = String(input);
        if (url.startsWith(w.config.origin)) return w.handle(new Request(url, init));
        const proof = await w.proofAtGitHub(url);
        if (proof) return shown() ? proof : new Response(null, { status: 404 });
        return w.pullAtGitHub(url, 7);
      },
    });

async function open(w: World, body: unknown): Promise<{ report: CheckReport; evidence: Evidence }> {
  const evidence = EvidenceSchema.parse(body);
  const signed = await openCheckReport(evidence.certificate, w.keys.board.publicKey);
  assert.ok(signed, 'the report is signed by the board');
  const { certificate: _, ...bundle } = body as Evidence;
  assert.equal(signed.evidence_digest, await digestOf(bundle));
  return { report: signed, evidence };
}

test('three independent people turn a labelled pull request into a signed report', async () => {
  const w = await start();
  assert.deepEqual([(await entry(w)).checks_wanted, (await entry(w)).reviews_wanted], [1, 0]);
  const ann = await w.person('ann');
  const work = await w.mustClaim(ann, ['correctness']);
  const { task, candidate } = work;
  assert.equal(task.type, 'pull_request');
  assert.deepEqual(task.issue.number, 7);
  assert.deepEqual(task.baseline, { branch: 'main', commit: HEAD });
  assert.deepEqual(task.pull_request, { head_commit: FIRST, author: 'Dana' });
  assert.deepEqual(
    candidate!.changeset.files.map((file) => [file.path, file.op]),
    [['docs/guide.md', 'modify']],
  );
  assert.deepEqual([(await entry(w)).checks_wanted, (await entry(w)).reviews_wanted], [0, 2]);
  // The contract puts the login into the task. The answer names nobody anywhere else.
  const rest = { ...work, task: { ...task, pull_request: null } };
  assert.doesNotMatch(JSON.stringify(rest), /dana/i);
  assert.equal((await report(w)).status, 404, 'no report before it is decided');
  await w.submitReview(ann, work);

  const [bob, cem] = await w.people('bob', 'cem');
  await w.submitReview(bob!, await w.mustClaim(bob!, ['security']));
  await w.submitReview(cem!, await w.mustClaim(cem!, ['test_run']));
  assert.equal(w.state(work.task_id), 'checked');
  assert.equal((await w.status(ann, work.task_id)).state, 'checked');

  const answer = await report(w);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.headers.get('access-control-allow-origin'), '*');
  const { report: signed, evidence } = await open(w, answer.body);
  assert.deepEqual(
    { ...signed, evidence_digest: '', task_digest: '', policy_digest: '', candidate_digest: '' },
    {
      schema: 'urn:invitedhands:check-report:v1',
      repository: REPO,
      pull_request: 7,
      head_commit: FIRST,
      base_branch: 'main',
      merge_base: HEAD,
      result: 'no_objection',
      evidence_digest: '',
      task_digest: '',
      policy_digest: '',
      candidate_digest: '',
      issued_at: w.now,
    },
  );
  assert.equal(evidence.gate.decision, 'qualified');
  assert.equal(evidence.gate.simulated, false);
  assert.deepEqual(evidence.attestations.map((item) => item.owner).sort(), ['ann', 'bob', 'cem']);
  assert.deepEqual(w.errors, []);
});

test('an owner alone gets a check of their own pull request right away, and it says who did it', async () => {
  const objects: Partial<Predicate> = {
    verdict: 'fail',
    findings: [
      { severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 2, summary: 'Wrong now.' },
    ],
  };
  for (const [first, status, summary] of [
    [undefined, 'checked', /^Checked\. Only the project itself reviewed exactly this commit/],
    [
      objects,
      'objections',
      /^Objections\. Only the project itself reviewed exactly this commit: one of two reviews found a problem\.$/,
    ],
  ] as const) {
    const w = await start(
      { policy: andQuality(CHECKS, 'own_checks_after_days: 0') },
      { author: { login: 'acme', is_bot: false } },
    );
    w.github.repo(REPO).owned_by_person = true;
    const owner = await w.person('acme');
    const mine = { repositories: [REPO], finish: { issue: 7 } };
    for (const role of ['correctness', 'security', 'test_run'] as const) {
      const verdict = role === 'correctness' ? first : undefined;
      const answer = await w.submitReview(owner, await w.mustClaim(owner, [role], mine), verdict);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
    }
    const found = await toolOf(w)();
    assert.equal(found.status, status, JSON.stringify(found));
    assert.match(found.summary, summary);
  }
});

test('the tool that maintainers run understands every answer of the route', async () => {
  const w = await start();
  /** Whether everybody can still read the proofs at GitHub. */
  let shown = true;
  const tool = toolOf(w, () => shown);
  assert.equal((await tool()).status, 'no_code');
  const { people } = await check(w);
  const found = await tool();
  assert.equal(found.status, 'checked', found.problems.join());
  assert.equal(found.report?.head_commit, FIRST);
  assert.match(
    found.signers ?? '',
    /^Checked at GitHub, not with us: three accounts signed for exactly this change\. `\S+` \(since 2019\)/,
    'the maintainer does not have to believe the service who it was',
  );
  shown = false;
  const alone = await tool();
  assert.deepEqual([alone.status, alone.signers], ['no_code', null], 'our word alone is not enough');
  assert.match(alone.summary, /GitHub does not show who made it/);
  shown = true;

  await w.addPull(7, { head_commit: SECOND, ...labelledAt(w.now) });
  assert.equal((await tool()).status, 'no_code', 'nothing is said about a commit that nobody checked');
  w.now += 2 * HOUR;
  const finding = {
    severity: 'high',
    category: 'correctness',
    path: null,
    line: null,
    summary: 'Wrong.',
  } as const;
  await check(w, 'second', { correctness: { verdict: 'fail', findings: [finding] } });
  assert.equal((await tool()).status, 'objections');

  await w.addPull(7);
  assert.equal((await tool()).status, 'checked', 'the older commit keeps its report');
  await w.admin({ action: 'revoke_owner', login: people[0]!.login });
  assert.equal((await tool()).status, 'no_code');
});

test('an objection is a final report as soon as everybody has looked', async () => {
  const w = await start();
  const [ann, bob, cem] = await w.people('ann', 'bob', 'cem');
  const work = await w.mustClaim(ann!, ['security']);
  const waiting = await w.mustClaim(bob!, ['correctness']);
  await w.submitReview(ann!, work, { verdict: 'fail', summary: 'It opens a hole.' });
  assert.equal((await w.submitReview(bob!, waiting)).status, 200, 'what else is wrong is worth knowing');
  assert.equal(w.state(work.task_id), 'independent_review');
  await w.restOfRound(work.task_id);
  assert.equal(w.state(work.task_id), 'checked');
  const { report: signed, evidence } = await open(w, (await report(w)).body);
  assert.equal(signed.result, 'objections');
  assert.equal(evidence.gate.decision, 'changes_requested');
  assert.equal(evidence.attestations.length, 3);
  assert.equal((await w.claim(cem!, ['correctness', 'security', 'test_run'])).work, null);
  assert.equal(w.count('candidates'), 0, 'the change is kept once, in the evidence');
});

test('people look at a change even when a pattern already matched, and the report says both', async () => {
  const w = await start({}, { after: { 'docs/guide.md': 'one\ntw\u200bo\nthree\n' } });
  await check(w);
  const { report: signed, evidence } = await open(w, (await report(w)).body);
  assert.equal(signed.result, 'objections');
  assert.equal(evidence.attestations.length, 3);
  assert.deepEqual(
    evidence.gate.checks.filter((item) => item.status !== 'pass').map((item) => item.id),
    ['no_deceptive_text'],
  );
});

// ---------------------------------------------------------------- intake

test('nothing is read for a project that did not ask for checks', async () => {
  const w = await start({ policy: policyText() });
  let lists = 0;
  const list = w.github.listPullRequests.bind(w.github);
  w.github.listPullRequests = async (...args) => {
    lists++;
    return list(...args);
  };
  const ann = await w.person('ann');
  const before = w.github.calls;
  assert.equal((await w.claim(ann, ['correctness', 'security'])).work, null);
  assert.equal(w.github.calls, before, 'a reviewer causes no request at all');
  assert.equal((await entry(w)).checks_wanted, 0);

  // Somebody has to notice when the setting is added. Once a day is enough for that.
  w.github.repo(REPO).files[POLICY_PATH] = CHECKS;
  w.now += DAY - MINUTE;
  assert.equal((await w.claim(ann, ['correctness'])).work, null);
  assert.equal(lists, 0);
  w.now += MINUTE;
  assert.equal((await w.mustClaim(ann, ['correctness'])).task.issue.number, 7);
  assert.equal(lists, 1);
});

test('no more checks at once than the policy allows, next to its own work on issues', async () => {
  const w = await start({ policy: policyText('checks: {max_active: 2}\n') });
  for (const number of [8, 9]) await w.addPull(number);
  w.addIssue(1);
  const [ann, bob, cem, author] = await w.people('ann', 'bob', 'cem', 'author');
  assert.equal((await w.mustClaim(ann!, ['correctness'])).task.type, 'pull_request');
  assert.equal((await w.mustClaim(author!, ['implementer'])).task.issue.number, 1);
  assert.equal(w.count('tasks'), 2, 'a check takes no slot from the work on issues');
  assert.equal((await entry(w)).checks_wanted, 1);
  await w.mustClaim(bob!, ['correctness']);
  assert.equal(w.count('tasks'), 3);
  const calls = w.github.calls;
  assert.equal((await w.claim(cem!, ['correctness'])).work, null);
  assert.equal(w.github.calls, calls, 'the third one is not even read');
});

test('work that is there comes first, and only somebody who could help makes us read', async () => {
  const w = await start();
  const [ann, bob, cem] = await w.people('ann', 'bob', 'cem');
  const before = w.github.calls;
  assert.equal((await w.claim(ann!, ['test_run'], { profiles: ['custom'] })).work, null);
  assert.ok(w.github.calls - before <= 3, 'the lists at most');
  assert.equal(w.count('tasks'), 0);
  await w.mustClaim(bob!, ['correctness']);
  await w.addPull(8);
  const calls = w.github.calls;
  assert.equal((await w.mustClaim(cem!, ['security'])).task.issue.number, 7);
  assert.equal(w.github.calls, calls);
});

test('three people at the same moment: one reads the pull request, and the others are told to come back soon', async () => {
  const w = await start();
  let reads = 0;
  const read = w.github.readPullRequest.bind(w.github);
  w.github.readPullRequest = async (ref, wanted) => {
    if (!wanted?.earlier) reads++;
    // GitHub takes its time, so everybody else has asked before the first answer is there.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return read(ref, wanted);
  };
  const roles: Role[] = ['correctness', 'security', 'test_run'];
  const people = await w.people('ann', 'bob', 'cem');
  const answers = await Promise.all(people.map((person) => w.claim(person, roles)));
  assert.equal(reads, 1);
  assert.deepEqual(answers.map(({ retry_after_s }) => retry_after_s).sort(), [0, 60, 60]);
  for (const [index, { work }] of answers.entries()) if (!work) await w.mustClaim(people[index]!, roles);
  assert.deepEqual([w.count('tasks'), w.count('leases'), reads], [1, 3, 1]);
});

test('a pull request that ends the request which reads it does not end the next one', async () => {
  const w = await start();
  const ann = await w.person('ann');
  const read = w.github.readPullRequest.bind(w.github);
  let reads = 0;
  w.github.readPullRequest = async () => {
    reads++;
    throw new Error('stands for the CPU limit of a Worker');
  };
  const send = () => w.send(ann.key, 'POST', '/v1/claims', { roles: ['correctness'] });
  assert.equal((await send()).status, 500);
  assert.equal((await send()).status, 200);
  assert.equal(reads, 1);
  assert.match(message((await report(w)).body), /^There is no report/, 'somebody could still be reading');
  w.now += 2 * MINUTE;
  assert.match(
    message((await report(w)).body),
    /^Reading it did not finish, probably because it is too large/,
  );
  w.now += HOUR;
  w.github.readPullRequest = read;
  await check(w);
  assert.equal((await report(w)).status, 200);
});

test('one label is one check, however long it stays', async () => {
  const w = await start();
  const { task } = await check(w);
  const first = (await report(w)).body;
  const ann = await w.person('ann');
  const roles: Role[] = ['correctness', 'security'];
  // The list is read again after ten minutes, the pull request itself after an hour.
  w.now += 11 * MINUTE;
  await w.claim(ann, roles);
  let calls = w.github.calls;
  assert.equal((await w.claim(ann, roles)).work, null);
  assert.equal(w.github.calls, calls);
  w.now += HOUR;
  await w.claim(ann, roles);
  calls = w.github.calls;
  assert.equal((await w.claim(ann, roles)).work, null);
  assert.equal(w.github.calls, calls, 'read once and left alone again');
  assert.equal(w.count('tasks'), 1);
  assert.equal((await entry(w)).checks_wanted, 0);

  // The maintainer asks again for the same commit.
  await w.addPull(7, labelledAt(w.now));
  w.now += HOUR + MINUTE;
  await check(w, 's', { security: { verdict: 'fail' } });
  const second = await open(w, (await report(w)).body);
  assert.equal(second.report.result, 'objections');
  assert.equal(second.evidence.task.epoch, 2);
  assert.notDeepEqual(second.evidence, first);
  assert.equal(w.state(task), 'checked');
});

test('a pull request that cannot be checked is read once, without its contents, and says why', async () => {
  const w = await start({}, { before: {}, after: { 'package.json': '{}\n' } });
  const [ann, bob] = await w.people('ann', 'bob');
  await w.claim(ann!, ['test_run'], { profiles: [] });
  const before = w.github.calls;
  assert.equal((await w.claim(ann!, ['correctness'])).work, null);
  assert.equal(w.github.calls - before, LOOK, 'the facts are enough');
  assert.equal((await w.claim(bob!, ['correctness'])).work, null);
  assert.equal(w.github.calls - before, LOOK, 'nobody reads it again');
  assert.equal(w.count('tasks'), 0);
  assert.equal((await entry(w)).checks_wanted, 0);
  const answer = await report(w);
  assert.equal(answer.status, 404);
  assert.match(message(answer.body), /^It changes files that control what is installed/);

  // The reason is gone after a push, but the label is still the old one.
  await w.addPull(7, { head_commit: SECOND });
  w.now += HOUR + MINUTE;
  assert.equal((await w.claim(ann!, ['correctness'])).work, null);
  await w.addPull(7, { head_commit: SECOND, ...labelledAt(w.now) });
  w.now += HOUR + MINUTE;
  assert.equal((await w.mustClaim(ann!, ['correctness'])).task.pull_request!.head_commit, SECOND);
  assert.doesNotMatch(message((await report(w)).body), /could not be checked/);
});

test('what only the contents or the policy can show is remembered too', async () => {
  const cases: Record<string, [Partial<FakePull>, RegExp]> = {
    'not text': [
      { after: { 'docs/guide.md': new Uint8Array([0xff, 0xfe, 0]) } },
      /^It has a file that we do not check/,
    ],
    'code without a test': [
      { before: {}, after: { 'src/a.js': 'f();\n' } },
      /your policy names no way to test code/,
    ],
    'a title nobody can see through': [{ snapshot: { title: 'x'.repeat(1001) } }, /title/],
  };
  for (const [name, [pull, reason]] of Object.entries(cases)) {
    const w = await start({ policy: ONLY_PAGES }, pull);
    const ann = await w.person('ann');
    // Whoever takes any work is not told about a project they never asked for.
    const { work, reasons } = await w.claim(ann, ['correctness']);
    assert.deepEqual([work, reasons], [null, ['Nothing suitable is waiting right now.']], name);
    assert.match(message((await report(w)).body), reason, name);
    const calls = w.github.calls;
    assert.equal((await w.claim(ann, ['security'])).work, null, name);
    assert.equal(w.github.calls, calls, name);
    assert.equal(w.count('tasks'), 0, name);
  }
});

test('code in a project that tests only documentation is refused by the names of its files', async () => {
  const w = await start({ policy: ONLY_PAGES }, { before: {}, after: { 'src/a.js': 'f();\n' } });
  const ann = await w.person('ann');
  await w.claim(ann, ['test_run'], { profiles: [] });
  const before = w.github.calls;
  assert.equal((await w.claim(ann, ['correctness'])).work, null);
  assert.equal(w.github.calls - before, LOOK, 'nothing was downloaded');
  assert.match(message((await report(w)).body), /your policy names no way to test code/);
});

test('what a pull request costs at GitHub is counted request by request', async () => {
  const files = (count: number, content: string | Uint8Array = 'text\n') =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`docs/${i}.md`, content]));
  const binary = new Uint8Array([0xff, 0xfe, 0]);
  const cases: Record<string, [Partial<FakePull> | null, number]> = {
    'one that does not exist': [null, 1],
    'no files': [{ before: {}, after: {} }, 2],
    'more than twenty files': [{ before: {}, after: files(21) }, 2],
    'refused by its facts': [{ before: {}, after: { 'package.json': '{}\n' } }, 3],
    'ready to be checked': [{ before: {}, after: files(20) }, 4],
    'refused by its title': [{ snapshot: { title: 'x'.repeat(1001) } }, 4],
    'both versions of a file are no text': [
      { before: files(1, new Uint8Array([0xff])), after: files(1, binary) },
      6,
    ],
    'many that are no text': [
      {
        before: files(12),
        after: Object.fromEntries(Object.keys(files(12)).map((path, i) => [path, new Uint8Array([0xff, i])])),
      },
      9,
    ],
  };
  for (const [name, [pull, expected]] of Object.entries(cases)) {
    const w = await World.create({ policy: CHECKS });
    if (pull) await w.addPull(7, pull);
    const pulls = new PullRequests(w.github, new Projects(w.github, w.lists), { simulated: false });
    const { requests } = await pulls.assess({ ...REPO, repo: 'acme/widgets', number: 7, ...NEW });
    assert.equal(requests, 1 + expected, name);
    assert.equal(w.github.calls, requests, name);
  }
});

test('a look at a pull request that fails half way is counted as well', async () => {
  // The project cannot be read, then the facts, then the contents, where the third request fails.
  for (const [step, expected] of [1, 1 + 1, 1 + 3 + 3].entries()) {
    const w = await start();
    const ann = await w.person('ann');
    const fail = async () => {
      const error = new UpstreamError('GitHub is away');
      if (step === 2) error.requests = 3;
      throw error;
    };
    const { read, readPullRequest } = w.github;
    // The list of the project comes first, in a request that everybody shares.
    let reads = 0;
    if (step === 0) w.github.read = (request) => (reads++ === 0 ? read.call(w.github, request) : fail());
    else
      w.github.readPullRequest = (ref, wanted) =>
        step === 2 && !wanted?.contents ? readPullRequest.call(w.github, ref, wanted) : fail();
    const counted: number[] = [];
    const count = w.store.countRequests.bind(w.store);
    w.store.countRequests = (device, more) => {
      counted.push(GITHUB_REQUESTS.new_pull_request + more);
      count(device, more);
    };
    assert.equal((await w.claim(ann, ['correctness'])).work, null);
    assert.deepEqual(counted, [expected]);
  }
});

test('comments that take a second request are counted for whoever asked', async () => {
  const w = await World.create();
  const ann = await w.person('ann');
  await w.register(ann);
  const read = w.github.read.bind(w.github);
  w.github.read = async (request) => {
    const reading = await read(request);
    return reading && { ...reading, requests: 3 };
  };
  const counted: number[] = [];
  w.store.countRequests = (_, more) => {
    counted.push(more);
  };
  await w.mustClaim(ann, ['implementer']);
  assert.deepEqual(counted, [2]);
});

test('one account can cause only so many requests, however many claims it sends at once', async () => {
  const w = await start({}, null);
  const [ann, bob] = await w.people('ann', 'bob');
  const looked = new Map<string, number>();
  const read = w.github.readPullRequest.bind(w.github);
  let who = '';
  w.github.readPullRequest = (ref, wanted) => {
    if (!wanted?.earlier) looked.set(who, (looked.get(who) ?? 0) + 1);
    return read(ref, wanted);
  };
  const refill = async (over: Partial<FakePull>) => {
    looked.clear();
    // The numbers are new each time, because a refused pull request is left alone for an hour.
    for (let i = 0; i < 20; i++) await w.addPull(++last, over);
    w.now += 11 * MINUTE;
    // Somebody who can take none of them reads the new list.
    await w.claim(bob!, ['test_run'], { profiles: [] });
  };
  let last = 100;
  const claims = async (by: Person, count: number): Promise<number[]> => {
    who = by.login;
    const send = () => w.send(by.key, 'POST', '/v1/claims', { roles: ['correctness'] });
    return (await Promise.all(Array.from({ length: count }, send))).map(({ status }) => status);
  };
  // Each costs five requests: the policy, three for the facts and one for the contents.
  await refill({ snapshot: { title: 'x'.repeat(1001) } });
  const statuses = await claims(ann!, 12);
  assert.equal(looked.get('ann'), LIMITS.upstreamPerTenMinutes / 5);
  assert.ok(statuses.every((status) => status === 200 || status === 429));
  assert.deepEqual(await claims(ann!, 1), [429]);
  assert.equal(looked.get('ann'), 8);
  assert.deepEqual(await claims(bob!, 1), [200], 'somebody else has a limit of their own');
  assert.equal(looked.get('bob'), 2);

  // Refused by the facts, each costs four, so the fifth request is given back.
  for (const issue of w.github.repo(REPO).pulls.keys()) await w.addPull(issue, { state: 'closed' });
  await refill({ before: {}, after: { 'package.json': '{}\n' } });
  for (let i = 0; i < 5; i++) assert.deepEqual(await claims(ann!, 1), [200], `claim ${i}`);
  assert.equal(looked.get('ann'), 9, 'four are left, and the next one might take five');
  assert.deepEqual(await claims(ann!, 1), [429]);
});

test('a pull request that is too large for this server is refused with its size, before its files are read', async () => {
  const page = (kib: number) => `${'x'.repeat(1023)}\n`.repeat(kib);
  const pull = (kib: number): Partial<FakePull> => ({
    before: { 'docs/a.md': page(kib), 'docs/b.md': page(2) },
    after: { 'docs/a.md': `${page(kib - 1)}new\n`, 'docs/b.md': '' },
  });
  // The larger version of both files: 6 and 2 KiB.
  const w = await start({ max_pull_kib: 7 }, pull(6));
  const [ann, bob] = await w.people('ann', 'bob');
  await w.claim(ann!, ['test_run'], { profiles: [] });
  const before = w.github.calls;
  const { work, reasons } = await w.claim(ann!, ['correctness'], { repositories: [REPO] });
  assert.equal(work, null);
  assert.equal(w.github.calls - before, LOOK, 'the facts are enough');
  assert.deepEqual(reasons, [
    'A pull request in this project waits for a check, and we cannot check it. You cannot change that, and nothing is wrong on your computer.',
    'Nothing suitable is waiting right now.',
  ]);
  assert.match(
    message((await report(w)).body),
    /^It is too large for a check: .* can split it into smaller ones/,
  );
  assert.deepEqual((await w.claim(bob!, ['correctness'])).reasons, [
    'Nothing suitable is waiting right now.',
  ]);

  const other = await start({ max_pull_kib: 7 }, pull(5));
  await other.mustClaim(await other.person('ann'), ['correctness']);
});

test('the label counts only from somebody who may approve, and an edit does not renew it', async () => {
  // A template puts labels on in the moment of opening, for whoever opens it.
  const opened = (label: number) => ({
    snapshot: { ...labelledAt(label, 'Dana').snapshot, created_at: START - DAY },
  });
  const w = await start({}, opened(START - DAY + 5000));
  const ann = await w.person('ann');
  assert.equal((await w.claim(ann, ['correctness'])).work, null);
  assert.match(message((await report(w)).body), /^The label came with the text when it was opened/);
  // Later only somebody with the right to label can do it, also in their own pull request.
  const own = await start({}, opened(START - DAY + 3 * MINUTE));
  assert.ok((await own.claim(await own.person('ann'), ['correctness'])).work);

  await w.addPull(7, labelledAt(START - HOUR));
  w.now += HOUR + MINUTE;
  await check(w);

  // Dana hides text, waits until somebody looks, and takes it out again. The label is still used up.
  await w.addPull(7, {
    head_commit: SECOND,
    snapshot: { ...labelledAt(START - HOUR).snapshot, body: 'a\u200bb' },
  });
  w.now += HOUR + MINUTE;
  assert.equal((await w.claim(ann, ['correctness'])).work, null);
  await w.addPull(7, { head_commit: SECOND, ...labelledAt(START - HOUR) });
  w.now += HOUR + MINUTE;
  assert.equal((await w.claim(ann, ['correctness'])).work, null);
  assert.equal(w.count('tasks'), 1);
});

test('one pull request that GitHub cannot show stops nothing else in the project', async () => {
  const w = await start();
  w.addIssue(1);
  const read = w.github.readPullRequest.bind(w.github);
  w.github.readPullRequest = async (ref, wanted) => {
    if (ref.number === 7) throw new UpstreamError('GitHub could not compare the two commits (500)');
    return read(ref, wanted);
  };
  await w.addPull(8);
  const [ann, author] = await w.people('ann', 'author');
  assert.equal((await w.mustClaim(ann!, ['correctness'])).task.issue.number, 8);
  assert.equal((await w.mustClaim(author!, ['implementer'])).task.issue.number, 1);
});

test('a project that takes no pull requests from outside can still have its own checked', async () => {
  const w = await World.create({ policy: CHECKS });
  w.github.repo(REPO).accepts_outside_pull_requests = false;
  await w.addPull(7);
  await w.register(await w.person('founder'));
  const listed = await entry(w);
  assert.deepEqual([listed.accepting, listed.implementations_wanted, listed.checks_wanted], [false, 0, 1]);
  await check(w);
  assert.equal((await report(w)).status, 200);
});

test('a project that closes itself to agents in another file can still ask for a check', async () => {
  const w = await World.create({ policy: CHECKS });
  const { files } = w.github.repo(REPO);
  files['AI_POLICY.md'] = '# AI policy\n\nWe do not accept AI-generated contributions.\n';
  await w.addPull(7);
  await w.register(await w.person('founder'));
  const listed = await entry(w);
  assert.deepEqual([listed.accepting, listed.implementations_wanted, listed.checks_wanted], [false, 0, 1]);
  const donor = await w.person('donor');
  const named = await w.claim(donor, ['implementer'], { repositories: [REPO], issue: 1 });
  assert.equal(named.work, null, 'the ban on contributions stands');
  assert.match(named.reasons.join(), /written for people|cannot take part/);

  const ann = await w.person('ann');
  await w.submitReview(ann, await w.mustClaim(ann, ['correctness']));
  // Only our own file decides about checks, so an edit elsewhere does not stop one.
  files['AI_POLICY.md'] = '# AI policy\n\nNo AI at all, please.\n';
  w.now += 11 * MINUTE;
  const [bob, cem] = await w.people('bob', 'cem');
  await w.submitReview(bob!, await w.mustClaim(bob!, ['security']));
  await w.submitReview(cem!, await w.mustClaim(cem!, ['test_run']));
  const { report: signed, evidence } = await open(w, (await report(w)).body);
  assert.equal(signed.result, 'no_objection');
  assert.equal(evidence.task.origin.source, 'invitedhands');

  files[POLICY_PATH] = CHECKS.replace('enabled: true', 'enabled: false');
  await w.addPull(8);
  w.now += 11 * MINUTE;
  assert.equal(
    (await w.claim(donor, ['correctness'])).work,
    null,
    'enabled: false in our own file stops all',
  );
});

// ---------------------------------------------------------------- who

test('the author gets no seat after renaming the account, also not one that was renamed long ago', async () => {
  const w = await start();
  const dana = await w.person('Dana');
  const id = Number(
    String(w.driver.exec(`SELECT owner FROM devices WHERE login = 'Dana'`)[0]!.owner).split(':')[1],
  );
  await w.addPull(7, { author: { login: 'fresh-name', id, is_bot: false } });
  for (const role of ['correctness', 'security', 'test_run'] as const)
    assert.equal((await w.claim(dana, [role])).work, null, role);
  assert.equal(w.count('tasks'), 1);
  assert.ok((await w.claim(await w.person('ann'), ['correctness'])).work);
  // A deleted account has no number, and a bot has one of its own. Nobody is excluded by mistake.
  for (const author of [null, { login: 'some-app', is_bot: true }]) {
    const x = await start({}, { author });
    assert.ok((await x.claim(await x.person('ann'), ['correctness'])).work);
  }
});

test('the author gets no seat on any device, whatever the spelling of the login', async () => {
  const w = await start();
  const devices = await w.people('dana', 'DANA', 'Dana');
  for (const device of devices)
    assert.equal((await w.claim(device, ['correctness', 'security', 'test_run'])).work, null);
  assert.equal(w.count('tasks'), 1, 'others can start right away');
  assert.equal(w.count('leases'), 0);
  await check(w);
  for (const device of devices) assert.equal((await w.claim(device, ['correctness'])).work, null);
});

test('without an account behind the pull request nobody is excluded by name', async () => {
  const w = await start({}, { author: null });
  const ghost = await w.person('ghost');
  assert.equal((await w.mustClaim(ghost, ['correctness'])).task.pull_request!.author, null);
});

test('a simulated review is not accepted where people expect a real report', async () => {
  const w = await start();
  const ann = await w.person('ann');
  const work = await w.mustClaim(ann, ['correctness']);
  assert.equal((await w.submitReview(ann, work, { mode: 'simulated' })).status, 422);
  assert.equal((await w.submitReview(ann, work)).status, 200);

  const simulated = await start({ simulated: true });
  await check(simulated);
  assert.equal((await open(simulated, (await report(simulated)).body)).evidence.gate.simulated, true);
});

// ---------------------------------------------------------------- one commit only

test('whatever changes before a seat is given or the report is signed stops the check', async () => {
  const changes: Record<string, (w: World) => Promise<void> | void> = {
    'a push': (w) => w.addPull(7, { head_commit: SECOND }),
    'another starting point': (w) => w.addPull(7, { merge_base: 'd'.repeat(40) }),
    'another target branch': (w) => w.addPull(7, {}, 'next'),
    closed: (w) => w.addPull(7, { state: 'closed' }),
    merged: (w) => w.addPull(7, { state: 'merged' }),
    locked: (w) => w.addPull(7, { snapshot: { locked: true } }),
    'label removed': (w) => w.addPull(7, { snapshot: { labels: [] } }),
    'policy changed': (w) => {
      w.github.repo(REPO).files[POLICY_PATH] = policyText('checks: {max_active: 2}\n');
    },
    'checks turned off': (w) => {
      w.github.repo(REPO).files[POLICY_PATH] = policyText();
    },
    'policy removed': (w) => {
      delete w.github.repo(REPO).files[POLICY_PATH];
    },
    'pull request gone': (w) => {
      w.github.repo(REPO).pulls.clear();
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const w = await start();
    const [ann, bob, cem] = await w.people('ann', 'bob', 'cem');
    const work = await w.mustClaim(ann!, ['correctness']);
    await w.submitReview(ann!, work);
    await w.submitReview(bob!, await w.mustClaim(bob!, ['security']));
    const last = await w.mustClaim(cem!, ['test_run']);
    await change(w);
    assert.equal((await w.submitReview(cem!, last)).status, 200, name);
    assert.equal(w.state(work.task_id), 'cancelled', name);
    for (const commit of [FIRST, SECOND]) assert.equal((await report(w, commit)).status, 404, name);

    const other = await start();
    const [dan, eve] = await other.people('dan', 'eve');
    const first = await other.mustClaim(dan!, ['correctness']);
    await change(other);
    other.now += 11 * MINUTE;
    const next = await other.claim(eve!, ['security']);
    assert.equal(other.state(first.task_id), 'cancelled', name);
    // The commit and the label are the same, so the check may start over with what is true now.
    const again: Record<string, (work: Work) => boolean> = {
      'another starting point': (work) => work.task.baseline.commit !== HEAD,
      'another target branch': (work) => work.task.baseline.branch === 'next',
      'policy changed': (work) => work.task.policy.checks!.max_active === 2,
    };
    assert.equal(next.work !== null, name in again, name);
    if (next.work) assert.ok(next.work.task_id !== first.task_id && again[name]!(next.work), name);
  }
});

test('the author cannot end a check that has begun by changing the description or making it a draft', async () => {
  const text = { title: 'Improve the guide', body: 'It corrects the second line.' };
  const edits: Record<string, FakePull['snapshot']> = {
    'too long': { body: 'x'.repeat(PLATFORM_LIMITS.issueBodyChars + 1) },
    unreadable: { ...text, shown: readShown('<p>broken') },
    hidden: { body: `It corrects${'\u{e0041}'.repeat(8)} the second line.` },
    'about security': { title: 'Fixes a security vulnerability: remote code execution' },
    'a draft': { is_draft: true },
  };
  for (const [name, snapshot] of Object.entries(edits)) {
    // Before a check begins they count.
    const fresh = await start({}, { snapshot });
    const { work } = await fresh.claim(await fresh.person('zoe'), ['correctness']);
    assert.equal(work === null, name !== 'a draft', name);

    const w = await start();
    const [ann, bob, cem] = await w.people('ann', 'bob', 'cem');
    const first = await w.mustClaim(ann!, ['correctness']);
    const edit = () => w.addPull(7, { snapshot: { ...snapshot, edited_at: w.now, edited_by: 'Dana' } });
    await edit();
    // The pull request is read again before the next seat is given, and before the decision.
    w.now += 11 * MINUTE;
    const before = w.github.calls;
    const next = await w.mustClaim(bob!, ['security']);
    assert.equal(
      w.github.calls - before,
      GITHUB_REQUESTS.pull_request,
      'without the description and the files',
    );
    assert.equal(next.task_id, first.task_id, name);
    assert.deepEqual(next.task, first.task, 'everybody reads the same description');
    await w.submitReview(ann!, first);
    await w.submitReview(bob!, next, { verdict: 'fail', summary: 'It opens a hole.' });
    await w.restOfRound(first.task_id);
    assert.equal(w.state(first.task_id), 'checked', name);
    const { report: signed } = await open(w, (await report(w)).body);
    assert.deepEqual([signed.result, signed.head_commit], ['objections', FIRST], name);
    assert.equal((await w.claim(cem!, ['test_run'])).work, null);
    assert.deepEqual(w.errors, []);
  }
});

test('after a push the same label starts nothing, and a new one checks the new commit', async () => {
  const w = await start();
  const [ann, bob] = await w.people('ann', 'bob');
  const old = await w.mustClaim(ann!, ['correctness']);
  await w.addPull(7, { head_commit: SECOND });
  w.now += 11 * MINUTE;
  assert.equal((await w.claim(bob!, ['security'])).work, null);
  assert.equal(w.state(old.task_id), 'cancelled');
  assert.match(message((await report(w, SECOND)).body), /^It was changed after you put the label on/);
  await w.addPull(7, { head_commit: SECOND, ...labelledAt(w.now) });
  w.now += HOUR + MINUTE;
  await check(w);
  assert.equal((await report(w, SECOND)).status, 200);
  assert.equal((await report(w, FIRST)).status, 404);
});

test('closing and opening it again wastes the time of volunteers twice at most', async () => {
  const w = await start();
  for (let round = 0; round < 4; round++) {
    const person = await w.person(`p${round}`);
    const { work } = await w.claim(person, ['correctness']);
    assert.equal(work !== null, round < 2, `round ${round}`);
    if (!work) continue;
    await w.addPull(7, { state: 'closed' });
    w.now += 11 * MINUTE;
    // No list names it now, so nobody looks at it while it is closed.
    assert.equal((await w.claim(await w.person(`q${round}`), ['security'])).work, null);
    assert.equal(w.state(work.task_id), 'cancelled');
    await w.addPull(7);
    w.now += 2 * HOUR;
  }
});

// ---------------------------------------------------------------- what it can never become

test('no route turns a check into a pull request of ours', async () => {
  const w = await start();
  const dana = await w.person('dana');
  const { task, people } = await check(w);
  await w.addPull(8);
  w.now += 11 * MINUTE;
  const running = await w.mustClaim(await w.person('ann'), ['correctness']);
  for (const id of [task, running.task_id]) {
    const state = w.state(id);
    for (const person of [dana, ...people]) {
      assert.equal((await w.release(person, id)).status, 404);
      const submitted = await w.send(person.key, 'POST', `/v1/tasks/${id}/submitted`, { pull_request: 7 });
      assert.equal(submitted.status, 404);
    }
    assert.equal(w.state(id), state);
  }
  // Not even with a row that says the author has a device here.
  w.driver.exec('UPDATE tasks SET implementer_device = ?, implementer_owner = ?', dana.key.deviceId, 'x');
  for (const id of [task, running.task_id]) assert.equal((await w.release(dana, id)).status, 409);
  assert.equal(w.count('releases'), 0);
  const named = { repositories: [REPO], issue: 8 };
  assert.equal((await w.claim(dana, ['implementer'], named)).work, null);
});

test('a report is no verification code', async () => {
  const w = await start();
  const { people } = await check(w);
  const { report: signed } = await open(w, (await report(w)).body);
  const path = `/v1/evidence/${signed.candidate_digest}`;
  assert.equal((await w.send(null, 'GET', path)).status, 404);
  assert.equal((await w.send(people[0]!.key, 'GET', path)).status, 404);
});

test('the route knows exact commits and offers no list', async () => {
  const w = await start();
  await check(w);
  const get = async (path: string) => (await w.send(null, 'GET', `/v1/checks/${path}`)).status;
  assert.equal(await get(`ACME/Widgets/7/${FIRST}`), 200);
  for (const path of [
    '',
    'acme/widgets',
    'acme/widgets/7',
    'acme/widgets/7/',
    `acme/widgets/8/${FIRST}`,
    `acme/widgets/7/${FIRST.slice(0, 12)}`,
    `acme/widgets/7/${FIRST.toUpperCase()}`,
    `acme/widgets/07/${FIRST}`,
    `acme/widgets/0/${FIRST}`,
    `acme/%2e%2e/7/${FIRST}`,
    `acme/w%25/7/${FIRST}`,
    `acme/widgets.js/7/${FIRST}`,
    `acme/widgets/7/${FIRST}/x`,
  ])
    assert.equal(await get(path), 404, path);
});

// ---------------------------------------------------------------- afterwards

test('a report without one of its reviewers is withdrawn, and their words are deleted', async () => {
  for (const how of ['revoked', 'left'] as const) {
    const w = await start();
    const { people } = await check(w);
    const [ann] = people;
    if (how === 'revoked') await w.admin({ action: 'revoke_owner', login: ann!.login });
    else assert.equal((await w.send(ann!.key, 'DELETE', '/v1/devices/me')).status, 200);
    const answer = await report(w);
    assert.equal(answer.status, 410, how);
    if (how === 'left') {
      assert.match(message(answer.body), /deleted their data/);
      assert.equal(w.driver.exec('SELECT body FROM evidence')[0]!.body, '');
    }
  }
});

test('a revoked objection needs one more review before the report', async () => {
  const w = await start();
  const [ann, bob, cem, dan] = await w.people('ann', 'bob', 'cem', 'dan');
  const work = await w.mustClaim(ann!, ['correctness']);
  w.github.outage = 'later';
  await w.submitReview(ann!, work, { verdict: 'fail' });
  w.github.outage = null;
  await w.admin({ action: 'revoke_owner', login: 'ann' });
  assert.equal(w.state(work.task_id), 'independent_review');
  await w.submitReview(bob!, await w.mustClaim(bob!, ['correctness']));
  await w.submitReview(cem!, await w.mustClaim(cem!, ['security']));
  const [eve] = await w.people('eve');
  await w.submitReview(dan!, await w.mustClaim(dan!, ['test_run']));
  assert.equal((await report(w)).status, 404, 'one more correctness review is missing');
  await w.submitReview(eve!, await w.mustClaim(eve!, ['correctness']));
  const { report: signed, evidence } = await open(w, (await report(w)).body);
  assert.equal(signed.result, 'no_objection');
  assert.ok(evidence.freshness.some((item) => item.id === 'withdrawn_objections'));
  assert.doesNotMatch(JSON.stringify(evidence), /"ann"/);
});

test('a report stays 90 days, and what never became one 7 days', async () => {
  const w = await start();
  await check(w);
  await w.addPull(8);
  w.now += 11 * MINUTE;
  const ann = await w.person('ann');
  const stopped = await w.mustClaim(ann, ['correctness']);
  await w.addPull(8, { state: 'closed' });
  w.now += 11 * MINUTE;
  assert.equal((await w.claim(await w.person('bob'), ['security'])).work, null);
  assert.equal(w.state(stopped.task_id), 'cancelled');
  await w.addPull(7, { state: 'closed' });

  w.now += 7 * DAY + HOUR;
  await w.service.maintain();
  assert.equal(w.state(stopped.task_id), 'undefined');
  assert.deepEqual([w.count('tasks'), w.count('candidates'), w.count('attestations')], [1, 0, 3]);
  w.now += 82 * DAY;
  await w.service.maintain();
  assert.equal((await report(w)).status, 200);
  w.now += DAY;
  await w.service.maintain();
  assert.equal((await report(w)).status, 404);
  for (const table of ['tasks', 'documents', 'attestations', 'evidence', 'reports', 'participation'])
    assert.equal(w.count(table), 0, table);
});

test('the timer, or anybody who took part, finishes a decision that GitHub interrupted', async () => {
  for (const by of ['timer', 'reviewer']) {
    const w = await start();
    const [ann, bob, cem] = await w.people('ann', 'bob', 'cem');
    await w.submitReview(ann!, await w.mustClaim(ann!, ['correctness']));
    await w.submitReview(bob!, await w.mustClaim(bob!, ['security']));
    const last = await w.mustClaim(cem!, ['test_run']);
    w.github.outage = 'rate limit';
    assert.equal((await w.submitReview(cem!, last)).status, 200);
    assert.equal((await report(w)).status, 404);
    w.github.outage = null;
    if (by === 'timer') await w.service.maintain();
    else assert.equal((await w.status(ann!, last.task_id)).state, 'checked');
    assert.equal((await report(w)).status, 200);
  }
});

test('a webhook makes a new label known at once and stops a check after a push', async () => {
  const secret = 'webhook-secret-for-tests';
  const w = await start({ webhook_secret: secret });
  let events = 0;
  const event = (number: number) => {
    const body = JSON.stringify({
      action: 'labeled',
      // Each event at GitHub has other bytes, and the same bytes twice count once.
      updated_at: events,
      pull_request: { number },
      repository: { name: 'widgets', owner: { login: 'acme' }, default_branch: 'main' },
    });
    return w.send(null, 'POST', '/v1/webhooks/github', body, {
      'x-github-event': 'pull_request',
      'x-github-delivery': `11111111-2222-3333-4444-${String(++events).padStart(12, '0')}`,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    });
  };
  const { task } = await check(w);
  const ann = await w.person('ann');
  assert.equal((await w.claim(ann, ['correctness'])).work, null);
  await w.addPull(7, { head_commit: SECOND, ...labelledAt(w.now) });
  assert.equal((await w.claim(ann, ['correctness'])).work, null);
  await event(7);
  const work = await w.mustClaim(ann, ['correctness']);
  assert.notEqual(work.task_id, task);

  assert.deepEqual((await event(99)).body, { checked: 0 }, 'another pull request is no news for a check');
  await w.addPull(7, { head_commit: 'd'.repeat(40) });
  assert.deepEqual((await event(7)).body, { checked: 1 });
  assert.equal(w.state(work.task_id), 'cancelled');
});

test('an approval has to answer the checklist and use the commands of the project', async () => {
  const w = await start({
    policy: policyText('checks: {}\nreview_checklist: {correctness: ["The guide stays short"]}\n'),
  });
  const ann = await w.person('ann');
  const work = await w.mustClaim(ann, ['correctness']);
  const refused = await w.submitReview(ann, work);
  assert.equal(refused.status, 422);
  assert.match(message(refused.body), /each of the 1 points/);
  const checklist: Predicate['checklist'] = [{ holds: 'yes', note: 'Three lines.' }];
  assert.equal((await w.submitReview(ann, work, { checklist })).status, 200);
  assert.equal((await w.release(ann, work.task_id, SPONSOR)).status, 404);
});

test('a request that only noted something about a pull request counts as sent', async () => {
  // One that cannot be checked is noted, and one that can gets its seats and a job in the same request.
  for (const [pull, gets] of [
    [{ before: {}, after: { 'package.json': '{}\n' } }, false],
    [{}, true],
  ] as const) {
    const w = await start({}, pull);
    const ann = await w.person('ann');
    const request = await w.sign(ann.key, 'POST', '/v1/claims', { roles: ['correctness'], profiles: [] });
    const first = await w.deliver<{ work: unknown }>(request.clone());
    assert.equal(first.status, 200);
    assert.equal(first.body.work !== null, gets);
    const again = await w.deliver<{ error: { says: string } }>(request);
    assert.equal(again.status, 401);
    assert.equal(again.body.error.says, 'sent_twice');
  }
});
