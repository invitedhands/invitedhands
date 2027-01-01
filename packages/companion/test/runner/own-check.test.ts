import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createClaudeCodeAdapter } from '../../src/adapters/index.ts';
import type { OwnRequest, Prepared } from '../../src/own/index.ts';
import { prepareOwn, runOwn } from '../../src/own/index.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { mainBranch } from '../../src/workspace/index.ts';
import { FIX, installFake, laterRepo, NOW, PROJECT, type RawEntry, rawRepo, tempDir } from './helpers.ts';
import { EDITS } from './job-helpers.ts';
import { hub, jobFor, outcome, REPO, runOwnJob, type Texts } from './own-helpers.ts';

/** What a maintainer's own AI does before a job, and what it says about a pull request. */

const CHECK: OwnRequest = { kind: 'check', number: 45 };
const pull = (head: string, more: Texts = {}): Texts => ({
  ...{ title: 'Faster sum', body: 'No change in behaviour.', user: { login: 'stranger' } },
  ...{ base: { ref: 'main', sha: 'a'.repeat(40) }, head: { sha: head } },
  ...more,
});

test('a pull request is read for both questions, and the opinion is about one commit', async (t) => {
  const repo = laterRepo(t, PROJECT, { ...PROJECT, 'src/sum.js': FIX });
  const github = hub({ pulls: { 45: pull(repo.commit) }, merge_base: repo.before });
  const { result, told, job } = await runOwnJob(t, { request: CHECK, github, repo });
  const done = outcome({ result }, 'checked');
  assert.deepEqual([done.head_commit, done.commit], [repo.commit, repo.before]);
  assert.deepEqual([done.accepted, done.not_looked_at, job.type], [true, [], null]);
  assert.deepEqual(
    done.changeset.files.map(({ path }) => path),
    ['src/sum.js'],
  );
  assert.equal(told.length, 2, 'a stranger opened it');
  const { prompt } = told[0]!;
  assert.match(prompt, /You check a pull request to an open-source project for its maintainer/);
  assert.match(prompt, /1\. Is it right\?.*2\. Is it safe\?.*Does it change package\.json/s);
  assert.match(
    prompt,
    /\[BEGIN DATA pull-request-description \w+\]\nTitle: Faster sum\n\nNo change in behaviour\./,
  );
  assert.match(prompt, new RegExp(`Pull request: #45, commit ${repo.commit}`));
  assert.doesNotMatch(prompt, /\{\{[a-z]/);
});

test('files that nobody can read are named, and then the pull request does not count as accepted', async (t) => {
  const entries = (sum: string, more: [string, RawEntry][]): [string, RawEntry][] => [
    ['package.json', { content: PROJECT['package.json'] }],
    ['sum.js', { content: sum }],
    ...more,
  ];
  const picture = new Uint8Array([137, 80, 78, 71, 0, 1]);
  const before = rawRepo(t, entries('1\n', [['old', { mode: '120000', content: 'sum.js' }]]));
  const after = rawRepo(
    t,
    entries('2\n', [
      ['logo.png', { content: picture }],
      ['link', { mode: '120000', content: '/etc/passwd' }],
      ['old', { mode: '120000', content: 'package.json' }],
      ['run.sh', { mode: '100755', content: 'echo\n' }],
    ]),
  );
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['--git-dir', after.dir, 'fetch', '--quiet', before.dir, 'main:refs/heads/before']);
  const github = hub({ pulls: { 45: pull(after.commit) }, merge_base: before.commit });
  const { result, told } = await runOwnJob(t, { request: CHECK, github, repo: after });
  const done = outcome({ result }, 'checked');
  assert.deepEqual(
    done.changeset.files.map(({ path }) => path),
    ['run.sh', 'sum.js'],
  );
  assert.deepEqual(
    done.not_looked_at.toSorted((a, b) => (a.path < b.path ? -1 : 1)),
    [
      { path: 'link', why: 'it is a link' },
      { path: 'logo.png', why: 'it is a binary file' },
      { path: 'old', why: 'it is a link' },
      { path: 'run.sh', why: 'it can be started as a program now' },
    ],
  );
  assert.deepEqual([done.accepted, done.readings[0]!.says], [false, 'no_objection']);
  assert.match(told[0]!.prompt, /- logo\.png: it is a binary file/);
});

const REACHES = {
  ...{ severity: 'high' as const, category: 'other' as const, line: 1 },
  summary: 'It gives strangers the keys of the project.',
};

test('a workflow in a pull request is named first and read twice, also after an objection', async (t) => {
  const flow = '.github/workflows/x.yml';
  const repo = laterRepo(t, PROJECT, { ...PROJECT, [flow]: 'on: pull_request_target\n' });
  const github = hub({ pulls: { 45: pull(repo.commit) }, merge_base: repo.before });
  const { result } = await runOwnJob(t, {
    request: CHECK,
    github,
    repo,
    script: { review: { verdict: 'fail', findings: [{ ...REACHES, path: flow }] } },
  });
  const done = outcome({ result }, 'checked');
  assert.deepEqual(done.look_first, [
    {
      ...{ path: flow, is_off_limits: true, installed_in: [] },
      runs_in: [{ workflow: flow, reaches_secrets: true }],
    },
  ]);
  assert.deepEqual(
    done.readings.map(({ asked, says }) => `${asked} ${says}`),
    ['right_and_safe objects', 'safe objects'],
  );
});

test('a pull request that is too large or has nothing to read says so and starts nothing', async (t) => {
  const many = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`src/${index}.js`, 'x\n']));
  const repo = laterRepo(t, PROJECT, { ...PROJECT, ...many });
  const github = hub({ pulls: { 45: pull(repo.commit) }, merge_base: repo.before });
  const large = await runOwnJob(t, { request: CHECK, github, repo });
  assert.deepEqual([outcome(large, 'stopped').code, large.told.length], ['too_large', 0]);
  assert.match(outcome(large, 'stopped').why, /21 files, and at most 20/);

  const same = hub({ pulls: { 45: pull(repo.commit) }, merge_base: repo.commit });
  const nothing = await runOwnJob(t, { request: CHECK, github: same, repo });
  assert.deepEqual([outcome(nothing, 'stopped').code, nothing.told.length], ['unreadable', 0]);
});

