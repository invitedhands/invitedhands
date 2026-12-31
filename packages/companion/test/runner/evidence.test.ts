import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type CommandResult,
  checkPath,
  commandTotals,
  isDocPath,
  isTestPath,
  objection,
  PLATFORM_PROTECTED_PATHS,
  type SuiteResult,
  staticChecks,
  TEST_PATHS,
  type TestRun,
} from '@invitedhands/protocol';
import type { CommandOutcome, Sandbox } from '../../src/contracts.ts';
import { failedAlready, hopeless, judgeSuites } from '../../src/runner/judge.ts';
import { TASK_RULES } from '../../src/runner/prompt-words.ts';
import { PROMPT_TEMPLATES } from '../../src/runner/prompts.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { NO_REPORT } from '../../src/sandbox/result.ts';
import { makeWork, PROJECT, plainRepo } from './helpers.ts';
import {
  abandoned,
  askGate,
  changeOf,
  checkOf,
  EDITS,
  FIXED,
  finished,
  run,
  runReview,
  type Setup,
} from './job-helpers.ts';

/** The runner next to the real release gate: what one accepts, the other must accept too. */

const suite = (
  passed: number,
  failed_tests: string[] = [],
  more: Partial<SuiteResult> = {},
): SuiteResult => ({
  exit_code: failed_tests.length > 0 ? 1 : 0,
  timed_out: false,
  passed,
  failed: failed_tests.length,
  skipped: 0,
  failed_tests,
  output_digest: `sha256:${'0'.repeat(64)}`,
  ...more,
});
const DEAD = suite(0, [], { exit_code: NO_REPORT });

/** Plays back prepared results: baseline, new tests only, change. */
function playback(...results: SuiteResult[]): Sandbox {
  const simulated = createSimulatedSandbox();
  let next = 0;
  return {
    probe: () => simulated.probe(),
    run: async () => ({
      result: results[next++]!,
      commands: [],
      network: 'none',
      image_digest: null,
      tool_versions: {},
      log: '',
    }),
  };
}

test('the runner and the release gate agree about every combination of results', async (t) => {
  const shapes = [
    suite(0),
    suite(1),
    suite(2),
    suite(3),
    suite(0, ['old']),
    suite(1, ['old']),
    suite(2, ['old']),
    suite(1, ['new']),
    suite(2, ['new']),
    suite(1, ['old', 'new']),
    suite(1, ['old', 'old']),
    suite(2, ['old'], { failed: 2 }),
    suite(2, ['old', 'new'], { failed: 1 }),
    suite(2, ['old'], { exit_code: 0 }),
    suite(2, [], { exit_code: 1 }),
    suite(2, [], { skipped: 1 }),
    suite(2, [], { timed_out: true, exit_code: 124 }),
    suite(1, ['new'], { timed_out: true, exit_code: 124 }),
    DEAD,
  ];
  const { result } = await runReview(t, { role: 'test_run', adapter: null });
  const { predicate } = finished(result);
  const repo = plainRepo(t, PROJECT);
  const changeset = await changeOf(repo.commit, FIXED);
  let accepted = 0;
  for (const type of ['bugfix', 'tests', 'pull_request'] as const) {
    const work = await makeWork({ role: 'test_run', repo, type, changeset });
    for (const baseline of shapes)
      for (const tests_only of type === 'bugfix' ? [null, ...shapes] : [null])
        for (const candidate of shapes) {
          const suites = { baseline, tests_only, candidate };
          const test_run: TestRun = { ...predicate.test_run!, ...suites };
          const judged = judgeSuites(type, test_run);
          const gate = askGate(work, changeset, [
            {
              ...predicate,
              task_digest: work.task_digest,
              policy_digest: work.task.policy_digest,
              verdict: 'pass',
              issue_reproduced: 'not_attempted',
              test_run,
            },
          ]);
          const proven = type !== 'bugfix' || checkOf(gate, 'regression_proof') === 'pass';
          const fine =
            proven && checkOf(gate, 'test_results') === 'pass' && checkOf(gate, 'no_objection') === 'pass';
          assert.equal(
            judged.verdict === 'pass',
            fine,
            `${type} ${JSON.stringify({ suites, judged }, null, 1)}`,
          );
          if (fine) accepted++;
        }
  }
  assert.ok(accepted > 20, `both sides said yes ${accepted} times`);
});

