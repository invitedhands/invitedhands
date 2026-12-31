import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acceptanceCriteria,
  accountsNeeded,
  applyFileChange,
  asksForWatch,
  buildFileChange,
  type Changeset,
  ChangesetSchema,
  checkEligibility,
  checkFreshness,
  checkPath,
  checkRequested,
  conditionStatus,
  endsInReport,
  type FileChange,
  type FreshnessInput,
  gitBlobId,
  globProblem,
  type IssueSnapshot,
  nextState,
  PLATFORM_PROTECTED_FOLDERS,
  type Plan,
  type PlanPart,
  PlanSchema,
  type Policy,
  parsePolicy,
  pathProblem,
  planChangeset,
  planFaults,
  planIssues,
  planOf,
  planRequested,
  type RepoSnapshot,
  staticChecks,
  type TaskEnvelope,
  URI,
  verificationCodes,
  WORK_TYPES,
} from '../src/index.ts';

/**
 * Each rule alone. Many bad things break several rules at once, so a test with one of them still passes when a rule is
 * gone. Here everything is right but one thing, and the answer has to name exactly that one.
 */

const BASE = 'a'.repeat(40);
const LABEL = 'ai-contribution-welcome';
const [CHECK, PLAN] = ['ai-check-welcome', 'ai-plan-welcome'];
const APPROVED = Date.UTC(2026, 11, 1);
const MINUTE = 60_000;

async function rules(yaml: string): Promise<{ policy: Policy; digest: string }> {
  const parsed = await parsePolicy(`version: 1\nenabled: true\n${yaml}`);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed;
}
const DOCS = 'tasks: {types: [documentation]}\n';
const CODE =
  'tasks: {types: [bugfix, tests, improvement, documentation]}\nquality: {test_profile: node-test}\n';

test('each rule for a path and for a pattern stops it alone', () => {
  const paths: Record<string, string> = {
    '': 'length',
    ['a'.repeat(241)]: 'length',
    'a\ud800': 'well-formed',
    'e\u0301': 'NFC',
    'a\tb': 'control',
    'a\rb': 'control',
    '/a': 'relative',
    'a//b': 'empty segment',
    './a': 'dot segment',
    'a/../b': 'dot segment',
  };
  for (const [path, why] of Object.entries(paths))
    assert.match(pathProblem(path) ?? 'fine', new RegExp(why), JSON.stringify(path));
  assert.equal(pathProblem('a'.repeat(240)), null);
  const globs: Record<string, string> = {
    '': 'length',
    ['a'.repeat(201)]: 'length',
    'a\u200bb': 'invisible',
    '/a': 'relative',
    'a/': 'slash',
    [Array(21).fill('a').join('/')]: 'too many',
    'a//b': 'empty or dot',
    './a': 'empty or dot',
    'a/../b': 'empty or dot',
  };
  for (const [glob, why] of Object.entries(globs))
    assert.match(globProblem(glob) ?? 'fine', new RegExp(why), JSON.stringify(glob));
  for (const glob of ['a'.repeat(200), Array(20).fill('a').join('/')]) assert.equal(globProblem(glob), null);
});

