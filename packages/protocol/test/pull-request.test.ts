import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Activity,
  ActivitySchema,
  accountsNeeded,
  buildFileChange,
  type CountedAttestation,
  checkRequested,
  evaluateGate,
  type GateInput,
  type GateResult,
  type IssueSnapshot,
  mayHelp,
  nextState,
  type Predicate,
  parsePolicy,
  type RepoSnapshot,
  type SuiteResult,
  sentencesOf,
  staticChecks,
  type TaskEnvelope,
  TaskEnvelopeSchema,
  URI,
  waitsForFinal,
} from '../src/index.ts';

/** Independent checks of a pull request that already exists. Nobody in the network wrote it. */

const NOW = 1_800_000_000_000;
const digest = `sha256:${'1'.repeat(64)}`;
const base = 'a'.repeat(40);

async function policyOf(text: string) {
  const parsed = await parsePolicy(`version: 1\nenabled: true\n${text}`);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed;
}
const open = await policyOf('checks: {}\nquality: {test_profile: node-test}\n');

const repo: RepoSnapshot = {
  owner: 'org',
  name: 'project',
  is_public: true,
  is_archived: false,
  is_disabled: false,
  is_fork: false,
  accepts_outside_pull_requests: false,
  default_branch: 'main',
  head: base,
  license_spdx: null,
  policy_text: null,
};
const pull: IssueSnapshot = {
  number: 5,
  state: 'open',
  locked: false,
  title: 'Add a thing',
  body: 'It adds a thing.',
  author: 'dana',
  author_trusted: false,
  assignees: ['dana'],
  labels: ['AI-check-welcome'],
  label_events: [{ label: 'ai-check-welcome', actor: 'maintainer', at: NOW - 1000 }],
  edited_at: NOW,
  edited_by: 'dana',
  competing_pull_requests: [],
  truncated: false,
};

test('a check needs the setting in the policy and a label from a person who may approve', async () => {
  assert.deepEqual(checkRequested(repo, pull, open.policy), {
    wanted: true,
    by: 'label',
    approved_at: NOW - 1000,
  });
  const off = await policyOf('');
  assert.equal(checkRequested(repo, pull, off.policy).wanted, false, 'an older policy never asked for this');
  const listed = await policyOf('checks: {}\ntasks: {approvers: [boss]}\n');
  assert.equal(checkRequested(repo, pull, listed.policy).wanted, false);
  const byAuthor = [{ label: 'ai-check-welcome', actor: 'Dana', at: 1 }];
  const byBot = [{ label: 'ai-check-welcome', actor: null, at: 1 }];
  for (const [name, change] of Object.entries({
    'no label': { labels: [] },
    'the label for issues': { labels: ['ai-contribution-welcome'] },
    'label by the author': { label_events: byAuthor },
    'label by a bot': { label_events: byBot },
    'unknown origin of the label': { label_events: [] },
    closed: { state: 'closed' as const },
    locked: { locked: true },
    'security label': { labels: ['ai-check-welcome', 'security'] },
    'undisclosed vulnerability': { body: 'Fixes a remote code execution.' },
    'hidden text': { title: 'Add\u200b a thing' },
    'long history': { truncated: true },
    // Reviewers would take it for an empty one.
    'a description that nobody could read': {
      shown: {
        ...{ text: '', criteria: [], problem: 'the text is too long' },
        problem_code: 'text_too_long_shown' as const,
      },
    },
  }))
    assert.equal(checkRequested(repo, { ...pull, ...change }, open.policy).wanted, false, name);
  for (const shown of [
    { text: '', criteria: [], problem: null, problem_code: null },
    {
      ...{ text: 'Words', criteria: [], problem: 'the "Acceptance criteria" are folded away' },
      problem_code: 'text_unusable' as const,
    },
  ])
    assert.equal(checkRequested(repo, { ...pull, shown }, open.policy).wanted, true, 'read, or simply empty');
  assert.equal(checkRequested({ ...repo, is_public: false }, pull, open.policy).wanted, false);
});

