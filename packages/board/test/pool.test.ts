import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RepoEntry } from '@invitedhands/protocol';
import { LIMITS } from '../src/limits.ts';
import { MINUTE, policyText, REPO, World } from './world.ts';

/** Who gets the help of people who named no project. */

const BY_LICENCE =
  'invitation: {mode: license_condition, condition: {terms: LICENSE.md, contributions_per_month: 1, applies_to: commercial use}}\n';
const ANY = { repositories: [] };

test('a project whose licence asks for help gets it from those who name it, and never from the pool', async () => {
  const w = await World.create({ policy: policyText(`${BY_LICENCE}checks: {}\n`) });
  await w.addPull(7);
  await w.register(await w.person('maintainer'));
  const ann = await w.person('ann');
  const roles = ['implementer', 'correctness', 'security'] as const;
  assert.equal((await w.claim(ann, [...roles], ANY)).work, null);
  const own = await w.mustClaim(ann, ['implementer'], { repositories: [REPO] });
  assert.equal((await w.submitCandidate(ann, own)).body.state, 'independent_review');

  // The reviews of it as well, and the check of the pull request that waits there.
  const ben = await w.person('ben');
  assert.equal((await w.claim(ben, ['correctness', 'security'], ANY)).work, null);
  w.now += LIMITS.seatWaitMs + MINUTE;
  assert.equal((await w.claim(ben, ['correctness', 'security'], ANY)).work, null);
  const review = await w.mustClaim(ben, ['correctness', 'security'], { repositories: [REPO] });
  assert.equal(review.task.repository.name, 'widgets');
  const { repositories } = (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories'))
    .body;
  assert.ok(repositories[0]!.condition, 'whoever uses it finds it in the public list');
});

test('when the licence no longer asks, the pool helps there again', async () => {
  const w = await World.create({ policy: policyText(BY_LICENCE) });
  await w.register(await w.person('maintainer'));
  const ann = await w.person('ann');
  assert.equal((await w.claim(ann, ['implementer'], ANY)).work, null);
  w.github.repo(REPO).files['.github/ai-contributions.yml'] = policyText();
  w.now += 11 * MINUTE;
  // Nobody has to say so: the list is read again like every other.
  await w.claim(ann, ['implementer'], ANY);
  await w.mustClaim(ann, ['implementer'], ANY);
});

test('one owner with many people who ask gets a part of the new work of a day, and not all of it', async () => {
  const w = await World.create();
  const maintainer = await w.person('maintainer');
  const issues = async (ref: typeof REPO, count: number) => {
    w.addRepo(ref, policyText('tasks: {types: [documentation], max_active: 20}\n'));
    for (let issue = 1; issue <= count; issue++) w.addIssue(issue, {}, ref);
    await w.register(maintainer, ref);
  };
  // One organization with twenty projects, and five small ones.
  for (let n = 0; n < 20; n++) await issues({ owner: 'huge', name: `r${n}` }, 1);
  for (let n = 0; n < 5; n++) await issues({ owner: `small-${n}`, name: 'r' }, 3);
  const { least } = LIMITS.perProjectOwner;
  const done: (typeof REPO)[] = [];
  const start = async (n: number) => {
    const { owner, name } = (await w.mustClaim(await w.person(`v${n}`), ['implementer'], ANY)).task
      .repository;
    done.push({ owner, name });
  };
  for (let n = 0; n < least + 14; n++) await start(n);

  // One small issue still waits. Whoever names a project of the large one is not held back.
  const names = Array.from({ length: 20 }, (_, n) => `r${n}`);
  const free = names.find((name) => !done.some((ref) => ref.owner === 'huge' && ref.name === name))!;
  const named = { repositories: [{ owner: 'huge', name: free }] };
  await w.mustClaim(await w.person('user'), ['implementer'], named);

  for (let n = least + 14; n < least + 18; n++) await start(n);
  const theirs = done.map(({ owner }) => owner === 'huge');
  assert.equal(theirs.slice(0, least + 15).filter(Boolean).length, least, 'all of the others had their turn');
  assert.deepEqual(theirs.slice(-3), [true, true, true], 'when nobody else waits, nothing is held back');
});