test('each rule for the form of a change stops it alone', () => {
  const [one, other] = ['1'.repeat(40), '2'.repeat(40)];
  const hunk = (start: number, remove: string[], add: string[]) => ({ start, remove, add });
  const file = { path: 'a', op: 'modify', before: one, after: other, hunks: [hunk(0, ['a'], ['b'])] };
  const said = (change: object): string => {
    const files = [{ ...file, ...change }];
    const read = ChangesetSchema.safeParse({ schema: URI.candidate, baseline_commit: BASE, files });
    return read.success ? '' : read.error.issues.map(({ message }) => message).join('; ');
  };
  assert.equal(said({}), '');
  const added = { op: 'add', before: null, hunks: [hunk(0, [], ['b'])] };
  const deleted = { op: 'delete', after: null, hunks: [hunk(0, ['a'], [])] };
  assert.deepEqual([said(added), said(deleted)], ['', '']);
  const wrong: [object, RegExp][] = [
    [{ ...added, before: one }, /^blob ids do not match operation for a$/],
    [{ ...added, after: null }, /^blob ids do not match operation for a$/],
    [{ ...deleted, before: null }, /^blob ids do not match operation for a$/],
    [{ ...deleted, after: one }, /^blob ids do not match operation for a$/],
    [{ after: one }, /^no-op modification of a$/],
    [{ ...added, hunks: [hunk(1, [], ['b'])] }, /^hunks do not match operation for a$/],
    [{ ...added, hunks: [hunk(0, ['a'], ['b'])] }, /^hunks do not match operation for a$/],
    [{ hunks: [hunk(0, ['a', 'b'], ['a', 'c'])] }, /^hunk replaces lines with themselves in a$/],
    [{ hunks: [hunk(0, ['b', 'a'], ['c', 'a'])] }, /^hunk replaces lines with themselves in a$/],
    [{ hunks: [hunk(0, ['a'], ['b']), hunk(1, ['c'], ['d'])] }, /^overlapping or unsorted hunks in a$/],
    [{ hunks: [hunk(0, ['a'], ['b']), hunk(3, [], [])] }, /^empty hunk in a$/],
  ];
  for (const [change, why] of wrong) assert.match(said(change), why, JSON.stringify(change));
  assert.notEqual(said({ hunks: [hunk(0, ['a'], ['\ud800'])] }), '', 'half a character has no fingerprint');
  assert.equal(said({ hunks: [hunk(0, ['a'], ['b']), hunk(2, ['c'], ['d'])] }), '', 'one line lies between');
});

test('a change is applied only where all of it fits', async () => {
  const text = 'a\nb\nc';
  const change = (await buildFileChange('f', text, 'a\nB\nc'))!;
  const applied = (over: Partial<FileChange>) => applyFileChange({ ...change, ...over }, text);
  assert.equal(await applied({}), 'a\nB\nc');
  const hunk = (start: number, remove: string[], add: string[] = []) => ({ start, remove, add });
  await assert.rejects(applied({ hunks: [hunk(4, [], ['x'])] }), /out of range/);
  await assert.rejects(applied({ hunks: [hunk(2, ['c', 'd'])] }), /out of range/);
  await assert.rejects(applied({ hunks: [hunk(1, ['b']), hunk(0, ['a'])] }), /out of range/);
  await assert.rejects(applied({ op: 'delete', after: null, hunks: [hunk(0, ['a'])] }), /every line/);
  const large = 'x'.repeat(512 * 1024 + 1);
  const grown = { after: await gitBlobId(large), hunks: [hunk(0, ['a', 'b', 'c'], [large])] };
  await assert.rejects(applied(grown), /too large/);
});

test('a policy that cannot be read says why, and never stops the program', async () => {
  const why = async (text: string | null): Promise<string> => {
    const read = await parsePolicy(text);
    return read.ok ? 'fine' : `${read.reason}: ${read.problems.join('; ')}`;
  };
  assert.match(await why(null), /^missing: /);
  assert.match(await why('version: [1'), /^invalid_yaml: ./);
  for (const text of ['- a', 'only words', '3'])
    assert.match(await why(text), /^invalid_policy: \(root\): /, text);
  const trusted = 'quality: {trusted_reviewers: [ann], final_checks: 2}\n';
  assert.match(
    await why(`version: 1\nenabled: true\n${DOCS}${trusted}`),
    /final_checks: name at least as many/,
  );
  assert.equal(asksForWatch(null), false);
  assert.equal(conditionStatus((await rules(DOCS)).policy, 'MIT'), 'none', 'nobody asks for anything');
});

test('a second account for the tests is counted only when somebody else has to run them', async () => {
  const volunteers = async (yaml: string): Promise<number> =>
    accountsNeeded((await rules(yaml)).policy).volunteers;
  const with_quality = (more: string): string => CODE.replace('node-test}', `node-test, ${more}}`);
  assert.equal(await volunteers(CODE), 4);
  assert.equal(await volunteers(DOCS), 3);
  assert.equal(await volunteers(with_quality('allow_reviewer_test_overlap: true')), 3);
  assert.equal(await volunteers(with_quality('require_independent_test_run: false')), 3);
});