test('a project can ask once for checks of all new pull requests, and still leave single ones out', async () => {
  const plain = { ...pull, labels: [], label_events: [], is_draft: false };
  const wanted = async (which: string, change: Partial<IssueSnapshot>): Promise<string> => {
    const { policy } = await policyOf(`checks: {pull_requests: ${which}}\n`);
    const result = checkRequested(repo, { ...plain, ...change }, policy);
    return result.wanted ? result.by : sentencesOf(result.reasons).join();
  };
  for (const [which, kind, expected] of [
    ['outside', 'outside', /^policy$/],
    ['outside', 'member', /member of the project/],
    ['outside', 'bot', /by a bot/],
    ['all', 'member', /^policy$/],
    ['all', 'bot', /by a bot/],
    ['labelled', 'outside', /^no approval label$/],
  ] as const)
    assert.match(await wanted(which, { author_kind: kind }), expected, `${which}, ${kind}`);
  assert.match(await wanted('all', {}), /not known who opened it/);
  for (const is_draft of [true, undefined])
    assert.match(await wanted('all', { author_kind: 'outside', is_draft }), /it is a draft, or/);
  assert.match(await wanted('all', { author_kind: 'outside', labels: ['no-ai'] }), /excludes this/);
  assert.match(await wanted('all', { author_kind: 'outside', state: 'closed' }), /closed/);
  // Whoever puts the label on asks for this one, whatever the policy says about the others.
  const { labels, label_events } = pull;
  assert.equal(await wanted('outside', { author_kind: 'bot', labels, label_events }), 'label');
});

const task: TaskEnvelope = TaskEnvelopeSchema.parse({
  schema: URI.task,
  epoch: 1,
  repository: { host: 'github.com', owner: 'org', name: 'project' },
  origin: {
    source: 'native',
    adapter_version: '1',
    external_id: null,
    external_url: null,
    authorization: { kind: 'policy_file', reference: '.github/ai-contributions.yml', digest },
  },
  issue: { number: 5, content_digest: digest },
  baseline: { branch: 'main', commit: base },
  policy: open.policy,
  policy_digest: open.digest,
  type: 'pull_request',
  pull_request: { head_commit: 'c'.repeat(40), author: 'Dana' },
  acceptance_criteria: [],
  untrusted: { title: pull.title, body: pull.body },
});
const changeset = {
  schema: URI.candidate,
  baseline_commit: base,
  files: [(await buildFileChange('src/a.js', 'one\n', 'two\n'))!],
};

const suite = (failed_tests: string[] = []): SuiteResult => ({
  exit_code: failed_tests.length > 0 ? 1 : 0,
  timed_out: false,
  passed: 3,
  failed: failed_tests.length,
  skipped: 0,
  failed_tests,
  output_digest: digest,
});

function report(owner: string, role: Predicate['role'], over: Partial<Predicate> = {}): CountedAttestation {
  return {
    candidate: digest,
    assigned_role: role,
    by: { device_id: `dev_${owner}`, owner, standing: 'verified', revoked: false },
    predicate: {
      role,
      mode: 'live',
      performed_by: 'agent',
      task_digest: digest,
      policy_digest: open.digest,
      baseline_commit: base,
      recipe_digest: digest,
      lease_id: `${owner}-${role}`,
      agent: {
        adapter: 'x',
        adapter_version: '1',
        provider: 'p',
        model: 'm',
        model_confidence: 'self_reported',
      },
      verdict: 'pass',
      issue_reproduced: 'not_applicable',
      findings: [],
      test_run:
        role === 'test_run'
          ? {
              profile: 'node-test',
              sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: null },
              baseline: suite(),
              tests_only: null,
              candidate: suite(),
              tool_versions: {},
            }
          : null,
      summary: 'Looked at it.',
      started_at: NOW - 2000,
      finished_at: NOW - 1000,
      ...over,
    },
  };
}

const judge = (attestations: CountedAttestation[], over: Partial<GateInput> = {}): GateResult =>
  evaluateGate({
    task,
    task_digest: digest,
    candidate_digest: digest,
    changeset,
    implementer: { device_id: 'github:dana', owner: 'Dana', standing: 'verified', revoked: false },
    attestations,
    approved_recipes: [digest],
    now: NOW,
    ...over,
  });

