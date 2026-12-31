import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POLICY_PATH, type Role } from '@invitedhands/protocol';
import { DAY, type Person, policyText, REPO, World } from './world.ts';

/**
 * A name in a policy means the account that had it when we first read it there. Whoever takes the name over later is
 * somebody else. GitHub is made up.
 */

const PICK = { repositories: [REPO] };
const only = (logins: string): string => policyText(`volunteers: {only: [${logins}]}\n`);
const gets = async (w: World, by: Person, roles: Role[] = ['implementer']): Promise<boolean> =>
  (await w.claim(by, roles, PICK)).work !== null;
/** What the maintainer reads. Their project has a week to be looked at again. */
const names = async (w: World, maintainer: Person): Promise<unknown> => {
  w.now += 8 * DAY;
  await w.register(maintainer);
  const { status, body } = await w.send<{ names: unknown }>(
    ...([maintainer.key, 'GET', '/v1/repos/acme/widgets/private'] as const),
  );
  assert.equal(status, 200, JSON.stringify(body));
  return body.names;
};

test('whoever takes over a name that a maintainer wrote down gets nothing, and the maintainer reads it', async () => {
  const w = await World.create({ policy: only('Ann, bob') });
  w.github.numbers.set('ann', 5);
  const ann = await w.person('ann');
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  assert.deepEqual(await names(w, maintainer), []);
  // Ann has a new name at GitHub, and somebody else took the old one.
  w.github.numbers.set('ann', 6);
  const thief = await w.person('ann');
  assert.notEqual(thief.key.deviceId, ann.key.deviceId);
  assert.equal(await gets(w, thief), false);
  assert.deepEqual(await names(w, maintainer), [{ login: 'ann', account: 'another' }]);
  assert.equal(await gets(w, thief), false, 'also after we looked again');
  assert.equal(await gets(w, await w.person('bob')), true, 'control');
});

test('a name that nobody had yet belongs to nobody, until the maintainer writes it down again', async () => {
  const w = await World.create({ policy: only('ann, typo') });
  w.github.nobody.add('typo');
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  assert.deepEqual(await names(w, maintainer), [{ login: 'typo', account: 'none' }]);
  w.github.nobody.delete('typo');
  const quick = await w.person('typo');
  assert.equal(await gets(w, quick), false);
  assert.deepEqual(await names(w, maintainer), [{ login: 'typo', account: 'another' }]);
  for (const text of [only('ann'), only('ann, typo')]) {
    w.github.repo(REPO).files[POLICY_PATH] = text;
    assert.deepEqual(await names(w, maintainer), []);
  }
  assert.equal(await gets(w, quick), true);
});

test('the same holds for the final check', async () => {
  const w = await World.create({ policy: policyText('quality: {trusted_reviewers: [rita]}\n') });
  w.github.numbers.set('rita', 7);
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  const { task } = await w.candidate(1);
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const by = await w.person(`by-${role.replace('_', '-')}`);
    const work = await w.mustClaim(by, [role], PICK);
    assert.equal((await w.submitReview(by, work)).status, 200);
  }
  w.github.numbers.set('rita', 8);
  assert.equal(await gets(w, await w.person('rita'), ['final']), false);
  w.github.numbers.set('rita', 7);
  assert.equal(await gets(w, await w.person('rita'), ['final']), true, w.state(task));
});

test('GitHub is asked about new names at once, and about all of them once a week', async () => {
  const w = await World.create({ policy: only('ann, bob') });
  const asked: string[][] = [];
  const { readAccounts } = w.github;
  w.github.readAccounts = (logins) => {
    asked.push(logins);
    return readAccounts.call(w.github, logins);
  };
  const maintainer = await w.person('maintainer');
  asked.length = 0;
  for (let day = 0; day < 6; day++) {
    await w.register(maintainer);
    w.now += DAY;
  }
  assert.deepEqual(asked, [['ann', 'bob']]);
  w.github.repo(REPO).files[POLICY_PATH] = only('ann, cat');
  await w.register(maintainer);
  assert.deepEqual(asked.slice(1), [['cat']]);
  w.now += 2 * DAY;
  await w.register(maintainer);
  assert.deepEqual(asked.slice(2), [['ann']]);
  const open = await World.create();
  await open.register(await open.person('maintainer'));
  assert.deepEqual(open.driver.exec('SELECT * FROM named'), []);
});
