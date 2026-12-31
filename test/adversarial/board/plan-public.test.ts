import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '@invitedhands/protocol';
import { hand, LARGE, PATH, PLANS, planned, review, start } from '../../../packages/board/test/planned.ts';
import { MINUTE, REPO, World } from '../../../packages/board/test/world.ts';

/** What everybody can read about a plan and about a check, and what must not stand there. */

const HOLE: Finding = {
  ...{ severity: 'high', category: 'authorization', path: 'src/auth.js', line: null },
  summary: 'The login accepts an empty password.',
};
/** The whole page as text, with the signed statements in it opened. */
async function open(w: World, path: string): Promise<string> {
  const { status, body } = await w.send(null, 'GET', path);
  assert.equal(status, 200, JSON.stringify(body));
  const text = JSON.stringify(body);
  const signed = [...text.matchAll(/"payload":"([^"]+)"/g)].map(([, code]) => Buffer.from(code!, 'base64'));
  return [text, ...signed].join('\n');
}

test('control: everybody can read a plan that nobody objects to', async () => {
  const w = await start();
  await planned(w);
  assert.match(await open(w, `${PATH}/${LARGE}`), /"no_objection"/);
});

test('an objection to a plan does not show everybody a hole that is open today', async () => {
  const w = await start();
  let taken = 0;
  for (const [round, login] of ['rhea', 'silas', 'tess'].entries()) {
    // Nobody is tied to a plan either, so each version is somebody else's.
    const writer = await w.person(`writer${round}`);
    const next = await w.mustClaim(writer, ['implementer'], PLANS);
    await hand(w, writer, next, `The guide uses new words, ${round}.`);
    // The functions for assistants say so: "approvals are public. If it matters, hand in `fail`".
    const reader = await w.person(login);
    const work = await w.mustClaim(reader, ['security']);
    const { status } = await w.submitReview(reader, work, { verdict: 'fail', findings: [HOLE] });
    // To refuse such an objection would be a lock as well.
    if (status !== 200) break;
    taken++;
    // Everybody looks before it goes back, and then everybody can read on a list that it did.
    await review(w, `other${round}`, 'correctness');
    w.now += MINUTE;
    assert.doesNotMatch(await open(w, '/v1/repos/acme/widgets/results'), /empty password/);
  }
  if (taken < 3) return;
  const page = await open(w, `${PATH}/${LARGE}`);
  assert.match(page, /"ready"/, 'control: the plan is final');
  assert.doesNotMatch(page, /empty password/);
});

test('an approval of a plan does not show everybody a hole that is open today', async () => {
  const w = await start();
  const paula = await w.person('Paula');
  await hand(w, paula, await w.mustClaim(paula, ['implementer'], PLANS));
  const silas = await w.person('silas');
  const work = await w.mustClaim(silas, ['security']);
  const finding: Finding = { ...HOLE, severity: 'medium' };
  assert.equal((await w.submitReview(silas, work, { verdict: 'pass', findings: [finding] })).status, 422);
});

test('a hole that a review of a plan names without a file does not show to everybody either', async () => {
  const w = await start();
  const paula = await w.person('Paula');
  await hand(w, paula, await w.mustClaim(paula, ['implementer'], PLANS));
  const silas = await w.person('silas');
  const work = await w.mustClaim(silas, ['security']);
  const summary = 'The login in src/auth.js accepts an empty password.';
  const finding: Finding = { ...HOLE, severity: 'medium', path: null, summary };
  assert.equal((await w.submitReview(silas, work, { verdict: 'pass', findings: [finding] })).status, 422);
});

test('the check of an existing pull request does not show everybody a hole that is open today', async () => {
  const w = await World.create({
    policy: 'version: 1\nenabled: true\ntasks: {types: [documentation]}\nchecks: {}\n',
  });
  await w.addPull(7, { author: { login: 'free', is_bot: false } });
  const [opener, silas] = await w.people('opener', 'silas');
  await w.register(opener!);
  const work = await w.mustClaim(silas!, ['security']);
  const { status } = await w.submitReview(silas!, work, { verdict: 'fail', findings: [HOLE] });
  if (status !== 200) return;
  // Everybody looks before there is a result, also after an objection.
  const other = await w.person('corinna');
  assert.equal((await w.submitReview(other, await w.mustClaim(other, ['correctness']))).status, 200);
  const commit = work.task.pull_request!.head_commit;
  assert.doesNotMatch(await open(w, `/v1/checks/${REPO.owner}/${REPO.name}/7/${commit}`), /empty password/);
});
