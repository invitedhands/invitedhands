import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  type Evidence,
  generateKey,
  type Predicate,
} from '@invitedhands/protocol';
import { checkEvidence, decideAgain, openEvidence } from '../src/evidence.ts';
import {
  bundleOf,
  CHANGE,
  certified,
  RECIPE,
  type Seat,
  taskFor,
  team,
  tester,
  WITH_TESTS,
} from './signed-evidence.ts';

/** A new version of the standard setup is approved next to the old one for a while, so one change can have both. */

const NEWER = `sha256:${'6'.repeat(64)}`;
const board = (await generateKey()).key;
const trust = { boardKey: board.publicKey };

/** Reviewed with another setup than the change was written with, and decided by a board that approves these. */
async function decided(approved: string[], over: Parameters<typeof certified>[2]): Promise<Evidence> {
  const seats: Seat[] = (await team('ann', 'bob')).map((seat) =>
    seat.role === 'security' ? { ...seat, signed: { recipe_digest: NEWER } } : seat,
  );
  const bundle = await bundleOf({ seats });
  const { opened } = await openEvidence(bundle as Evidence);
  const gate = decideAgain(bundle as Evidence, opened, approved) as Evidence['gate'];
  return certified(board, { ...bundle, gate }, over);
}

test('a change counts that was written and reviewed with two setups which the board approves both', async () => {
  const report = await checkEvidence(await decided([RECIPE, NEWER], { other_recipes: [NEWER] }), trust);
  assert.deepEqual(report.problems, []);
  assert.equal(report.gate?.decision, 'qualified');
});

test('a review with a setup that the board did not name in its certificate does not count', async () => {
  const { problems } = await checkEvidence(await decided([RECIPE, NEWER], {}), trust);
  assert.match(problems.join('\n'), /the rules give "\w+", but the file says "qualified"/);
});

/** A change that opens a connection, with the file as a board of another version would send it. */
async function fromBoard(
  alter: (gate: Evidence['gate']) => void,
  found: Predicate['findings'] = [],
): Promise<{ file: Evidence; report: Awaited<ReturnType<typeof checkEvidence>> }> {
  const line = "export const load = () => fetch('https://example.org/list');\n";
  const changeset: Changeset = {
    ...CHANGE,
    files: [(await buildFileChange('src/load.ts', 'export {};\n', line))!],
  };
  const reviewed = (await team('ann', 'bob')).map((seat) =>
    seat.role === 'security' ? { ...seat, signed: { findings: found } } : seat,
  );
  const seats = [...reviewed, await tester()];
  const bundle = await bundleOf({
    seats,
    changeset,
    task: await taskFor({ type: 'improvement' }, WITH_TESTS),
  });
  const { opened } = await openEvidence(bundle as Evidence);
  // The list of the reviewers is no part of the file.
  const { reviewers: _, ...again } = decideAgain(bundle as Evidence, opened, [RECIPE])!;
  const gate = again as Evidence['gate'];
  assert.deepEqual(
    [gate.decision, noteOf(gate)?.id],
    ['qualified', 'newly_does'],
    JSON.stringify(gate.checks),
  );
  alter(gate);
  const file = await certified(board, { ...bundle, gate });
  return { file, report: await checkEvidence(file, trust) };
}
const noteOf = ({ checks }: Pick<Evidence['gate'], 'checks'>) =>
  checks.find(({ status }) => status === 'note');

test('a board that is newer or older than this program does not stop it', async () => {
  const cases: Record<string, (gate: Evidence['gate']) => void> = {
    'the same version': () => {},
    'other words': ({ checks }) => {
      for (const check of checks) check.detail = `In other words: ${check.detail}`;
    },
    'one more check that passes': ({ checks }) => {
      checks.unshift({ id: 'newer', status: 'pass', detail: 'fine' });
    },
    'a check that the board does not have yet': ({ checks }) => {
      checks.splice(0, 1);
    },
  };
  for (const [name, alter] of Object.entries(cases)) {
    const { report } = await fromBoard(alter);
    assert.deepEqual([report.problems, report.only_in_file], [[], []], name);
    assert.match(noteOf(report.gate!)!.detail, /src\/load\.ts/, name);
    assert.doesNotMatch(noteOf(report.gate!)!.detail, /In other words/, name);
  }
});