const everyone = [report('ann', 'correctness'), report('bob', 'security'), report('cem', 'test_run')];

test('three independent people are enough, and the author is not asked for anything', () => {
  const result = judge(everyone);
  assert.equal(result.decision, 'qualified', JSON.stringify(result.checks));
  assert.equal(result.simulated, false);
  assert.ok(!result.checks.some((check) => /^implementer|^standard_setup|^task_scope/.test(check.id)));
});

test('a missing person, an objection or the author among the reviewers is never enough', () => {
  for (const index of everyone.keys())
    assert.equal(judge(everyone.filter((_, i) => i !== index)).decision, 'pending');
  const objection = report('ann', 'correctness', { verdict: 'fail' });
  assert.equal(judge([objection, ...everyone.slice(1)]).decision, 'changes_requested');
  assert.equal(judge([report('dana', 'correctness'), ...everyone.slice(1)]).decision, 'pending');
  const broken = report('cem', 'test_run');
  broken.predicate.test_run!.candidate = suite(['adds numbers']);
  assert.equal(judge([...everyone.slice(0, 2), broken]).decision, 'changes_requested');
});

test('whoever the maintainer trusts has the last look, and no other', async () => {
  const trusting = async (quality: string, author: string | null = 'dana'): Promise<Partial<GateInput>> => {
    const { policy } = await policyOf(`checks: {}\nquality: {test_profile: node-test, ${quality}}\n`);
    return { task: { ...task, policy, pull_request: { ...task.pull_request!, author } } };
  };
  const status = (result: GateResult): string | undefined =>
    result.checks.find(({ id }) => id === 'final_check')?.status;
  assert.equal(status(judge(everyone)), undefined, 'nothing changes for projects that name nobody');

  const one = await trusting('trusted_reviewers: [Mona, eve]');
  const waiting = judge(everyone, one);
  assert.equal(waiting.decision, 'pending');
  assert.ok(waitsForFinal(waiting), 'everything else has passed');
  assert.ok(!waitsForFinal(judge(everyone.slice(1), one)), 'too early');
  const finished = judge([...everyone, report('mona', 'final')], one);
  assert.equal(finished.decision, 'qualified', JSON.stringify(finished.checks));
  assert.ok(finished.reviewers.some(({ role, owner }) => role === 'final' && owner === 'mona'));
  assert.equal(judge([...everyone, report('ann', 'final')], one).decision, 'pending', 'not on the list');
  // Somebody trusted who takes an ordinary seat would no longer be free at the end.
  const early = [report('mona', 'correctness'), ...everyone.slice(1), report('eve', 'final')];
  assert.equal(judge(early, one).decision, 'pending');
  // What they say against it counts, whichever seat they have.
  const against = judge([...everyone, report('mona', 'final', { verdict: 'fail' })], one);
  assert.equal(against.decision, 'changes_requested');

  const two = await trusting('trusted_reviewers: [mona, eve], final_checks: 2');
  const twice = [...everyone, report('mona', 'final'), report('mona', 'final')];
  assert.equal(judge(twice, two).decision, 'pending');
  assert.equal(
    judge([...everyone, report('mona', 'final'), report('eve', 'final')], two).decision,
    'qualified',
  );

  // Nobody has the last look at their own work. Otherwise the change of the only one on the list never ends.
  const alone = judge(everyone, await trusting('trusted_reviewers: [mona]', 'Mona'));
  assert.equal(alone.decision, 'qualified');
  assert.equal(status(alone), 'note', 'the maintainer reads that there was none');
});