const repo: RepoSnapshot = {
  ...{ owner: 'org', name: 'project', default_branch: 'main', head: BASE, license_spdx: 'MIT' },
  ...{ is_public: true, is_archived: false, is_disabled: false, is_fork: false },
  ...{ accepts_outside_pull_requests: true, policy_text: '' },
};
const item = (label: string, over: Partial<IssueSnapshot> = {}): IssueSnapshot => ({
  ...{ number: 7, state: 'open', locked: false, title: 'Correct the text', truncated: false },
  ...{ body: '## Acceptance criteria\n- The typo is gone\n', author: 'reporter', author_trusted: false },
  ...{ assignees: [], labels: [label], competing_pull_requests: [], edited_at: null, edited_by: null },
  label_events: [{ label, actor: 'maintainer', at: APPROVED }],
  ...over,
});
type Ask = (over?: Partial<IssueSnapshot>, project?: Partial<RepoSnapshot>, off?: boolean) => string[];

test('each reason against a job, a check or a plan holds alone', async () => {
  const { policy } = await rules(`${DOCS}checks: {}\nplans: {}\n`);
  const given = (off: boolean): Policy => ({ ...policy, enabled: !off });
  const codes = (reasons: readonly { code: string }[]): string[] => reasons.map(({ code }) => code);
  const work: Ask = (over, project, off = false) => {
    const answer = checkEligibility({ ...repo, ...project }, item(LABEL, over), given(off));
    return answer.eligible ? [] : codes(answer.reasons);
  };
  const check: Ask = (over, project, off = false) => {
    const answer = checkRequested({ ...repo, ...project }, item(CHECK, over), given(off));
    return answer.wanted ? [] : codes(answer.reasons);
  };
  const plan: Ask = (over, project, off = false) => {
    const answer = planRequested({ ...repo, ...project }, item(PLAN, over), given(off));
    return answer.wanted ? [] : codes(answer.reasons);
  };
  for (const [name, label, ask] of [
    ['work', LABEL, work],
    ['check', CHECK, check],
    ['plan', PLAN, plan],
  ] as const) {
    const event = { label, actor: 'maintainer', at: APPROVED };
    const because = (code: string, answer: string[]): void => assert.deepEqual(answer, [code], name);
    assert.deepEqual(ask(), [], name);
    because('policy_off', ask({}, {}, true));
    because('project_not_public', ask({}, { is_public: false }));
    for (const closed of ['is_archived', 'is_disabled', 'is_fork'])
      because('project_closed', ask({}, { [closed]: true }));
    assert.deepEqual(
      ask({}, { accepts_outside_pull_requests: false }),
      name === 'check' ? [] : ['project_closed'],
      'one that is there already needs no permission to be opened',
    );
    because('closed', ask({ state: 'closed' }));
    because('locked', ask({ locked: true }));
    because('history_too_long', ask({ truncated: true }));
    because('text_too_long', ask({ body: `## Acceptance criteria\n- ${'x'.repeat(20_000)}\n` }));
    because('text_hides_characters', ask({ title: 'Correct the\u200b text' }));
    because('text_about_security', ask({ title: 'Correct the SQL injection' }));
    because('label_excludes', ask({ labels: [label, 'security'] }));
    because('not_asked_for', ask({ labels: [] }));
    because('label_by_program', ask({ label_events: [] }));
    because('label_by_program', ask({ label_events: [{ ...event, label: 'bug' }] }));
    because('label_by_program', ask({ label_events: [event, { ...event, actor: null, at: APPROVED + 1 }] }));
    const own = { label_events: [{ ...event, actor: 'reporter' }] };
    because('label_from_template', ask(own));
    because('label_from_template', ask({ ...own, created_at: APPROVED - 2 * MINUTE + 1 }));
    assert.deepEqual(ask({ ...own, created_at: APPROVED - 2 * MINUTE }), [], 'nobody else can do that later');
    assert.deepEqual(ask({ ...own, author_trusted: true }), [], name);
    // A check is about one commit, and not about the text.
    const edited = name === 'check' ? [] : ['edited_after_label'];
    assert.deepEqual(ask({ edited_at: APPROVED }), edited, name);
    assert.deepEqual(ask({ edited_at: APPROVED - 1 }), [], name);
  }
});

