import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { findProgram } from '../../src/platform/index.ts';
import { SandboxError } from '../../src/sandbox/errors.ts';
import { ContainerSandbox, IMAGES } from '../../src/sandbox/index.ts';
import { restoreEnvironment, standIn } from '../system.ts';
import { customRunner } from './docker-helpers.ts';
import { memory, tempDir } from './helpers.ts';

/** Needs Docker. When the maintainer's `prepare` cannot or may not run. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
const run = customRunner(sandbox);
after(() => sandbox.close());

const problem = (code: SandboxError['code'], message: RegExp) => (error: unknown) =>
  error instanceof SandboxError && error.code === code && message.test(error.message);

test('a failed preparation says what it asked for, and blames nobody for being slow', async () => {
  const prepared = (prepare: string, more: object = {}) =>
    run(['true'], { image: IMAGES.node, prepare: [prepare], ...more });
  await Promise.all([
    assert.rejects(
      prepared('npm install --registry=https://example.com --fetch-retries=0 is-number'),
      problem(
        'dependencies',
        /asked for example\.com:443, which is not one of the public websites for packages/,
      ),
    ),
    assert.rejects(prepared('echo it broke; exit 7'), problem('dependencies', /it broke.*exit code 7/)),
    // As long as all tests and checks together. Only the limit of the volunteer says nothing about the project.
    assert.rejects(
      prepared('sleep 60', { command_ms: 3000 }),
      problem('dependencies', /longer than its policy allows/),
    ),
    assert.rejects(prepared('sleep 60', { wall_clock_ms: 6000 }), problem('no_time', /not enough time left/)),
  ]);
});

test('without a closed network nothing is ever fetched, instead of using an open one', async (t) => {
  const real = findProgram('docker');
  const folder = tempDir(t);
  const calls = join(folder, 'calls.txt');
  standIn(
    folder,
    'docker',
    `import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');
if (args.slice(0, 2).join(' ') === 'network create') {
  console.error('not possible here');
  process.exitCode = 1;
} else {
  spawn(${JSON.stringify(real)}, args, { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 1));
}
`,
  );
  restoreEnvironment((restore) => t.after(restore));
  process.env.PATH = [folder, process.env.PATH].join(delimiter);
  const limited = new ContainerSandbox();
  const probe = await limited.probe();
  assert.deepEqual(probe.profiles, ['docs-only', 'node-test', 'python-unittest'], probe.notes.join('\n'));
  assert.match(probe.notes.join('\n'), /not possible here/);
  await assert.rejects(
    customRunner(limited)(['true'], { image: IMAGES.node, prepare: ['true'] }),
    problem('unavailable', /cannot be fetched safely here/),
  );
  await assert.rejects(
    limited.run('python-pytest', memory({ 'test_a.py': '' }), { wall_clock_ms: 20_000 }),
    problem('unavailable', /cannot be fetched safely here/),
  );
  const started = readFileSync(calls, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('run '));
  assert.ok(started.length >= 2);
  for (const line of started) assert.match(line, / --network=none /);
  assert.equal(await limited.close(), null);
});
