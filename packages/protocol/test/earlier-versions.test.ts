import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type CountedAttestation,
  type Evidence,
  evaluateGate,
  finalReviewers,
  type GateInput,
  type GateResult,
  madeWithoutWords,
  type Predicate,
  parsePolicy,
  renderPullRequest,
  type TaskEnvelope,
  TaskEnvelopeSchema,
  toldIn,
  URI,
  wasToldMore,
} from '../src/index.ts';

/** A change that several people wrote one after the other, and checks by people of the project itself. */

const DAY = 24 * 60 * 60_000;
const NOW = 1_800_000_000_000;
const digest = `sha256:${'1'.repeat(64)}`;
const commit = 'a'.repeat(40);
const changeset = {
  ...{ schema: URI.candidate, baseline_commit: commit },
  files: [(await buildFileChange('README.md', 'one\n', 'two\n'))!],
};

async function taskWith(quality = '', own_checks?: TaskEnvelope['own_checks']): Promise<TaskEnvelope> {
  const parsed = await parsePolicy(
    `version: 1\nenabled: true\ntasks: {types: [documentation]}\nquality: {${quality}}\n`,
  );
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  const { policy, digest: policy_digest } = parsed;
  return TaskEnvelopeSchema.parse({
    ...{ schema: URI.task, epoch: 1, repository: { host: 'github.com', owner: 'org', name: 'project' } },
    origin: {
      ...{ source: 'ai-contributions', adapter_version: '1', external_id: null, external_url: null },
      authorization: { kind: 'policy_file', reference: '.github/ai-contributions.yml', digest },
    },
    issue: { number: 7, content_digest: digest },
    baseline: { branch: 'main', commit },
    ...{ policy, policy_digest, type: 'documentation', acceptance_criteria: [] },
    untrusted: { title: 'Say how to install it', body: 'It is missing.' },
    ...(own_checks && { own_checks }),
  });
}

function said(
  task: TaskEnvelope,
  owner: string,
  role: Predicate['role'],
  over: Partial<Predicate> = {},
): CountedAttestation {
  return {
    ...{ candidate: digest, assigned_role: role },
    by: { device_id: `dev_${owner}`, owner, standing: 'verified', revoked: false },
    predicate: {
      ...{ role, mode: 'live', performed_by: 'agent', task_digest: digest },
      ...{ policy_digest: task.policy_digest, baseline_commit: commit, recipe_digest: digest },
      lease_id: `${owner}-${role}`,
      agent: {
        ...{ adapter: 'x', adapter_version: '1', provider: 'p', model: 'm' },
        model_confidence: 'self_reported',
      },
      ...{ verdict: 'pass', issue_reproduced: 'not_attempted', findings: [], test_run: null },
      ...{ summary: 'Looked at it.', started_at: NOW - 2, finished_at: NOW - 1 },
      ...over,
    },
  };
}

type Seat = [owner: string, role: Predicate['role'], over?: Partial<Predicate>];
/** Dana wrote the version that counts. */
const decide = (task: TaskEnvelope, seats: Seat[], over: Partial<GateInput> = {}): GateResult =>
  evaluateGate({
    ...{ task, task_digest: digest, candidate_digest: digest, changeset, now: NOW },
    implementer: { device_id: 'dev_dana', owner: 'dana', standing: 'verified', revoked: false },
    attestations: [said(task, 'dana', 'implementer'), ...seats.map((seat) => said(task, ...seat))],
    approved_recipes: [digest],
    ...over,
  });

test('whoever wrote an earlier version counts as an author, whatever became of that version', async () => {
  const task = await taskWith();
  const seats: Seat[] = [
    ['ann', 'correctness'],
    ['bob', 'security'],
  ];
  assert.equal(decide(task, seats).decision, 'qualified');
  assert.equal(decide(task, seats, { writers: ['Ann'] }).decision, 'pending');
  assert.equal(decide(task, seats, { writers: ['cleo'] }).decision, 'qualified');

  const trusted = await taskWith('trusted_reviewers: [Tess, uli]');
  assert.deepEqual([...finalReviewers(trusted, 'dana', ['tess'])], ['uli']);
  const none = decide(await taskWith('trusted_reviewers: [Tess]'), seats, { writers: ['tess'] });
  assert.equal(none.decision, 'qualified', 'nobody is left for the last look');
  assert.match(JSON.stringify(none.checks), /everybody on your list .* wrote a version of this change/);
});