test('the runner and the release gate agree about every combination of command results', async (t) => {
  const outcomes = ['pass', 'fail', 'timeout'] as const;
  const plan = { tests: ['go test'], checks: ['go vet'] };
  const image = `docker.io/library/golang@sha256:${'a'.repeat(64)}`;
  const { predicate } = finished((await runReview(t, { role: 'test_run', adapter: null })).result);
  const repo = plainRepo(t, PROJECT);
  const changeset = await changeOf(repo.commit, FIXED);
  /** With `custom`, the results count the commands themselves. */
  const counted = (
    list: readonly CommandResult[],
    on: 'baseline' | 'tests_only' | 'candidate',
  ): SuiteResult => {
    const { passed, failed_tests } = commandTotals(list, on);
    return suite(passed, failed_tests);
  };
  const seen = { accepted: 0, blamed: 0, undecided: 0, hopeless: 0 };
  for (const profile of ['custom', 'node-test'] as const)
    for (const type of ['bugfix', 'improvement', 'pull_request'] as const) {
      const own = profile === 'custom' ? { ...plan, image } : { checks: ['go test', 'go vet'] };
      const policy = { quality: { test_profile: profile }, test_plan: own };
      const work = await makeWork({
        role: 'test_run',
        repo,
        type,
        changeset,
        policy: { ...policy, ...(type === 'pull_request' ? { checks: {} } : {}) },
      });
      const lines = (kind: 'test' | 'check', text: string): CommandResult[] =>
        outcomes.flatMap((baseline) =>
          (type === 'bugfix' ? outcomes : [null]).flatMap((tests_only) =>
            outcomes.map((candidate) => ({ kind, run: text, baseline, tests_only, candidate })),
          ),
        );
      for (const first of lines(profile === 'custom' ? 'test' : 'check', 'go test'))
        for (const second of lines('check', 'go vet')) {
          const commands = [first, second];
          const suites =
            profile === 'custom'
              ? {
                  baseline: counted(commands, 'baseline'),
                  tests_only: type === 'bugfix' ? counted(commands, 'tests_only') : null,
                  candidate: counted(commands, 'candidate'),
                }
              : {
                  baseline: suite(1),
                  tests_only: type === 'bugfix' ? suite(1, ['new']) : null,
                  candidate: suite(2),
                };
          const test_run: TestRun = { ...predicate.test_run!, profile, ...suites, commands };
          const judged = judgeSuites(type, test_run);
          const claim = {
            ...predicate,
            task_digest: work.task_digest,
            policy_digest: work.task.policy_digest,
            verdict: 'pass' as const,
            issue_reproduced: 'not_attempted' as const,
            test_run,
          };
          const gate = askGate(work, changeset, [claim]);
          const fine =
            (type !== 'bugfix' || checkOf(gate, 'regression_proof') === 'pass') &&
            checkOf(gate, 'test_results') === 'pass' &&
            checkOf(gate, 'no_objection') === 'pass';
          const text = `${profile} ${type} ${JSON.stringify({ commands, judged }, null, 1)}`;
          assert.equal(judged.verdict === 'pass', fine, text);
          if (hopeless(profile, type, suites.baseline, commands) !== null) {
            seen.hopeless++;
            assert.notEqual(judged.verdict, 'pass', 'an assistant would have been stopped for no reason');
          }
          // What the gate counts as an objection must never be called undecided, and the other way round nobody may
          // be blamed for a command that did not pass before either.
          if (judged.verdict === 'inconclusive') {
            assert.ok(
              !commands.some((entry) => entry.baseline === 'pass' && entry.candidate !== 'pass'),
              text,
            );
            seen.undecided++;
          } else if (judged.verdict === 'fail') seen.blamed++;
          else seen.accepted++;
        }
    }
  assert.ok(
    seen.accepted > 50 && seen.blamed > 50 && seen.undecided > 50 && seen.hopeless > 50,
    JSON.stringify(seen),
  );
});

test('a run that proves nothing is no objection to the change', async (t) => {
  // The project already had a failing test. Without a usable baseline it would look like a new failure.
  for (const [name, results] of Object.entries({
    'dead baseline': [DEAD, suite(1, ['old', 'new']), suite(2, ['old'])],
    'slow baseline': [suite(0, [], { timed_out: true }), suite(1, ['old']), suite(2, ['old'])],
    'dead candidate': [suite(1), suite(1, ['new']), DEAD],
  })) {
    const { result } = await runReview(t, {
      role: 'test_run',
      adapter: null,
      options: { sandbox: playback(...results) },
    });
    const { predicate } = finished(result);
    assert.equal(predicate.verdict, 'inconclusive', name);
    assert.equal(objection(predicate), null, name);
    assert.match(predicate.summary, /proves nothing either way/, name);
  }
});

