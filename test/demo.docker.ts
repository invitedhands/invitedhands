import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const DEMO = fileURLToPath(new URL('../demo/index.ts', import.meta.url));

test('the demo tells the whole story with tests in real containers', async () => {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [
    '--disable-warning=ExperimentalWarning',
    DEMO,
    '--containers',
  ]);
  assert.equal(stderr, '');
  assert.match(
    stdout,
    /isolated with (?:docker|podman), no network\) for the account `dan-example`: 3 passed/,
  );
  assert.match(stdout, /Done\. All 11 steps ended as described\.\n$/);
});
