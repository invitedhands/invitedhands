// Runs the tests: node tools/run-tests.mjs [--alone] [--out <folder>] [part of a path ...]
// A process needs a second or two to load our code, and most files need less than that for their tests. So several files
// share one. Each test makes its own world anyway.
// With --alone every file has a process of its own. That takes much longer, and it shows whether a file passes only
// because of something that another one left behind. --out keeps what each process said.
import { execFileSync, spawn } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

/** These change something for their whole process before they load our code. */
const NEVER_SHARED = ['packages/companion/test/cli/local-time.test.ts'];
const WINDOWS = process.platform === 'win32';
const TOGETHER = WINDOWS ? 6 : 12;
const TEST_TIMEOUT = WINDOWS ? 900_000 : 120_000;
const GROUP_MINUTES = WINDOWS ? 30 : 5;
/** Windows starts programs slowly. With a process for every processor, single steps there run out of time. */
const AT_ONCE = Math.max(2, WINDOWS ? Math.floor(availableParallelism() / 2) : availableParallelism());
const IN_MEMORY = '/dev/shm';
/** Many times what the tests ever have there. */
const ROOM = 2 ** 30;

export const testFiles = (parts = []) =>
  globSync(['packages/*/test/**/*.test.ts', 'test/**/*.test.ts'], { exclude: ['**/node_modules/**'] })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => parts.length === 0 || parts.some((part) => file.includes(part)))
    .sort();

function inGroups(files, alone) {
  const isShared = (file) => !alone && !NEVER_SHARED.includes(file);
  const shared = files.filter(isShared);
  const groups = files.filter((file) => !isShared(file)).map((file) => [file]);
  for (let from = 0; from < shared.length; from += TOGETHER) groups.push(shared.slice(from, from + TOGETHER));
  // Those in `test/` start whole programs and take longest. At the end, one processor would wait for them.
  return groups.reverse();
}

function isRunning(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    // It runs and belongs to somebody else.
    return error.code === 'EPERM';
  }
}

/** A run that was killed at once could not delete its folder, and in memory it would stay until the next start. */
function deleteLeft(place) {
  for (const name of readdirSync(place)) {
    const [, pid] = /^ih-(\d+)-/.exec(name) ?? [];
    if (!pid || isRunning(Number(pid))) continue;
    try {
      rmSync(path.join(place, name), { recursive: true, force: true });
    } catch {
      // It belongs to somebody else.
    }
  }
}

/**
 * Our program waits until each of its files is really on the disk, thousands of times in all tests. In memory there is
 * nothing to wait for. Null where that is not possible, and then the tests only take longer.
 */
function folderInMemory() {
  let folder = null;
  try {
    deleteLeft(IN_MEMORY);
    const { bavail, bsize } = statfsSync(IN_MEMORY);
    if (bavail * bsize < ROOM) return null;
    folder = mkdtempSync(path.join(IN_MEMORY, `ih-${process.pid}-`));
    // Some systems let no program start from there, and tests make programs.
    const program = path.join(folder, 'program');
    writeFileSync(program, '#!/bin/sh\n', { mode: 0o755 });
    execFileSync(program);
    return folder;
  } catch {
    if (folder) rmSync(folder, { recursive: true, force: true });
    return null;
  }
}

/** `said` is what the process printed, and `passed` how many tests are behind it. */
function runGroup(files, env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--test', '--test-isolation=none', `--test-timeout=${TEST_TIMEOUT}`, '--test-reporter=spec', ...files],
      { env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let said = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (text) => (said += text));
    child.stderr.setEncoding('utf8').on('data', (text) => (said += text));
    child.on('error', (error) => (said += String(error)));
    // If a child process leaks an open handle after a test finishes, Node's per-test timeout won't kill the process.
    const limit = setTimeout(() => {
      timedOut = true;
      said += `\n[run-tests.mjs] group timed out after ${GROUP_MINUTES} minutes: ${files.join(', ')}\n`;
      child.kill('SIGKILL');
    }, GROUP_MINUTES * 60_000);
    child.on('close', (code) => {
      clearTimeout(limit);
      const passed = Number(/^ℹ pass (\d+)$/m.exec(said)?.[1] ?? 0);
      // A test that ends the process ends those behind it too. Then the sum at the end is missing. With a process for
      // each file, Node itself would call that a success.
      resolve({ files, ok: !timedOut && code === 0 && /^ℹ fail 0$/m.test(said), passed, said });
    });
  });
}

/** Only what went wrong. All of it when the process itself broke. */
const problemsIn = ({ files, said }) =>
  said.includes('✖ failing tests:')
    ? said.slice(said.indexOf('✖ failing tests:'))
    : `${files.join('\n')}\n${said}`;

export async function runTests(files, { alone = false, out = null, onProgress = () => undefined } = {}) {
  const memory = folderInMemory();
  const temp = memory ?? mkdtempSync(path.join(tmpdir(), 'ih-'));
  const clean = () => {
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // On Windows a dying child may still hold a handle for a moment.
    }
  };
  process.once('exit', clean);
  // Otherwise the folder would stay in memory.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => process.exit(1));
  const env = {
    ...process.env,
    ...(memory ? { TMPDIR: memory } : {}),
    // Set when a test starts this, and then the processes would say everything in a form that is not for people.
    NODE_TEST_CONTEXT: undefined,
    // What Node made of our code for one process is there for the next one.
    NODE_COMPILE_CACHE: path.join(temp, 'compiled'),
  };
  if (out) mkdirSync(out, { recursive: true });
  const waiting = inGroups(files, alone).entries();
  const results = [];
  const work = async () => {
    // Each takes the next one as soon as it is free.
    for (const [number, group] of waiting) {
      const result = await runGroup(group, env);
      results.push(result);
      if (out) writeFileSync(path.join(out, `tests-${String(number).padStart(3, '0')}.out`), result.said);
      onProgress(results.reduce((sum, { passed }) => sum + passed, 0));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  clean();
  const failed = results.filter(({ ok }) => !ok);
  return {
    ok: failed.length === 0,
    passed: results.reduce((sum, { passed }) => sum + passed, 0),
    problems: failed.map(problemsIn).join('\n'),
  };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { alone: { type: 'boolean' }, out: { type: 'string' } },
  });
  const unknown = positionals.filter((part) => testFiles([part]).length === 0);
  if (unknown.length > 0) {
    // Otherwise a wrong name would run nothing and end as if everything were fine.
    console.error(`No file of tests has this in its path: ${unknown.join(', ')}`);
    process.exit(2);
  }
  const started = performance.now();
  const files = testFiles(positionals);
  const { ok, passed, problems } = await runTests(files, values);
  if (!ok) console.log(problems);
  const seconds = Math.round((performance.now() - started) / 1000);
  // Whoever reads only the last line has to see it as well.
  const bad = ok ? '' : 'NOT all, see above. ';
  console.log(`${bad}${files.length} files, ${passed} tests passed, ${seconds} s`);
  process.exitCode = ok ? 0 : 1;
}