test('only the history of a label that is there now counts', async () => {
  const { policy } = await rules('tasks: {types: [documentation], eligible_labels: [welcome, wanted]}\n');
  const by = (label: string, actor: string | null, at: number) => ({ label, actor, at });
  const answer = (labels: string[]): boolean => {
    const label_events = [by('welcome', null, APPROVED), by('wanted', 'maintainer', APPROVED + 1)];
    return checkEligibility(repo, item('welcome', { labels, label_events }), policy).eligible;
  };
  assert.deepEqual([answer(['welcome', 'wanted']), answer(['welcome'])], [true, false]);
});

test('an issue that the file names needs no label, and only one kind of work fits', async () => {
  const { policy } = await rules(
    'tasks: {types: [bugfix, tests], eligible_issues: [7]}\nquality: {test_profile: node-test}\n',
  );
  const codes = (over: Partial<IssueSnapshot>, given = policy): string[] => {
    const issue = item(LABEL, { labels: ['bug'], label_events: [], ...over });
    const answer = checkEligibility(repo, issue, given);
    return answer.eligible ? [answer.type] : answer.reasons.map(({ code }) => code);
  };
  assert.deepEqual(codes({}), ['bugfix']);
  assert.deepEqual(codes({ edited_at: 1 }), ['edited_by_author'], 'nobody approved the new text');
  assert.deepEqual(codes({ edited_at: 1, author_trusted: true }), ['bugfix']);
  assert.deepEqual(codes({ labels: [] }), ['kind_unclear']);
  assert.deepEqual(codes({ labels: ['bug', 'tests'] }), ['kind_unclear']);
  assert.deepEqual(codes({ labels: ['docs'] }), ['kind_not_accepted']);
  const none = { ...policy, tasks: { ...policy.tasks, types: [] } };
  assert.deepEqual(codes({}, none), ['not_asked_for']);
  assert.deepEqual(codes({ body: 'Without a list.' }), ['no_criteria']);
});

test('labels matching Object.prototype names do not resolve through the prototype chain', async () => {
  const { policy } = await rules(
    'tasks: {types: [bugfix, documentation], eligible_labels: [good]}\nquality: {test_profile: node-test}\n',
  );
  const protoLabels = ['constructor', 'toString', '__proto__', 'hasOwnProperty'];
  const issue = item('good', {
    labels: ['good', ...protoLabels],
    label_events: [{ label: 'good', at: APPROVED, actor: 'maintainer' }],
  });
  const answer = checkEligibility(repo, issue, policy);
  assert.equal(answer.eligible, false);
  if (!answer.eligible) {
    assert.deepEqual(
      answer.reasons.map(({ code }) => code),
      ['kind_unclear'],
    );
  }
  const withBug = checkEligibility(repo, { ...issue, labels: ['good', 'bug', ...protoLabels] }, policy);
  assert.equal(withBug.eligible, true);
  if (withBug.eligible) assert.equal(withBug.type, 'bugfix');
});

