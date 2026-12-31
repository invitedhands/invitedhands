import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RepoEntry } from '@invitedhands/protocol';
import { MINUTE, REPO, World } from './world.ts';

const entry = async (w: World): Promise<RepoEntry> =>
  (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body.repositories[0]!;

/** Issue 1 and the others up to this number belong to somebody. */
function assigned(w: World, last: number): void {
  w.issue(1).assignees = ['dana'];
  for (let number = 2; number <= last; number++) w.addIssue(number, { assignees: ['dana'] });
}

test('a new issue is offered at the first ask, however many older ones belong to somebody', async () => {
  for (const older of [1, 20, 99]) {
    const w = await World.create();
    assigned(w, older);
    w.addIssue(older + 1);
    const alice = await w.person('alice');
    await w.register(alice);
    const work = await w.mustClaim(alice, ['implementer']);
    assert.equal(work.task.issue.number, older + 1, `behind ${older}`);
  }
});

test('when all issues belong to somebody, computers go on asking, and the maintainer reads why nobody gets them', async () => {
  const w = await World.create();
  assigned(w, 3);
  const alice = await w.person('alice');
  await w.register(alice);
  assert.equal((await w.claim(alice, ['implementer'])).work, null);
  assert.equal((await entry(w)).implementations_wanted, 1, 'the public list says where to ask');
  const list = await w.send<{ waiting: { number: number }[] }>(null, 'GET', '/v1/repos/acme/widgets/results');
  assert.ok(JSON.stringify(list.body).includes('assigned'), JSON.stringify(list.body));
  w.issue(2).assignees = [];
  w.now += 31 * MINUTE;
  const work = await w.mustClaim(alice, ['implementer']);
  assert.equal(work.task.issue.number, 2, 'as soon as it is free again');
});

test('an issue that is free is taken before those of another project that belong to somebody', async () => {
  const w = await World.create();
  assigned(w, 15);
  const other = { owner: 'other', name: 'tools' };
  w.addRepo(other, w.github.repo(REPO).files['.github/ai-contributions.yml']!);
  w.addIssue(5, {}, other);
  const alice = await w.person('alice');
  await w.register(alice);
  await w.send(alice.key, 'POST', '/v1/repositories', other);
  w.github.calls = 0;
  const work = await w.mustClaim(alice, ['implementer']);
  assert.deepEqual([work.task.repository.owner, work.task.issue.number], ['other', 5]);
});
