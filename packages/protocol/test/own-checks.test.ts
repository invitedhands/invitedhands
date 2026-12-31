import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  aboutOwnChecks,
  buildFileChange,
  type GateResult,
  lookedLast,
  outvoted,
  parsePolicy,
  renderPullRequest,
  reviewedAndLast,
  setAsideIn,
  TaskEnvelopeSchema,
  type TestRun,
  URI,
  type Waited,
  waitedNote,
  whyOwnChecks,
} from '../src/index.ts';

/** Checks by the project itself, because no volunteer came: whose they are, why, and that nobody mistakes them. */

type Reviewer = GateResult['reviewers'][number];
const digest = `sha256:${'1'.repeat(64)}`;

async function policyOf(quality = '') {
  const parsed = await parsePolicy(
    `version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {${quality}}\n`,
  );
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed;
}
const did = (role: Reviewer['role'], owner: string, own = true): Reviewer => ({
  ...{ role, owner, performed_by: 'agent', provider: 'anthropic', model: 'claude-opus-5-6', overlap: false },
  ...(own ? { own: true as const } : {}),
});

async function bodyWith(
  reviewers: Reviewer[],
  waited: Waited,
  author = 'dana',
  test_run: TestRun | null = null,
): Promise<string> {
  const { policy, digest: policy_digest } = await policyOf();
  const task = TaskEnvelopeSchema.parse({
    ...{ schema: URI.task, epoch: 1, repository: { host: 'github.com', owner: 'org', name: 'project' } },
    origin: {
      ...{ source: 'ai-contributions', adapter_version: '1', external_id: null, external_url: null },
      authorization: {
        ...{ kind: 'policy_file', reference: '.github/ai-contributions.yml', digest: policy_digest },
      },
    },
    issue: { number: 7, content_digest: digest },
    baseline: { branch: 'main', commit: 'a'.repeat(40) },
    ...{ policy, policy_digest, type: 'documentation', acceptance_criteria: [] },
    untrusted: { title: 'Say how to install it', body: 'It is missing.' },
    own_checks: { from: 0, people: ['org', 'maintainer'] },
  });
  const gate: GateResult = {
    ...{ decision: 'qualified', simulated: false, checks: [], residual_findings: [], reviewers },
  };
  return renderPullRequest({
    ...{ task, gate, implementer_summary: 'Says it.', candidate_digest: digest, test_run },
    changeset: {
      ...{ schema: URI.candidate, baseline_commit: 'a'.repeat(40) },
      files: [(await buildFileChange('README.md', 'one\n', 'two\n'))!],
    },
    author: { owner: author, agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
    evidence_url: 'https://verify.example/x',
    evidence_digest: `sha256:${'2'.repeat(64)}`,
    freshness: [waitedNote(waited)],
  }).body;
}
const WEEK = { hours: 7 * 24, came: 0 };

test('when nobody came, the pull request names the account and why, and never speaks of volunteers who checked', async () => {
  const body = await bodyWith([did('correctness', 'maintainer'), did('security', 'maintainer')], WEEK);
  assert.match(
    body,
    /\*\*Checked by the project itself\.\*\* No volunteer came within 7 days\. So one account of this project did 2 checks, and none of them is an independent review: the AI of `?maintainer`? did the correctness and security reviews\./,
  );
  assert.match(body, /^\*\*AI did every step of this\.\*\* .*, and no volunteer checked it\. /);
  assert.match(body, /- Security review: done .* for the account `?maintainer`? of this project\./);
  assert.doesNotMatch(body, /assistants of other volunteers/);
});

test('a check of the own change says that it is one', async () => {
  const body = await bodyWith([did('correctness', 'org'), did('security', 'org')], WEEK, 'org');
  assert.match(
    body,
    /the AI of `?org`?, whose account also made the change, did the correctness and security/,
  );
  assert.match(body, /\*\*What was checked\*\*/);
  assert.doesNotMatch(body, /none of it by the author's account/);
  // No volunteer took part, so the line would not be true.
  assert.doesNotMatch(body, /Made by volunteers/);
});

test('what volunteers did stays theirs', async () => {
  const body = await bodyWith([did('correctness', 'ann', false), did('security', 'maintainer')], WEEK);
  assert.match(body, /the assistants of other volunteers did some of the checks/);
  assert.match(
    body,
    /No volunteer did the rest within 7 days\. So one account of this project did one check, and/,
  );
  assert.match(body, /Made by volunteers/);
  const theirs = await bodyWith([did('correctness', 'ann', false), did('security', 'bob', false)], WEEK);
  assert.doesNotMatch(theirs, /project itself|of this project\./);
});

test('nobody reads that no volunteer came when some did, or that a version waited longer than it did', async () => {
  const { policy } = await policyOf();
  const why = (waited: Waited, others = false): string => whyOwnChecks(policy, [waitedNote(waited)], others);
  assert.equal(why(WEEK), 'No volunteer came within 7 days.');
  assert.equal(
    why({ hours: 200, came: 2 }),
    'No volunteer finished a check within 7 days. 2 volunteers took a check of it and did not finish it, which can be a warning.',
  );
  assert.equal(
    why({ hours: 30, came: 0 }),
    'No volunteer came for this version, which waited 30 hours. The work on it began more than 7 days ago.',
  );
  const at_once = (await policyOf('own_checks_after_days: 0')).policy;
  assert.equal(
    whyOwnChecks(at_once, [waitedNote({ hours: 0, came: 0 })], false),
    'This project does not wait for volunteers.',
  );
  // A board writes this line. With other words in it, the time is not known, and nothing of them is shown.
  const odd = { ...waitedNote(WEEK), detail: 'ten strangers checked it' };
  assert.equal(
    whyOwnChecks(policy, [odd], false),
    'This project does the checks itself when they are still open after 7 days.',
  );
  assert.equal(
    whyOwnChecks(policy, [waitedNote({ hours: 48, came: 0 })], true, true, true),
    'Nobody took this review for two days.',
  );
});

test('accounts are counted, not checks', () => {
  const all = [did('correctness', 'x'), did('security', 'X'), did('test_run', 'x')];
  assert.equal(
    aboutOwnChecks(all, 'dana'),
    'one account of this project did 3 checks, and none of them is an independent review: the AI of x did the correctness and security reviews and ran the tests',
  );
  assert.match(
    aboutOwnChecks([...all, did('security', 'y')], 'dana')!,
    /^2 accounts of this project did 4 checks/,
  );
  assert.equal(aboutOwnChecks([], 'dana'), null);
});

test('a trusted person had the last look with a review, never with a test run or for safety alone', () => {
  const trusted = new Set(['helper']);
  assert.deepEqual(lookedLast([did('correctness', 'helper')], trusted), ['helper']);
  assert.deepEqual(lookedLast([did('test_run', 'helper')], trusted), []);
  assert.deepEqual(lookedLast([did('security', 'helper')], trusted), []);
  assert.deepEqual(lookedLast([did('security', 'helper'), did('correctness', 'ann', false)], trusted), [
    'helper',
  ]);
  assert.deepEqual(lookedLast([did('correctness', 'org')], trusted), [], 'not named as trusted');
  assert.deepEqual(lookedLast([did('correctness', 'helper', false)], trusted), [], 'a usual review');
  const early = { ...did('correctness', 'helper'), early: true as const };
  assert.deepEqual(lookedLast([early], trusted), [], 'before the project may do all of it');
});

test('who did a review and the final check, and how many others reviewed it', () => {
  const last = did('final', 'maya', false);
  const mine = { ...did('security', 'Maya'), early: true as const };
  assert.equal(
    reviewedAndLast([did('correctness', 'ann', false), mine, did('test_run', 'cem', false), last]),
    'the account maya of this project did the security review and the final check, so only one independent account reviewed this change',
  );
  const two = [did('correctness', 'ann', false), did('correctness', 'bob', false), mine, last];
  assert.match(reviewedAndLast(two)!, /, so 2 independent accounts reviewed this change$/);
  const both = [did('correctness', 'maya'), did('security', 'maya'), last];
  assert.match(reviewedAndLast(both)!, /correctness and security reviews .*, so no independent account/);
  const named = [
    did('correctness', 'maya'),
    { ...did('security', 'sue', false), named: true as const },
    last,
  ];
  assert.match(reviewedAndLast(named)!, /, so no independent account/);
  assert.equal(reviewedAndLast([did('correctness', 'ann', false), did('security', 'org'), last]), null);
  assert.equal(reviewedAndLast([did('correctness', 'maya'), did('security', 'maya')]), null);
});

test('when the project decides about an objection, the pull request says who that was', () => {
  const said = setAsideIn(outvoted(1, 'Maintainer'));
  assert.equal(
    said,
    'One objection by somebody who is new here did not count, because the project itself, for the account maintainer, looked at the same after that and did not agree.',
  );
  assert.match(
    setAsideIn(outvoted(2))!,
    /because the reviewer who looked at the same after that did not agree\.$/,
  );
});

test('nobody reads that volunteers made it when only people whom the maintainer knows took part', async () => {
  const mine = [{ ...did('security', 'sven', false), named: true as const }, did('final', 'mara', false)];
  const body = await bodyWith(mine, WEEK, 'org');
  assert.match(body, /No volunteer checked it/);
  assert.doesNotMatch(body, /Made by volunteers/);
  // Whoever wrote it is one.
  assert.match(await bodyWith(mine, WEEK), /Made by volunteers/);
});

test('of two who ran the tests, only the one of the project is called so', async () => {
  const suite = { exit_code: 0, timed_out: false, passed: 3, failed: 0, skipped: 0, failed_tests: [] };
  const run = {
    ...{ profile: 'node-test' as const, baseline: null, tests_only: null, tool_versions: {} },
    candidate: { ...suite, output_digest: digest },
    sandbox: {
      kind: 'docker' as const,
      strength: 'container' as const,
      network: 'none' as const,
      image_digest: digest,
    },
  };
  const testers = [did('test_run', 'ann', false), did('test_run', 'maintainer')];
  assert.match(
    await bodyWith(testers, WEEK, 'dana', run),
    /for the accounts `maintainer` of this project and `ann`: 3 passed/,
  );
});
