import { FakeGitHub } from '@invitedhands/github/fake';
import { generateKey } from '@invitedhands/protocol';
import { startBoard } from '../../../packages/board/src/index.ts';

/** A local board in a process of its own, for the test that tries to end that process. Prints its address. */
const { key } = await generateKey();
const running = await startBoard({
  config: { key, operator_key: null, simulated: true, webhook_secret: null, approved_recipes: [] },
  reader: new FakeGitHub(),
  database: ':memory:',
  maintenanceMs: 0,
});
console.log(running.origin);
// The test ends this process. If the test itself was stopped, nobody would.
setTimeout(() => process.exit(), 30_000);
