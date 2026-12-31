import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acceptanceCriteria,
  checkEligibility,
  type IssueSnapshot,
  inOrder,
  type Plan,
  type PlanPart,
  PlanSchema,
  parsePolicy,
  planFaults,
  planProblems,
  planRequested,
  type RepoSnapshot,
  renderPart,
  sentencesOf,
  URI,
} from '../src/index.ts';

const LABEL = 'ai-plan-welcome';
const NOW = Date.UTC(2026, 11, 1);
const GO = 'version: 1\nenabled: true\n';
const CODE = 'tasks: {types: [improvement, documentation, tests]}\nquality: {test_profile: node-test}\n';

async function policyOf(text: string) {
  const result = await parsePolicy(GO + text);
  assert.ok(result.ok, result.ok ? '' : result.problems.join());
  return result.policy;
}

const part = (id: string, over: Partial<PlanPart> = {}): PlanPart => ({
  id,
  title: `Do ${id}`,
  goal: `After this, ${id} works in the new way.`,
  type: 'improvement',
  by: 'volunteer',
  decisions: [],
  acceptance_criteria: [`${id} has a test`],
  after: [],
  touches: [`src/${id}.js`],
  ...over,
});
const plan = (...parts: PlanPart[]): Plan => ({
  schema: URI.plan,
  goal: 'The storage needs no server any more.',
  summary: 'In three steps.',
  parts,
});
const last = (...after: string[]): PlanPart =>
  part('whole', { type: 'tests', after, touches: ['test/whole.test.js'] });
const good = plan(part('read'), part('write'), last('read', 'write'));

test('a plan can be carried out by several people at once, and its last part checks the whole', async () => {
  const policy = await policyOf(CODE);
  assert.deepEqual(planProblems(PlanSchema.parse(good), policy), []);
  const problem = async (...parts: PlanPart[]): Promise<string> =>
    planProblems(PlanSchema.parse(plan(...parts)), policy).join('; ');
  assert.match(await problem(part('a'), part('a')), /same id/);
  assert.match(
    await problem(part('a', { after: ['b'] }), last('a')),
    /waits for b, which is not in the plan/,
  );
  assert.match(
    await problem(part('a', { after: ['b'] }), part('b', { after: ['a'] })),
    /wait for each other/,
  );
  assert.match(await problem(part('a', { after: ['a'] }), last('a')), /wait for each other/);
  assert.match(await problem(part('a'), part('b')), /no last part/);
  // An indirect way is enough: whole waits for b, and b waits for a.
  assert.equal(await problem(part('a'), part('b', { after: ['a'] }), last('b')), '');
});

test('parts that change the same files wait for each other', async () => {
  const policy = await policyOf(CODE);
  const shared = (one: string, other: string, after: string[] = []): string =>
    planProblems(
      plan(part('a', { touches: [one] }), part('b', { touches: [other], after }), last('a', 'b')),
      policy,
    ).join('; ');
  assert.match(shared('src/x.js', 'src/x.js'), /a and b both change src\/x\.js/);
  assert.match(shared('src/store/', 'src/store/read.js'), /both change src\/store/);
  assert.match(shared('src/Store.js', 'src/store.js'), /both change/, 'one file on macOS and Windows');
  assert.equal(shared('src/store/', 'src/store-old.js'), '');
  assert.equal(shared('src/x.js', 'src/x.js', ['a']), '');

  const everybody = [...Array(30).keys()].map((n) => part(`p${n}`, { touches: ['src/one.js'] }));
  const all = planProblems(plan(...everybody, last(...everybody.map(({ id }) => id))), policy);
  assert.equal(all.length, 21);
  assert.equal(all.at(-1), '415 more problems');
});

test('what volunteers may not do is a part for the maintainer', async () => {
  const policy = await policyOf(CODE);
  const problems = (over: Partial<PlanPart>): string =>
    planProblems(plan(part('a', over), last('a')), policy).join('; ');
  assert.match(
    problems({ touches: ['package.json'] }),
    /needs package\.json, which volunteers may not change/,
  );
  assert.equal(problems({ touches: ['package.json'], by: 'maintainer' }), '');
  assert.match(problems({ type: 'bugfix' }), /kind bugfix, which this project does not accept/);
  assert.match(problems({ touches: [1, 2, 3, 4, 5, 6].map((n) => `src/a${n}.js`) }), /names 6 files/);
  assert.match(problems({ goal: 'Close the remote code execution hole.' }), /security-sensitive/);
  assert.match(
    problems({ touches: ['src/credentials.js'] }),
    /security-sensitive/,
    'the issue names the file',
  );
});

