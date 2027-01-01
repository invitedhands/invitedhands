// Runs every fast check: formatting and lint, types, generated files, the file that volunteers may change, code that
// nothing uses, and the tests. Independent parts run side by side. `--only test` or `--only lint` narrows it. Docker
// and workerd suites are separate on purpose.
import { spawn } from 'node:child_process';
import { runTests, testFiles } from './run-tests.mjs';

// Started as scripts, because the short names in node_modules/.bin are something else on Windows.
const BIOME = 'node_modules/@biomejs/biome/bin/biome';
const TSC = 'node_modules/typescript/bin/tsc';
const tests = testFiles();

const all = [
  ['lint', process.execPath, [BIOME, 'check', '.']],
  ['types', process.execPath, [TSC, '-p', 'tsconfig.json']],
  ['schemas', process.execPath, ['tools/generate-schemas.mjs', '--check']],
  ['open', process.execPath, ['tools/check-open-file.ts']],
  ['action', process.execPath, ['tools/build-action.mjs', '--check']],
  ['unused', process.execPath, ['tools/check-unused.ts']],
];
const names = [...all.map(([name]) => name), 'test'];
const [option, only = null, ...more] = process.argv.slice(2);
// Otherwise a wrong name would check nothing and end as if everything were fine.
if (option !== undefined && (option !== '--only' || !names.includes(only) || more.length > 0)) {
  console.error(
    `How to use it: npm run check, or only one part: npm run check -- --only <${names.join('|')}>`,
  );
  process.exit(2);
}
const jobs = all.filter(([name]) => !only || name === only);

/** Each one is printed as soon as it is done, because the tests take minutes on a small computer. */
async function report(name, work) {
  const started = performance.now();
  const { ok, output } = await work;
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(8)} ${seconds}s`);
  if (!ok) console.log(output.trim());
  return ok;
}

const run = (command, args) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', (error) => resolve({ ok: false, output: String(error) }));
    child.on('close', (code) => resolve({ ok: code === 0, output }));
  });

async function test() {
  let passed = 0;
  const timer = setInterval(() => console.log(`     tests: ${passed} passed so far`), 60_000);
  const { problems, ...result } = await runTests(tests, { onProgress: (count) => (passed = count) });
  clearInterval(timer);
  console.log(`     tests: ${result.passed} passed`);
  return { ok: result.ok, output: problems };
}

const running = jobs.map(([name, command, args]) => report(name, run(command, args)));
if (!only || only === 'test') {
  console.log(`${tests.length} test files. With two processors they take about ten minutes.`);
  running.push(report('test', test()));
}
const results = await Promise.all(running);
process.exitCode = results.every(Boolean) ? 0 : 1;
