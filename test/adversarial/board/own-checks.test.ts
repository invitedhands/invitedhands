import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEvidence } from '@invitedhands/github';
import { EvidenceSchema, openRelease, type Predicate, type ReviewRole } from '@invitedhands/protocol';
import {
  type Candidate,
  DAY,
  HOUR,
  type Person,
  REPO,
  serious,
  World,
} from '../../../packages/board/test/world.ts';

/**
 * A thief has the account of somebody who may put labels on, here `maintainer`, and waits until the project may finish the
 * checks itself. That gets them a finished change, as it should. It must not get them one that looks as if strangers had
 * checked it, or one whose author decided what an objection is worth.
 */

const ROLES: ReviewRole[] = ['correctness', 'security', 'test_run', 'final'];
const NO: Partial<Predicate> = {
  verdict: 'fail',
  findings: [
    { severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 2, summary: 'Wrong now.' },
  ],
};
const claimOwn = (w: World, by: Person) => w.claim(by, ROLES, { repositories: [REPO], finish: { issue: 1 } });
const later = (w: World): void => {
  w.now += 7 * DAY + 2 * HOUR;
};

/** Takes one open check after the other. False when the board refuses what they say. */
async function finish(w: World, by: Person, over: () => Partial<Predicate> = () => ({})): Promise<boolean> {
  for (let round = 0; round < 6; round++) {
    const { work } = await claimOwn(w, by);
    if (!work) break;
    if ((await w.submitReview(by, work, over())).status !== 200) return false;
  }
  return true;
}

/** Nothing that a maintainer or another program reads takes this account for a volunteer. */
async function neverAVolunteer(w: World, { author, task, digest }: Candidate, untrue: RegExp): Promise<void> {
  assert.equal(w.state(task), 'qualified', 'control: it is finished');
  const { status, body } = await w.release<{ authorization: Parameters<typeof openRelease>[0] }>(
    author,
    task,
  );
  assert.equal(status, 200, JSON.stringify(body));
  const evidence = EvidenceSchema.parse((await w.send(null, 'GET', `/v1/evidence/${digest}`)).body);
  // Whoever applies the rules again, as every check of a pull request does.
  const { problems, gate } = await checkEvidence(evidence, { boardKey: null });
  assert.deepEqual(problems, [], 'control');
  const theirs = gate!.reviewers.filter(({ owner }) => owner === 'maintainer');
  assert.ok(theirs.length > 0, 'control: they did some of it');
  assert.deepEqual(
    theirs.filter(({ own }) => !own).map(({ role }) => role),
    [],
    'counted like a volunteer',
  );
  const text = (await openRelease(body.authorization, w.keys.board.publicKey, w.now))!.body;
  assert.match(text, /\*\*Checked by the project itself\.\*\*/);
  assert.doesNotMatch(text, untrue);
}

test('whoever finishes a check for the project cannot pass as a volunteer with a clock that is slow', async () => {
  const w = await World.create();
  const change = await w.candidate();
  const [vera, valentin, thief] = (await w.people('vera', 'valentin', 'maintainer')) as [
    Person,
    Person,
    Person,
  ];
  later(w);
  await w.submitReview(vera, await w.mustClaim(vera, ['security']));
  await w.submitReview(valentin, await w.mustClaim(valentin, ['test_run']));
  const slow = () => ({ started_at: w.now - 4 * HOUR, finished_at: w.now - 3 * HOUR });
  assert.equal(await finish(w, thief, slow), false, 'older than the job itself');
  assert.notEqual(w.state(change.task), 'qualified');
  // With the right time the same check counts, as what it is.
  assert.ok(await finish(w, thief));
  await neverAVolunteer(w, change, /other volunteers checked it/);
});

test('whoever reviewed before the days were over and finishes the rest afterwards is no volunteer either', async () => {
  const w = await World.create();
  const change = await w.candidate();
  const thief = await w.person('maintainer');
  await w.submitReview(thief, await w.mustClaim(thief, ['correctness']));
  later(w);
  assert.ok(await finish(w, thief));
  await neverAVolunteer(w, change, /other volunteers/);
});

const GONE = [
  (w: World, by: Person) => w.send(by.key, 'DELETE', '/v1/devices/me'),
  (w: World, by: Person) => w.admin({ action: 'revoke_owner', login: by.login }),
];

/** Two ways to have written it: the version that is there now, or the one before, which went back. */
const WRITTEN = {
  last: async (w: World) => {
    const { author, task } = await w.candidate(1, 'maintainer');
    return { thief: author, task };
  },
  before: async (w: World) => {
    const { author, task } = await w.candidate(1, 'maintainer');
    await w.sendBack(task, serious());
    await w.nextVersion(await w.person('zoe'), 'Second');
    return { thief: author, task };
  },
};

for (const [version, write] of Object.entries(WRITTEN))
  test(`whoever wrote the ${version} version cannot do the review again after the one who objected is gone`, async () => {
    for (const go of GONE) {
      const w = await World.create();
      const { thief, task } = await write(w);
      const nina = await w.stranger('nina');
      await w.submitReview(nina, await w.mustClaim(nina, ['correctness']), NO);
      await go(w, nina);
      later(w);
      await finish(w, thief);
      assert.notEqual(w.state(task), 'qualified');
      // Nothing is locked: the project belongs to somebody else, who may.
      w.github.repo(REPO).owned_by_person = true;
      await finish(w, await w.person('acme'));
      assert.equal(w.state(task), 'qualified');
    }
  });
