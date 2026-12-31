import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type CountedAttestation,
  evaluateGate,
  type GateResult,
  type Predicate,
} from '@invitedhands/protocol';
import { change, DAY, NOW, type Scene, scene } from './fixtures.ts';

/**
 * People of a project may finish the checks that no volunteer took. `ian` wrote the change, `boss` put the label on, `mona`
 * is somebody the policy trusts, `vera` and `valentin` are strangers. What they say is always "pass": the question is only
 * who may count, as what, and how often.
 */

type Role = Predicate['role'];
const FROM = NOW - DAY;
const EARLY = { started_at: FROM - 3 * 60 * 60_000, finished_at: FROM - 2 * 60 * 60_000 };

const sceneWith = (quality: string): Promise<Scene> =>
  scene({
    type: 'documentation',
    yaml: `version: 1
enabled: true
tasks: {types: [documentation]}
quality: {test_profile: docs-only, ${quality}}
submission: {mode: verified_only}
`,
    changeset: change('docs/guide.md', ['new']),
  });

function decide(at: Scene, people: string[], reviews: CountedAttestation[]): GateResult {
  const input = at.input([at.attest('ian', 'implementer'), ...reviews]);
  return evaluateGate({ ...input, task: { ...at.task, own_checks: { from: FROM, people } } });
}

const signs = (scene: Scene, name: string, role: Role, over: Partial<Predicate> = {}): CountedAttestation =>
  scene.attest(name, role, over);

/** All ways to pick up to `most` of them. */
function* picks<T>(of: readonly T[], most: number, from = 0): Generator<T[]> {
  yield [];
  if (most === 0) return;
  for (let at = from; at < of.length; at++)
    for (const rest of picks(of, most - 1, at + 1)) yield [of[at]!, ...rest];
}

test('whoever checks for the project, nothing gets through as the work of strangers or with the last look of its author', async () => {
  const roles: Role[] = ['correctness', 'security', 'final'];
  const everybody = ['ian', 'boss', 'mona', 'vera', 'valentin'].flatMap((name) =>
    roles.map((role) => [name, role] as const),
  );
  let let_through = 0;
  for (const quality of [
    'independent_reviews: 2',
    'independent_reviews: 2, trusted_reviewers: [Mona]',
    'independent_reviews: 1, trusted_reviewers: [ian]',
    'independent_reviews: 1, trusted_reviewers: [Ian, mona], final_checks: 2',
  ]) {
    const at = await sceneWith(quality);
    const trusted = (at.task.policy.quality.trusted_reviewers ?? []).map((name) => name.toLowerCase());
    for (const people of [
      ['org', 'boss'],
      ['org', 'ian'],
    ]) {
      const of_project = new Set([...people, ...trusted]);
      for (const chosen of picks(everybody, 4)) {
        const gate = decide(
          at,
          people,
          chosen.map(([name, role]) => at.attest(name, role)),
        );
        if (gate.decision !== 'qualified') continue;
        let_through++;
        const told = JSON.stringify({ quality, people, chosen, reviewers: gate.reviewers });
        for (const { owner, role, own } of gate.reviewers) {
          assert.equal(
            own === true,
            role !== 'final' && of_project.has(owner),
            `${owner} is taken for another: ${told}`,
          );
          assert.ok(owner !== 'ian' || own, `its author counts like anybody else: ${told}`);
        }
        const own = gate.reviewers.filter((one) => one.own);
        const strangers = new Set(gate.reviewers.filter((one) => !one.own).map(({ owner }) => owner));
        if (own.length === 0) assert.ok(strangers.size >= 2, `fewer than two people: ${told}`);
        const note = gate.checks.find(({ id }) => id === 'own_checks')?.detail ?? '';
        assert.equal(note !== '', own.length > 0, `it does not say who did it: ${told}`);
        if (own.some(({ owner }) => owner === 'ian'))
          assert.match(note, /ian, whose account also made the change/);

        const right = gate.reviewers.some(({ role }) => role === 'correctness');
        assert.ok(
          gate.reviewers.some(({ role }) => role === 'security'),
          `nobody looked for safety: ${told}`,
        );
        const may_be_last = trusted.filter((name) => name !== 'ian');
        const last = new Set(
          gate.reviewers
            .filter(
              ({ role }) => role === 'final' || role === 'correctness' || (role === 'security' && right),
            )
            .map(({ owner }) => owner)
            .filter((owner) => may_be_last.includes(owner)),
        );
        const needed = Math.min(at.task.policy.quality.final_checks ?? 1, may_be_last.length);
        assert.ok(last.size >= needed, `no last look by anybody else whom the maintainer trusts: ${told}`);
      }
    }
  }
  assert.ok(let_through > 100, `control: ${let_through} got through`);
});

test('a person of the project is never counted as a stranger, whatever time their computer writes down', async () => {
  const at = await sceneWith('independent_reviews: 2');
  const { reviewers, decision } = decide(
    at,
    ['org', 'boss'],
    [at.attest('boss', 'correctness', EARLY), at.attest('vera', 'security')],
  );
  assert.equal(decision, 'qualified');
  assert.equal(reviewers.find(({ owner }) => owner === 'boss')?.own, true);
});

test('an early time gets nobody what only the project may do after the days are over', async () => {
  const at = await sceneWith('independent_reviews: 2');
  const says = (name: string, over: Partial<Predicate>): GateResult['decision'] =>
    decide(at, ['boss', 'ian'], [at.attest(name, 'correctness', over), at.attest(name, 'security', over)])
      .decision;
  for (const name of ['boss', 'ian']) {
    assert.equal(says(name, {}), 'qualified', 'control: afterwards one of them may do all of it');
    assert.notEqual(says(name, EARLY), 'qualified', name);
  }
});

