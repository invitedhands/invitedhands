import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { VERSIONS } from '../../src/sandbox/images.ts';
import { ContainerSandbox, IMAGES, PYTEST_REQUIREMENTS } from '../../src/sandbox/index.ts';
import { customRunner } from './docker-helpers.ts';

/** Needs Docker. Run with `node --test <this file>`. */

const sandbox = new ContainerSandbox();
after(() => sandbox.close());

test('the versions that go into a signed statement are the ones in the pinned images', async () => {
  const run = customRunner(sandbox);
  const { node, npm, python, pytest } = VERSIONS;
  for (const [image, commands] of [
    [IMAGES.node, [`node --version | grep -Fx v${node}`, `npm --version | grep -Fx ${npm}`]],
    [IMAGES.python, [`python3 --version | grep -Fx "Python ${python}"`]],
  ] as const) {
    const { commands: done, log } = await run([...commands], { image });
    assert.deepEqual(
      done.filter(({ outcome }) => outcome !== 'pass'),
      [],
      log,
    );
  }
  assert.ok(PYTEST_REQUIREMENTS.startsWith(`pytest==${pytest} `));
});
