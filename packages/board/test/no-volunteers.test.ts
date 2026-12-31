import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSaid, POLICY_PATH, type RepoEntry, type ResultList } from '@invitedhands/protocol';
import { MINUTE, policyText, REPO, World } from './world.ts';

/** Each part of the policy is a switch of its own, so a project can use the file without asking anybody for help. */

const NO_WORK = 'tasks: {types: []}\n';
const listed = async (w: World): Promise<RepoEntry[]> => {
  w.now += 11 * MINUTE;
  return (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body.repositories;
};
const refused = async (w: World): Promise<ResultList['refused']> =>
  (await w.send<ResultList>(null, 'GET', '/v1/repos/acme/widgets/results')).body.refused;

test('a project that wants no volunteers can register, and nobody is asked to help there', async () => {
  const w = await World.create({ policy: policyText(`${NO_WORK}watch: true\n`) });
  await w.addPull(7);
  const maintainer = await w.person('maintainer');
  const { status, body } = await w.send<RepoEntry>(maintainer.key, 'POST', '/v1/repositories', REPO);
  assert.equal(status, 200);
  const { accepting, implementations_wanted, reviews_wanted, checks_wanted } = body;
  assert.deepEqual([accepting, implementations_wanted, reviews_wanted, checks_wanted], [false, 0, 0, 0]);
  assert.deepEqual(await listed(w), []);
  const ann = await w.person('ann');
  const { calls } = w.github;
  assert.equal((await w.claim(ann, ['implementer', 'correctness', 'security'])).work, null);
  assert.equal(w.github.calls, calls, 'control: nothing of it is looked at');
  for (const over of [{}, { issue: 1 }])
    assert.equal((await w.claim(ann, ['implementer'], { repositories: [REPO], ...over })).work, null);

  // The label is there, and whoever put it there reads why nothing happens.
  const [entry, ...others] = await refused(w);
  assert.deepEqual([entry!.kind, entry!.number, entry!.again_at, others.length], ['issue', 1, null, 0]);
  assert.ok(isSaid(entry!.reason, 'work_not_asked'));

  w.github.repo(REPO).files[POLICY_PATH] = policyText();
  w.now += 11 * MINUTE;
  await w.register(maintainer);
  assert.equal((await listed(w))[0]!.implementations_wanted, 1);
  assert.deepEqual(await refused(w), []);
  await w.mustClaim(ann, ['implementer']);
});

test('a project that asks only for checks is listed, and nobody writes changes for it', async () => {
  const w = await World.create({ policy: policyText(`${NO_WORK}checks: {}\n`) });
  await w.addPull(7);
  await w.register(await w.person('maintainer'));
  const [entry] = await listed(w);
  assert.deepEqual([entry!.accepting, entry!.implementations_wanted, entry!.checks_wanted], [true, 0, 1]);
  assert.equal((await w.claim(await w.person('ann'), ['implementer'])).work, null);
  await w.mustClaim(await w.person('ben'), ['correctness']);
  assert.equal((await refused(w)).filter(({ kind }) => kind === 'issue').length, 1);
});

test('the list says how many changes wait for somebody whom the maintainer trusts', async () => {
  const w = await World.create({ policy: policyText('quality: {trusted_reviewers: [rita]}\n') });
  await w.candidate(1);
  const wanted = async () => {
    const [entry] = await listed(w);
    return [
      entry!.reviews_wanted,
      (entry as RepoEntry & { final_checks_wanted: number }).final_checks_wanted,
    ];
  };
  const [others] = await wanted();
  assert.ok(others! > 0);
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const by = await w.person(`by-${role.replace('_', '-')}`);
    const work = await w.mustClaim(by, [role], { repositories: [REPO] });
    assert.equal((await w.submitReview(by, work)).status, 200);
  }
  assert.deepEqual(await wanted(), [0, 1]);
});
