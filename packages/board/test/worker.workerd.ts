import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import {
  buildFileChange,
  candidateDigest,
  type DeviceKey,
  type Evidence,
  EvidenceSchema,
  InfoSchema,
  openCertificate,
  openCheckReport,
  openRelease,
  type Predicate,
  type ReleaseResponse,
  signAttestation,
  type TaskStatus,
  URI,
  type Work,
} from '@invitedhands/protocol';
import { PlaceRefused } from '../src/config.ts';
import { fixtureAccount, fixtureLogin } from './login.ts';
import { CLOSED, Workerd } from './workerd.ts';
import { RECIPE, SPONSOR, testRun } from './world.ts';

/** The real Worker, Durable Object and SQLite in workerd. Slow to start, so it is not part of the fast suite. */

const CONFIGURATION = new URL('../wrangler.jsonc', import.meta.url);

let w: Workerd;
before(async () => {
  w = await Workerd.start();
});
after(() => w.dispose());

const claim = async (key: DeviceKey, body: Record<string, unknown>): Promise<Work | null> => {
  const answer = await w.send<{ work: Work | null }>(key, 'POST', '/v1/claims', body);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body.work;
};

const statement = (work: Work, key: DeviceKey): Predicate => ({
  account: fixtureAccount(fixtureLogin(key.deviceId)),
  role: work.lease.role,
  mode: 'live',
  performed_by: 'agent',
  task_digest: work.task_digest,
  policy_digest: work.task.policy_digest,
  baseline_commit: work.task.baseline.commit,
  recipe_digest: RECIPE,
  lease_id: work.lease.id,
  agent: {
    adapter: 'test',
    adapter_version: '1',
    provider: 'none',
    model: 'fixture',
    model_confidence: 'self_reported',
  },
  verdict: 'pass',
  issue_reproduced: 'yes',
  findings: [],
  test_run: work.lease.role === 'test_run' ? testRun() : null,
  summary: 'Wrote the guide.',
  started_at: Date.now() - 60_000,
  finished_at: Date.now(),
});

const upload = async (key: DeviceKey, work: Work) => {
  const file = (await buildFileChange('docs/guide.md', null, 'A guide.\n'))!;
  const changeset = { schema: URI.candidate, baseline_commit: work.task.baseline.commit, files: [file] };
  return w.send<TaskStatus>(key, 'POST', `/v1/leases/${work.lease.id}/candidate`, {
    fence: work.lease.fence,
    changeset,
    attestation: await signAttestation(key, await candidateDigest(changeset), statement(work, key)),
  });
};

test('each page comes with the headers that protect it', async () => {
  for (const page of ['/', '/list']) {
    const { status, headers } = await fetch(`${w.origin}${page}`);
    assert.equal(status, 200, page);
    assert.equal(headers.get('x-frame-options'), 'DENY', page);
    assert.equal(headers.get('content-security-policy'), "frame-ancestors 'none'", page);
    assert.equal(headers.get('x-content-type-options'), 'nosniff', page);
    assert.match(headers.get('strict-transport-security') ?? '', /^max-age=\d{8}/, page);
  }
  assert.equal((await fetch(`${w.origin}/_headers`)).status, 404, 'it is no page itself');
});

test('info answers from the Durable Object, and unknown paths and unsigned requests are refused', async () => {
  const info = InfoSchema.parse((await w.send(null, 'GET', '/v1/info')).body);
  assert.equal(info.simulated, false);
  assert.deepEqual(info.approved_recipes, [RECIPE]);
  assert.equal((await w.send(null, 'GET', '/v1/nothing')).status, 404);
  assert.equal((await w.send(null, 'POST', '/v1/claims', { roles: ['security'] })).status, 401);
});

