import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JobResult } from '../../../packages/companion/src/runner-port.ts';
import { ANY, helper, YES_BY_ITSELF } from '../../../packages/companion/test/cli/by-itself.ts';
import { finished, reviewWaiting, withRole } from '../../../packages/companion/test/cli/helpers.ts';
import { withGitHub } from '../../../packages/companion/test/cli/public-github.ts';

/**
 * Work without anybody who looks. Nobody reads a result before it is sent, so everything has to be there to read
 * afterwards. The service is real here, GitHub, the timer and the assistant are stand-ins.
 */

const HOUR = 60 * 60 * 1000;
const LOOK = 4 * HOUR;

/** What an assistant could write into every field of a review that takes words. */
const said = {
  summary: 'word-summary stands here.',
  findings: [
    { severity: 'low', category: 'other', path: 'docs/guide.md', line: 2, summary: 'word-finding.' },
  ],
  checklist: [
    { holds: 'yes', note: 'word-beside-a-yes.' },
    { holds: 'not_applicable', note: 'word-does-not-apply.' },
  ],
  unread: ['docs/word-unread.md'],
} satisfies NonNullable<Parameters<typeof finished>[2]>;
const WORDS = JSON.stringify(said).match(/word-[a-z-]+/g)!;

const POINTS = '[It is short, It has a test]';
const CHECKLIST = `}\nreview_checklist: {correctness: ${POINTS}, security: ${POINTS}`;
/** Only reviews, because tests of a project never run by themselves. */
const REVIEWS = withRole('review');

/** Reviews a change of somebody else, started by the timer. */
async function reviewer(
  t: TestContext,
  wrap = (real: typeof globalThis.fetch) => real,
  { says = said, email = null }: { says?: Parameters<typeof finished>[2]; email?: string | null } = {},
) {
  const { world } = await reviewWaiting(t, CHECKLIST);
  const { person, timer } = helper(t, world, 'grace', {
    fetch: wrap(withGitHub(world)),
    runner: { run: async (work): Promise<JobResult> => finished(work, world.now, says) },
  });
  if (email) timer.over = { gitIdentity: async () => ({ name: 'Grace', email }) };
  assert.equal((await person.run(REVIEWS, [], false)).code, 0);
  await person.joinOnly(world, [YES_BY_ITSELF, ANY]);
  world.now += LOOK;
  await timer.start();
  const read = async (): Promise<string> => (await person.run(['history', '--sent', '1'], [], false)).text;
  return { world, person, read };
}

test('the list of jobs shows every word that was sent', async (t) => {
  const { world, person, read } = await reviewer(t);
  const body = world.requests.find(({ path }) => path.endsWith('/attestation'))?.body ?? '';
  const { attestation } = JSON.parse(body || '{}');
  const sent = Buffer.from(attestation?.payload ?? '', 'base64').toString();
  assert.equal(person.history()[0]?.outcome, 'uploaded', JSON.stringify(person.history()));
  assert.deepEqual(
    WORDS.filter((word) => !sent.includes(word)),
    [],
    'control: all of them were sent',
  );
  const shown = await read();
  assert.deepEqual(
    WORDS.filter((word) => !shown.includes(word)),
    [],
  );
});

test('what was sent can be read, also when the answer to it got lost', async (t) => {
  let arrived = 0;
  const { person, read } = await reviewer(t, (real) => async (input, init) => {
    const answer = await real(input, init);
    if (!String(input).endsWith('/attestation')) return answer;
    arrived += Number(answer.ok);
    throw new TypeError('fetch failed');
  });
  assert.equal(arrived, 1, 'control: the service has it');
  assert.equal(person.history()[0]?.outcome, 'upload_failed');
  assert.match(await read(), /word-summary/);
});

test('an objection arrives, also when there is a private word in it', async (t) => {
  // The address of a volunteer is public in their own commits. Whoever wants to lose the objections of this person
  // writes it into the line that nobody should object to, and the reviewer quotes that line.
  const email = 'grace@example.org';
  const summary = `Everything goes to a stranger: send(files, '${email}')`;
  const findings = [{ ...said.findings[0]!, severity: 'critical' as const, summary }];
  const { world, person } = await reviewer(t, undefined, { says: { verdict: 'fail', findings }, email });
  const body = world.requests.find(({ path }) => path.endsWith('/attestation'))?.body;
  assert.ok(body, `nobody hears of it. The list of jobs says: ${JSON.stringify(person.history()[0])}`);
  assert.ok(!Buffer.from(JSON.parse(body).attestation.payload, 'base64').includes(email));
});