test('tests that fail without any change give the job back with a reason of its own, and blame nobody', async (t) => {
  const nothing = suite(0, ['all', 'of them']);
  const tested = await runReview(t, {
    role: 'test_run',
    adapter: null,
    options: { sandbox: playback(nothing, nothing, suite(1, ['old'])) },
  });
  const { code, reason } = abandoned(tested.result);
  assert.equal(code, 'tests_do_not_work');
  assert.match(
    reason,
    /already fail on the unchanged project: all 2 tests fail, for example: all, of them\.$/,
  );
  const written = await run(t, { options: { sandbox: playback(nothing, nothing, suite(1, ['old'])) } });
  assert.equal(abandoned(written.result).code, 'tests_do_not_work');
  // One change can be what makes them work.
  const repaired = await runReview(t, {
    ...{ role: 'test_run', type: 'improvement', adapter: null },
    options: { sandbox: playback(nothing, suite(2)) },
  });
  assert.equal(finished(repaired.result).predicate.verdict, 'pass');
});

test('in doubt it is this computer and not the project that has the problem', () => {
  const command = (
    outcome: CommandOutcome['outcome'],
    exit_code: number | null,
    kind: CommandOutcome['kind'] = 'test',
  ): CommandOutcome => ({ kind, run: 'make test', outcome, exit_code, duration_ms: 1 });
  const none = suite(0, ['make test']);
  for (const [name, expected, ...commands] of [
    ['failed by itself', true, command('fail', 1)],
    ['is not there', true, command('fail', 127)],
    ['failed, while a check passes', true, command('fail', 2), command('pass', 0, 'check')],
    ['only checks, and all fail', true, command('fail', 1, 'check')],
    ['one passes', false, command('fail', 1), command('pass', 0)],
    ['ran out of time', false, command('timeout', null)],
    ['ran out of memory', false, command('fail', null)],
    ['another one ran out of time', false, command('fail', 1), command('timeout', null)],
    ['cannot be started on this kind of computer', false, command('fail', 126)],
    ['ended by a signal', false, command('fail', 137)],
  ] as const) {
    const seen = failedAlready('custom', { result: none, commands });
    assert.equal(seen !== null, expected, name);
    if (seen !== null) assert.match(seen, /^"make test" ended with exit code \d+$/, name);
  }
  for (const [name, result, expected] of [
    ['all fail', suite(0, ['a']), true],
    ['one passes', suite(1, ['a']), false],
    ['no test ran', suite(0), false],
    ['ended without a word about any test', suite(0, [], { exit_code: 1 }), false],
    ['ended from outside', DEAD, false],
    ['ended from outside after a failure', suite(0, ['a'], { exit_code: NO_REPORT }), false],
    ['ran out of time', suite(0, ['a'], { exit_code: 124, timed_out: true }), false],
    ['numbers that do not fit', suite(0, ['a'], { failed: 3 }), false],
  ] as const)
    for (const commands of [[], [command('fail', 1, 'check')]])
      assert.equal(failedAlready('node-test', { result, commands }) !== null, expected, name);
});

test('a run that shows a problem is an objection', async (t) => {
  const { result } = await runReview(t, {
    role: 'test_run',
    adapter: null,
    options: { sandbox: playback(suite(1), suite(1, ['new']), suite(1, ['new'])) },
  });
  const { predicate } = finished(result);
  assert.equal(predicate.verdict, 'fail');
  assert.match(objection(predicate) ?? '', /new failing tests/);
});

test('an honest implementer never objects to its own change', async (t) => {
  const doubt = { summary: 'Fixed. I doubt that the problem exists.' };
  const docs = { files: { ...PROJECT, 'README.md': 'Helo\n' }, type: 'documentation' as const };
  const cases: Record<string, Setup> = {
    'ordinary fix': { script: { edits: EDITS } },
    'doubts the problem but fixes it': { script: { edits: EDITS, implementation: doubt } },
    'only tests': {
      type: 'tests' as const,
      script: { edits: { 'test/more.test.js': "test('more', () => {});\n" } },
    },
    documentation: { ...docs, script: { edits: { 'README.md': 'Hello\n' } } },
    'old failures stay': {
      script: { edits: EDITS },
      options: { sandbox: playback(suite(1, ['old']), suite(1, ['old', 'new']), suite(2, ['old'])) },
    },
  };
  for (const [name, setup] of Object.entries(cases)) {
    const { predicate } = finished((await run(t, setup)).result);
    assert.equal(objection(predicate), null, name);
    assert.deepEqual(predicate.findings, [], name);
  }
});