test('a board on the internet asks for a database in the European Union, and does not start without it', async () => {
  const far = { BOARD_ORIGIN: 'https://board.example' };
  // The runtime here knows no such places and refuses, as Cloudflare would do with an account that may not have them.
  for (const [vars, status] of [
    [far, 503],
    [{ ...far, BOARD_DATA_IN: 'anywhere' }, 200],
  ] as const) {
    const board = await Workerd.start(vars, status);
    try {
      const text = await (await fetch(`${board.origin}/v1/info`)).text();
      assert.equal(text.includes(PlaceRefused.ANSWER), status === 503, text);
    } finally {
      await board.dispose();
    }
  }
});

test('twenty devices racing for one issue get one lease, and the losers write nothing', async () => {
  const keys = await Promise.all(Array.from({ length: 20 }, () => w.enroll()));
  assert.equal(
    (await w.send(keys[0]!, 'POST', '/v1/repositories', { owner: 'acme', name: 'r0' })).status,
    200,
  );
  const body = { roles: ['implementer'], repositories: [{ owner: 'acme', name: 'r0' }], issue: 1 };
  const before = (await w.rows()).written;
  const works = await Promise.all(keys.map((key) => claim(key, body)));
  assert.equal(works.filter(Boolean).length, 1);
  const spent = (await w.rows()).written - before;
  // Two of them only once for each project: who put the label on.
  assert.ok(spent <= 12, `the whole race wrote ${spent} rows`);
  const loser = keys[works.indexOf(null)]!;
  assert.equal(await claim(loser, body), null);
  assert.equal((await w.rows()).written - before, spent, 'an empty claim writes nothing');
});

test('a lease that expired while the object was away is refused, and the work is free again', async () => {
  const author = await w.enroll();
  await w.send(author, 'POST', '/v1/repositories', { owner: 'acme', name: 'r1' });
  const body = { roles: ['implementer'], repositories: [{ owner: 'acme', name: 'r1' }], issue: 1 };
  const work = (await claim(author, body))!;
  await w.stop();
  w.edit(`UPDATE leases SET expires_at = ${Date.now() - 1000} WHERE id = '${work.lease.id}'`);
  await w.start();
  assert.equal((await upload(author, work)).status, 410);
  const other = await w.enroll();
  const next = (await claim(other, body))!;
  assert.notEqual(next.lease.id, work.lease.id);
  assert.equal((await upload(author, work)).status, 410, 'the late result stays refused');
  assert.equal((await upload(other, next)).status, 200);
});

test('the whole path to a signed permission and a certificate works in workerd', async () => {
  const author = await w.enroll();
  await w.send(author, 'POST', '/v1/repositories', { owner: 'acme', name: 'r2' });
  const repositories = [{ owner: 'acme', name: 'r2' }];
  const work = (await claim(author, { roles: ['implementer'], repositories, issue: 1 }))!;
  assert.equal((await upload(author, work)).body.state, 'independent_review');
  // The author ran no tests, so they come first.
  for (const role of ['test_run', 'correctness', 'security'] as const) {
    const key = await w.enroll();
    const review = (await claim(key, { roles: [role], repositories, profiles: ['node-test'] }))!;
    const attestation = await signAttestation(key, review.candidate!.digest, statement(review, key));
    const path = `/v1/leases/${review.lease.id}/attestation`;
    assert.equal((await w.send(key, 'POST', path, { fence: review.lease.fence, attestation })).status, 200);
  }
  const path = `/v1/tasks/${work.task_id}`;
  const status = await w.send<TaskStatus>(author, 'GET', path);
  assert.equal(status.body.state, 'qualified');
  const early = await w.send<{ error: { says: string } }>(author, 'POST', `${path}/release`, SPONSOR);
  assert.equal(early.body.error.says, 'submissions_paused', 'a real board waits until the operator says so');
  const go = { action: 'kill_switch', work: true, releases: true };
  assert.equal((await w.send(w.operator, 'POST', '/v1/admin', go)).status, 200);
  const answer = await w.send<ReleaseResponse>(author, 'POST', `${path}/release`, SPONSOR);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { board_key } = (await w.send<{ board_key: string }>(null, 'GET', '/v1/info')).body;
  const release = await openRelease(answer.body.authorization, board_key, Date.now());
  assert.equal(release?.issue, 1);
  const evidence = await w.send<Evidence>(null, 'GET', `/v1/evidence/${status.body.candidate_digest}`);
  const { certificate } = EvidenceSchema.parse(evidence.body);
  assert.equal((await openCertificate(certificate, board_key))?.evidence_digest, release?.evidence_digest);
});

