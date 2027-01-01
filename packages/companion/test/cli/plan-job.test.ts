import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import {
  type ClaimRequest,
  type ClaimResponse,
  candidateDigest,
  digestOf,
  PolicySchema,
  planChangeset,
  taskDigest,
  type Work,
} from '@invitedhands/protocol';
import { offerProblem, resultProblem } from '../../src/offer.ts';
import type { JobResult } from '../../src/runner-port.ts';
import {
  DETAILS,
  finished,
  INIT,
  installAgent,
  NOW,
  Person,
  put,
  reviewWaiting,
  World,
  withRole,
  YES,
} from './helpers.ts';
import { examplePlan } from './plan-example.ts';

/** Jobs about splitting large work, from the side of a volunteer. The board hands out other jobs, which are changed here. */

async function asPlan(work: Work): Promise<void> {
  const { task, candidate } = work;
  task.type = 'plan';
  task.acceptance_criteria = [];
  task.untrusted = { title: 'Rewrite the queue', body: 'It is slow.' };
  task.policy = PolicySchema.parse({ ...task.policy, plans: {} });
  task.policy_digest = await digestOf(task.policy);
  if (candidate) {
    candidate.changeset = await planChangeset(examplePlan(), task.baseline.commit);
    candidate.digest = await candidateDigest(candidate.changeset);
  }
  work.task_digest = await taskDigest(task);
}

function aboutPlans(world: World) {
  const claims: ClaimRequest[] = [];
  const uploads: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.method === 'POST' && /\/(?:attestation|candidate)$/.test(new URL(request.url).pathname)) {
      uploads.push(await request.text());
      return Response.json({});
    }
    const claim = request.url.endsWith('/v1/claims');
    if (claim) claims.push(await request.clone().json());
    const answer = await world.fetch(request);
    if (!claim) return answer;
    const body = (await answer.json()) as ClaimResponse;
    if (body.work) await asPlan(body.work);
    return Response.json(body, { status: answer.status });
  };
  return { claims, uploads, over: { fetch: fetcher } };
}

async function writer(t: TestContext, ...more: string[]) {
  const world = await World.create();
  const person = await new Person(t, 'grace', {
    fetch: world.fetch,
    runner: {
      run: async (work: Work): Promise<JobResult> => {
        const result = await finished(work, NOW, { issue_reproduced: 'not_applicable', summary: 'A split.' });
        assert.ok(result.outcome === 'finished');
        const changeset = await planChangeset(examplePlan(), work.task.baseline.commit);
        return { ...result, changeset };
      },
    },
  }).join(world);
  await person.run(['projects', 'register', 'acme/widgets']);
  if (more.length > 0) await person.run([...INIT, '--board', world.config.origin, ...more], [], false);
  return { person, ...aboutPlans(world) };
}

test('only somebody who said yes to plans is ever offered one to write', async (t) => {
  const { person, claims, over } = await writer(t);
  const { text } = await person.run(['work', '--role', 'implementer'], [], true, over);
  assert.equal(claims[0]!.plans, undefined);
  assert.match(text, /was refused, because it asks for a plan, and you did not offer to write one/);
  assert.equal(person.runs.length, 0);
});

test('large work is off until somebody who writes changes switches it on, and it never stays on by itself', async (t) => {
  const person = new Person(t, 'ada');
  installAgent(person.home);
  const first = await person.run(
    ['setup'],
    [
      DETAILS,
      [/Whom would you like to help/, { pick: /Wherever help is needed/ }],
      [/How would you like to help/, '1 2'],
      [/How many jobs a week\?/, { pick: /One, at most/ }],
      [/Is this right\?/, { pick: /Change an answer/ }],
      [/What do you want to change\?/, { pick: /Nothing more/ }],
      [/Is this right\?/, { pick: /Yes, start/ }],
    ],
  );
  assert.equal(first.code, 0, first.text);
  assert.doesNotMatch(first.text, /split large work/i, 'not offered in the list while it is off');
  assert.equal(person.config().write_plans, false);
  const on = await person.run([...withRole('review,write'), '--write-plans'], [], false);
  assert.equal(on.code, 0, on.text);
  const limits = () => {
    const { max_minutes_per_job, max_turns_per_job, max_estimated_usd_per_job } = person.config().budget;
    return [max_minutes_per_job, max_turns_per_job, max_estimated_usd_per_job];
  };
  assert.equal(person.config().write_plans, true);
  assert.deepEqual(limits(), [20, 100, 4]);
  assert.match(
    (await person.run(['status', '--offline'])).text,
    /Your part: .*suggest how to split large work/,
  );

  const second = await person.run(
    ['setup'],
    [
      [/What do you want to change\?/, { pick: /You will: review and write changes/ }],
      [/How would you like to help/, '1'],
      [/How many jobs a week\?/, { pick: /One, at most/ }],
      [/What do you want to change\?/, { pick: /Nothing more/ }],
      [/Is this right\?/, { pick: /Yes, save/ }],
    ],
  );
  assert.equal(second.code, 0, second.text);
  assert.match(second.text, /large work: yes/, 'listed while it is on, so that it can be switched off');
  assert.equal(person.config().write_plans, false, 'it does not stay on by itself');
  assert.deepEqual(limits(), [15, 40, 2], 'and neither does the larger limit');
  const wrong = [...withRole('review'), '--write-plans'];
  assert.match((await person.run(wrong, [], false)).text, /works only when --role names "write"/);
});