test('the owner can do one of two reviews before the last look, when a volunteer did the other one', async () => {
  const LIST = 'trusted_reviewers: [mona, eve]';
  const over = async (quality = LIST, from: number | null = 9e15): Promise<Partial<GateInput>> => {
    const { policy } = await policyOf(`checks: {}\nquality: {test_profile: node-test, ${quality}}\n`);
    return { task: { ...task, policy, own_checks: { from, people: ['mona'] } } };
  };
  const [ann, bob, cem] = everyone;
  const [mona, last] = [report('mona', 'security'), report('mona', 'final')];
  const decision = async (all: typeof everyone, quality?: string) => judge(all, await over(quality)).decision;
  assert.equal(await decision([ann!, mona, cem!, last]), 'qualified');
  assert.equal(await decision([report('mona', 'correctness'), bob!, cem!, last]), 'qualified');
  assert.equal(await decision([ann!, mona, cem!]), 'pending', 'one review is no last look');
  assert.equal(await decision([ann!, mona, cem!, report('eve', 'final')]), 'qualified');
  assert.equal(await decision([ann!, report('eve', 'security'), cem!, last]), 'pending', 'only on the list');
  assert.equal(await decision([report('eve', 'correctness'), mona, cem!, last]), 'pending', 'no volunteer');
  assert.equal(await decision([ann!, bob!, report('mona', 'test_run'), last]), 'pending', 'no review');
  const failed = report('ann', 'correctness', { verdict: 'fail' });
  assert.notEqual(await decision([failed, mona, cem!, last]), 'qualified');
  const never = judge([ann!, mona, cem!, last], await over(LIST, null));
  assert.equal(never.decision, 'pending', 'the project leaves all checks to volunteers');

  const mine = report('mona', 'correctness');
  const named = 'trusted_reviewers: [mona], security_reviewers: [bob]';
  assert.equal(await decision([mine, bob!, cem!, last], named), 'pending', 'bob is no volunteer');
  // Only a board that cheats hands out a security review to somebody else there.
  const other = 'trusted_reviewers: [mona], security_reviewers: [sue]';
  const cheated = judge([mine, bob!, cem!, last], await over(other));
  assert.equal(cheated.decision, 'pending');
  assert.deepEqual(
    cheated.reviewers.map(({ owner, role }) => [owner, role]),
    [
      ['cem', 'test_run'],
      ['mona', 'final'],
    ],
  );
  const whole = judge([mine, bob!, report('sue', 'security'), cem!, last], await over(other));
  assert.equal(whole.decision, 'pending', 'and the one that counts is of the project');
});

test('one volunteer is enough only together with a final check', async () => {
  const quality = 'test_profile: node-test, independent_reviews: 1';
  const parsed = (more: string) =>
    parsePolicy(`version: 1\nenabled: true\nchecks: {}\nquality: {${quality}${more}}\n`);
  assert.equal((await parsed('')).ok, false);
  assert.equal((await parsed(', trusted_reviewers: [mona], final_checks: 2')).ok, false, 'can never be met');
  const { policy } = await policyOf(`checks: {}\nquality: {${quality}, trusted_reviewers: [mona]}\n`);
  const by = (author: string): Partial<GateInput> => ({
    task: { ...task, policy, pull_request: { ...task.pull_request!, author } },
  });
  const few = [report('bob', 'security'), report('cem', 'test_run'), report('mona', 'final')];
  assert.equal(judge(few, by('dana')).decision, 'qualified', JSON.stringify(judge(few, by('dana')).checks));
  assert.equal(judge(few.slice(0, 2), by('dana')).decision, 'pending');
  assert.equal(judge(few.slice(1), by('dana')).decision, 'pending', 'somebody else always looks for safety');
  assert.equal(judge(few, by('mona')).decision, 'pending', 'without a final check it takes two volunteers');
  assert.equal(judge(everyone, by('mona')).decision, 'qualified');
  assert.deepEqual(accountsNeeded(policy), { volunteers: 3, trusted: 1 });
});

