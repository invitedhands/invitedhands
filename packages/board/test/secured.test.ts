import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Envelope,
  type Evidence,
  openRelease,
  type Predicate,
  type RepoEntry,
  ResultListSchema,
  type Role,
} from '@invitedhands/protocol';
import { hand, PLANS, start as startPlan } from './planned.ts';
import { DAY, decideAgain, HOUR, type Person, policyText, REPO, World } from './world.ts';

/** The security review by people whom the maintainer named for it, `quality.security_reviewers`. GitHub is made up. */

const start = (logins: string, more = '') =>
  World.create({ policy: policyText(`quality: {security_reviewers: [${logins}]${more}}\n`) });
const PICK = { repositories: [REPO] };
const ALL: Role[] = ['correctness', 'security', 'test_run', 'final'];
const WRONG: Partial<Predicate> = {
  verdict: 'fail',
  findings: [{ severity: 'high', category: 'injection', path: 'docs/guide.md', line: 2, summary: 'A hole.' }],
};

const gets = async (w: World, by: Person, roles = ALL, over: Record<string, unknown> = PICK) =>
  (await w.claim(by, roles, over)).work?.lease.role ?? null;
const open = async (w: World) =>
  ResultListSchema.parse((await w.send(null, 'GET', '/v1/repos/acme/widgets/results')).body).open_checks!.map(
    ({ missing, named = false }) => [missing, named],
  );
const wanted = async (w: World) => {
  const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
  const [entry] = body.repositories;
  return [entry!.reviews_wanted, entry!.final_checks_wanted];
};
const textFor = async (w: World, by: Person, task: string): Promise<string> => {
  const { status, body } = await w.release<{ authorization: Envelope }>(by, task);
  assert.equal(status, 200, JSON.stringify(body));
  return (await openRelease(body.authorization, w.keys.board.publicKey, w.now))!.body;
};

test('only whom the maintainer named gets the security review, and nothing else', async () => {
  const w = await start('Sam');
  const { author, task, digest } = await w.candidate();
  const [sam, ann, tim] = (await w.people('sam', 'ann', 'tim')) as [Person, Person, Person];
  assert.deepEqual(await wanted(w), [2, 1]);
  assert.equal(await gets(w, ann, ['security']), null);
  assert.equal(await gets(w, sam, ['correctness', 'test_run']), null, 'stays free for what only they can do');
  assert.equal(await gets(w, sam, ALL, {}), null, 'they have to name the project');

  assert.deepEqual(await open(w), [[['correctness', 'security', 'test_run'], true]]);
  const [told] = (await w.status(author, task)).checks;
  assert.deepEqual([told!.id, told!.status], ['security_review', 'missing']);

  await w.review(ann, 'correctness');
  await w.review(tim, 'test_run');
  w.now += 3 * DAY;
  assert.equal(await gets(w, await w.person('late')), null, 'also after two days');
  assert.deepEqual(await wanted(w), [0, 1], 'volunteers can do nothing here');
  assert.deepEqual(await open(w), [[['security'], true]]);

  await w.review(sam, 'security');
  assert.equal(w.state(task), 'qualified');
  assert.deepEqual(await open(w), []);
  const text = await textFor(w, author, task);
  assert.match(text, /The security review was made for `sam`, whom you named for it/i);
  assert.match(text, /- Security review: done .* for the account `sam`, whom you named for it\./);
  const { body } = await w.send<Evidence>(null, 'GET', `/v1/evidence/${digest}`);
  assert.equal((await decideAgain(body)).decision, 'qualified');
  assert.deepEqual(w.errors, []);
});

test('whoever is on both lists does the security review early and the last look at the end', async () => {
  const w = await start('sam', ', trusted_reviewers: [sam]');
  const { task } = await w.candidate();
  const [sam, ann, tim] = (await w.people('sam', 'ann', 'tim')) as [Person, Person, Person];
  await w.review(sam, 'security');
  assert.equal(await gets(w, sam), null, 'no third job, and the last look comes last');
  await w.review(ann, 'correctness');
  await w.review(tim, 'test_run');
  assert.equal(w.state(task), 'independent_review');
  assert.deepEqual(await wanted(w), [0, 1]);
  await w.review(sam, 'final');
  assert.equal(w.state(task), 'qualified');
});

