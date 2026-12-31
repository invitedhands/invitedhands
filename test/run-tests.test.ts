import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';

/** What `npm run check` relies on: nothing that was not tested may look as if it had passed. */

const TOOLS = join(import.meta.dirname, '../tools');

function run(tool: string, args: string[], cwd?: string) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(TOOLS, tool), ...args], {
    cwd,
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
}

/** A project that has only these files, with one test in each. */
function project(t: TestContext, bodies: Record<string, string>): string {
  const folder = mkdtempSync(join(tmpdir(), 'run-tests-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  mkdirSync(join(folder, 'test'));
  for (const [name, body] of Object.entries(bodies))
    writeFileSync(
      join(folder, 'test', `${name}.test.ts`),
      `import { test } from 'node:test';\ntest('${name}', () => { ${body} });\n`,
    );
  return folder;
}

test('files that share a process all count, and so does what fails in one of them', (t) => {
  const good = run('run-tests.mjs', [], project(t, { one: '', two: '' }));
  assert.equal(good.status, 0, good.stdout);
  assert.match(good.stdout, /^2 files, 2 tests passed/);
  const bad = run('run-tests.mjs', [], project(t, { one: '', two: 'throw new Error("broken")' }));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /✖ two[\s\S]*broken[\s\S]*\nNOT all, see above\. 2 files, 1 tests passed/);
});

test('a test that ends the process early does not hide those behind it', (t) => {
  const folder = project(t, { one: 'process.exit(0)', two: '' });
  for (const args of [[], ['--alone']]) {
    const { status, stdout } = run('run-tests.mjs', args, folder);
    assert.equal(status, 1, args.join());
    assert.match(stdout, /one\.test\.ts/);
  }
});

test('a word that means no part and no file ends with an error', (t) => {
  const { status, stderr } = run('run-tests.mjs', ['one', 'tow'], project(t, { one: '', two: '' }));
  assert.equal(status, 2);
  assert.match(stderr, /has this in its path: tow\n$/);
  for (const words of [['--help'], ['--only', 'tset'], ['--only']]) {
    const said = run('check.mjs', words);
    assert.equal(said.status, 2, words.join(' '));
    assert.match(said.stderr, /npm run check -- --only <lint\|.*\|test>/);
  }
});