test('an earlier problem that is not solved stops a change, also next to a "pass"', async () => {
  const task = await taskWith();
  const answered = (state: 'solved' | 'not_solved' | 'was_none'): Seat[] => [
    ['ann', 'correctness', { earlier: [{ state, note: 'I looked again.' }] }],
    ['bob', 'security'],
  ];
  assert.equal(decide(task, answered('solved')).decision, 'qualified');
  assert.equal(decide(task, answered('was_none')).decision, 'qualified');
  const { decision, checks } = decide(task, answered('not_solved'));
  assert.equal(decision, 'changes_requested');
  assert.match(
    checks.find(({ id }) => id === 'no_objection')!.detail,
    /an earlier review found is not solved/,
  );
});

test('a check by the project carries its mark whatever time it names, and only a late one fills two seats', async () => {
  const people = ['org', 'maintainer'];
  const later = await taskWith('', { from: NOW + DAY, people });
  const early = decide(later, [
    ['maintainer', 'correctness'],
    ['bob', 'security'],
  ]);
  assert.equal(early.decision, 'qualified', 'they got it like a volunteer');
  const [mine, other] = ['maintainer', 'bob'].map((name) =>
    early.reviewers.find(({ owner }) => owner === name),
  );
  assert.deepEqual([mine!.owner, mine!.own, mine!.early], ['maintainer', true, true]);
  assert.deepEqual([other!.own, other!.early], [undefined, undefined]);
  const both: Seat[] = [
    ['maintainer', 'correctness'],
    ['maintainer', 'security'],
  ];
  assert.equal(decide(later, both).decision, 'pending');

  const never = decide(await taskWith('own_checks_after_days: never', { from: null, people }), [
    ['maintainer', 'correctness'],
    ['bob', 'security'],
  ]);
  assert.deepEqual(
    [never.decision, never.reviewers[0]!.own, never.reviewers[0]!.early],
    ['qualified', true, true],
  );

  const now = decide(await taskWith('', { from: NOW - DAY, people }), both);
  assert.equal(now.decision, 'qualified');
  assert.deepEqual(
    now.reviewers.map(({ own, early }) => [own, early]),
    [
      [true, undefined],
      [true, undefined],
    ],
  );
});

test('whoever wrote the change never fills the place of somebody who objected and is gone', async () => {
  const task = await taskWith('', { from: NOW - DAY, people: ['org', 'dana'] });
  const seats: Seat[] = [
    ['dana', 'correctness'],
    ['bob', 'security'],
  ];
  assert.equal(decide(task, seats).decision, 'qualified', 'after the days, also the own change');
  assert.equal(decide(task, seats, { left_objections: ['correctness'] }).decision, 'pending');
  const more: Seat[] = [...seats, ['cleo', 'security']];
  assert.equal(decide(task, seats, { left_objections: ['security'] }).decision, 'pending', 'one more');
  assert.equal(decide(task, more, { left_objections: ['security'] }).decision, 'qualified');
  const somebody: Seat[] = [
    ['org', 'correctness'],
    ['ann', 'correctness'],
    ['bob', 'security'],
  ];
  assert.equal(decide(task, somebody, { left_objections: ['correctness'] }).decision, 'qualified');
  assert.equal(
    decide(task, somebody, { left_objections: ['correctness'], writers: ['org'] }).decision,
    'pending',
  );
});

async function bodyWith(
  earlier?: Evidence['earlier'],
  residual: GateResult['residual_findings'] = [],
  without_words: string | null = null,
) {
  const task = await taskWith();
  const gate: GateResult = {
    ...{ decision: 'qualified', simulated: false, checks: [], residual_findings: residual, reviewers: [] },
  };
  return renderPullRequest({
    ...{ task, gate, changeset, implementer_summary: 'Says it.', candidate_digest: digest, test_run: null },
    author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
    evidence_url: 'https://verify.example/x',
    evidence_digest: `sha256:${'2'.repeat(64)}`,
    freshness: [],
    ...(earlier && { earlier }),
    without_words,
  }).body;
}

test('the pull request says how often it went back, who wrote a part, and what was called no problem', async () => {
  assert.doesNotMatch(await bodyWith(), /went back/);
  const writers = [
    { owner: 'dana', part: true },
    { owner: 'ann', part: true },
    { owner: 'given-up', part: false },
  ];
  const never_right = [
    { review: 1, said: 'The word is @wrong.' },
    { review: 2, said: null },
  ];
  const body = await bodyWith({ versions: 2, writers, never_right });
  assert.match(
    body,
    /2 versions before this went back after reviews\. Another account wrote a part of it with AI: `?ann`?\./,
  );
  assert.doesNotMatch(body, /given-up/, 'nothing of theirs is in it');
  assert.match(body, /- Review 1 named a serious problem, and everybody who reviewed the next version said/);
  assert.match(
    body,
    /- Review 2 named a serious problem for safety or in another file, .* Only you can read the words/,
  );
  assert.doesNotMatch(body, /(?<!`[^`\n]*)@wrong/, 'words of strangers call nobody');

  const alone = await bodyWith({ versions: 1, writers: [writers[0]!], never_right: [] });
  assert.match(alone, /One version before this went back after reviews\.\n/);
});

