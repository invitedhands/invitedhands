import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { repoKey } from '@invitedhands/protocol';
import { NoticeStore } from '../../../packages/companion/src/state/notices.ts';
import { ANY, helper, YES_BY_ITSELF } from '../../../packages/companion/test/cli/by-itself.ts';
import { INIT, POLICY, REPO, World } from '../../../packages/companion/test/cli/helpers.ts';
import { withGitHub } from '../../../packages/companion/test/cli/public-github.ts';

/**
 * Somebody takes over the name of a project that a helper once chose, and gets offered to this helper all the same,
 * because the helper allowed any project. The board is the real one. GitHub is made up, and gives every project a number.
 */

const NAME = repoKey(REPO);
const OTHER = { owner: 'fair', name: 'other' };

/** A helper for any project who chose one, and another project that has work as well. */
async function helping(t: TestContext) {
  const world = await World.create();
  const { person, timer } = helper(t, world, 'writer', { fetch: withGitHub(world) });
  world.addProject(OTHER, POLICY);
  const issues = (): void => {
    for (const issue of [2, 3, 4, 5]) world.addIssue(issue);
  };
  issues();
  world.addIssue(6, OTHER);
  assert.equal((await person.run([...INIT], [], false)).code, 0);
  await person.run(['projects', 'add', NAME]);
  await person.joinOnly(world, [YES_BY_ITSELF, ANY]);
  for (const project of [NAME, repoKey(OTHER)]) await person.run(['projects', 'register', project]);
  await person.run(['projects']);
  assert.ok(person.config().projects[0]!.number! > 0, 'control: the number of the project is kept');
  return {
    person,
    /** Somebody else makes a project with the same name, the same text and the same issues. */
    taken(): void {
      world.addProject(REPO, POLICY);
      world.github.repo(REPO).project_id = 9000;
      world.addIssue(1);
      issues();
    },
    /** Every start of the timer in these days: how many jobs were given back, and whether the computer stopped. */
    async days(count: number): Promise<{ offers: number; holds: boolean }> {
      world.requests.length = 0;
      for (let hour = 0; hour < count * 24; hour += 4) {
        world.now += 4 * 3_600_000;
        await timer.start();
      }
      const { hold } = new NoticeStore(person.paths).load().background;
      return { offers: world.sent('POST', '/release'), holds: hold !== null };
    },
  };
}

test('whoever took the name gets nothing done, also by a computer that helps any project', async (t) => {
  const { person, taken, days } = await helping(t);
  taken();
  const { offers } = await days(2);
  assert.ok(offers >= 3, `control: ${offers} jobs of the new owner were offered`);
  assert.deepEqual(
    person.runs.map(({ work }) => repoKey(work.task.repository)),
    [repoKey(OTHER)],
    'and only the job of the other project was done',
  );
});

test('jobs that a person does not want do not switch the computer off for the others', async (t) => {
  for (const unwanted of ['another project has the name', 'the person ignores the project']) {
    const { person, taken, days } = await helping(t);
    if (unwanted.startsWith('another')) taken();
    else await person.run(['projects', 'ignore', NAME]);
    const { offers, holds } = await days(2);
    assert.ok(offers > 0, 'control');
    assert.equal(holds, false, unwanted);
  }
});