test('a computer whose week is done asks only for what its person was named for', async () => {
  const w = await start('sam', ', trusted_reviewers: [maya]');
  w.addIssue(2);
  await w.addPull(7);
  await w.candidate();
  const [sam, maya, ann, tim] = (await w.people('sam', 'maya', 'ann', 'tim')) as Person[];
  const mine = { ...PICK, named: true };
  assert.equal(await gets(w, ann!, [...ALL, 'implementer'], mine), null);
  assert.equal(await gets(w, maya!, ALL, mine), null, 'not yet');
  const work = await w.mustClaim(sam!, ALL, mine);
  assert.equal(work.lease.role, 'security');
  await w.submitReview(sam!, work);
  await w.review(ann!, 'correctness');
  await w.review(tim!, 'test_run');
  assert.equal(await gets(w, maya!, ALL, mine), 'final');
});

test('they get it again after giving it back, and for every version', async () => {
  const w = await start('sam');
  const { author, task } = await w.candidate();
  const sam = await w.person('sam');
  const { lease } = await w.mustClaim(sam, ['security'], PICK);
  await w.send(sam.key, 'POST', `/v1/leases/${lease.id}/release`, { fence: lease.fence });
  await w.review(sam, 'security', WRONG);
  assert.equal(await gets(w, sam), null, 'once for each version');
  await w.restOfRound(task);
  assert.equal(w.state(task), 'changes_requested');
  const { work } = await w.nextVersion(author, 'Second');
  assert.equal(work.task_id, task);
  assert.equal(await gets(w, await w.person('eve'), ['security']), null);
  await w.review(sam, 'security');
  await w.restOfRound(task);
  assert.equal(w.state(task), 'qualified');
});

test('an objection of anybody else still counts', async () => {
  const w = await start('sam');
  const { task } = await w.candidate();
  await w.review(await w.person('sam'), 'security');
  await w.review(await w.person('ann'), 'correctness', WRONG);
  await w.restOfRound(task);
  assert.equal(w.state(task), 'changes_requested');
});

test('nobody reviews their own work, until the days are over, and then only somebody named', async () => {
  const w = await start('sam');
  const { author: sam, task } = await w.candidate(1, 'sam');
  await w.review(await w.person('ann'), 'correctness');
  await w.review(await w.person('tim'), 'test_run');
  assert.equal(await gets(w, sam), null);

  w.now += 7 * DAY + 2 * HOUR;
  assert.deepEqual(await open(w), [[['security'], true]]);
  const finish = { ...PICK, finish: { issue: 1 } };
  const label = await w.claim(await w.person('maintainer'), ALL, finish);
  assert.match(label.reasons.join(), /^This account may not finish the checks here/);
  const work = await w.mustClaim(sam, ALL, finish);
  assert.equal(work.lease.role, 'security');
  // The policy names them, so it does not matter whether they have rights in the project.
  w.github.repo(REPO).collaborators = [];
  assert.equal((await w.submitReview(sam, work)).status, 200);
  assert.equal(w.state(task), 'qualified');
  assert.match(await textFor(w, sam, task), /whose account also made the change, did the security review/);
});

test('whoever takes over the name gets nothing', async () => {
  const w = await start('rita');
  w.github.numbers.set('rita', 7);
  await w.register(await w.person('maintainer'));
  await w.candidate();
  w.github.numbers.set('rita', 8);
  assert.equal(await gets(w, await w.person('rita'), ['security']), null);
  w.github.numbers.set('rita', 7);
  assert.equal(await gets(w, await w.person('rita'), ['security']), 'security');
});

test('a plan is read by anybody', async () => {
  const w = await startPlan(policyText('quality: {security_reviewers: [sam]}\nplans: {}\n'));
  const paula = await w.person('paula');
  await hand(w, paula, await w.mustClaim(paula, ['implementer'], PLANS));
  assert.equal(await gets(w, await w.person('ann'), ['security']), 'security');
});

test('without names somebody known takes the security review, and leaves the other one to somebody new', async () => {
  for (let run = 0; run < 6; run++) {
    const w = await World.create();
    await w.candidate();
    const both: Role[] = ['correctness', 'security'];
    assert.equal(await gets(w, await w.person('ann'), both), 'security');
    assert.equal(await gets(w, await w.stranger('nina'), both), 'correctness');
  }
});
