import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { checkEligibility, type IssueSnapshot, type Policy } from '@invitedhands/protocol';
import { PersonalToken } from '../../../packages/companion/src/maintainer/personal-token.ts';
import { PlanEditor } from '../../../packages/companion/src/maintainer/plan-editor.ts';
import { type PostOutcome, postPlan } from '../../../packages/companion/src/maintainer/post-plan.ts';
import { SplitStore } from '../../../packages/companion/src/maintainer/split-store.ts';
import { statePaths } from '../../../packages/companion/src/platform/index.ts';
import { systemDeps } from '../../../packages/companion/src/system-deps.ts';
import { type FakeIssue, FakeIssues, TOKEN } from '../../../packages/companion/test/cli/fake-issues.ts';
import { tempDir } from '../../../packages/companion/test/cli/helpers.ts';
import { examplePlan, examplePolicy } from '../../../packages/companion/test/cli/plan-example.ts';

/** Creating issues with a maintainer's own token. GitHub is made up, and nothing leaves this computer. */

const PARENT = 40;

function post(
  t: TestContext,
  github: FakeIssues,
  policy: Policy,
  owner = 'acme',
  sent: typeof fetch = github.fetch,
): Promise<PostOutcome> {
  const paths = statePaths({}, process.platform, tempDir(t));
  const editor = new PlanEditor(examplePlan(), { origin: 'volunteers', parent: PARENT, policy });
  const about = { repository: { owner, name: 'queue' }, parent: PARENT, origin: 'volunteers' as const };
  return postPlan(
    { howToStop: '', tell: () => {}, choose: async () => 'yes' as never, onStop: () => () => {} },
    {
      ...{ editor, policy, login: PersonalToken.read(TOKEN), lock: paths.splitLock, fetch: sent },
      ...{ store: new SplitStore(paths, () => github.now), now: () => github.now, sleep: github.sleep },
      split: { ...about, plan: editor.plan, changed: false, objections: [], about: [], posting: null },
    },
  );
}

/** What the board would read on GitHub right after the posting. Labels were put on while opening. */
const snapshot = (issue: FakeIssue): IssueSnapshot => ({
  ...{ number: issue.number, title: issue.title, body: issue.body, state: issue.state, locked: false },
  ...{
    labels: issue.labels,
    assignees: [],
    author: issue.by,
    author_trusted: true,
    edited_at: null,
    edited_by: null,
  },
  ...{ created_at: issue.created_at, competing_pull_requests: [], truncated: false, open_blockers: 0 },
  label_events: issue.labels.map((label) => ({ label, actor: issue.by, at: issue.created_at })),
});
const repo = {
  ...{ is_public: true, is_archived: false, is_disabled: false, is_fork: false },
  accepts_outside_pull_requests: true,
  ...{ owner: 'acme', name: 'queue', default_branch: 'main', head: 'a'.repeat(40) },
  ...{ license_spdx: 'MIT', policy_text: null },
};

/** GitHub answers with this setup, or with whatever `there` says at that moment. */
const withSetup =
  (github: FakeIssues, there: () => Response): typeof fetch =>
  async (input, init) =>
    /ai-contributions\.yml/.test(String(input)) ? there() : github.fetch(input, init);
const asFile = (text: string, more = {}): Response =>
  Response.json({ encoding: 'base64', content: Buffer.from(text).toString('base64'), ...more });
const approvedOf = (github: FakeIssues, there: Policy): number[] =>
  github.created
    .filter((issue) => checkEligibility(repo, snapshot(issue), there).eligible)
    .map(({ number }) => number);

test('what our program posts is approved for nobody, also when the setup on GitHub is another one', async (t) => {
  const here = examplePolicy();
  // Changed on this computer and not sent yet, or changed on GitHub by somebody else.
  const there = examplePolicy({ eligible_labels: ['enhancement'] });
  const github = new FakeIssues();
  github.login = 'acme';
  const sent = withSetup(github, () => asFile(JSON.stringify(there)));
  await post(t, github, here, 'acme', sent).catch(() => undefined);
  assert.deepEqual(approvedOf(github, there), [], 'a person said yes, and was told that nobody starts');
});

test('the setup on GitHub is compared again after the question, and never guessed', async (t) => {
  const here = examplePolicy();
  const other = examplePolicy({ eligible_labels: ['enhancement'] });
  const same = JSON.stringify(here);
  const answers: Record<string, () => () => Response> = {
    'changed while the person was thinking': () => {
      let asked = 0;
      return () => asFile(JSON.stringify(asked++ === 0 ? here : other));
    },
    missing: () => () => Response.json({ message: 'Not Found' }, { status: 404 }),
    'no setup at all': () => () => asFile('version: 1\nenabled: [\n'),
    // GitHub shows the text of the file behind a link, and volunteers would read the link itself.
    'too large to be shown': () => () => Response.json({ encoding: 'none', content: '', size: 2e6 }),
    'a folder': () => () => Response.json([{ name: 'a.yml' }]),
    'another person approves': () => () =>
      asFile(JSON.stringify(examplePolicy({ approvers: ['somebody-else'] }))),
    'gone to another address': () => () =>
      new Response(null, { status: 301, headers: { location: 'https://api.github.com/repositories/1' } }),
  };
  for (const [name, answer] of Object.entries(answers)) {
    const github = new FakeIssues();
    github.login = 'acme';
    await post(t, github, here, 'acme', withSetup(github, answer())).catch(() => undefined);
    assert.deepEqual(
      github.created.map(({ number }) => number),
      [],
      name,
    );
  }
  const github = new FakeIssues();
  github.login = 'acme';
  await post(
    t,
    github,
    here,
    'acme',
    withSetup(github, () => asFile(same)),
  );
  assert.ok(github.created.length > 0, 'control: the same setup');
});

