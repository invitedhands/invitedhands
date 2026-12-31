import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { runJob } from '../../src/runner/index.ts';
import { ContainerSandbox } from '../../src/sandbox/index.ts';
import { ALPINE, customRunner, outcomes, wholeJob } from './docker-helpers.ts';
import { makeWork, memory, plainRepo, textsOf } from './helpers.ts';
import { askGate, changeOf, finished, provesFix } from './job-helpers.ts';

/** Needs Docker. The maintainer's own commands in the maintainer's own image. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = customRunner(sandbox);
after(() => sandbox.close());

test('the computer is only trusted with own commands after the probe has proven their protection', async () => {
  const probe = await sandbox.probe();
  assert.ok(probe.profiles.includes('custom'), probe.notes.join('\n'));
});

test('commands run in an image with neither Node nor Python, each on its own fresh copy', async () => {
  const commands = [
    '! command -v node && ! command -v python3 && ! command -v python',
    'test "$(cat a.txt)" = here && echo changed > a.txt && touch new.txt && echo "it says $(cat a.txt)"',
    'test "$(cat a.txt)" = here && test ! -e new.txt',
    'exit 3',
    'no-such-program',
    'touch "$HOME/x" "$XDG_CACHE_HOME.y" /tmp/z && test "$(pwd)" = /work/project',
    "printf '%s' \"a  'b'\" | grep -qx \"a  'b'\"",
    './run.sh',
  ];
  const files = { 'a.txt': 'here\n', 'run.sh': '#!/bin/sh\necho script\n' };
  const outcome = await run(commands, { files });
  // A file from a plain folder is not executable, so the last one fails like it would for the maintainer.
  const expected = ['pass', 'pass', 'pass', 'fail', 'fail', 'pass', 'pass', 'fail'];
  assert.deepEqual(outcomes(outcome), expected, outcome.log);
  assert.deepEqual(
    outcome.commands.map((entry) => entry.run),
    commands,
  );
  const { result } = outcome;
  assert.deepEqual([result.passed, result.failed, result.skipped, result.exit_code], [5, 3, 0, 1]);
  assert.deepEqual(result.failed_tests, ['exit 3', 'no-such-program', './run.sh']);
  assert.deepEqual([outcome.network, outcome.image_digest], ['none', ALPINE.split('@')[1]]);
  assert.match(outcome.log, /it says changed\n[\s\S]*Exit code 3\.[\s\S]*Exit code 127\./);
});

test('a fix is proven by a command in an image without Node and Python, and the gate accepts it', async (t) => {
  const before = { 'src/greeting.txt': 'Helo\n', 'test/greeting.txt': 'Helo\n' };
  const fixed = { 'src/greeting.txt': 'Hello\n', 'test/greeting.txt': 'Hello\n' };
  const repo = plainRepo(t, before);
  const changeset = await changeOf(repo.commit, fixed, before);
  const policy = {
    quality: { test_profile: 'custom' },
    test_plan: {
      image: ALPINE,
      tests: ['cmp src/greeting.txt test/greeting.txt'],
      checks: ['! grep -r TODO src'],
    },
  };
  const work = await makeWork({ role: 'test_run', repo, changeset, policy });
  const result = await runJob(work, await wholeJob(t, sandbox, repo));
  const { predicate } = finished(result);
  assert.equal(predicate.verdict, 'pass', predicate.summary);
  assert.deepEqual(
    predicate.test_run?.commands?.map(({ baseline, tests_only, candidate }) => [
      baseline,
      tests_only,
      candidate,
    ]),
    [
      ['pass', 'fail', 'pass'],
      ['pass', 'pass', 'pass'],
    ],
  );
  const gate = askGate(work, changeset, [predicate]);
  provesFix(gate);
});

test('the project on this computer is never changed', async () => {
  const project = memory({ 'a.txt': 'here\n' });
  await sandbox.run('custom', project, {
    wall_clock_ms: 25_000,
    plan: {
      image: ALPINE,
      prepare: [],
      commands: [{ kind: 'test', run: 'rm a.txt && touch b' }],
      command_ms: 20_000,
    },
  });
  assert.deepEqual(await textsOf(project), { 'a.txt': 'here\n' });
});