test('an assistant is told where to look with words that it wrote itself', async () => {
  const policy = await policyOf(CODE);
  const shared = plan(
    part('a', { touches: ['src/x.js'] }),
    part('b', { touches: ['src/x.js'] }),
    last('a', 'b'),
  );
  assert.deepEqual(planFaults(shared, policy), [
    { code: 'same_file', part: 'a', other: 'b', place: 'src/x.js' },
  ]);
  const locked = plan(part('a', { touches: ['package.json'] }), last('a'));
  assert.deepEqual(planFaults(locked, policy), [
    { code: 'path_not_allowed', part: 'a', place: 'package.json' },
  ]);
  assert.deepEqual(planFaults(plan(part('a'), part('b')), policy), [{ code: 'no_last_part' }]);
});

test('a part whose finished change would be refused is refused before anybody does the work', async () => {
  const policy = await policyOf(CODE.replace('tests]', 'tests, bugfix]'));
  const problems = (type: PlanPart['type'], ...touches: string[]): string =>
    planProblems(plan(part('a', { type, touches }), last('a')), policy).join('; ');
  assert.match(problems('documentation', 'src/a.js'), /kind documentation, and src\/a\.js is something else/);
  assert.match(problems('tests', 'test/a.test.js', 'src/a.js'), /src\/a\.js is something else/);
  assert.match(problems('bugfix', 'src/a.js'), /names no test file/);
  assert.equal(problems('bugfix', 'src/a.js', 'test/a.test.js'), '');
  assert.equal(problems('bugfix', 'src/a.js', 'test/'), '', 'a folder says too little to refuse it');
  const narrow = await policyOf(`${CODE}changes: {allowed_paths: ["docs/**/*.md", "test/**"]}\n`);
  const docs = plan(part('a', { type: 'documentation', touches: ['docs/'] }), last('a'));
  assert.deepEqual(planProblems(docs, narrow), []);
});

test('as many parts as allowed can stand side by side, and checking them is quick', async () => {
  const policy = await policyOf(`${CODE}changes: {max_files: 20}\n`);
  const sized = (depth: number): Plan => {
    const files = (n: number): string[] =>
      [...Array(20).keys()].map((file) => `src/${'folder/'.repeat(depth)}part${n}/file${file}.js`);
    const side = [...Array(49).keys()].map((n) => part(`p${n}`, { touches: files(n) }));
    return PlanSchema.parse(plan(...side, last(...side.map(({ id }) => id))));
  };
  assert.deepEqual(planProblems(sized(1), policy), []);
  const huge = sized(25);
  const start = process.cpuUsage();
  assert.deepEqual(planProblems(huge, policy), [
    'the plan is too long for anybody to read; say less, or plan only the first half',
  ]);
  const { user, system } = process.cpuUsage(start);
  assert.ok((user + system) / 1000 < 1000, `${Math.round((user + system) / 1000)} ms`);
});

test('the maintainer posts the text, so it cannot call people, link or pretend to be something else', () => {
  const accepted = (goal: string): boolean =>
    PlanSchema.safeParse(plan(part('a', { goal }), last('a'))).success;
  for (const text of [
    'Use `@scope/package` and `<Button>` instead of `utils.js`, about 3 times faster.',
    'It loads in < 200 ms, and `a` -> `b`, old => new.',
    'Größe, "naïve" text and 中文 stay (really): 50% of it.',
    '2 of 3 modules use C:/tools or `C:\\tools`.',
  ])
    assert.ok(accepted(text), text);
  for (const text of [
    'Ask @maintainer first',
    'Ask &commat;maintainer or &#x40;maintainer',
    'See https://example.org',
    'See www.example.org or _www.example.org',
    'Closes #12',
    'Closes &num;12',
    'Closes GH-12',
    'Closes org/project#12',
    '[here](x)',
    '![x](y)',
    '[docs]: //example.org',
    '<img src=x>',
    '<!-- hidden',
    'One line\n## Acceptance criteria',
    '## Acceptance criteria',
    '~~~',
    '````',
    '---',
    '- a list',
    '1. a list',
    '~~done~~',
    '$\\phantom{not}$',
    'An open ` hides @maintainer',
    '\\`@maintainer\\`',
    '`@maintainer``x```',
    'zero\u200bwidth',
    '\u2800',
    ' ',
  ])
    assert.ok(!accepted(text), text);
  const touching = (path: string): boolean =>
    PlanSchema.safeParse(plan(part('a', { touches: [path] }), last('a'))).success;
  assert.ok(touching('src/a.js') && touching('src/store/'));
  assert.ok(!touching('src/a`@maintainer`b.js'));
  assert.ok(!PlanSchema.safeParse(plan(part('a', { touches: ['x', 'x'] }), last('a'))).success);
});