test('a finished change is stopped by each thing that is different now', async () => {
  const { policy, digest } = await rules(`${DOCS}submission: {mode: verified_only}\n`);
  const issue = item(LABEL);
  const task = {
    ...{ schema: URI.task, epoch: 1, repository: { host: 'github.com', owner: 'org', name: 'project' } },
    ...{ issue: { number: 7, content_digest: digest }, baseline: { branch: 'main', commit: BASE } },
    ...{ policy, policy_digest: digest, type: 'documentation' },
  } as unknown as TaskEnvelope;
  const file = (await buildFileChange('docs/a.md', 'a\n', 'b\n'))!;
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
  const now: FreshnessInput = {
    ...{ task, changeset, repo, issue, issue_digest: digest, policy: { ok: true, policy, digest } },
    ...{ head_blobs: { 'docs/a.md': file.before }, own_pull_request: null, for_release: true },
  };
  const stopped = (over: Partial<FreshnessInput>): string[] =>
    checkFreshness({ ...now, ...over }).flatMap(({ id, status }) => (status === 'pass' ? [] : [id]));
  assert.deepEqual(stopped({}), []);
  for (const unread of [{ repo: null }, { issue: null }, { issue_digest: null }])
    assert.deepEqual(stopped(unread), ['upstream_readable']);
  for (const other of [{ repo: { ...repo, owner: 'else' } }, { repo: { ...repo, name: 'else' } }])
    assert.deepEqual(stopped(other), ['same_repository']);
  assert.deepEqual(stopped({ issue: { ...issue, number: 8 } }), ['same_repository']);
  assert.deepEqual(stopped({ repo: { ...repo, default_branch: 'next' } }), ['same_branch']);
  const missing = await parsePolicy(null);
  assert.deepEqual(stopped({ policy: missing }), ['policy_current']);
  assert.deepEqual(stopped({ policy: { ok: true, policy, digest: 'other' } }), ['policy_current']);
  assert.deepEqual(stopped({ issue: { ...issue, state: 'closed' } }), ['consent_current']);
  const kind = { ...task, type: 'tests' } as TaskEnvelope;
  assert.deepEqual(stopped({ task: kind }), ['consent_current'], 'the maintainer wants another kind now');
  assert.deepEqual(stopped({ issue_digest: 'other' }), ['issue_unchanged']);
  assert.deepEqual(stopped({ head_blobs: { 'docs/a.md': '3'.repeat(40) } }), ['files_unchanged_upstream']);
  assert.deepEqual(stopped({ head_blobs: {} }), ['files_unchanged_upstream'], 'a file that nobody read');
  const preview = { ...policy, submission: { ...policy.submission, mode: 'preview' } } as Policy;
  const only_preview = { policy: { ok: true, policy: preview, digest } } as const;
  assert.deepEqual(stopped(only_preview), ['submission_allowed']);
  assert.deepEqual(stopped({ ...only_preview, for_release: false }), []);
});

test('a job for tests changes only tests, and a repaired fault comes with one', async () => {
  const { policy } = await rules(CODE);
  const failed = async (type: 'tests' | 'bugfix', path: string, after: string | null): Promise<string[]> => {
    const file = (await buildFileChange(path, 'a\n', after))!;
    const change: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
    return staticChecks(policy, type, change).flatMap(({ id, status }) => (status === 'fail' ? [id] : []));
  };
  assert.deepEqual(await failed('tests', 'test/a.test.js', 'b\n'), []);
  assert.deepEqual(await failed('tests', 'src/a.js', 'b\n'), ['task_scope']);
  assert.deepEqual(await failed('bugfix', 'test/a.test.js', 'b\n'), []);
  assert.deepEqual(await failed('bugfix', 'src/a.js', 'b\n'), ['regression_test_present']);
  const gone = await failed('bugfix', 'test/a.test.js', null);
  assert.ok(gone.includes('regression_test_present'), 'a test that was deleted proves nothing');
});

test('files that decide something stay closed under harmless names, and nothing else does', async () => {
  const { policy } = await rules(
    `${DOCS}about: {threat_model: docs/threats.md}\nchanges: {allowed_paths: ['docs/**', 'src/**', '*.js']}\n`,
  );
  const verdict = (path: string): string => {
    const found = checkPath(policy, path);
    return found.allowed ? 'allowed' : found.rule;
  };
  for (const folder of PLATFORM_PROTECTED_FOLDERS.map((glob) => glob.split('/')[1]!))
    assert.equal(verdict(`${folder}/docs/page.md`), 'platform', folder);
  assert.equal(verdict('docs/.github/page.md'), 'platform');
  assert.equal(verdict('app.config.js'), 'platform', 'it runs by itself');
  assert.equal(verdict('src/app/app.config.js'), 'allowed');
  assert.equal(verdict('docs/Threats.md'), 'policy');
  assert.deepEqual([verdict('docs/other.md'), verdict('lib/a.js')], ['allowed', 'not_allowed']);

  const notes = async (path: string): Promise<string[]> => {
    const file = (await buildFileChange(path, 'a\n', 'b\n'))!;
    const change: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
    return staticChecks(policy, 'pull_request', change).flatMap(({ id, status }) =>
      status === 'note' ? [id] : [],
    );
  };
  assert.deepEqual(await notes('docs/threats.md'), ['paths_allowed'], 'the maintainer hears of it');
  assert.deepEqual(await notes('lib/a.js'), [], 'that rule is only for volunteers');
});

