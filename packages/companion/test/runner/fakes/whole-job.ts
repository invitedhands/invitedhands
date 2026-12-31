import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createSimulatedAdapter } from '../../../src/adapters/index.ts';
import { createRunner, simulatedRecipeDigest } from '../../../src/runner/index.ts';
import type { RunJobOptions } from '../../../src/runner/job.ts';
import { tidyUp } from '../../../src/runner/leftovers.ts';
import type { ContainerSandbox } from '../../../src/sandbox/index.ts';
import { makeWork, NOW, type TestRepo, testConfig } from '../helpers.ts';

/**
 * This program as a process of its own, which can be stopped or killed: one whole job with the real runner and real
 * containers. Only the assistant is a script, and the project is a local folder. Tells the test what happens.
 */

export interface WholeJob {
  state_dir: string;
  repo: Pick<TestRepo, 'url' | 'commit'>;
  image: string;
  /** What the script writes into `src/value.txt`. */
  value: string;
  /** Instead of a job: what every start of the program does first. */
  only_tidy_up?: boolean;
}

/** Fails, or takes long, depending on the change. */
const TEST = 'grep -rqx slow . && sleep 25; ! grep -rqx bad .';

const say = (line: object): void => void process.stdout.write(`${JSON.stringify(line)}\n`);
const { state_dir, repo, image, value, only_tidy_up } = JSON.parse(process.argv[2]!) as WholeJob;

if (only_tidy_up) say({ said: await tidyUp({ state_dir, keep_images: false }) });
else {
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  const runner = createRunner({ state_dir });
  const sandbox = (await runner.sandbox()) as ContainerSandbox;
  const policy = { quality: { test_profile: 'custom' }, test_plan: { image, tests: [TEST] } };
  const work = await makeWork({ role: 'implementer', type: 'improvement', repo: repo as TestRepo, policy });
  const options: RunJobOptions = {
    adapter: createSimulatedAdapter(() => {
      const { status } = spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' });
      say({ during: { image: status === 0, copy: readdirSync(tmpdir()).length > 0 } });
      return { edits: { 'src/value.txt': value } };
    }),
    sandbox,
    config: testConfig(),
    now: () => NOW,
    onProgress: (progress) => say({ progress }),
    signal: stop.signal,
    attended: true,
    approved_recipes: [await simulatedRecipeDigest()],
    log_dir: '',
    rehearse_with: repo.url,
  };
  const result = await runner.run(work, options);
  // Both ways to close remove everything, although neither is told to.
  if (result.outcome !== 'finished') await sandbox.close();
  await runner.close();
  say(
    result.outcome === 'finished' ? { result: 'finished' } : { result: result.code, reason: result.reason },
  );
}
