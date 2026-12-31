import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SlowPolicies, SlowPolicy } from '../src/slow-policies.ts';
import { HOUR, MINUTE, policyText, REPO, World } from './world.ts';

/** Policy files that take longer to read than a request may last. Here the request is ended on purpose. */

const named = { repositories: [REPO], issue: 1 };
const OTHER = { owner: 'other', name: 'project' };
/** What it says does not matter. It is only too long to be read without a note. */
const LONG = `${policyText()}${'# a comment\n'.repeat(300)}`;
const message = (body: Record<string, unknown>): string => (body.error as { message: string }).message;
const notes = (w: World): number => w.count('unread_policies');

/** Cloudflare ends a request without a word, so nothing that comes after the reading happens. */
function endWhileReading(w: World): { times: number; stop: () => void } {
  const { finishPolicy } = w.store;
  const ended = { times: 0, stop: () => Object.assign(w.store, { finishPolicy }) };
  w.store.finishPolicy = () => {
    ended.times += 1;
    throw new Error('the request was ended');
  };
  return ended;
}

test('files that end a request stop one claim, and the other projects go on', async () => {
  const w = await World.create();
  w.addRepo(OTHER, policyText());
  w.addIssue(5, {}, OTHER);
  const [alice, bob, carol] = [await w.person('alice'), await w.person('bob'), await w.person('carol')];
  await w.register(alice);
  await w.register(alice, OTHER);
  w.github.repo(REPO).files['.github/ai-contributions.yml'] = LONG;
  const ended = endWhileReading(w);
  const claim = { roles: ['implementer'], repositories: [REPO], issue: 1, profiles: ['docs-only'] };
  assert.equal((await w.send(alice.key, 'POST', '/v1/claims', claim)).status, 500);
  assert.equal(ended.times, 1);
  assert.equal(notes(w), 1);

  w.now += MINUTE;
  const { work, reasons } = await w.claim(bob, ['implementer'], named);
  assert.equal(work, null);
  assert.match(reasons.join(), /^The policy files of this project take too long to read\./);
  // A push changes the commit and not the files.
  w.github.repo(REPO).head = 'b'.repeat(40);
  assert.equal((await w.claim(carol, ['implementer'])).work?.task.repository.name, OTHER.name);
  assert.equal(ended.times, 1, 'nobody read the files again');

  w.now += HOUR;
  ended.stop();
  assert.ok((await w.claim(bob, ['implementer'], named)).work, 'tried again after an hour');
  assert.equal(notes(w), 0);
});

test('an issue does not have to wait because the policy ended the request that read both', async () => {
  const w = await World.create();
  const [alice, bob] = [await w.person('alice'), await w.person('bob')];
  await w.register(alice);
  w.github.repo(REPO).files['.github/ai-contributions.yml'] = LONG;
  const ended = endWhileReading(w);
  assert.equal((await w.send(alice.key, 'POST', '/v1/claims', { roles: ['implementer'] })).status, 500);
  ended.stop();
  w.now += 5 * MINUTE;
  w.github.repo(REPO).files['.github/ai-contributions.yml'] = `${LONG}# corrected\n`;
  assert.ok((await w.claim(bob, ['implementer'], named)).work);
});

test('corrected files are read at once, and whoever registers the project sees what is wrong', async () => {
  const w = await World.create({ policy: LONG });
  const alice = await w.person('alice');
  const ended = endWhileReading(w);
  assert.equal((await w.send(alice.key, 'POST', '/v1/repositories', REPO)).status, 500);
  w.now += MINUTE;
  const refused = await w.send(alice.key, 'POST', '/v1/repositories', REPO);
  assert.equal(refused.status, 502);
  assert.match(message(refused.body), /take too long to read/);
  ended.stop();
  w.github.repo(REPO).files['.github/ai-contributions.yml'] = `${LONG}# corrected\n`;
  await w.register(alice);
});

test('work that is under way waits for such files and is not cancelled', async () => {
  const w = await World.create();
  const { task } = await w.candidate();
  const { correct } = await w.reviewers();
  w.now += 11 * MINUTE;
  w.github.repo(REPO).files['.github/ai-contributions.yml'] = LONG;
  const ended = endWhileReading(w);
  const claim = { roles: ['correctness'], repositories: [], profiles: ['docs-only'] };
  assert.equal((await w.send(correct.key, 'POST', '/v1/claims', claim)).status, 500);
  w.now += MINUTE;
  assert.match((await w.claim(correct, ['correctness'])).reasons.join(), /take too long to read/);
  assert.equal(w.state(task), 'independent_review');
  ended.stop();
  w.now += HOUR;
  assert.ok((await w.claim(correct, ['correctness'])).work, 'a comment in the policy changes no rule');
});

test('short files cost nothing, long ones one note, and a computer that measures time needs no limit', async () => {
  const log: string[] = [];
  let known = true;
  let clock = 0;
  const port = {
    startPolicy: async () => {
      log.push('start');
      return known;
    },
    finishPolicy: async () => void log.push('finish'),
  };
  const slow = new SlowPolicies(port, () => clock);
  const read = (texts: (string | null)[], ms = 0) => {
    const done = async () => {
      clock += ms;
      return 'read';
    };
    return slow.guard('a/b', texts, done);
  };
  assert.equal(await read(['a'.repeat(1024), null, 'b'.repeat(1024)]), 'read');
  assert.deepEqual(log, []);
  const long = 'a'.repeat(3000);
  await read([long]);
  await read([long]);
  assert.deepEqual(log, ['start', 'finish'], 'remembered');
  await assert.rejects(read([long, 'x'], 1500), SlowPolicy);
  assert.deepEqual(log, ['start', 'finish', 'start'], 'the note stays');
  known = false;
  await assert.rejects(read([long, 'x']), /a\/b take too long/);
});

test('people who arrive while the files are being read are not turned away', async () => {
  const w = await World.create();
  assert.equal(w.store.startPolicy('x'), true);
  w.now += 2000;
  assert.equal(w.store.startPolicy('x'), true);
  w.now += 4000;
  assert.equal(w.store.startPolicy('x'), false);
  w.store.finishPolicy('x');
  assert.equal(w.store.startPolicy('x'), true);
  w.now += 48 * HOUR;
  await w.service.maintain();
  assert.equal(notes(w), 0, 'old notes are deleted');
});