test('a maintainer can choose whose AI does the security review', async () => {
  const naming = async (quality: string, author = 'dana'): Promise<Partial<GateInput>> => {
    const { policy } = await policyOf(`checks: {}\nquality: {test_profile: node-test, ${quality}}\n`);
    return { task: { ...task, policy, pull_request: { ...task.pull_request!, author } } };
  };
  const status = (result: GateResult, id: string): string | undefined =>
    result.checks.find((check) => check.id === id)?.status;
  const others = [report('ann', 'correctness'), report('cem', 'test_run')];

  const mine = await naming('security_reviewers: [Mona]');
  const stranger = judge([...others, report('bob', 'security')], mine);
  assert.equal(stranger.decision, 'pending');
  assert.equal(status(stranger, 'security_review'), 'missing', 'bob is not on the list');
  const done = judge([...others, report('mona', 'security')], mine);
  assert.equal(done.decision, 'qualified', JSON.stringify(done.checks));
  assert.equal(status(done, 'final_check'), undefined, 'this is no last look');
  assert.deepEqual(
    done.reviewers.filter(({ named }) => named).map(({ owner }) => owner),
    ['mona'],
  );
  const own = judge([...others, report('mona', 'security')], {
    ...(await naming('security_reviewers: [mona]', 'Mona')),
    implementer: { device_id: 'github:mona', owner: 'Mona', standing: 'verified', revoked: false },
  });
  assert.equal(own.decision, 'pending', 'nobody checks their own work');
  // What anybody else says against a change still counts.
  const against = report('bob', 'security', { verdict: 'fail' });
  assert.equal(judge([...others, report('mona', 'security'), against], mine).decision, 'changes_requested');

  // On both lists: two jobs, and the last look still comes last.
  const both = await naming('security_reviewers: [mona], trusted_reviewers: [mona]');
  const first = judge([...others, report('mona', 'security')], both);
  assert.ok(waitsForFinal(first), 'the security review is no last look');
  const last = [...others, report('mona', 'security'), report('mona', 'final')];
  assert.equal(judge(last, both).decision, 'qualified');
  assert.equal(judge(last.slice(1), both).decision, 'pending', 'somebody else always looks, too');
  const parsed = (quality: string) =>
    parsePolicy(`version: 1\nenabled: true\nchecks: {}\nquality: {test_profile: node-test, ${quality}}\n`);
  const alone = await parsed(
    'independent_reviews: 1, security_reviewers: [Mona, eve], trusted_reviewers: [mona]',
  );
  assert.ok(!alone.ok, 'two accounts have to look');
  assert.match(alone.problems.join(), /name Mona in only one of the two lists/);
  assert.ok(
    (await parsed('independent_reviews: 1, security_reviewers: [eve], trusted_reviewers: [mona]')).ok,
  );
  const { policy } = await policyOf(
    'volunteers: {only: [ann, cem]}\nquality: {test_profile: node-test, security_reviewers: [mona], trusted_reviewers: [mona]}\n',
  );
  assert.ok(mayHelp(policy, 'MONA'), 'need not be named twice');
  assert.deepEqual(accountsNeeded(policy), { volunteers: 4, trusted: 0 });
});

test('a maintainer can name everybody who may work on the project', async () => {
  const { policy } = await policyOf(
    'checks: {}\nvolunteers: {only: [Ann, bob, cem]}\nquality: {test_profile: node-test}\n',
  );
  const only = { task: { ...task, policy } };
  assert.equal(judge(everyone, only).decision, 'qualified');
  const stranger = [report('zoe', 'correctness'), ...everyone.slice(1)];
  assert.equal(judge(stranger, only).decision, 'pending');
  const objection = [...everyone, report('zoe', 'correctness', { verdict: 'fail' })];
  assert.equal(judge(objection, only).decision, 'changes_requested', 'an objection counts from anybody');
  assert.ok(mayHelp(policy, 'ANN') && !mayHelp(policy, 'zoe'));
});

test('an approval whose AI was not shown all of the change does not count', () => {
  const activity = (parts: number): Activity => ({
    log: `sha256:${'d'.repeat(64)}`,
    shown: { parts, of: 3 },
    files_opened: 2,
    searches: 1,
    sent_back: 0,
  });
  const judged = (parts: number, verdict: 'pass' | 'fail' = 'pass') =>
    judge([
      report('bob', 'security', { activity: activity(parts), verdict }),
      ...everyone.slice(0, 1),
      ...everyone.slice(2),
    ]);
  assert.equal(everyone[1]!.assigned_role, 'security');
  assert.equal(judged(3).decision, 'qualified');
  assert.equal(judged(2).decision, 'pending');
  assert.equal(judged(2, 'fail').decision, 'changes_requested', 'an objection counts whatever they saw');
  assert.ok(ActivitySchema.safeParse(activity(3)).success);
  assert.ok(!ActivitySchema.safeParse(activity(4)).success);
});

