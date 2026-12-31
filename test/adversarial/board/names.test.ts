import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, type Envelope, generateKey, POLICY_PATH, signEnvelope } from '@invitedhands/protocol';
import { readLines, VERSION_TYPE, type VersionLine } from '@invitedhands/protocol/versions';
import { DAY, HOUR, type Person, policyText, REPO, World } from '../../../packages/board/test/world.ts';

/** Names that somebody else took over at GitHub, and the list of our own versions. Everything is made up. */

const PICK = { repositories: [REPO] };
const trusts = (logins: string): string => policyText(`quality: {trusted_reviewers: [${logins}]}\n`);
const only = (logins: string): string => policyText(`volunteers: {only: [${logins}]}\n`);
const last = async (w: World, by: Person): Promise<boolean> =>
  (await w.claim(by, ['final'], PICK)).work !== null;

/** A change that waits for its final check by Rita, whose name somebody else has by now. */
async function waitsForRita(): Promise<{ w: World; maintainer: Person; thief: Person }> {
  const w = await World.create({ policy: trusts('rita') });
  w.github.numbers.set('rita', 7);
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  await w.candidate(1);
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const by = await w.person(`by-${role.replace('_', '-')}`);
    assert.equal((await w.submitReview(by, await w.mustClaim(by, [role], PICK))).status, 200);
  }
  w.github.numbers.set('rita', 8);
  return { w, maintainer, thief: await w.person('rita') };
}

test('control: whoever took over the name of a trusted reviewer gets no final check', async () => {
  const { w, thief } = await waitsForRita();
  assert.equal(await last(w, thief), false);
});

test('taking the name out of the policy does not give the final check to whoever took it over', async () => {
  // The maintainer reads that somebody else has the name now, and does what everybody would do. The board forgets the
  // account behind the name then, and the open job ends with the policy that it was made for.
  for (const policy of [trusts('sam'), policyText('')]) {
    const { w, maintainer, thief } = await waitsForRita();
    w.github.repo(REPO).files[POLICY_PATH] = policy;
    w.now += HOUR;
    await w.register(maintainer);
    assert.equal(await last(w, thief), false, policy);
  }
});

test('the same for a name on the list of people who may work there', async () => {
  const w = await World.create({ policy: only('ann, bob') });
  w.github.numbers.set('ann', 5);
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  w.github.numbers.set('ann', 6);
  const thief = await w.person('ann');
  w.github.repo(REPO).files[POLICY_PATH] = only('bob');
  w.now += DAY;
  await w.register(maintainer);
  for (const role of ['implementer', 'correctness', 'security'] as const)
    assert.equal((await w.claim(thief, [role], PICK)).work, null, role);
});

test('somebody who sends a public line again and again does not keep the list of GitHub out', async () => {
  const [{ key: daily }, { key: paper }] = await Promise.all([generateKey(), generateKey()]);
  const keys = { daily: daily.publicKey, paper: paper.publicKey };
  const line = (version: string): Promise<Envelope> =>
    signEnvelope(
      daily,
      VERSION_TYPE,
      canonicalJson({
        ...{ form: 1, version, commit: 'c'.repeat(40), node: '24.24.0' },
        ...{ source: `sha256:${'1'.repeat(64)}`, package: `sha256:${'2'.repeat(64)}` },
      } satisfies VersionLine),
    );
  const [old, next] = [await line('1.0.0'), await line('1.1.0')];
  let list = [old];
  let meanwhile = async (): Promise<void> => undefined;
  const read = async (): Promise<string> => {
    await meanwhile();
    return JSON.stringify({ lines: list });
  };
  const w = await World.create({ service: { versions: { keys, read } } });
  await w.service.lookAround();
  list = [old, next];
  // Everybody can read this line at the board, and nobody needs a key to send it back.
  meanwhile = async () => void (await w.send(null, 'POST', '/v1/versions', { lines: [old] }));
  for (let hour = 0; hour < 3; hour++) {
    w.now += HOUR;
    await w.service.lookAround();
  }
  const { body } = await w.send<{ lines: unknown[] }>(null, 'GET', '/v1/versions');
  assert.deepEqual([...(await readLines(body.lines, keys)).versions.keys()].sort(), ['1.0.0', '1.1.0']);
});