test('the pull request repeats what was said in the name of the project, and by which account', async () => {
  const before = { versions: 1, writers: [{ owner: 'dana', part: true }], never_right: [] };
  assert.doesNotMatch(await bodyWith(before), /in the name of this project/);
  const said = [
    { by: 'boss', words: 'The old word is meant to stay.', tests: [] },
    { by: null, words: 'Ask @boss `now`.', tests: [] },
    { by: 'boss', words: null, tests: ['keeps the word'] },
  ];
  const body = await bodyWith({ ...before, said });
  assert.match(
    body,
    /\*\*Said in the name of this project,\*\* .*: `boss`: `The old word is meant to stay\.`; /,
  );
  assert.match(body, /; an account that is gone: `Ask @/);
  assert.match(
    body,
    /; `boss`: the tests are right as they are \(`keeps the word`\)\. If one of these was not you/,
  );
  assert.doesNotMatch(body, /@boss/, 'it calls nobody');
});

test('a statement proves what its reviewer was shown', async () => {
  const work = { explained: ['It is meant to stay.'], tests_are_right: ['one', 'two'] };
  const told = await toldIn(work);
  assert.equal(told.length, 4);
  const said = [
    { words: 'It is meant to stay.', tests: [] },
    { words: null, tests: ['one'] },
    { words: null, tests: ['two'] },
  ];
  assert.equal(await wasToldMore(told, said), false);
  assert.equal(await wasToldMore(told, [...said, { words: 'Something later.', tests: [] }]), false);
  for (const left_out of said.keys())
    assert.equal(await wasToldMore(told, said.toSpliced(left_out, 1)), true, String(left_out));
  assert.deepEqual([await toldIn({}), await wasToldMore(undefined, [])], [[], false]);
});

test('the maintainer reads when a review was made without the last thing that the project said', async () => {
  const said = [
    { by: 'boss', words: 'It is meant to stay.', tests: [] },
    { by: 'boss', words: null, tests: ['one'] },
  ];
  const [all, first] = await Promise.all([
    toldIn({ explained: ['It is meant to stay.'], tests_are_right: ['one'] }),
    toldIn({ explained: ['It is meant to stay.'] }),
  ]);
  const by = (assigned_role: Predicate['role'], told?: string[], verdict: Predicate['verdict'] = 'pass') => ({
    assigned_role,
    predicate: { verdict, ...(told && { told }) } as Predicate,
  });
  const others = [by('implementer'), by('test_run'), by('correctness', undefined, 'inconclusive')];
  assert.equal(await madeWithoutWords([...others, by('correctness', all)], said), null);
  assert.equal(await madeWithoutWords([by('correctness')], []), null);
  const words = await madeWithoutWords([...others, by('correctness', all), by('security', first)], said);
  assert.match(words!, /^1 of 2 reviews was made without the last thing that this project said, /);
  assert.match((await madeWithoutWords([by('security'), by('final')], said))!, /^2 of 2 reviews were /);
  const before = { versions: 1, writers: [], never_right: [], said };
  assert.ok((await bodyWith(before, [], words)).includes(` ${words} If one of these was not you`));
  assert.doesNotMatch(await bodyWith(before), /made without/);
});

test('small remarks stand under "Worth a look" and not under the risks', async () => {
  const body = await bodyWith(undefined, [
    { severity: 'low', category: 'other', path: 'README.md', line: 1, summary: 'A shorter word would do.' },
  ]);
  const [before, risks] = body.split('**Known risks**');
  assert.match(before!, /\*\*Worth a look\.\*\*[^*]*- low: `?A shorter word would do\./);
  assert.doesNotMatch(risks!, /shorter word/);
});

test('below a problem that was taken back, nobody reads that reviewers never named one', async () => {
  const never_right = [{ review: 1, said: 'The word is wrong.' }];
  const body = await bodyWith({ versions: 1, writers: [], never_right });
  assert.match(
    body,
    /- Review 1 named a serious problem[^\n]*\n- The reviews of this version reported none\./,
  );
  assert.match(await bodyWith(), /- Reviewers reported none\./);
});

test('a remark that is not shown is counted', async () => {
  const remark = { severity: 'low', category: 'other', path: null, line: null, summary: 'A word.' } as const;
  assert.match(
    await bodyWith(undefined, Array(8).fill(remark)),
    /- low: `A word\.`\n- The evidence lists 3 more\./,
  );
  assert.doesNotMatch(await bodyWith(undefined, Array(5).fill(remark)), /lists/);
});