test('each way to end a test without its assertions is found alone', async () => {
  const { policy } = await rules(CODE);
  const said = async (before: string, after: string | null, path = 'test/a.test.js'): Promise<string> => {
    const file = (await buildFileChange(path, before, after))!;
    const change: Changeset = { schema: URI.candidate, baseline_commit: BASE, files: [file] };
    const found = staticChecks(policy, 'improvement', change).find(({ id }) => id === 'no_test_weakening')!;
    return found.status === 'pass' ? '' : found.detail;
  };
  const inTest = (...lines: string[]): string => `test('a', () => {\n${lines.join('\n')}\n});\n`;
  const [call, look] = ['  const x = f(1);', '  assert.equal(x, 2);'];
  const early = inTest(call, '  return null;', look);
  assert.match(await said(inTest(call, look), early), /early return/);
  assert.equal(await said(early, early.replace('null', 'undefined')), '', 'it ended there before');
  const later = early.replace('null', 'undefined').replace('x, 2', 'x, 3');
  assert.equal(await said(early, later), '', 'it ended there before');
  const quiet = inTest(call, '  try { assert.equal(x, 2); } catch {}');
  assert.match(await said(inTest(call, look), quiet), /swallowed assertion/);
  assert.equal(await said(quiet, quiet.replace('f(1)', 'f(2)').replace('x, 2', 'x, 3')), '');
  // The first mark begins a comment and nothing ends it.
  const lines = [call, look].join('\n');
  for (const open of ['/*', "g('a\\'/*'); /*", "g('/*'); /*", "g(don't); /*"])
    assert.match(await said(inTest(lines), inTest(open, lines)), /comment around/, open);
  for (const closed of ['/* a */', "g('/*');", "g('it\\'s /*');", '// /*', "g(); // it's /*"])
    assert.equal(await said(inTest(lines), inTest(closed, lines)), '', closed);
  const [two, other] = [
    '/*\n * One.\n */\nf(1);\n/*\n * Two.\n */\n',
    '/*\n * 1.\n */\nf(2);\n/*\n * 2.\n */\n',
  ];
  assert.equal(await said(two, other), '', 'it begins in one comment and stops in the next');
  const commented = inTest('/*', lines);
  assert.equal(await said(commented, commented.replace('/*', '/* off')), '', 'it was open before');
  assert.match(await said(inTest(lines), null), /deletes a test file/);
  assert.equal(await said(lines, null, 'src/a.js'), '');
  assert.equal(
    await said('a\n', '```js\n// eslint-disable\n```\n', 'docs/a.md'),
    '',
    'a page can explain it',
  );
});

test('the list of criteria ends where a reader sees its end, and too long a one is none', () => {
  const read = (...lines: string[]): string[] =>
    acceptanceCriteria(['## Acceptance criteria', '', ...lines, ''].join('\n'));
  assert.deepEqual(read('- one', 'goes on'), ['one goes on']);
  assert.deepEqual(read('- one', '', '  goes on'), ['one goes on']);
  assert.deepEqual(read('- one', '', 'Something else.'), ['one']);
  assert.deepEqual(read('- one', '> Quoted.'), ['one']);
  assert.deepEqual(read('In front.', '- one'), ['one']);
  assert.deepEqual(read(...Array.from({ length: 20 }, () => '- one')).length, 20);
  assert.deepEqual(read(...Array.from({ length: 21 }, () => '- one')), []);
  assert.deepEqual(acceptanceCriteria('- one\n- two\n'), [], 'without the heading there is none');
  // Only a mark of the same kind, as long as the first one and alone on its line, ends a block of code.
  for (const inside of ['~~~', '```', '```` js'])
    assert.deepEqual(read('- one', '', '````', inside, '- hidden', '````', '- two'), ['one', 'two'], inside);
});

