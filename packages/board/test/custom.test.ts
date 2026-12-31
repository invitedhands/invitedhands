import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  EvidenceSchema,
  openRelease,
  type Predicate,
  type ReleaseResponse,
  RepoListSchema,
  URI,
} from '@invitedhands/protocol';
import { decideAgain, HEAD, policyText, REPO, ranCommands, World } from './world.ts';

/** A project that describes everything in its own terms: commands, checklist, instructions, labels and titles. */

const IMAGE = `docker.io/library/golang:1.25@sha256:${'2'.repeat(64)}`;
const DOCUMENTED = 'Exported functions have a doc comment.';
const WRAPPED = 'Errors are wrapped with %w.';
const HOSTS = 'No request leaves the host list in config.go.';
const OWN = `version: 1
enabled: true
tasks: {types: [improvement], type_labels: {improvement: ["kind/cleanup"]}}
quality: {test_profile: custom}
submission: {mode: verified_only, titles: {improvement: "cleanup: {title} (#{issue})"}}
instructions: {general: "Keep functions short.", reviews: "Look at the error paths first."}
review_checklist:
  correctness: ["${DOCUMENTED}", "${WRAPPED}"]
  security: ["${HOSTS}"]
test_plan:
  image: ${IMAGE}
  prepare: [go mod download]
  tests: [go test ./...]
  checks: [golangci-lint run, govulncheck ./...]
`;
const profiles = { profiles: ['docs-only', 'custom'] };
const LABELS = { labels: ['ai-contribution-welcome', 'kind/cleanup'] };

const shorter = async (comment: string): Promise<Changeset> => ({
  schema: URI.candidate,
  baseline_commit: HEAD,
  files: [
    (await buildFileChange('slug.go', 'package slug\n', `package slug\n${comment}\nfunc Trim() {}\n`))!,
  ],
});
async function start(): Promise<World> {
  const w = await World.create({ policy: OWN });
  w.addIssue(1, LABELS);
  w.github.repo(REPO).files['slug.go'] = 'package slug\n';
  return w;
}
type Answers = NonNullable<Predicate['checklist']>;
const yes: Answers[number] = { holds: 'yes', note: 'Looked at every one.' };
const aside: Answers[number] = { holds: 'not_applicable', note: 'Nothing here returns an error.' };

