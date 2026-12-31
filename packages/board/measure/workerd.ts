import {
  candidateDigest,
  type DeviceKey,
  type Policy,
  type Role,
  signAttestation,
  type TestRun,
  type Work,
} from '@invitedhands/protocol';
import { about, largestChange, longestReview } from '../test/largest.ts';
import { fixtureAccount, fixtureLogin } from '../test/login.ts';
import { SHAPES } from '../test/made-up-pull.ts';
import { answersTo } from '../test/policies.ts';
import { Workerd } from '../test/workerd.ts';
import { RECIPE, ranCommands, SPONSOR, testRun } from '../test/world.ts';

/**
 * Rows written per request in workerd, and an upper bound for CPU time, with the largest change and the longest
 * reviews the protocol allows. Then the CPU time for reading pull requests of several sizes, or with the argument
 * `pulls` nothing else. Run it with `npm run measure:workerd -w packages/board`; Linux only.
 *
 * The CPU numbers include wrangler's own proxy and the local disk. A request that is answered with 404 right away is
 * measured too; subtract it. `requests.ts` measures our code alone.
 */

const COUNT = 28;
const WARM = 12;
/** Rows do not depend on the size of a change, so the pull requests here are small. */
const PULLS = 20;

/** With the argument `policy` the projects have the largest policy file, and the reviewers answer all its points. */
const own = process.argv[2] === 'policy';
const onlyPulls = process.argv[2] === 'pulls';
const PREFIX = own ? 's' : 'r';
const profiles = ['node-test', 'custom'];

const w = await Workerd.start();
const results: Record<string, { first: string; cpu: string; rows: string }> = {};

async function measure(
  name: string,
  calls: (() => Promise<Response>)[],
  expected = 200,
): Promise<Response[]> {
  const answers: Response[] = [];
  const run = async (batch: typeof calls) => {
    for (const call of batch) {
      const response = await call();
      if (response.status !== expected)
        throw new Error(`${name}: ${response.status} ${await response.text()}`);
      answers.push(new Response(await response.text()));
    }
  };
  const start = w.cpu();
  await run(calls.slice(0, 1));
  const first = w.cpu() - start;
  await run(calls.slice(1, WARM));
  const measured = calls.slice(WARM);
  const [cpu, rows] = [w.cpu(), (await w.rows()).written];
  await run(measured);
  results[name] = {
    first: first.toFixed(1),
    cpu: ((w.cpu() - cpu) / measured.length).toFixed(1),
    rows: (((await w.rows()).written - rows) / measured.length).toFixed(1),
  };
  return answers;
}

const each = <T>(items: T[], call: (item: T, index: number) => Promise<() => Promise<Response>>) =>
  Promise.all(items.map(call));
const enrol = async (count: number): Promise<DeviceKey[]> => {
  const keys: DeviceKey[] = [];
  for (let i = 0; i < count; i++) keys.push(await w.enroll());
  return keys;
};
const works = (answers: Response[]) =>
  Promise.all(answers.map(async (answer) => ((await answer.json()) as { work: Work }).work));

function runs(policy: Policy, role: Role): TestRun | null {
  if (role !== 'test_run' && role !== 'implementer') return null;
  return policy.quality.test_profile === 'custom' ? ranCommands(policy) : testRun();
}

const predicate = (work: Work, role: Role, key: DeviceKey) => ({
  account: fixtureAccount(fixtureLogin(key.deviceId)),
  role,
  mode: 'live' as const,
  performed_by: 'agent' as const,
  task_digest: work.task_digest,
  policy_digest: work.task.policy_digest,
  baseline_commit: work.task.baseline.commit,
  recipe_digest: RECIPE,
  lease_id: work.lease.id,
  agent: {
    adapter: 'test',
    adapter_version: '1',
    provider: 'none',
    model: 'fixture',
    model_confidence: 'self_reported' as const,
  },
  verdict: 'pass' as const,
  issue_reproduced: 'yes' as const,
  findings: role === 'implementer' ? [] : about(work, longestReview).findings,
  ...answersTo(work.task.policy, role),
  test_run: runs(work.task.policy, role),
  summary: longestReview.summary,
  started_at: Date.now() - 60_000,
  finished_at: Date.now(),
});