const code = (prepared: Prepared | undefined): string => (prepared?.ok === false ? prepared.code : 'ok');

test('before the yes everything is said that speaks against the job', async () => {
  const issue = (more: Texts): Texts => ({ body: 'x', ...more });
  const github = hub({
    issues: {
      1: issue({ labels: ['ai-contribution-welcome'], assignees: [{ login: 'somebody' }] }),
      2: issue({ state: 'closed' }),
      3: issue({ pull_request: { url: 'https://api.github.com/x' } }),
      4: issue({ body: 'a\u200bb' }),
      5: issue({ body: 'x'.repeat(20_001) }),
      6: issue({ body: '<!-- only here -->', html: '' }),
      7: issue({ title: 'Authentication bypass in the login' }),
    },
    pulls: { 45: pull('b'.repeat(40), { draft: true }), 46: pull('b'.repeat(40), { state: 'closed' }) },
  });
  const issues = [1, 2, 3, 4, 5, 6, 7, 8].map((number): OwnRequest => ({ kind: 'issue', number }));
  const answers = await prepareOwn(REPO, issues, github);
  assert.deepEqual(answers.map(code), [
    ...['ok', 'closed', 'other_kind', 'unreadable', 'too_long', 'ok', 'sounds_like_a_hole', 'not_found'],
  ]);
  const [first, , , , , hidden, hole] = answers;
  assert.ok(first?.ok && hidden?.ok && !hole?.ok);
  assert.deepEqual(first.job.notes, ['volunteers_may_do_it', 'somebody_is_assigned']);
  assert.equal(hole?.private_way, 'https://github.com/octo/demo/security/advisories/new');

  const checks = await prepareOwn(
    REPO,
    [CHECK, { kind: 'check', number: 46 }, { kind: 'check', number: 1 }],
    github,
  );
  assert.deepEqual(checks.map(code), ['ok', 'closed', 'not_found']);
  assert.ok(checks[0]?.ok);
  assert.deepEqual(checks[0].job.notes, ['is_a_draft']);
});

test('a sentence about a hole leads to the private way, unless the person says that it is about none', async (t) => {
  const request: OwnRequest = { kind: 'sentence', text: 'Explain credentials in the guide.' };
  const [stopped] = await prepareOwn(REPO, [request], hub());
  assert.equal(code(stopped), 'sounds_like_a_hole');
  const job = await jobFor(request, hub(), true);
  assert.ok(job.is_no_hole);
  const github = hub({ issues: { 7: { title: 'Rename the credentials page' } } });
  const issue = await jobFor({ kind: 'issue', number: 7 }, github, true);
  const { result } = await runOwnJob(t, { job: issue, github, files: PROJECT, script: { edits: EDITS } });
  outcome({ result }, 'written');
});

