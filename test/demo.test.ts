import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/** The demo checks every step itself and fails when one ends differently. `demo.docker.ts` runs it with containers. */

const DEMO = fileURLToPath(new URL('../demo/index.ts', import.meta.url));
/** As in `npm run demo`. An older Node 24 warns that it runs TypeScript and that its database is new. */
const QUIET = '--disable-warning=ExperimentalWarning';

test('the demo tells the whole story without containers, a model or the network', async () => {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [QUIET, DEMO, '--no-containers']);
  assert.equal(stderr, '');
  assert.match(stdout, /Done\. All 11 steps ended as described\.\n$/);
});
