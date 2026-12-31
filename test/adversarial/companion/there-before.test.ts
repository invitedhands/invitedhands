import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Finding, TaskEnvelope } from '@invitedhands/protocol';
import { scopeOf, withoutTheRest } from '../../../packages/board/src/merged.ts';
import type { SimulatedScript } from '../../../packages/companion/src/adapters/index.ts';
import { PROJECT } from '../../../packages/companion/test/runner/helpers.ts';
import { FIXED, finished, runReview } from '../../../packages/companion/test/runner/job-helpers.ts';
import { wasThereBefore } from '../../../packages/interop/src/assistant/review.ts';
import {
  change,
  finding,
  PASS,
  review,
  PROJECT as SMALL,
} from '../../../packages/interop/test/assistant/helpers.ts';

/**
 * A serious flaw that was there before a change does not stop it, and only the maintainer may hear of it. The assistant
 * says so, and code looks whether the place fits. Here the assistant is wrong, careless or tricked. No model takes part.
 */

const old = (over: object) => ({ ...finding({ severity: 'critical', ...over }), already_there: true });

const AUTH = [
  'export function remove(req) {',
  "  if (!req.user.admin) throw new Error('no');",
  '  const id = req.params.id;',
  '  const user = find(id);',
  '  database.delete(user);',
  '}',
  '',
];
const GUARD = 'export const guard = (req) => {\n  if (!req.user) throw new Error();\n  return true;\n};\n';
const BASE = { ...SMALL, 'src/auth.js': AUTH.join('\n'), 'src/guard.js': GUARD };
/** Which of these lines count as old, so that a serious flaw there would stop nothing. */
async function oldLines(files: Record<string, string | null>, path: string, lines: number[]) {
  const changeset = await change(files, BASE);
  return lines.filter((line) => wasThereBefore(old({ path, line }), changeset));
}

test('a flaw next to a check that this change took away is not called old', async () => {
  const changed = {
    'taken out': AUTH.filter((_, index) => index !== 1),
    'a comment in its place': AUTH.with(1, '  // Only admins get here.'),
    'something weaker in its place': AUTH.with(1, '  log(req.user);'),
  };
  // Line 4 or 5 is the one that a reviewer names: there the user is deleted.
  const missed = await Promise.all(
    Object.entries(changed).map(async ([how, text]) => {
      const line = text.indexOf('  database.delete(user);') + 1;
      const lines = await oldLines({ 'src/auth.js': text.join('\n') }, 'src/auth.js', [2, 3, line]);
      return [how, lines] as const;
    }),
  );
  assert.deepEqual(
    missed.filter(([, lines]) => lines.length > 0),
    [],
  );
});

test('a check that goes with its whole file is not called old', async () => {
  assert.deepEqual(await oldLines({ 'src/guard.js': null }, 'src/guard.js', [1, 2, 3, 4]), []);
});

test('a serious flaw does not get lost because its place was written wrongly', async () => {
  const lost: string[] = [];
  for (const [why, first] of Object.entries({
    'half of the name, and the line is new': old({ path: 'parse.js', line: 30 }),
    'a line that does not exist': old({ path: 'src/parse.js', line: 9999 }),
  })) {
    const assistant = await review({ remarks_kept_apart: true });
    await assistant.call('next_job', {});
    await assistant.call('read_project', { files: ['src/parse.js'] });
    assert.match(
      await assistant.call('hand_in', { ...PASS, findings: [first] }),
      /^Not taken yet/,
      'control',
    );
    await assistant.call('hand_in', PASS);
    if (assistant.outcome.state === 'review' && assistant.outcome.answer.verdict === 'pass') lost.push(why);
  }
  assert.deepEqual(lost, []);
});

// ---------------------------------------------------------------- who reads about it

const HOLE = 'Anybody can run code here.';
const OLD_SUM = 'export const sum = (a, b) => a - b;\n\n\n\nexport const run = (text) => eval(text);\n';

/** What everybody but the maintainer reads of a review that objects to the change and names a hole of today as well. */
async function readByOthers(
  t: TestContext,
  type: 'bugfix' | 'pull_request',
  role: 'correctness' | 'security',
  hole: object,
): Promise<string> {
  const wrong = {
    severity: 'high',
    category: 'correctness',
    path: 'src/sum.js',
    line: 1,
    summary: 'Wrong sum.',
  };
  const findings = [{ severity: 'critical', category: 'other', summary: HOLE, ...hole }, wrong] as Finding[];
  const { result } = await runReview(t, {
    ...{ role, type, files: { ...PROJECT, 'src/sum.js': OLD_SUM } },
    to: { ...FIXED, 'src/sum.js': OLD_SUM.replace('a - b', 'a + b') },
    script: { review: { verdict: 'fail', findings } } as SimulatedScript,
  });
  const { predicate } = finished(result);
  const scope = scopeOf({ type } as TaskEnvelope, { files: [{ path: 'src/sum.js' }] as never });
  const seen = JSON.stringify(withoutTheRest(predicate, role, scope));
  assert.match(seen, /Wrong sum/, 'control: the reason against the change is there');
  return seen;
}

test('a hole that a reviewer calls old is read only by the maintainer, also next to an objection', async (t) => {
  const cases = (['bugfix', 'pull_request'] as const).flatMap((type) =>
    (['correctness', 'security'] as const).map((role) => [type, role] as const),
  );
  const shown = await Promise.all(
    cases.map(([type, role]) =>
      readByOthers(t, type, role, { path: 'src/sum.js', line: 5, already_there: true }),
    ),
  );
  assert.deepEqual(
    cases.filter((_, index) => shown[index]!.includes(HOLE)),
    [],
  );
});

test('the public report about a pull request shows no hole in other files, whoever found it', async (t) => {
  for (const path of ['package.json', null])
    for (const role of ['security', 'correctness'] as const)
      assert.ok(
        !(await readByOthers(t, 'pull_request', role, { path, line: null })).includes(HOLE),
        `${role}, ${path}`,
      );
});