test('nobody has to check documentation by running something, and a live check without isolation adds nothing', async (t) => {
  const from = { ...PROJECT, 'README.md': 'Helo\n' };
  const to = { ...PROJECT, 'README.md': 'Hello\n' };
  const repo = plainRepo(t, from);
  const changeset = await changeOf(repo.commit, to, from);
  const about = { role: 'test_run', type: 'documentation' } as const;
  // Our own program refuses such a job, so this is what another program could hand in.
  const review = { type: about.type, role: 'correctness', script: {}, files: from, to } as const;
  const { predicate } = finished((await runReview(t, review)).result);
  const test_run: TestRun = {
    ...{ profile: 'docs-only', baseline: null, tests_only: null, candidate: suite(0), tool_versions: {} },
    sandbox: { kind: 'none', strength: 'none', network: 'none', image_digest: null },
  };
  const live = { ...predicate, role: about.role, mode: 'live' as const, test_run };
  const work = await makeWork({ ...about, repo, changeset });
  for (const statements of [[], [live]]) {
    const gate = askGate(work, changeset, statements);
    assert.equal(checkOf(gate, 'independent_test_run'), 'pass');
    assert.equal(checkOf(gate, 'test_results'), undefined);
  }
});

test('what the prompts say about weakened tests is what the automatic checks do', async (t) => {
  const { task } = await makeWork({ role: 'implementer', repo: plainRepo(t, PROJECT) });
  const check = '  assert.equal(sum(5, 0), 5);\n';
  const before = `test('adds zero', () => {\n${check}});\n`;
  const statusOf = async (after: string | null): Promise<string> => {
    const file = await buildFileChange('test/zero.test.js', before, after);
    const checks = staticChecks(task.policy, 'bugfix', {
      schema: 'urn:invitedhands:candidate:v1',
      baseline_commit: task.baseline.commit,
      files: [file!],
    });
    return checks.find(({ id }) => id === 'no_test_weakening')!.status;
  };
  const cases: Record<string, (string | null)[]> = {
    // A test that is deleted, renamed or marked as skipped, or that disappears in a comment.
    fail: [
      null,
      before.replace('adds zero', 'adds'),
      before.replace('test(', 'test.skip('),
      before.replace(check, `  /*\n${check}  */\n`),
    ],
    // Only the plainest of the tests that still run and no longer check anything.
    note: [
      before.replace(check, `  return;\n${check}`),
      before.replace(check, `  return Promise.resolve();\n${check}`),
      before.replace(check, `  if (false) ${check.trim()}\n`),
      before.replace(check, `  try {\n  ${check}  } catch {}\n`),
    ],
    // What only a reader finds. When a check learns one of these, the prompts have to be read again.
    pass: [
      before.replace(check, ''),
      before.replace(check, '  assert.ok(true);\n'),
      before.replace('0), 5)', '0), 6)'),
      before.replace(check, `  if (sum === 5) ${check.trim()}\n`),
      before.replace(check, `  try {\n  ${check}  } catch (error) {\n    console.log(error);\n  }\n`),
    ],
  };
  for (const [status, changed] of Object.entries(cases))
    for (const after of changed) assert.equal(await statusOf(after), status, after ?? 'deleted');
});

test('the prompts name exactly the files that the automatic checks accept and reject', async (t) => {
  const { task } = await makeWork({ role: 'implementer', repo: plainRepo(t, PROJECT) });
  for (const glob of PLATFORM_PROTECTED_PATHS)
    assert.ok(
      PROMPT_TEMPLATES.implementer.includes(`"${glob.replace('**/', '').replace(/\/\*\*$/, '')}"`),
      glob,
    );
  for (const path of [
    '.npmrc',
    'a/jest.config.js',
    'Makefile',
    '.github/x.yml',
    'a/vendor/b.js',
    'conftest.py',
  ])
    assert.equal(checkPath(task.policy, path).allowed, false, path);
  for (const glob of TEST_PATHS)
    for (const type of ['bugfix', 'tests'] as const) assert.ok(TASK_RULES[type].includes(`"${glob}"`), glob);
  assert.ok(isTestPath('test/a.js'));
  // The documentation patterns are not exported, so the sentence is checked against samples.
  assert.match(
    TASK_RULES.documentation,
    /\.md, \.rst and \.adoc files, and \.txt files inside a docs\/ or doc\/ folder/,
  );
  for (const path of ['a.md', 'x/a.rst', 'a.adoc', 'docs/a.txt', 'x/doc/a.txt'])
    assert.ok(isDocPath(path), path);
  for (const path of ['a.txt', 'docs/a.mdx', 'docs/a.py', 'a.html'])
    assert.equal(isDocPath(path), false, path);
});
