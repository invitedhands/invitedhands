import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  type ClaimRequest,
  candidateDigest,
  DEFAULT_PLAN_LABEL,
  EnvelopeSchema,
  openPlanReport,
  type PlanAnswer,
  POLICY_PATH,
  planDigest,
  planOf,
  type Role,
  signAttestation,
  type Work,
} from '@invitedhands/protocol';
import { createSimulatedAdapter, type SimulatedScript } from '../../companion/src/adapters/index.ts';
import { BoardClient } from '../../companion/src/client.ts';
import type { AgentJob } from '../../companion/src/contracts.ts';
import { planFromVolunteers } from '../../companion/src/maintainer/plan-source.ts';
import { offerProblem, resultProblem } from '../../companion/src/offer.ts';
import { runJob, simulatedRecipeDigest } from '../../companion/src/runner/index.ts';
import { createSimulatedSandbox } from '../../companion/src/sandbox/index.ts';
import { sharedRepo, tempDir, testConfig } from '../../companion/test/runner/helpers.ts';
import { DAY, MINUTE, type Person, policyText, REPO, START, World } from './world.ts';

/**
 * A plan from the maintainer's label to the signed report, through everything a volunteer's computer does: the client
 * that talks to the board, the checks before and after a job, and the program that runs the agent. Only the
 * agent plays back a script, and GitHub is a fake. The project is a local Git repository.
 */

const FILES = {
  [POLICY_PATH]: policyText('plans: {}\n'),
  'docs/guide.md': 'one\ntwo\nthree\n',
  'README.md': 'hello\n',
};
const ISSUE = 40;

const part = (id: string, after: string[] = [], decisions: string[] = []) => ({
  id,
  after,
  decisions,
  title: `Rewrite the page about ${id}`,
  type: 'documentation',
  by: 'volunteer',
  goal: `The page about ${id} is right again.`,
  touches: [`docs/${id}.md`],
  acceptance_criteria: [`Nothing in it says \`${id}\` twice.`],
});
const split = (decisions: string[] = []): Record<string, unknown> => ({
  goal: 'The guide uses the new words.',
  summary: 'Two pages side by side, then one look at all of them.',
  parts: [
    part('reading', [], decisions),
    part('writing', [], decisions),
    part('whole', ['reading', 'writing']),
  ],
});

interface Done {
  work: Work;
  /** What the agent was asked. */
  jobs: AgentJob[];
}

/** What the program of a volunteer does with one job, and what it sends. */
async function volunteer(
  t: TestContext,
  w: World,
  { key }: Person,
  role: Role,
  script: SimulatedScript,
  url: string,
): Promise<Done> {
  const now = () => w.now;
  const client = new BoardClient({ origin: w.config.origin, key, fetch: fetchOf(w), now });
  const request: ClaimRequest = { roles: [role], repositories: [], profiles: [], plans: true };
  const { work, reasons } = await client.claim(request);
  assert.ok(work, reasons.join('; '));
  assert.equal(await offerProblem(work, request, w.now), null);
  const jobs: AgentJob[] = [];
  const result = await runJob(work, {
    adapter: createSimulatedAdapter((job) => {
      jobs.push(job);
      return script;
    }),
    sandbox: createSimulatedSandbox(),
    config: testConfig(),
    now,
    onProgress: () => {},
    signal: new AbortController().signal,
    attended: true,
    approved_recipes: w.config.approved_recipes as string[],
    log_dir: join(tempDir(t), 'logs'),
    rehearse_with: url,
  });
  assert.ok(result.outcome === 'finished', JSON.stringify(result));
  assert.equal(await resultProblem(work, result), null);
  const { predicate, changeset } = result;
  const { fence, id } = work.lease;
  const digest = changeset ? await candidateDigest(changeset) : work.candidate!.digest;
  const attestation = EnvelopeSchema.parse(await signAttestation(key, digest, predicate));
  if (changeset) await client.uploadCandidate(id, { fence, changeset, attestation });
  else await client.uploadAttestation(id, { fence, attestation });
  return { work, jobs };
}

