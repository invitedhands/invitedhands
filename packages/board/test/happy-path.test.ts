import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  ClaimResponseSchema,
  canonicalJson,
  checkPullRequest,
  type Evidence,
  EvidenceSchema,
  openAttestation,
  openCertificate,
  openRelease,
  type ReleaseResponse,
  ReleaseResponseSchema,
  RepoListSchema,
  sha256,
  type TaskStatus,
  TaskStatusSchema,
  URI,
} from '@invitedhands/protocol';
import { decideAgain, MINUTE, RECIPE, REPO, testRun, World } from './world.ts';

test('an approved issue becomes one authorised, recorded pull request with evidence anyone can check', async () => {
  const w = await World.create();
  const { author, task, digest, people } = await w.qualified();

  const status = await w.status(author, task);
  TaskStatusSchema.parse(status);
  assert.equal(status.state, 'qualified');
  assert.ok(status.checks.every((check) => check.status === 'pass'));

  const answer = await w.release<ReleaseResponse>(author, task);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { authorization, changeset } = ReleaseResponseSchema.parse(answer.body);
  const release = (await openRelease(authorization, w.keys.board.publicKey, w.now))!;
  assert.equal(release.candidate_digest, digest);
  assert.equal(release.submitter_device, author.key.deviceId);
  assert.equal(release.submitter_login, author.login);
  assert.equal(release.expires_at - release.issued_at, 10 * MINUTE);
  assert.equal(release.sponsor, null, 'this project asks for no person');
  assert.ok(release.body.includes(digest));

  // The evidence is public under the verification code and holds up without trusting the board.
  const evidence = await w.send<Evidence>(null, 'GET', `/v1/evidence/${digest}`);
  assert.equal(evidence.status, 200);
  assert.equal(evidence.headers.get('access-control-allow-origin'), '*');
  assert.equal(evidence.headers.get('cache-control'), 'public, max-age=300');
  const bundle = EvidenceSchema.parse(evidence.body);
  const { certificate: signed, ...rest } = evidence.body;
  assert.equal(await sha256(canonicalJson(rest)), release.evidence_digest);
  const certificate = (await openCertificate(signed, w.keys.board.publicKey))!;
  assert.equal(certificate.evidence_digest, release.evidence_digest);
  assert.equal(certificate.recipe_digest, RECIPE);
  assert.equal(certificate.submitter_login, author.login);
  assert.equal(certificate.opened_by, undefined, 'its writer opens it');
  const files = changeset.files.map(({ path, op, after }) => ({ path, op, after }));
  assert.deepEqual(certificate.files, files);
  const pull = { ...REPO, author: author.login, base_branch: 'main', commits: 1, files };
  assert.equal(checkPullRequest(certificate, pull).status, 'genuine');
  const altered = { ...pull, files: [{ ...files[0]!, after: 'f'.repeat(40) }] };
  assert.equal(checkPullRequest(certificate, altered).status, 'altered');
  assert.equal(checkPullRequest(certificate, { ...pull, base_branch: 'release' }).status, 'altered');
  assert.equal(bundle.attestations.length, 4);
  assert.deepEqual((await decideAgain(evidence.body)).checks, bundle.gate.checks);
  for (const item of bundle.attestations)
    assert.equal((await openAttestation(item.envelope, item.public_key))?.candidate, digest);
  assert.deepEqual(
    bundle.attestations.map((item) => item.owner).sort(),
    [author, people.correct, people.secure, people.tester].map((person) => person.login).sort(),
  );

  w.openPull(77, release.branch, author.login);
  const submitted = await w.send<TaskStatus>(author.key, 'POST', `/v1/tasks/${task}/submitted`, {
    pull_request: 77,
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.state, 'submitted');
  assert.equal(submitted.body.pull_request, 77);
  assert.deepEqual(w.errors, []);
});

test('a bug fix needs a named test run that proves the new test detects the bug', async () => {
  const w = await World.create({
    policy:
      'version: 1\nenabled: true\ntasks: {types: [bugfix]}\nquality: {test_profile: node-test}\nsubmission: {mode: verified_only}\n',
  });
  w.addIssue(1, { labels: ['ai-contribution-welcome', 'bug'] });
  const author = await w.person('author');
  await w.register(author);
  const profiles = { profiles: ['node-test'] };
  const work = await w.mustClaim(author, ['implementer'], profiles);
  const changeset = {
    schema: URI.candidate,
    baseline_commit: work.task.baseline.commit,
    files: [
      (await buildFileChange('src/add.js', null, 'export const add = (a, b) => a + b;\n'))!,
      (await buildFileChange('test/add.test.js', null, "test('adds', () => {});\n"))!,
    ],
  };
  assert.equal((await w.submitCandidate(author, work, changeset)).body.state, 'independent_review');
  const people = await w.reviewers();
  const ran = testRun();
  const before = { ...ran.candidate, passed: 2 };
  const failing = { ...before, exit_code: 1, failed: 1, failed_tests: ['adds'] };
  const test_run = { ...ran, baseline: before, tests_only: failing };
  const review = await w.mustClaim(people.tester, ['test_run'], profiles);
  const open = { ...test_run, sandbox: { ...ran.sandbox, kind: 'none', strength: 'none' } as const };
  assert.equal((await w.submitReview(people.tester, review, { test_run: open })).status, 422, 'no sandbox');
  assert.equal((await w.submitReview(people.tester, review, { test_run })).status, 200);
  await w.submitReview(people.correct, await w.mustClaim(people.correct, ['correctness']));
  await w.submitReview(people.secure, await w.mustClaim(people.secure, ['security']));
  assert.equal(w.state(work.task_id), 'qualified');
});

test('answers have the documented shapes', async () => {
  const w = await World.create();
  const author = await w.person('author');
  await w.register(author);
  const claim = await w.send(author.key, 'POST', '/v1/claims', { roles: ['implementer'] });
  const { work } = ClaimResponseSchema.parse(claim.body);
  const list = await w.send(null, 'GET', '/v1/repositories');
  const { repositories } = RepoListSchema.parse(list.body);
  const { project_id } = w.github.repo(REPO);
  assert.deepEqual(
    [work!.task.repository.number, repositories[0]!.number],
    [project_id, project_id],
    'whoever chose this project can see when its name belongs to another one',
  );
  assert.equal(repositories[0]!.implementations_wanted, 0, 'the only slot is taken');
  const info = await w.send(null, 'GET', '/v1/info');
  assert.deepEqual(info.body, {
    protocol: 1,
    board_key: w.keys.board.publicKey,
    accepting_work: true,
    releases_enabled: true,
    simulated: false,
    approved_recipes: [RECIPE],
  });
});