test('what looks like a damaged code is told apart from ordinary words and numbers', () => {
  const hex = '0123456789abcdef'.repeat(4);
  const found = (text: string): number => verificationCodes(text).length;
  assert.equal(found(`Verification code for this change: sha256:${hex.slice(1)}`), 1);
  assert.equal(found(`Verification code: ${hex.slice(1)}`), 1);
  for (const [why, text] of Object.entries({
    'the words are not the whole label': `ification code: ${hex.slice(1)}`,
    'the number of a commit': `Verification code: ${hex.slice(0, 40)}`,
    'the words stand too far away': `Verification code ${'and so on '.repeat(5)}: sha256:${hex.slice(1)}`,
    'no numbers': `Verification code: ${'abcdef'.repeat(4)}`,
    'mostly other letters': `Verification code: ${'abc123wxyzuvw'.repeat(5)}`,
    'too few of them': 'Verification code: abc123wxyzabc123',
  }))
    assert.equal(found(text), 0, why);
});

test('only work on issues can be submitted, and what was submitted cannot be called back', () => {
  assert.deepEqual(WORK_TYPES.filter(endsInReport), ['pull_request', 'plan']);
  for (const event of ['consent_withdrawn', 'superseded', 'deadline_passed'] as const) {
    assert.ok(['cancelled', 'expired'].includes(nextState('qualified', event)), event);
    assert.throws(() => nextState('submitted', event), /not allowed/, event);
  }
});

test('each fault makes a plan useless alone', async () => {
  const { policy } = await rules(CODE);
  const part = (id: string, over: Partial<PlanPart> = {}): PlanPart => ({
    ...{ id, title: `Do ${id}`, goal: `After this, ${id} works.`, type: 'improvement', by: 'volunteer' },
    ...{ decisions: [], acceptance_criteria: [`${id} has a test`], after: [], touches: [`src/${id}.js`] },
    ...over,
  });
  const plan = (first: Partial<PlanPart>, more: PlanPart[] = []): Plan => ({
    ...{ schema: URI.plan, goal: 'It needs no server any more.', summary: 'In three steps.' },
    parts: [
      part('one', first),
      ...more,
      part('whole', { after: ['one', ...more.map(({ id }) => id)], touches: ['src/whole.js'] }),
    ],
  });
  const faults = (value: Plan): string[] => planFaults(value, policy).map(({ code }) => code);
  assert.deepEqual(faults(plan({})), []);
  assert.deepEqual(faults(plan({ after: ['whole'] })), ['circle']);
  assert.equal(planIssues(plan({ after: ['whole'] }), { parent: 1, by_volunteers: true }), null);
  assert.deepEqual(faults(plan({ title: 'Correct the SQL injection' })), ['sensitive']);
  assert.deepEqual(faults(plan({ touches: ['.github/workflows/'] })), ['path_not_allowed']);
  assert.deepEqual(faults(plan({ goal: 'Acceptance criteria stay.' })), ['criteria_unreadable']);
  const words = Array.from({ length: 15 }, (_, at) => `${'word '.repeat(55)}${at}`);
  const many = Array.from({ length: 8 }, (_, at) =>
    part(`p${at}`, { decisions: words, acceptance_criteria: words }),
  );
  assert.deepEqual([faults(plan({}, many.slice(0, 6))), faults(plan({}, many))], [[], ['too_long']]);
  const only_docs = { ...policy, changes: { ...policy.changes, allowed_paths: ['docs/**'] } };
  const outside = (path: string): string[] =>
    planFaults(plan({ touches: [path] }), only_docs)
      .filter((fault) => 'part' in fault && fault.part === 'one')
      .map(({ code }) => code);
  assert.deepEqual([outside('lib/'), outside('lib/a.js')], [[], ['path_not_allowed']]);
  for (const path of ['../a', 'a//b', '/a'])
    assert.ok(!PlanSchema.safeParse(plan({ touches: [path] })).success, path);
  const changeset = await planChangeset(plan({}), BASE);
  assert.deepEqual(planOf(changeset), plan({}));
  const [file] = changeset.files;
  assert.equal(planOf({ ...changeset, files: [] }), null);
  assert.equal(planOf({ ...changeset, files: [{ ...file!, op: 'modify' }] }), null);
});

test('a device name of Windows stays one with spaces before its ending', () => {
  for (const path of ['CON .txt', 'a/AUX .foo', 'NUL  .js', 'COM1 .bar', 'lpt9 .x/y'])
    assert.match(pathProblem(path) ?? 'fine', /reserved device name/, path);
  for (const path of ['CON x.txt', 'console .txt', 'con-.md']) assert.equal(pathProblem(path), null, path);
});