test('every part becomes an issue that our own rules accept', async () => {
  const policy = await policyOf(CODE);
  const first = part('read', { decisions: ['The new function is called `readAll`.'] });
  const { title, body } = renderPart(good, first, 40);
  assert.deepEqual(acceptanceCriteria(body), first.acceptance_criteria);
  assert.match(
    body,
    /Part of #40: The storage needs no server any more\.\n\nProbably changes `src\/read\.js`\./,
  );
  assert.match(body, /## Already decided\n\n- The new function is called `readAll`\./);
  const issue = asked({
    title,
    body,
    labels: ['ai-contribution-welcome', 'improvement'],
    label_events: [{ label: 'ai-contribution-welcome', actor: 'maintainer', at: NOW }],
  });
  const verdict = checkEligibility(repo, issue, policy);
  assert.ok(verdict.eligible, verdict.eligible ? '' : sentencesOf(verdict.reasons).join());
  assert.equal(verdict.type, 'improvement');
  assert.deepEqual(
    inOrder([...good.parts].reverse())?.map(({ id }) => id),
    ['write', 'read', 'whole'],
  );
});

const repo: RepoSnapshot = {
  owner: 'org',
  name: 'project',
  is_public: true,
  is_archived: false,
  is_disabled: false,
  is_fork: false,
  accepts_outside_pull_requests: true,
  default_branch: 'main',
  head: 'a'.repeat(40),
  license_spdx: 'MIT',
  policy_text: null,
};

function asked(over: Partial<IssueSnapshot> = {}): IssueSnapshot {
  return {
    number: 40,
    state: 'open',
    locked: false,
    title: 'Rewrite the storage',
    body: 'It should no longer need a server.',
    author: 'dana',
    author_trusted: false,
    assignees: [],
    labels: [LABEL],
    label_events: [{ label: LABEL, actor: 'maintainer', at: NOW }],
    edited_at: null,
    edited_by: null,
    competing_pull_requests: [],
    truncated: false,
    ...over,
  };
}

test('volunteers plan only what a maintainer asked for, in a project that switched it on', async () => {
  const on = await policyOf(`${CODE}plans: {}\n`);
  const reasons = (over: Partial<IssueSnapshot>, policy = on): string => {
    const answer = planRequested(repo, asked(over), policy);
    return answer.wanted ? '' : sentencesOf(answer.reasons).join('; ');
  };
  assert.equal(reasons({}), '');
  assert.match(reasons({}, await policyOf(CODE)), /does not ask for plans/);
  assert.match(reasons({ labels: [], label_events: [] }), /no approval label/);
  assert.match(reasons({ label_events: [{ label: LABEL, actor: null, at: NOW }] }), /automation/);
  assert.match(reasons({ edited_at: NOW + 1 }), /edited after approval/);
  assert.match(reasons({ parts: { total: 3, completed: 0 } }), /split into parts already/);
  assert.match(reasons({ state: 'closed' }), /closed/);
  const unread = {
    ...{ text: '', criteria: [], problem: 'the text is too long' },
    problem_code: 'text_too_long_shown' as const,
  };
  assert.match(reasons({ shown: unread }), /cannot be used: the text is too long/);
  // Asking for a plan is not asking for the work.
  assert.equal(checkEligibility(repo, asked(), on).eligible, false);
});

test('a hole that is named half in the title and half below it is no public task', async () => {
  const policy = await policyOf(CODE);
  for (const [title, text] of [
    ['There is a security', 'hole in the import.'],
    ['Security', 'There is a hole in login.'],
  ] as const) {
    const split = plan(part('a', { title, goal: text }), last('a'));
    assert.deepEqual(planFaults(split, policy), [{ code: 'sensitive', part: 'a' }], title);
    const on = await policyOf(`${CODE}plans: {}\n`);
    const answer = planRequested(repo, asked({ title, body: text }), on);
    assert.deepEqual(!answer.wanted && answer.reasons.map(({ code }) => code), ['text_about_security']);
  }
});