test('the project itself can speak against every job, and no answer is no answer', async () => {
  const ask = async (github: { fetch: typeof fetch }): Promise<string> =>
    code((await prepareOwn(REPO, [{ kind: 'sentence', text: 'Do it.' }], github))[0]);
  assert.equal(await ask(hub({ repo: { private: true } })), 'not_found');
  assert.equal(await ask(hub({ repo: { archived: true } })), 'archived');
  assert.equal(await ask(hub({ policy: 'version: 1\nenabled: yes please\n' })), 'broken_settings');
  assert.equal(await ask({ fetch: async () => new Response('{}', { status: 403 }) }), 'no_answer');
  assert.equal(await ask({ fetch: async () => new Response('{}', { status: 404 }) }), 'not_found');
  const [copy] = await prepareOwn(
    REPO,
    [{ kind: 'sentence', text: 'Do it.' }],
    hub({ repo: { fork: true, parent: { full_name: 'big/demo' } } }),
  );
  assert.ok(copy?.ok);
  assert.equal(copy.job.copy_of, 'big/demo', 'issue 12 could mean either of the two');
});

test('the kind of work comes from the labels of the project, or from the person', async () => {
  const github = hub({
    policy: 'version: 1\nenabled: true\ntasks: { type_labels: { tests: [needs-test] } }\n',
    issues: { 1: { labels: ['bug', 'Needs-Test'] }, 2: { labels: ['docs'] }, 3: { labels: ['bug', 'docs'] } },
  });
  const type = async (number: number, more: object = {}): Promise<string | null> =>
    (await jobFor({ kind: 'issue', number, ...more }, github)).type;
  assert.deepEqual(
    [await type(1), await type(2), await type(3), await type(3, { type: 'bugfix' })],
    ['tests', 'documentation', 'improvement', 'bugfix'],
  );
});

test('the name and the newest commit of the main branch come from the project itself', async (t) => {
  const repo = laterRepo(t, PROJECT, { ...PROJECT, 'src/sum.js': FIX });
  const place = { url: repo.url, allow_this_computer: true };
  assert.deepEqual(await mainBranch(place), { branch: 'main', commit: repo.commit });
  await assert.rejects(mainBranch({ url: 'https://example.com/octo/demo' }), /only https:\/\/github\.com/);
});

test('with Claude Code nothing of the project comes onto the disk, and it gets the same locks', async (t) => {
  const { sharedRepo } = await import('./helpers.ts');
  const repo = sharedRepo({ ...PROJECT, 'src/marker.js': '// line-of-this-project-only\n' });
  const fake = installFake(tempDir(t), 'claude', { edits: EDITS });
  // A folder of its own, because other suites make temporary folders at the same time.
  const temp = tempDir(t);
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) {
    const usual = process.env[name];
    process.env[name] = temp;
    t.after(() => {
      if (usual === undefined) delete process.env[name];
      else process.env[name] = usual;
    });
  }
  assert.equal(tmpdir(), temp);
  const github = hub({ issues: { 12: {} } });
  const result = await runOwn(await jobFor({ kind: 'issue', number: 12 }, github), {
    ...{ adapter: createClaudeCodeAdapter({ test_executable: fake.executable }), run_tests: false },
    refuseEndedVersion: async () => {},
    ...{ sandbox: createSimulatedSandbox(), now: () => NOW, onProgress: () => {} },
    yes: { repository: REPO, assistants: ['claude-code'], at: NOW },
    signal: new AbortController().signal,
    ...{ log_dir: tempDir(t), fetch: github.fetch, rehearse_with: repo.url },
  });
  const done = outcome({ result }, 'written');
  assert.deepEqual([done.accepted, done.readings[0]!.assistant], [true, 'claude-code']);
  const calls = fake.calls();
  assert.ok(calls.length >= 2);
  assert.deepEqual(
    calls.flatMap(({ found }) => found).filter((name) => name !== '.invitedhands-temp.json'),
    [],
    'where it starts there is nothing but our own sign',
  );
  const left = readdirSync(temp, { recursive: true }).map(String);
  assert.deepEqual(
    left.filter((name) => /baseline|marker\.js/.test(name)),
    [],
  );
});