test('the rules for volunteers’ own changes do not apply, the ones against deception do', async () => {
  const strict = await policyOf(
    'checks: {}\nchanges: {max_files: 1, max_diff_lines: 1, allowed_paths: ["docs/**"]}\n',
  );
  const failed = async (path: string, before: string | null, after: string, type: TaskEnvelope['type']) =>
    staticChecks(strict.policy, type, {
      ...changeset,
      files: [(await buildFileChange(path, before, after))!],
    })
      .filter((check) => check.status === 'fail')
      .map((check) => check.id);
  assert.deepEqual(await failed('src/a.js', 'one\n', 'two\n', 'pull_request'), []);
  assert.deepEqual(await failed('src/a.js', 'one\n', 'two\n', 'documentation'), [
    'size_limits',
    'paths_allowed',
    'task_scope',
  ]);
  assert.deepEqual(await failed('src/a.js', null, 'a\u200bb\n', 'pull_request'), ['no_deceptive_text']);
  assert.deepEqual(await failed('test/a.test.js', "test('x', f);\n", 'f();\n', 'pull_request'), [
    'no_test_weakening',
  ]);
  const hidden = { ...changeset, files: [(await buildFileChange('src/a.js', null, 'a\u200bb\n'))!] };
  assert.equal(judge(everyone, { changeset: hidden }).decision, 'changes_requested');
  // The maintainer asked for people to look at it, so a pattern alone does not end the check.
  assert.equal(judge(everyone.slice(1), { changeset: hidden }).decision, 'pending');
  const objection = report('ann', 'correctness', { verdict: 'fail' });
  assert.equal(judge([objection], { changeset: hidden }).decision, 'changes_requested');
});

test('files that decide what gets installed are pointed out, not refused', async () => {
  const files = [(await buildFileChange('package.json', null, '{}\n'))!];
  const result = judge(everyone, { changeset: { ...changeset, files } });
  assert.equal(result.decision, 'qualified', JSON.stringify(result.checks));
  assert.match(result.checks.find((check) => check.id === 'paths_allowed')!.detail, /package\.json/);
});

test('a project without a way to run tests cannot have code checked', async () => {
  const docs = await policyOf('checks: {}\n');
  const other = { ...task, policy: docs.policy, policy_digest: docs.digest };
  const read = (people: CountedAttestation[]) =>
    people.map((item) => ({ ...item, predicate: { ...item.predicate, policy_digest: docs.digest } }));
  const tests = ({ checks }: GateResult) => checks.find(({ id }) => id === 'independent_test_run');
  // Two reviewers are enough, because nobody is asked to run anything.
  const people = read(everyone.slice(0, 2));
  const code = judge(people, { task: other });
  assert.equal(code.decision, 'changes_requested');
  assert.equal(tests(code)?.status, 'fail');
  const pages = [(await buildFileChange('docs/a.md', 'one\n', 'two\n'))!];
  const read_only = judge(people, { task: other, changeset: { ...changeset, files: pages } });
  assert.equal(read_only.decision, 'qualified');
  assert.match(tests(read_only)!.detail, /^nothing was run: /);
});

test('such work ends with a report and can never become a pull request of ours', () => {
  assert.equal(nextState('eligible', 'pull_request_accepted'), 'independent_review');
  assert.equal(nextState('independent_review', 'check_reported'), 'checked');
  for (const event of ['release_authorized', 'gate_qualified', 'implementation_claimed'] as const)
    assert.throws(() => nextState('checked', event));
  assert.equal(TaskEnvelopeSchema.safeParse({ ...task, pull_request: undefined }).success, false);
  assert.equal(TaskEnvelopeSchema.safeParse({ ...task, type: 'bugfix' }).success, false);
});