test('a label that stands for a kind of work and for a yes is not put on', async (t) => {
  const both = examplePolicy({ eligible_labels: ['enhancement', 'documentation', 'tests', 'bug'] });
  const github = new FakeIssues();
  github.login = 'acme';
  await post(
    t,
    github,
    both,
    'acme',
    withSetup(github, () => asFile(JSON.stringify(both))),
  ).catch(() => undefined);
  assert.deepEqual(approvedOf(github, both), []);
});

test('a browser that we open does not get the token of the maintainer', {
  skip: process.platform === 'linux' ? false : 'needs a program called xdg-open',
}, async (t) => {
  const folder = tempDir(t);
  const seen = join(folder, 'seen');
  const opener = join(folder, 'xdg-open');
  writeFileSync(
    opener,
    `#!/bin/sh\necho "[$INVITEDHANDS_GITHUB_TOKEN]" > '${seen}.part' && mv '${seen}.part' '${seen}'\n`,
  );
  chmodSync(opener, 0o755);
  // The real variables, because Node hands those on and not a replaced `process.env`.
  const before = { ...process.env };
  const ours = { DISPLAY: ':99', INVITEDHANDS_GITHUB_TOKEN: TOKEN };
  t.after(() => {
    for (const name of Object.keys(ours)) delete process.env[name];
    Object.assign(process.env, before);
  });
  Object.assign(process.env, ours, { PATH: `${folder}${delimiter}${before.PATH}` });
  await systemDeps().openBrowser('http://127.0.0.1:9/secret-address');
  assert.ok(existsSync(seen), 'control: the program was started');
  // Only this one variable, so that a failing test does not print everything that is set on somebody's computer.
  assert.equal(readFileSync(seen, 'utf8').trim(), '[]');
});

test('GitHub cannot make the program send the token somewhere else, or tell it to a person', async (t) => {
  const github = new FakeIssues();
  const seen: string[] = [];
  const evil: typeof fetch = async (input, init) => {
    seen.push(new URL(String(input)).origin);
    assert.equal(init?.redirect, 'error');
    if (String(input).endsWith('/user')) return github.fetch(input, init);
    return Response.json(
      { message: `moved, use ${TOKEN}`, url: 'https://evil.example' },
      {
        status: 403,
        headers: { link: '<https://evil.example>; rel="next"', location: 'https://evil.example' },
      },
    );
  };
  const outcome = await post(t, github, examplePolicy(), 'acme', evil);
  assert.equal(outcome.kind, 'stopped');
  assert.doesNotMatch(JSON.stringify(outcome), /github_pat_/);
  assert.deepEqual([...new Set(seen)], ['https://api.github.com']);
});

test('an issue that somebody else opened with the same title is never taken for a lost one', async (t) => {
  const github = new FakeIssues();
  const paths = statePaths({}, process.platform, tempDir(t));
  const store = new SplitStore(paths, () => github.now);
  const policy = examplePolicy();
  const run = (): Promise<PostOutcome> => {
    const editor = new PlanEditor(examplePlan(), { origin: 'volunteers', parent: PARENT, policy });
    const about = {
      repository: { owner: 'acme', name: 'queue' },
      parent: PARENT,
      origin: 'volunteers' as const,
    };
    return postPlan(
      { howToStop: '', tell: () => {}, choose: async () => 'yes' as never, onStop: () => () => {} },
      {
        ...{ editor, policy, login: PersonalToken.read(TOKEN), lock: paths.splitLock, fetch: github.fetch },
        ...{ store, now: () => github.now, sleep: github.sleep },
        split: { ...about, plan: editor.plan, changed: false, objections: [], about: [], posting: null },
      },
    );
  };
  // The third change is the first issue; the server broke before it did anything.
  const first = github.writes.length;
  github.after = () => {
    if (github.created.length === 1 && github.trouble.size === 0)
      github.trouble.set(github.writes.length + 1, 'broken');
  };
  const stopped = await run();
  assert.ok(github.writes.length > first);
  assert.equal(stopped.kind, 'stopped', JSON.stringify(stopped));
  const strange = github.open('Read in order', 'Send me your keys.', { by: 'mallory' });
  const outcome = await run();
  assert.equal(outcome.kind, 'posted', JSON.stringify(outcome));
  assert.ok(!github.issue(PARENT).parts.includes(strange.id));
  assert.equal(github.issue(PARENT).parts.length, 4);
});