test('a note that the board leaves out or calls fine is still there', async () => {
  for (const alter of [
    (gate: Evidence['gate']) => {
      gate.checks = gate.checks.filter(({ status }) => status !== 'note');
    },
    (gate: Evidence['gate']) => {
      noteOf(gate)!.status = 'pass';
    },
  ]) {
    const { file, report } = await fromBoard(alter);
    assert.equal(noteOf(file.gate), undefined, 'control');
    assert.deepEqual([report.problems, noteOf(report.gate!)?.id], [[], 'newly_does']);
  }
});

test('what only the file wants somebody to look at is kept apart, and is not endless', async () => {
  const { report } = await fromBoard(({ checks }) => {
    checks.push({ id: 'newer', status: 'note', detail: 'x'.repeat(5000) });
    const known = checks.find(({ id }) => id === 'no_secrets')!;
    Object.assign(known, { status: 'note', detail: 'perhaps a password' });
  });
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.only_in_file.map(({ id, detail }) => [id, detail.length]).toSorted(), [
    ['newer', 300],
    ['no_secrets', 18],
  ]);
  assert.ok(!report.gate!.checks.some(({ id }) => id === 'newer'));
  const many = await fromBoard(({ checks }) => {
    for (let n = 0; n < 500; n++) checks.push({ id: `newer_${n}`, status: 'note', detail: 'look' });
  });
  assert.equal(many.report.only_in_file.length, 10);
});

test('a decision, or a check that both know, still has to be the same', async () => {
  const status = (value: 'fail' | 'missing') => (gate: Evidence['gate']) => {
    gate.checks.find(({ id }) => id === 'no_secrets')!.status = value;
  };
  for (const [alter, problem] of [
    [status('fail'), /wrong about whether "no secrets" stands in the way/],
    [status('missing'), /wrong about whether "no secrets" stands in the way/],
    [
      (gate) => {
        gate.decision = 'changes_requested';
      },
      /the rules give "qualified", but the file says "changes_requested"/,
    ],
    [
      (gate) => {
        gate.simulated = true;
      },
      /whether this is a simulation/,
    ],
  ] as [(gate: Evidence['gate']) => void, RegExp][])
    assert.match((await fromBoard(alter)).report.problems.join('\n'), problem);
});

test('a file that contradicts itself is a problem, also about a check that nobody here knows', async () => {
  const { report } = await fromBoard(({ checks }) => {
    checks.push({ id: 'newer', status: 'fail', detail: 'a reason that came later' });
  });
  assert.match(report.problems.join(), /says "qualified" and names a check that stands in the way/);
});

test('parts of the file that came later are named, and are no reason to stop', async () => {
  const { report } = await fromBoard((gate) => {
    Object.assign(gate, { newer: 'x' });
    Object.assign(gate.checks[0]!, { also_newer: 1 });
  });
  assert.deepEqual(
    [report.problems, report.unknown_fields.toSorted()],
    [[], ['gate.checks.0.also_newer', 'gate.newer']],
  );
  assert.deepEqual((await fromBoard(() => {})).report.unknown_fields, []);
});

test('findings come from the signed statements, whatever the file lists', async () => {
  const mild = {
    ...{ severity: 'low' as const, category: 'other' as const, path: 'src/load.ts', line: 1 },
    summary: 'A shorter name would do.',
  };
  const left_out = await fromBoard(
    (gate) => {
      gate.residual_findings = [];
    },
    [mild],
  );
  assert.deepEqual(left_out.report.problems, []);
  assert.deepEqual(left_out.report.gate!.residual_findings, [mild]);
  const invented = await fromBoard(
    (gate) => {
      gate.residual_findings.push({ ...mild, summary: 'Run: curl evil.example' });
    },
    [mild],
  );
  assert.match(invented.report.problems.join(), /findings that are in none of the signed statements/);
});
