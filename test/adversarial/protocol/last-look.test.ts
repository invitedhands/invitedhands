import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Changeset,
  type CountedAttestation,
  evaluateGate,
  type GateResult,
  type Predicate,
  type TaskEnvelope,
  taskDigest,
} from '@invitedhands/protocol';
import { BLOB, change, DAY, digest, NOW, random, type Scene, scene } from './fixtures.ts';

/**
 * The last look by people whom the maintainer trusts, and the list of who may work at all. The rules are written down
 * here a second time, in other words, and thousands of made-up reviews are compared with them.
 */

type Role = Predicate['role'];
/** Tried once with 400,000. */
const ROUNDS = Number(process.env.ROUNDS ?? 4000);
const NAMES = ['ian', 'cora', 'sam', 'tess', 'Mona', 'theo', 'eve', 'outsider'];
const ROLES: Role[] = ['implementer', 'correctness', 'security', 'test_run', 'final'];
const text: Changeset = change('docs/guide.md', ['new']);

const rules = (quality: string, list: string): string => `version: 1
enabled: true
tasks: {types: [documentation]}
checks: {}
quality: {test_profile: docs-only, ${quality}}
submission: {mode: verified_only}
${list}`;

interface World {
  at: Scene;
  /** An existing pull request. Otherwise `ian` wrote it here. */
  pull: { task: TaskEnvelope; author: string; task_digest: string } | null;
}
async function world(yaml: string, author: string | null): Promise<World> {
  const at = await scene({ type: 'documentation', yaml, changeset: text });
  if (author === null) return { at, pull: null };
  const task: TaskEnvelope = {
    ...{ ...at.task, type: 'pull_request' },
    pull_request: { head_commit: BLOB, author },
  };
  return { at, pull: { task, author, task_digest: await taskDigest(task) } };
}

function decide({ at, pull }: World, reviews: CountedAttestation[]): GateResult {
  if (!pull) return evaluateGate(at.input(reviews));
  const { task, task_digest, author } = pull;
  for (const { predicate } of reviews)
    if (predicate.task_digest !== digest) predicate.task_digest = task_digest;
  const implementer = { device_id: 'outside', owner: author, standing: 'verified' as const, revoked: false };
  return evaluateGate({ ...at.input(reviews), task, task_digest, implementer });
}

const low = (name: string): string => name.toLowerCase();