test('a pull request that exists already gets its report in workerd', async () => {
  const founder = await w.enroll();
  const repo = { owner: 'acme', name: 'p0' };
  assert.equal((await w.send(founder, 'POST', '/v1/repositories', repo)).status, 200);
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const key = await w.enroll();
    const review = (await claim(key, { roles: [role], repositories: [repo], profiles: ['node-test'] }))!;
    assert.equal(review.task.type, 'pull_request');
    const attestation = await signAttestation(key, review.candidate!.digest, statement(review, key));
    const path = `/v1/leases/${review.lease.id}/attestation`;
    assert.equal((await w.send(key, 'POST', path, { fence: review.lease.fence, attestation })).status, 200);
  }
  const { board_key } = (await w.send<{ board_key: string }>(null, 'GET', '/v1/info')).body;
  const answer = await w.send<Evidence>(null, 'GET', `/v1/checks/acme/p0/7/${'e'.repeat(40)}`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { certificate } = EvidenceSchema.parse(answer.body);
  assert.equal((await openCheckReport(certificate, board_key))?.result, 'no_objection');
});

test('nothing in workerd gets out of this computer', async () => {
  const answer = await fetch(`${w.origin}/v1/test-way-out`);
  assert.equal(await answer.text(), CLOSED);
});

test('both timers run, and the operator sees it', async () => {
  const { crons } = JSON.parse(/"triggers": (\{.*\})/.exec(await readFile(CONFIGURATION, 'utf8'))![1]!) as {
    crons: string[];
  };
  assert.equal(crons.length, 2);
  for (const cron of crons) {
    const answer = await fetch(`${w.origin}/cdn-cgi/local/scheduled?cron=${encodeURIComponent(cron)}`);
    assert.equal(answer.status, 200);
  }
  const { body } = await w.send<{ metrics: Record<string, number> }>(w.operator, 'POST', '/v1/admin', {
    action: 'metrics',
  });
  assert.equal(body.metrics.minutes_since_upkeep, 0);
  assert.equal(body.metrics.minutes_since_look_around, 0);
});

test('an older state comes back, and whoever deleted their data since then is deleted once more', async () => {
  const w = await Workerd.start();
  try {
    const [stays, leaves] = [await w.enroll(), await w.enroll()] as const;
    const admin = (body: Record<string, unknown>) =>
      w.send<Record<string, unknown>>(w.operator, 'POST', '/v1/admin', body);
    const accounts = async () => (await admin({ action: 'metrics' })).body.metrics as Record<string, number>;
    const a_minute_ago = new Date(Date.now() - 90_000).toISOString();
    const refused = await admin({ action: 'go_back', to: a_minute_ago });
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /no such state.*Nothing changed/);
    assert.equal((await accounts()).accounts, 2, 'and it answers again');

    await (await fetch(`${w.origin}/v1/test-remember`)).text();
    assert.equal((await w.send(leaves, 'DELETE', '/v1/devices/me')).status, 200);
    const late = await w.enroll();
    assert.equal((await accounts()).accounts, 2);

    const back = await admin({ action: 'go_back', to: a_minute_ago });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(back.body.left_again, 1);
    assert.equal((await accounts()).accounts, 1);
    const status = async (key: DeviceKey) =>
      (await w.send(key, 'POST', '/v1/claims', { roles: ['security'] })).status;
    assert.deepEqual([await status(leaves), await status(late)], [401, 401]);
    assert.equal(
      await status(stays),
      503,
      'connected, and the board hands out nothing until somebody has looked',
    );

    const undone = await admin({ action: 'go_back', to: 'undo' });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.deepEqual([await status(leaves), await status(late)], [401, 503]);
  } finally {
    await w.dispose();
  }
});