test('whoever wrote an earlier version counts as its author', async () => {
  const at = await sceneWith('independent_reviews: 2, trusted_reviewers: [mona]');
  const says = (writers: string[], people: string[], reviews: CountedAttestation[]): string => {
    const input = at.input([at.attest('ian', 'implementer'), ...reviews]);
    const task = { ...at.task, own_checks: { from: FROM, people } };
    return evaluateGate({ ...input, writers, task }).decision;
  };
  const strangers = [at.attest('vera', 'correctness'), at.attest('valentin', 'security')];
  const all = [...strangers, at.attest('mona', 'final')];
  assert.equal(says([], ['org'], all), 'qualified', 'control');
  assert.equal(says(['Nina'], ['org'], all), 'qualified', 'control: somebody else wrote it');
  for (const writer of ['Vera', 'valentin'])
    assert.notEqual(says([writer], ['org'], all), 'qualified', writer);
  // The last look of a writer never counts. Without anybody else on the list, there is none.
  const looks = says(['MONA'], ['org'], [at.attest('vera', 'correctness'), at.attest('mona', 'final')]);
  assert.notEqual(looks, 'qualified');

  // After the days somebody of the project may, but not where somebody objected who is gone.
  const boss = [
    at.attest('boss', 'correctness', { lease_id: 'one' }),
    at.attest('boss', 'correctness', { lease_id: 'two' }),
    at.attest('boss', 'security'),
    at.attest('mona', 'final'),
  ];
  const gone = at.attest('nina', 'correctness', { verdict: 'fail' }, { by: { revoked: true } });
  assert.equal(says(['boss'], ['org', 'boss'], boss), 'qualified', 'control');
  assert.equal(says([], ['org', 'boss'], [gone, ...boss]), 'qualified', 'control');
  assert.notEqual(says(['boss'], ['org', 'boss'], [gone, ...boss]), 'qualified');
});

test('whoever is named for the security review is one of the project, like whoever has the last look', async () => {
  const mona = await sceneWith('independent_reviews: 2, security_reviewers: [mona, eve]');
  const early = decide(
    mona,
    ['org', 'boss'],
    [signs(mona, 'mona', 'correctness', EARLY), signs(mona, 'eve', 'security', EARLY)],
  );
  const { reviewers } = early;
  assert.ok(
    early.decision !== 'qualified' || reviewers.find(({ role }) => role === 'correctness')?.own,
    'a check by somebody whom the project named passes as the work of a volunteer',
  );
  const only_me = await sceneWith('independent_reviews: 2, security_reviewers: [ian]');
  const late = decide(
    only_me,
    ['org', 'boss'],
    [signs(only_me, 'vera', 'correctness'), signs(only_me, 'ian', 'security')],
  );
  assert.equal(late.decision, 'qualified', 'nobody can ever finish it');
  assert.equal(late.reviewers.find(({ role }) => role === 'security')?.own, true);
});

test('only somebody on the list can approve the safety of a change, whatever else they are', async () => {
  const roles: Role[] = ['correctness', 'security', 'final'];
  const everybody = ['ian', 'boss', 'mona', 'eve', 'vera'].flatMap((name) =>
    roles.map((role) => [name, role] as const),
  );
  let let_through = 0;
  for (const [quality, list] of [
    ['independent_reviews: 2, security_reviewers: [Mona]', ['mona']],
    ['independent_reviews: 2, security_reviewers: [ian, mona], trusted_reviewers: [Mona]', ['ian', 'mona']],
    ['independent_reviews: 1, security_reviewers: [Eve], trusted_reviewers: [mona]', ['eve']],
    [
      'independent_reviews: 2, security_reviewers: [mona], trusted_reviewers: [mona, eve], final_checks: 2',
      ['mona'],
    ],
  ] as const) {
    const here = await sceneWith(quality);
    for (const over of [{}, EARLY])
      for (const chosen of picks(everybody, 4)) {
        const reviews = chosen.map(([name, role]) => signs(here, name, role, over));
        const gate = decide(here, ['org', 'boss', 'ian'], reviews);
        if (gate.decision !== 'qualified') continue;
        let_through++;
        const told = JSON.stringify({ quality, chosen, early: over === EARLY, reviewers: gate.reviewers });
        const safety = gate.reviewers.filter(({ role }) => role === 'security');
        assert.ok(safety.length > 0, `nobody looked for safety: ${told}`);
        for (const { owner, named, own } of safety) {
          assert.ok((list as readonly string[]).includes(owner) && named, `not on the list: ${told}`);
          assert.ok(owner !== 'ian' || (own && over !== EARLY), `its author approved it: ${told}`);
        }
        if (over === EARLY)
          assert.ok(
            new Set(gate.reviewers.map(({ owner }) => owner)).size >= 2,
            `one account alone: ${told}`,
          );
      }
  }
  assert.ok(let_through > 50, `control: ${let_through} got through`);
});

test('whoever wrote the change never decides about an objection to it, also when the one who objected is gone', async () => {
  const at = await sceneWith('independent_reviews: 2');
  const replacedBy = (name: string): GateResult['decision'] =>
    decide(
      at,
      ['boss', 'ian'],
      [
        at.attest('nina', 'correctness', { verdict: 'fail' }, { by: { revoked: true } }),
        at.attest(name, 'correctness', { lease_id: 'one' }),
        at.attest(name, 'correctness', { lease_id: 'two' }),
        at.attest(name, 'security'),
      ],
    ).decision;
  assert.equal(replacedBy('boss'), 'qualified', 'control: somebody else of the project may');
  assert.notEqual(replacedBy('ian'), 'qualified');
});
