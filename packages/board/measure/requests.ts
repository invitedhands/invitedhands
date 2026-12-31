import { readFileSync } from 'node:fs';
import { repositoryFiles } from '@invitedhands/interop';
import { FakePublicIssues } from '@invitedhands/interop/fake';
import { candidateDigest, signAttestation, type Work } from '@invitedhands/protocol';
import { Projects } from '../src/consent.ts';
import {
  about,
  largestChange,
  longestReview,
  ordinaryChange,
  ordinaryReview,
  reviewOf,
} from '../test/largest.ts';
import { answersTo, LARGE_POLICY, LARGEST_POLICY } from '../test/policies.ts';
import { ranCommands, SPONSOR, testRun } from '../test/world.ts';
import { cpu, Meter, median } from './meter.ts';

/**
 * CPU time per request with the largest change and the longest reviews the protocol allows, split into the part
 * that runs in the Worker and the part that runs in the Durable Object. GitHub is fake. With the argument
 * `ordinary` it measures a change of 120 lines instead; with two numbers, a change of that many KiB whose reviews
 * have that many findings of the greatest length. `policy` in front of either takes the largest policy file: 16 KiB
 * with instructions, 20 commands and 40 points to answer.
 *
 * Usually the last review and the decision happen in one request, so their numbers add up. They are measured apart
 * because a decision that ran out of time is made again in a request of its own.
 *
 * It runs in Node, because workerd stops its clock while code runs. Node needs `--js-base-64` for the native
 * base64 functions that workerd has. Run it with `npm run measure -w packages/board`.
 */

const args = process.argv.slice(2);
const own = args[0] === 'policy';
if (own) args.shift();
const [size, findings] = args;
const POLICY = own ? LARGEST_POLICY : LARGE_POLICY;
const profiles = [own ? 'custom' : 'node-test'];
const ordinary = size === 'ordinary';
const change = (seed: number) =>
  ordinary ? ordinaryChange(seed) : largestChange(seed, size ? Number(size) * 1024 : undefined);
const review = ordinary ? ordinaryReview : findings ? reviewOf(Number(findings), 600) : longestReview;
const COUNT = 60;
const WARM = 20;

const meter = new Meter(WARM);
const world = await meter.start(POLICY);

const repos = Array.from({ length: COUNT }, (_, i) => ({ owner: 'acme', name: `r${i}` }));
for (const ref of repos) {
  world.addRepo(ref, POLICY);
  world.addIssue(1, {}, ref);
}
const each = (sign: (index: number) => Promise<Request>) => Promise.all(repos.map((_, i) => sign(i)));
const works = (answers: Record<string, unknown>[]) => answers.map((item) => item.work as Work);

const authors = await world.people(...repos.map((_, i) => `author${i}`));
await meter.measure(
  'register repository',
  await each((i) => world.sign(authors[i]!.key, 'POST', '/v1/repositories', repos[i])),
);
const claimed = works(
  await meter.measure(
    'claim implementation',
    await each((i) => {
      const body = { roles: ['implementer'], repositories: [repos[i]], issue: 1, profiles };
      return world.sign(authors[i]!.key, 'POST', '/v1/claims', body);
    }),
  ),
);
await meter.measure(
  'upload candidate',
  await each(async (i) => {
    const { key } = authors[i]!;
    const work = claimed[i]!;
    const changeset = await change(i);
    const test_run = own ? ranCommands(work.task.policy) : testRun();
    const statement = world.predicate(work, { summary: review.summary, test_run }, authors[i]!);
    const attestation = await signAttestation(key, await candidateDigest(changeset), statement);
    const body = { fence: work.lease.fence, changeset, attestation };
    return world.sign(key, 'POST', `/v1/leases/${work.lease.id}/candidate`, body);
  }),
);
for (const role of ['correctness', 'security', 'test_run'] as const) {
  const last = role === 'test_run';
  const people = await world.people(...repos.map((_, i) => `${role.replace('_', '-')}${i}`));
  const reviews = works(
    await meter.measure(
      `claim review (${role})`,
      await each((i) => {
        const body = { roles: [role], profiles };
        return world.sign(people[i]!.key, 'POST', '/v1/claims', body);
      }),
    ),
  );
  // Without GitHub the last review is stored and the decision waits.
  if (last) world.github.outage = 'later';
  await meter.measure(
    last ? 'last review' : `review (${role})`,
    await each(async (i) => {
      const { key } = people[i]!;
      const work = reviews[i]!;
      const { policy } = work.task;
      const test_run = last ? (own ? ranCommands(policy) : testRun()) : null;
      const said = { ...about(work, review), ...answersTo(policy, role), test_run };
      const statement = world.predicate(work, said, people[i]!);
      const attestation = await signAttestation(key, work.candidate!.digest, statement);
      const body = { fence: work.lease.fence, attestation };
      return world.sign(key, 'POST', `/v1/leases/${work.lease.id}/attestation`, body);
    }),
  );
}
world.github.outage = null;
await meter.measure(
  'decision and certificate',
  await each((i) => world.sign(authors[i]!.key, 'GET', `/v1/tasks/${claimed[i]!.task_id}`)),
);
await meter.measure(
  'empty claim',
  await each((i) => world.sign(authors[i]!.key, 'POST', '/v1/claims', { roles: ['security'] })),
);
await meter.measure(
  'task status',
  await each((i) => world.sign(authors[i]!.key, 'GET', `/v1/tasks/${claimed[i]!.task_id}`)),
);
await meter.measure(
  'release',
  await each((i) => world.sign(authors[i]!.key, 'POST', `/v1/tasks/${claimed[i]!.task_id}/release`, SPONSOR)),
);

/** The policy files of one project, read for the first time. Later requests in the same process remember them. */
const fixture = (path: string): string =>
  readFileSync(new URL(`../../interop/test/fixtures/${path}`, import.meta.url), 'utf8');
const FOREIGN = {
  'AGENTS-CONTRIBUTING.md': fixture('agents-contributing/template.md'),
  'ai-policy.yaml': fixture('ai-policy/ai-allowed.yaml'),
  'VOUCHED.td': fixture('vouch/example.td'),
  '.bernstein/volunteer.json': fixture('bernstein/volunteer.json'),
  '.github/barnraise.yml': fixture('barnraise/documented.yml'),
};
const projects = new Projects(world.github, new FakePublicIssues());
for (const [name, files] of [
  ['read our policy file', {}],
  ['read our policy file and five others', FOREIGN],
] as const) {
  let first = 0;
  const used: number[] = [];
  for (const [i, ref] of repos.entries()) {
    Object.assign(world.github.repo(ref).files, files);
    const reading = await world.github.read({ ...ref, text_files: repositoryFiles() });
    world.github.read = async () => reading;
    const before = process.cpuUsage();
    await projects.read(ref);
    const spent = cpu(before);
    if (i === 0) first = spent;
    if (i >= WARM) used.push(spent);
    Reflect.deleteProperty(world.github, 'read');
  }
  meter.results[name] = { first: first.toFixed(1), worker: median(used).toFixed(1), object: '0.0' };
}
console.log(`Median CPU milliseconds per request over ${COUNT - WARM} requests after ${WARM} to warm up:`);
console.table(meter.results);