test('a project with its own commands and checklist: a "no" sends the work back, and a "yes" ends as a pull request', async () => {
  const w = await start();
  const [author, ben, cleo, dan] = await w.people('author', 'ben', 'cleo', 'dan');
  await w.register(author!);
  const list = await w.send(null, 'GET', '/v1/repositories');
  const [entry] = RepoListSchema.parse(list.body).repositories;
  assert.equal(entry!.own_commands, true, 'people see this before they choose the project');
  assert.deepEqual([entry!.test_profile, entry!.types], ['custom', ['improvement']]);

  const work = await w.mustClaim(author!, ['implementer'], profiles);
  assert.equal(work.task.type, 'improvement');
  assert.equal(work.task.policy.instructions!.general, 'Keep functions short.');
  const own = { test_run: ranCommands(work.task.policy) };
  const uploaded = await w.submitCandidate(author!, work, await shorter('// trim'), own);
  assert.equal(uploaded.body.state, 'independent_review', JSON.stringify(uploaded.body));

  // The first reviewer has nothing else against the change, so it is the answer alone that stops it.
  const first = await w.mustClaim(ben!, ['correctness'], profiles);
  const no: Answers[number] = {
    holds: 'no',
    note: 'Trim is exported and its comment does not say what it does.',
  };
  assert.equal((await w.submitReview(ben!, first, { checklist: [no, aside] })).status, 200);
  const other = await w.mustClaim(cleo!, ['security'], profiles);
  assert.equal((await w.submitReview(cleo!, other, { checklist: [yes] })).status, 200);
  assert.equal(
    (await w.submitReview(dan!, await w.mustClaim(dan!, ['test_run'], profiles), own)).status,
    200,
  );
  assert.equal(w.state(work.task_id), 'changes_requested');

  const again = await w.mustClaim(author!, ['implementer'], profiles);
  assert.deepEqual([again.task_id, again.revision], [work.task_id, 1]);
  assert.match(JSON.stringify(again.feedback), /Point 1 of the checklist does not hold: Trim is exported/);
  const better = await shorter('// Trim drops leading dots.');
  assert.equal((await w.submitCandidate(author!, again, better, own)).body.state, 'independent_review');

  // The same reviewer may look at the next version.
  const second = await w.mustClaim(ben!, ['correctness'], profiles);
  assert.equal((await w.submitReview(ben!, second)).status, 422, 'no answers');
  assert.equal((await w.submitReview(ben!, second, { checklist: [yes, aside] })).status, 200);
  const secure = await w.mustClaim(cleo!, ['security'], profiles);
  assert.equal((await w.submitReview(cleo!, secure, { checklist: [yes, yes] })).status, 422, 'one too many');
  assert.equal((await w.submitReview(cleo!, secure, { checklist: [yes] })).status, 200);

  const runs = await w.mustClaim(dan!, ['test_run'], profiles);
  const good = ranCommands(runs.task.policy, { 'govulncheck ./...': ['fail', 'fail'] });
  for (const commands of [good.commands!.slice(1), good.commands!.toReversed()])
    assert.equal((await w.submitReview(dan!, runs, { test_run: { ...good, commands } })).status, 422);
  assert.equal(w.state(work.task_id), 'independent_review');
  // Something that failed before the change blames nobody, but the author saw it pass.
  assert.equal((await w.submitReview(dan!, runs, { test_run: good })).status, 200);
  assert.equal(w.state(work.task_id), 'independent_review');
  const eve = await w.person('eve');
  const third = await w.mustClaim(eve, ['test_run'], profiles);
  assert.equal((await w.submitReview(eve, third, own)).status, 200);
  assert.equal(w.state(work.task_id), 'qualified');

  const status = await w.status(author!, work.task_id);
  const { body } = await w.send(author!.key, 'GET', `/v1/evidence/${status.candidate_digest}`);
  const evidence = EvidenceSchema.parse(body);
  const answered = [
    { role: 'correctness', statement: DOCUMENTED, ...yes },
    { role: 'correctness', statement: WRAPPED, ...aside },
    { role: 'security', statement: HOSTS, ...yes },
  ];
  assert.deepEqual(evidence.gate.checklist, answered);
  assert.deepEqual((await decideAgain(body)).checklist, answered, 'anybody can work it out again');

  const { body: answer } = await w.release<ReleaseResponse>(author!, work.task_id);
  const release = (await openRelease(answer.authorization, w.keys.board.publicKey, w.now))!;
  assert.equal(release.title, 'cleanup: Fix the guide, part 1 (#1)');
  assert.match(release.body, /Your test `go test \.\/\.\.\.`: passed\./);
  assert.match(release.body, /Your checklist: 2 of 3 answers say that the statement holds/);
  assert.match(release.body, /Errors are wrapped with %w\.`, because: `Nothing here returns an error/);
  assert.deepEqual(w.errors, []);
});

test('only the seat for the test run depends on what a device can run', async () => {
  const w = await start();
  const [author, dan] = await w.people('author', 'dan');
  await w.register(author!);
  const work = await w.mustClaim(author!, ['implementer'], { profiles: [] });
  await w.submitCandidate(author!, work, await shorter('// trim'), {
    test_run: ranCommands(work.task.policy),
  });
  for (const has of [[], ['docs-only', 'npm-test']])
    for (const repositories of [[], [REPO]])
      assert.equal((await w.claim(dan!, ['test_run'], { profiles: has, repositories })).work, null, `${has}`);
  const runs = await w.mustClaim(dan!, ['test_run'], profiles);
  assert.equal(runs.task_id, work.task_id);

  const cleo = await w.person('cleo');
  const review = await w.mustClaim(cleo, ['correctness'], { profiles: [] });
  const no: Answers[number] = { holds: 'no', note: 'There is none.' };
  await w.submitReview(cleo, review, { checklist: [no, yes] });
  await w.submitReview(dan!, runs, { test_run: ranCommands(work.task.policy) });
  const eve = await w.person('eve');
  await w.submitReview(eve, await w.mustClaim(eve, ['security'], { profiles: [] }), { checklist: [yes] });
  assert.equal(w.state(work.task_id), 'changes_requested');
  assert.equal((await w.mustClaim(author!, ['implementer'], { profiles: [] })).revision, 1);
});

test('a policy that changed after the list was read is noticed before anybody starts', async () => {
  const w = await World.create({ policy: policyText() });
  const author = await w.person('author');
  await w.register(author);
  w.issue(1).labels = LABELS.labels;
  w.github.repo(REPO).files['.github/ai-contributions.yml'] = OWN;
  const { task } = await w.mustClaim(author, ['implementer']);
  assert.equal(task.policy.quality.test_profile, 'custom');
  const [row] = w.driver.exec('SELECT profile FROM tasks');
  assert.equal(row!.profile, 'custom', 'also for the seat of the test run');
});
