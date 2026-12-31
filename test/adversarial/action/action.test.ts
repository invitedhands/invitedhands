import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/** The GitHub Action runs one committed bundle. What it contains matters more than what the source says. */

const root = fileURLToPath(new URL('../../../', import.meta.url));

test('the committed bundle is what the source builds to', () => {
  const build = spawnSync(process.execPath, ['tools/build-action.mjs', '--check'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr.trim());
});

test('the normal checks of this project notice an outdated or edited bundle', () => {
  const checks =
    readFileSync(`${root}tools/check.mjs`, 'utf8') + readFileSync(`${root}.github/workflows/ci.yml`, 'utf8');
  assert.match(checks, /tools\/generate-schemas\.mjs/, 'control: the other generated files are checked');
  assert.match(checks, /build-action\.mjs|build:action/);
});

test('the Action asks for no permission to write and takes its key only from the workflow', () => {
  const action = readFileSync(`${root}packages/action/action.yml`, 'utf8');
  assert.match(action, /board-key:[\s\S]*?required: true/);
  assert.doesNotMatch(action, /composite|run:|shell:/);
  const readme = readFileSync(`${root}packages/action/README.md`, 'utf8');
  assert.doesNotMatch(readme, /:\s*write\b/);
  assert.match(readme, /uses: \S+@FULL_COMMIT_SHA/);
});
