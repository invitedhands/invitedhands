import { GraphqlGitHub } from '@invitedhands/github';
import {
  type CheckReport,
  type Evidence,
  type Role,
  signAttestation,
  type Work,
} from '@invitedhands/protocol';
import { about, longestReview } from '../test/largest.ts';
import { type Answers, answersFor, COMMIT, madeUpFetch, SHAPES } from '../test/made-up-pull.ts';
import { MINUTE, type Person, policyText, START, testRun } from '../test/world.ts';
import { Meter } from './meter.ts';

/**
 * CPU time for the check of a pull request, split like in `requests.ts`. The pull request goes through the real
 * reader; only GitHub's answers are made up and prepared before the clock starts. Two shapes are the most work: the
 * largest change we accept, and small edits in the largest files we download (2 MiB for both versions together). A long
 * description costs as well, because the reader finds out what GitHub shows of it.
 *
 * Run it with `npm run measure:pull -w packages/board`; add `-- small`, `-- prose`, `-- code`, `-- medium`, `-- limit`, `-- ordinary`,
 * `-- change` or `-- files` for one shape.
 */

const COUNT = 40;
const WARM = 15;
async function run([title, shape, body]: (typeof SHAPES)[string]): Promise<void> {
  const meter = new Meter(WARM);
  const world = await meter.start(policyText('checks: {}\n'));
  const repos = Array.from({ length: COUNT }, (_, i) => ({ owner: 'acme', name: `r${i}` }));
  const prepared = new Map<string, Answers>();
  for (const [i, { name }] of repos.entries())
    prepared.set(name, await answersFor(name, shape(i), START - 86_400_000, body));
  const real = new GraphqlGitHub({ token: () => 'unused', fetch: madeUpFetch(prepared) });
  world.github.readPullRequest = (ref, wanted) => real.readPullRequest(ref, wanted);

  const founder = await world.person('founder');
  for (const ref of repos) {
    world.addRepo(ref, policyText('checks: {}\n'));
    // Only the name of the target branch and the label come from the simple stand-in.
    await world.addPull(7, {}, 'main', ref);
    await world.register(founder, ref);
    // The first claim reads the lists of a new project again. That is measured elsewhere.
    world.driver.exec('UPDATE repositories SET refresh_at = ?', world.now + 600 * MINUTE);
    world.now += 2 * MINUTE;
  }
  const claims = async (role: Role, prefix: string) => {
    const people = await world.people(...repos.map((_, i) => `${prefix}${i}`));
    const requests = await Promise.all(
      people.map(({ key }, i) => {
        const body = { roles: [role], profiles: ['node-test'], repositories: [repos[i]] };
        return world.sign(key, 'POST', '/v1/claims', body);
      }),
    );
    return { people, requests };
  };
  const reviews = async (people: Person[], answers: Record<string, unknown>[]) =>
    Promise.all(
      people.map(async (person, i) => {
        const { key } = person;
        const work = answers[i]!.work as Work | null;
        if (!work)
          throw new Error(`no work: ${JSON.stringify(world.driver.exec('SELECT reasons FROM issues'))}`);
        const test_run = work.lease.role === 'test_run' ? testRun() : null;
        const statement = world.predicate(work, { ...about(work, longestReview), test_run }, person);
        const attestation = await signAttestation(key, work.candidate!.digest, statement);
        const body = { fence: work.lease.fence, attestation };
        return world.sign(key, 'POST', `/v1/leases/${work.lease.id}/attestation`, body);
      }),
    );

  const first = await claims('correctness', 'c');
  const opened = await meter.measure('claim that reads the pull request', first.requests);
  await meter.measure('review', await reviews(first.people, opened));
  const second = await claims('security', 's');
  const fresh = await meter.measure('claim of the next seat', second.requests);
  await meter.measure('second review', await reviews(second.people, fresh));
  world.now += 11 * MINUTE;
  const third = await claims('test_run', 't');
  const old = await meter.measure('claim after ten minutes, reads the facts again', third.requests);
  await meter.measure('last review, decision and report', await reviews(third.people, old));
  const reports = await meter.measure(
    'read the report',
    await Promise.all(
      repos.map(({ name }) => world.sign(null, 'GET', `/v1/checks/acme/${name}/7/${COMMIT}`)),
    ),
  );
  const { certificate, changeset } = reports[0] as unknown as Evidence;
  const { result } = JSON.parse(atob(certificate.payload)) as CheckReport;
  const size = Buffer.byteLength(JSON.stringify(changeset));
  console.log(`\n${title}: ${Math.round(size / 1024)} KiB as a change, ${result}`);
  console.table(meter.results);
}

const [, , only] = process.argv;
console.log(`Median CPU milliseconds over ${COUNT - WARM} requests after ${WARM} to warm up`);
for (const [name, shape] of Object.entries(SHAPES)) if (only === undefined || only === name) await run(shape);
