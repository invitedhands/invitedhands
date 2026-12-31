import { type DeviceKey, TEST_PROFILES } from '@invitedhands/protocol';
import { nodeDriver } from '../src/node-driver.ts';
import { fill, type Size } from '../test/scale.ts';
import { Workerd } from '../test/workerd.ts';
import { median } from './meter.ts';

/**
 * What one request costs when many projects take part: rows read and written in workerd, and CPU time of the Worker
 * and the Durable Object together, without what an unknown address costs. Run it with
 * `npm run measure:scale -w packages/board`, or with three numbers behind it: projects, open tasks, and
 * changes in progress in the busiest project. The busiest project also has 1000 finished checks. Linux only.
 */

const TIMES = 9;
const given = process.argv.slice(2).map(Number);
const sizes: Size[] =
  given.length === 3
    ? [{ projects: given[0]!, tasks: given[1]!, busiest: given[2]!, results: 1000 }]
    : [
        { projects: 20, tasks: 200, busiest: 50, results: 1000 },
        { projects: 200, tasks: 2000, busiest: 50, results: 1000 },
      ];

async function run(size: Size): Promise<Record<string, { read: number; written: number; cpu: string }>> {
  const w = await Workerd.start();
  try {
    const people: DeviceKey[] = [];
    for (let i = 0; i < TIMES * 4; i++) people.push(await w.enroll());
    await w.stop();
    const db = nodeDriver(w.database());
    db.exec('BEGIN');
    fill({ ...db, transaction: (body) => body() }, Date.now(), size);
    db.exec('COMMIT');
    db.close();
    await w.start();
    const results: Record<string, { read: number; written: number; cpu: string }> = {};
    let base = 0;
    const measure = async (
      name: string,
      call: (index: number) => Promise<() => Promise<Response>>,
      times = TIMES,
    ) => {
      const [read, written, cpu]: number[][] = [[], [], []];
      for (let i = 0; i < times; i++) {
        const send = await call(i);
        const rows = await w.rows();
        const before = w.cpu();
        const response = await send();
        const text = await response.text();
        cpu!.push(w.cpu() - before);
        const after = await w.rows();
        if (i === 0) console.log(`${name}: ${response.status} ${text.slice(0, 160)}`);
        read!.push(after.read - rows.read);
        written!.push(after.written - rows.written);
      }
      if (base === 0) base = median(cpu!);
      results[name] = {
        read: median(read!),
        written: median(written!),
        cpu: (median(cpu!) - base).toFixed(1),
      };
    };
    const claim = (from: number, body: Record<string, unknown>) => (i: number) =>
      w.prepare(people[from * TIMES + i]!, 'POST', '/v1/claims', { profiles: ['node-test'], ...body });
    await measure('unknown address', () => w.prepare(null, 'GET', '/v1/nothing'));
    await measure('claim any review', claim(0, { roles: ['correctness', 'security', 'test_run'] }));
    await measure('claim any new change', claim(1, { roles: ['implementer'], profiles: TEST_PROFILES }));
    await measure(
      'claim in the busiest project',
      claim(2, { roles: ['implementer', 'security'], repositories: [{ owner: 'own0', name: 'r0' }] }),
    );
    await measure('claim without a result', claim(3, { roles: ['test_run'], profiles: [] }));
    if (size.tasks > 0)
      await measure('ask whether a job goes on', async (i) => {
        // Whoever has a job gets the same one again.
        const again = await (await claim(0, { roles: ['correctness', 'security', 'test_run'] })(i))();
        const { work } = (await again.json()) as { work: { lease: { id: string; fence: number } } };
        return w.prepare(people[i]!, 'POST', `/v1/leases/${work.lease.id}/renew`, {
          fence: work.lease.fence,
        });
      });
    const results_of = (cursor = '') => {
      const path = `/v1/repos/own0/r0/results${cursor && `?cursor=${cursor}`}`;
      return () => w.prepare(null, 'GET', path);
    };
    const page = async (cursor = ''): Promise<string> => {
      const response = await (await results_of(cursor)())();
      return ((await response.json()) as { next: string }).next;
    };
    await measure('results, compared with GitHub', results_of(), 1);
    await measure('results, first page', results_of());
    let cursor = '';
    for (let i = 0; i < 9; i++) cursor = await page(cursor);
    await page(cursor);
    await measure('results, tenth page', results_of(cursor));
    await measure('list of projects, made anew', () => w.prepare(null, 'GET', '/v1/repositories'), 1);
    await measure('list of projects, kept', () => w.prepare(null, 'GET', '/v1/repositories'));
    return results;
  } finally {
    await w.dispose();
  }
}

// Nobody has a change to review, and every pull request that waits has to be passed over.
if (given.length === 0) sizes.push({ projects: 200, tasks: 0, busiest: 0, standing: 20 });
for (const size of sizes) {
  const results = await run(size);
  console.log(`\n${JSON.stringify(size)}`);
  console.table(results);
}