async function requests(): Promise<void> {
  const authors = await enrol(COUNT);
  const reviewers = {
    correctness: await enrol(COUNT),
    security: await enrol(COUNT),
    test_run: await enrol(COUNT),
  };
  const nothing = await Promise.all(Array.from({ length: 60 }, () => w.prepare(null, 'GET', '/v1/nothing')));
  await measure('(overhead, subtract)', nothing, 404);

  const repos = Array.from({ length: COUNT }, (_, i) => ({ owner: 'acme', name: `${PREFIX}${100 + i}` }));
  await measure(
    'register repository',
    await each(repos, (ref, i) => w.prepare(authors[i]!, 'POST', '/v1/repositories', ref)),
  );
  const claimed = await works(
    await measure(
      'claim implementation',
      await each(repos, (ref, i) =>
        w.prepare(authors[i]!, 'POST', '/v1/claims', {
          roles: ['implementer'],
          repositories: [ref],
          issue: 1,
          profiles,
        }),
      ),
    ),
  );
  await measure(
    'upload largest candidate',
    await each(claimed, async (work, i) => {
      const changeset = await largestChange(i);
      const attestation = await signAttestation(
        authors[i]!,
        await candidateDigest(changeset),
        predicate(work, 'implementer', authors[i]!),
      );
      const body = { fence: work.lease.fence, changeset, attestation };
      return w.prepare(authors[i]!, 'POST', `/v1/leases/${work.lease.id}/candidate`, body);
    }),
  );
  for (const role of ['correctness', 'security', 'test_run'] as const) {
    const keys = reviewers[role];
    const body = { roles: [role], profiles };
    const reviews = await works(
      await measure(
        role === 'correctness' ? 'claim review' : `claim review (${role})`,
        await each(keys, (key) => w.prepare(key, 'POST', '/v1/claims', body)),
      ),
    );
    await measure(
      role === 'test_run' ? 'last review, gate and certificate' : `review (${role})`,
      await each(reviews, async (work, i) => {
        const attestation = await signAttestation(
          keys[i]!,
          work.candidate!.digest,
          predicate(work, role, keys[i]!),
        );
        const path = `/v1/leases/${work.lease.id}/attestation`;
        return w.prepare(keys[i]!, 'POST', path, { fence: work.lease.fence, attestation });
      }),
    );
  }
  await measure(
    'empty claim',
    await each([...authors, ...authors], (key) =>
      w.prepare(key, 'POST', '/v1/claims', { roles: ['security'] }),
    ),
  );
  await measure(
    'task status',
    await each(claimed, (work, i) => w.prepare(authors[i]!, 'GET', `/v1/tasks/${work.task_id}`)),
  );
  await measure(
    'release',
    await each(claimed, (work, i) =>
      w.prepare(authors[i]!, 'POST', `/v1/tasks/${work.task_id}/release`, SPONSOR),
    ),
  );

  const projects = Array.from({ length: PULLS }, (_, i) => ({ owner: 'acme', name: `p${100 + i}` }));
  for (const [i, ref] of projects.entries()) await w.send(authors[i]!, 'POST', '/v1/repositories', ref);
  for (const [role, title] of [
    ['correctness', 'claim that reads the pull request'],
    ['security', 'claim of the next seat'],
    ['test_run', 'claim of the last seat'],
  ] as const) {
    // The same people again: only 120 requests a minute may come from one address without an account.
    const keys = reviewers[role].slice(0, PULLS);
    const claims = await each(keys, (key, i) =>
      w.prepare(key, 'POST', '/v1/claims', {
        roles: [role],
        profiles,
        repositories: [projects[i]],
      }),
    );
    const reviews = await works(await measure(`pull request: ${title}`, claims));
    await measure(
      `pull request: ${role === 'test_run' ? 'last review, decision and report' : `review (${role})`}`,
      await each(reviews, async (work, i) => {
        const attestation = await signAttestation(
          keys[i]!,
          work.candidate!.digest,
          predicate(work, role, keys[i]!),
        );
        const path = `/v1/leases/${work.lease.id}/attestation`;
        return w.prepare(keys[i]!, 'POST', path, { fence: work.lease.fence, attestation });
      }),
    );
  }
  console.table(results);
}

try {
  if (!onlyPulls) await requests();

  // Here the overhead is small, because one request does the same work several times.
  const TIMES = 8;
  const reading: Record<string, string> = {};
  for (const [shape, [title]] of Object.entries(SHAPES)) {
    const used: number[] = [];
    for (let i = 0; i < 24; i++) {
      const before = w.cpu();
      const response = await fetch(`${w.origin}/v1/test-read-pulls?shape=${shape}&times=${TIMES}`);
      if (!response.ok) throw new Error(`${title}: ${response.status}`);
      await response.text();
      used.push((w.cpu() - before) / TIMES);
    }
    // The first half compiles the program.
    reading[title] = used
      .slice(12)
      .sort((a, b) => a - b)[6]!
      .toFixed(1);
  }
  console.log('Reading one pull request and turning it into a task, median CPU milliseconds:');
  console.table(reading);
} finally {
  await w.dispose();
}