test('with smaller limits than a plan needs, nobody is offered one', async (t) => {
  const { person, claims, over } = await writer(t, '--write-plans');
  const config = person.config();
  config.budget.max_turns_per_job = 40;
  put(person.paths.config, JSON.stringify(config));
  assert.match(
    (await person.run(['status', '--offline'])).text,
    /You are not asked to split large work, because your limit for one job is too small/,
  );
  await person.run(['work', '--role', 'implementer'], [], true, over);
  assert.equal(claims[0]!.plans, undefined);
});

test('writing a plan: what it is, what happens with it, and the whole text before it is sent', async (t) => {
  const { person, claims, uploads, over } = await writer(t, '--write-plans');
  const { code, text } = await person.run(['work', '--role', 'implementer'], YES, true, over);
  assert.equal(code, 0, text);
  assert.equal(claims[0]!.plans, true);
  for (const part of [
    'It is too large for one change. You suggest how to split it. Nothing is built yet.',
    'Your part: suggest how to split large work into parts',
    'Result: a public suggestion for the maintainers, who asked for it and decide about every part',
    'Nothing of the project is run on this computer.',
    'The suggested split into 4 parts:',
    'Part 3, for the maintainer:',
    '- The number is called `seq` and starts at 1.',
    'Send this suggestion and the statement about it',
    'Two other people read it now.',
  ])
    assert.ok(text.includes(part), `missing: ${part}\n${text}`);
  assert.doesNotMatch(text, /isolated container|pull request|changed lines|plan\.json/);
  assert.match(uploads[0]!, /plan\.json/);
  assert.match((await person.run(['history'])).text, /suggest how to split large work into parts/);
  assert.match((await person.run(['submit'])).text, /not sent a change/, 'a plan is never submitted');
});

test('reading a plan: a reviewer needs no setting for it and sees how much there is to read', async (t) => {
  const { world, person } = await reviewWaiting(t);
  const { claims, over } = aboutPlans(world);
  const { text } = await person.run(['work'], [[/Do this job now/, 'no']], true, over);
  assert.equal(claims[0]!.plans, undefined);
  for (const part of [
    'Somebody suggested how to split it, and you check that.',
    'To check: a plan with 4 parts',
  ])
    assert.ok(text.includes(part), `missing: ${part}\n${text}`);
  assert.match(text, /Your part: review a suggested split for (?:gaps|risks)/);
});

test('a plan that cannot be read, or that somebody should run, is no job', async (t) => {
  const { world } = await reviewWaiting(t);
  let work!: Work;
  const grab: typeof fetch = async (input, init) => {
    const answer = await world.fetch(input, init);
    if (String(input instanceof Request ? input.url : input).endsWith('/v1/claims'))
      work = ((await answer.clone().json()) as ClaimResponse).work!;
    return answer;
  };
  const other = await new Person(t, 'eve', { fetch: world.fetch }).join(world);
  await other.run(['work', '--role', 'correctness'], [[/Do this job now/, 'no']], true, { fetch: grab });
  await asPlan(work);
  const request: ClaimRequest = { roles: ['correctness', 'test_run'], repositories: [], profiles: [] };
  assert.equal(await offerProblem(work, request, NOW), null);
  const testRun = structuredClone(work);
  testRun.lease.role = 'test_run';
  assert.equal(await offerProblem(testRun, request, NOW), 'a plan has nothing to run');
  const broken = structuredClone(work);
  broken.candidate!.changeset.files[0]!.path = 'other.json';
  broken.candidate!.digest = await candidateDigest(broken.candidate!.changeset);
  assert.equal(await offerProblem(broken, request, NOW), 'its plan cannot be read');

  // Whoever writes the next version gets the last one, and nobody gets a finished change for a first version.
  const written = structuredClone(work);
  written.lease.role = 'implementer';
  written.revision = 1;
  const author: ClaimRequest = { roles: ['implementer'], repositories: [], profiles: [], plans: true };
  assert.equal(await offerProblem(written, author, NOW), null);
  const change = structuredClone(written);
  change.task.type = 'documentation';
  change.task_digest = await taskDigest(change.task);
  assert.equal(await offerProblem(change, author, NOW), null);
  for (const first of [written, change])
    assert.equal(await offerProblem({ ...first, revision: 0 }, author, NOW), 'it does not fit its role');
  const result = await finished(written, NOW);
  assert.ok(result.outcome === 'finished');
  assert.equal(await resultProblem(written, result), 'it holds no plan that can be read');
});