test('nothing gets through without the last look, enough different people, and people who are allowed', async () => {
  const pick = random(20261228);
  const worlds = [];
  for (const [quality, list] of [
    ['independent_reviews: 1, trusted_reviewers: [mona]', ''],
    ['independent_reviews: 1, trusted_reviewers: [Mona, Theo], final_checks: 2', ''],
    ['independent_reviews: 2, trusted_reviewers: [mona, theo]', ''],
    ['independent_reviews: 1, trusted_reviewers: [ian]', ''],
    ['independent_reviews: 1, trusted_reviewers: [ian, mona], final_checks: 2', ''],
    ['independent_reviews: 1, trusted_reviewers: [mona]', 'volunteers: {only: [Ian, sam]}'],
    ['independent_reviews: 2', 'volunteers: {only: [ian, cora, SAM]}'],
    ['independent_reviews: 3, trusted_reviewers: [mona]', 'volunteers: {only: [ian, cora, sam, tess]}'],
    ['independent_reviews: 2', 'volunteers: {only: [cora, sam]}'],
  ] as const)
    for (const author of [null, 'ian', 'mona', 'IAN']) worlds.push(await world(rules(quality, list), author));

  let [let_through, waited] = [0, 0];
  for (let round = 0; round < ROUNDS; round++) {
    const here = worlds[pick(worlds.length)]!;
    const { at, pull } = here;
    const { quality, volunteers } = at.task.policy;
    const author = low(pull?.author ?? 'ian');
    const reviews: CountedAttestation[] = pull ? [] : [at.attest('ian', 'implementer')];
    // Mostly what is needed, so that something gets through at all, and always something odd.
    const wanted: Role[] = ['security', 'correctness', 'final', 'final', 'correctness', 'security'];
    for (const role of [
      ...wanted.slice(pick(8) ? 0 : 1, 3 + pick(4)),
      ...(pick(3) ? [] : [ROLES[pick(5)]!]),
    ]) {
      const usual = { final: ['Mona', 'theo'], security: ['sam', 'tess'], correctness: ['cora', 'tess'] };
      const name = pick(12) ? (usual[role as 'final']?.[pick(2)] ?? 'ian') : NAMES[pick(NAMES.length)]!;
      const odd = pick(40);
      const serious = {
        severity: 'high' as const,
        category: 'correctness' as const,
        path: null,
        line: null,
        summary: 's',
      };
      reviews.push(
        at.attest(
          pick(4) ? name : name.toUpperCase(),
          role,
          {
            ...(odd === 1 ? { verdict: 'fail' as const } : {}),
            ...(odd === 2 ? { findings: [serious] } : {}),
            ...(odd === 3 ? { task_digest: digest } : {}),
            ...(odd === 4 ? { finished_at: NOW - 40 * DAY, started_at: NOW - 41 * DAY } : {}),
          },
          {
            ...(odd === 5 ? { candidate: digest } : {}),
            ...(odd === 6 ? { assigned_role: ROLES[pick(5)]! } : {}),
            by: { revoked: pick(30) === 0, device_id: `dev_${low(name)}_${pick(2)}` },
          },
        ),
      );
    }
    const gate = decide(here, reviews);
    if (gate.decision !== 'qualified') {
      waited++;
      continue;
    }
    let_through++;
    const { candidate_digest } = at.input([]);
    const said = reviews.filter((item) => item.candidate === candidate_digest);
    const rejects = ({ predicate }: CountedAttestation): boolean =>
      predicate.verdict === 'fail' || predicate.findings.length > 0;
    const may = (name: string): boolean =>
      !volunteers || [...volunteers.only, ...(quality.trusted_reviewers ?? [])].map(low).includes(low(name));
    const trusted = new Set((quality.trusted_reviewers ?? []).map(low).filter((name) => name !== author));
    const passed = said.filter(
      ({ predicate, assigned_role, by }) =>
        predicate.verdict === 'pass' &&
        !by.revoked &&
        predicate.task_digest !== digest &&
        predicate.role === assigned_role &&
        predicate.finished_at > NOW - 30 * DAY &&
        low(by.owner) !== author &&
        may(by.owner),
    );
    const who = (role: Role, last: boolean): Set<string> =>
      new Set(
        passed
          .filter(({ assigned_role, by }) => assigned_role === role && trusted.has(low(by.owner)) === last)
          .map(({ by }) => low(by.owner)),
      );
    const finals = who('final', true);
    const others = new Set([...who('security', false), ...who('correctness', false)]);
    const gone = (role: Role): number =>
      new Set(
        said
          .filter((item) => rejects(item) && item.by.revoked)
          .filter((item) => item.assigned_role === role || item.predicate.role === role)
          .map(({ by }) => low(by.owner)),
      ).size;
    const told = JSON.stringify({
      ...{ quality, volunteers, author, pull: pull !== null },
      reviews: reviews.map(({ by, assigned_role, predicate }) => [
        by.owner,
        by.revoked,
        assigned_role,
        predicate,
      ]),
    });
    assert.ok(finals.size + others.size >= 2, `fewer than two people: ${told}`);
    assert.ok(
      finals.size >= Math.min(quality.final_checks ?? 1, trusted.size) || !quality.trusted_reviewers,
      told,
    );
    assert.ok(
      others.size >= (trusted.size > 0 ? quality.independent_reviews : 2),
      `too few reviews: ${told}`,
    );
    assert.ok(who('security', false).size >= 1 + gone('security'), `nobody looked for safety: ${told}`);
    assert.ok(finals.size >= Math.min(gone('final') + (trusted.size > 0 ? 1 : 0), trusted.size), told);
    assert.ok(!said.some((item) => rejects(item) && !item.by.revoked), `an objection was lost: ${told}`);
    if (!pull) assert.ok(may(author), `its author is not on the list: ${told}`);
  }
  assert.ok(let_through > 500 && waited > 500, `${let_through} got through, ${waited} waited`);
});
