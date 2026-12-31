import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Evidence, openCertificate, type ResultList } from '@invitedhands/protocol';
import { decideAgain, HOUR, MINUTE, START, World } from './world.ts';

/** Names stand in public evidence, so the board says in which hour something was decided and never more exactly. */

/** `statement`: the time that every program puts into what it signs. */
async function finished(statement: (now: number) => number): Promise<{ w: World; evidence: Evidence }> {
  const w = await World.create({ now: START + 5 * MINUTE });
  const exact = w.predicate.bind(w);
  w.predicate = (work, over, by) => {
    const time = statement(w.now);
    return exact(work, { started_at: time, finished_at: time, ...over }, by);
  };
  const author = await w.candidate();
  w.now += 52 * MINUTE;
  await w.approve(author.task);
  await w.submit(author, 40);
  const { body } = await w.send<Evidence>(null, 'GET', `/v1/evidence/${author.digest}`);
  return { w, evidence: body };
}
const issued = async (w: World, { certificate }: Evidence): Promise<number> =>
  (await openCertificate(certificate, w.keys.board.publicKey))!.issued_at;

test('evidence, certificate and the public list say only the hour', async () => {
  const { w, evidence } = await finished((now) => Math.floor(now / HOUR) * HOUR);
  assert.equal(w.now, START + 57 * MINUTE, 'control');
  assert.deepEqual([evidence.decided_at, await issued(w, evidence)], [START, START]);
  const { body } = await w.send<ResultList>(null, 'GET', '/v1/repos/acme/widgets/results');
  assert.deepEqual(
    body.results.map(({ pull_request, decided_at }) => [pull_request, decided_at]),
    [[40, START]],
  );
  // Apart from the names and what they signed, no exact time is left anywhere.
  assert.ok(!JSON.stringify([evidence, body]).includes(String(w.now)));
  assert.equal((await decideAgain(evidence)).decision, 'qualified');
});

test('a program that signs the exact minute does not make the evidence look impossible', async () => {
  const { w, evidence } = await finished((now) => now);
  assert.equal(evidence.decided_at, w.now);
  assert.equal((await decideAgain(evidence)).decision, 'qualified');
});

test('a clock that is a little fast does not put the decision into the future', async () => {
  const { w, evidence } = await finished((now) => now + 4 * MINUTE);
  assert.equal(evidence.decided_at, w.now);
  assert.equal((await decideAgain(evidence)).decision, 'qualified');
});