const fetchOf =
  (w: World): typeof fetch =>
  (input, init) =>
    w.handle(new Request(input, init));

test('from the label to the signed report: written, sent back once, corrected and read by two people', async (t) => {
  const { url, commit } = sharedRepo(FILES);
  const w = await World.create({ simulated: true, recipes: [await simulatedRecipeDigest()] });
  Object.assign(w.github.repo(REPO), { head: commit, files: FILES });
  w.github.repo(REPO).issues.clear();
  const [paula, rhea, silas, tess] = await w.people('paula', 'rhea', 'silas', 'tess');
  const reader = new BoardClient({ origin: w.config.origin, fetch: fetchOf(w), now: () => w.now });
  await reader.registerRepository(REPO);
  const answer = (): Promise<PlanAnswer> => reader.plan(REPO, ISSUE);
  await assert.rejects(answer, { code: 'not_found' });

  w.addIssue(ISSUE, {
    title: 'Use the new words everywhere',
    labels: [DEFAULT_PLAN_LABEL],
    label_events: [{ label: DEFAULT_PLAN_LABEL, actor: 'maintainer', at: START - DAY }],
  });
  // The list of the project was read a moment ago, when they asked too early.
  w.now += 11 * MINUTE;
  assert.equal((await answer()).state, 'waiting');

  const first = await volunteer(t, w, paula!, 'implementer', { plan: split() }, url);
  assert.equal((await answer()).state, 'in_work');
  const summary = 'Both pages need the same new word, and no part says which.';
  const finding = { severity: 'high', category: 'scope', path: null, line: null, summary } as const;
  await volunteer(t, w, rhea!, 'correctness', { review: { verdict: 'fail', findings: [finding] } }, url);
  await volunteer(t, w, silas!, 'security', {}, url);
  assert.equal((await answer()).state, 'in_work');

  const better = split(['The new word is `gadget`.']);
  const second = await volunteer(t, w, paula!, 'implementer', { plan: better }, url);
  assert.deepEqual([second.work.task_id, second.work.revision], [first.work.task_id, 1]);
  const { prompt } = second.jobs[0]!;
  assert.ok(prompt.includes(summary), 'the agent reads what was wrong');
  assert.ok(prompt.includes('Rewrite the page about reading'), 'and its earlier plan');

  await volunteer(t, w, silas!, 'security', {}, url);
  await volunteer(t, w, tess!, 'correctness', {}, url);
  const { state, evidence } = await answer();
  assert.equal(state, 'ready');
  const report = await openPlanReport(evidence!.certificate, w.keys.board.publicKey);
  assert.deepEqual(
    [report!.result, report!.written_by, report!.read_by, report!.issue],
    ['no_objection', 'paula', ['tess', 'silas'], ISSUE],
  );
  const plan = planOf(evidence!.changeset)!;
  assert.deepEqual(plan.parts[0]!.decisions, ['The new word is `gadget`.']);
  assert.equal(report!.plan_digest, await planDigest(plan));
  // The maintainer's own tool checks every digest and signature again.
  const context = { client: () => reader } as unknown as Parameters<typeof planFromVolunteers>[0];
  const key = w.keys.board.publicKey;
  const place = { repo: REPO, issue: ISSUE, board: w.config.origin, key };
  const opened = await planFromVolunteers(context, place);
  assert.ok(opened.kind === 'ready');
  assert.deepEqual(opened.suggested.plan, plan);
  assert.deepEqual(opened.suggested.objections, [], 'what was wrong with the first attempt is settled');
  // Also here, where every other code can be read by anybody.
  assert.equal((await w.send(null, 'GET', `/v1/evidence/${evidence!.candidate_digest}`)).status, 404);
  assert.deepEqual(w.errors, []);
});
