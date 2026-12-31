import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { GhGate } from '../../src/maintainer/gh-gate.ts';
import { GitHubRefusal } from '../../src/maintainer/issue-tracker.ts';
import { PlanEditor } from '../../src/maintainer/plan-editor.ts';
import { FakeIssues } from './fake-issues.ts';
import { examplePlan, examplePolicy } from './plan-example.ts';
import { Desk, posted, REPO, stopped } from './posting-desk.ts';

/** Splitting work with the login of `gh`. The program and GitHub are stand-ins, and no real login is touched. */

const HOME = '/repos/acme/queue';

/** The kinds of work are there, as in every usual project. */
function desk(t: TestContext): Desk {
  const made = new Desk(t, 'gh');
  for (const name of ['enhancement', 'tests']) made.github.labels.set(name, '');
  return made;
}

function gate(policy = examplePolicy()) {
  const github = new FakeIssues();
  const { issues } = new PlanEditor(examplePlan(), { origin: 'volunteers', parent: 40, policy });
  const made = new GhGate(github.gh, { repo: REPO, parent: 40, policy, issues });
  return { github, issues, gate: made };
}

test('one yes creates the issues with the login of gh, and says what this login is used for', async (t) => {
  const here = desk(t);
  const { github } = here;
  const outcome = posted(await here.post());
  here.complete();
  assert.deepEqual(
    github.created.map(({ labels }) => labels),
    [['enhancement'], ['enhancement'], [], ['tests']],
  );
  assert.deepEqual([outcome.changed, outcome.without_kind], [[], []]);
  assert.equal(here.asked.length, 1);
  assert.match(
    here.asked[0]!.facts.join('\n'),
    /creates 4 issues in acme\/queue, under the name of mona, exactly as you read them:\n {2}1\. Give every entry a number[\s\S]*The login of "gh" may do more than this\. It is used for these 4 issues in acme\/queue and the labels that they need, and for nothing else\./,
  );
  const calls = github.through_gh.map(({ method, path }) => `${method} ${path}`);
  const first = calls.indexOf(`POST ${HOME}/issues`);
  assert.equal(calls[first - 1], 'GET /user', 'it asks once more right before the first issue');
  assert.equal(calls.filter((call) => call === `POST ${HOME}/issues`).length, 4);
  assert.equal(github.requests.length, github.through_gh.length, 'nothing goes past gh');
});

test('nothing but this gets to gh, whatever the rest of the program wants', async () => {
  const { github, gate: closed, issues } = gate();
  const text = ({ title, body }: { title: string; body: string }, more: object = {}): string =>
    JSON.stringify({ title, body, ...more });
  const label = JSON.stringify({ name: 'ai-contribution-welcome', description: '', color: '1a7f37' });
  const no = async (method: string, path: string, body: string | null = null): Promise<void> => {
    const before = github.through_gh.length;
    await assert.rejects(closed.send(method as 'GET', path, body), GitHubRefusal, `${method} ${path}`);
    assert.equal(github.through_gh.length, before, `gh was started for ${method} ${path}`);
  };

  await no('POST', `${HOME}/issues`, text(issues[0]!));
  await no('POST', `${HOME}/labels`, label);
  assert.deepEqual(github.writes, [], 'nothing before the yes');

  closed.agreed('mona');
  for (const path of [
    '/graphql',
    '/user/repos',
    '/user?x=1',
    '/repos/acme/other',
    '/repos/acme/queue-2/issues',
    '/repos/acme/Queue/issues',
    `${HOME}/../other/issues`,
    `${HOME}/%2e%2e/other/issues`,
    `${HOME}/issues/40/comments`,
    `${HOME}/issues/040`,
    `${HOME}/labels/a/b`,
    `${HOME}/labels/..`,
    `${HOME}/actions/secrets`,
    `${HOME}/contents/.env`,
    `${HOME}/issues#x`,
    `${HOME}/labels/{branch}`,
    `${HOME}/issues?labels=:branch`,
    '//api.github.com/user',
    'https://example.com/user',
    'user',
  ])
    await no('GET', path);
  await no('GET', '/user', '{}');
  for (const method of ['PATCH', 'PUT', 'DELETE', 'HEAD', 'get'])
    for (const path of [HOME, `${HOME}/issues/40`, '/user']) {
      await no(method, path);
      await no(method, path, '{}');
    }
  const [first, second] = issues;
  for (const [path, body] of [
    ['/graphql', '{"query":"{viewer{login}}"}'],
    ['/gists', '{}'],
    ['/repos/acme/other/issues', text(first!)],
    [`${HOME}/issues?x=1`, text(first!)],
    [`${HOME}/issues`, null],
    [`${HOME}/issues`, 'no JSON'],
    [`${HOME}/issues`, text({ title: first!.title, body: `${first!.body} ` })],
    [`${HOME}/issues`, text({ title: first!.title, body: second!.body })],
    [`${HOME}/issues`, text(first!, { labels: ['ai-contribution-welcome'] })],
    [`${HOME}/issues`, text(first!, { labels: ['enhancement', 'ai-contribution-welcome'] })],
    [`${HOME}/issues`, text(first!, { labels: ['bug'] })],
    [`${HOME}/issues`, text(first!, { assignees: ['mona'] })],
    [`${HOME}/issues`, text(issues[2]!, { labels: ['enhancement'] })],
    [`${HOME}/issues/40/labels`, '{"labels":["ai-contribution-welcome"]}'],
    [`${HOME}/issues/40/comments`, '{"body":"x"}'],
    [`${HOME}/labels`, label.replace('ai-contribution-welcome', 'bug')],
    [`${HOME}/labels`, label.replace('ai-contribution-welcome', 'Tests')],
    [`${HOME}/issues/40/sub_issues`, '{"sub_issue_id":9040}'],
    [`${HOME}/issues/40/dependencies/blocked_by`, '{"issue_id":9040}'],
    [`${HOME}/pulls`, '{}'],
    [`${HOME}/actions/workflows/1/dispatches`, '{"ref":"main"}'],
  ] as const)
    await no('POST', path, body);

  const send = (path: string, body: object | string) =>
    closed.send('POST', `${HOME}${path}`, typeof body === 'string' ? body : JSON.stringify(body));
  assert.equal((await send('/issues', text(first!, { labels: ['enhancement'] }))).status, 201);
  await no('POST', `${HOME}/issues`, text(first!, { labels: ['enhancement'] }));
  assert.equal((await send('/issues/40/sub_issues', { sub_issue_id: 9041 })).status, 201);
  await no('POST', `${HOME}/issues/39/sub_issues`, '{"sub_issue_id":9041}');
  await no('POST', `${HOME}/issues/40/sub_issues`, '{"sub_issue_id":9041,"replace_parent":true}');
  await no('POST', `${HOME}/issues/40/dependencies/blocked_by`, '{"issue_id":9041}');
  await no('POST', `${HOME}/issues/41/dependencies/blocked_by`, '{"issue_id":9040}');

  closed.drop();
  await no('POST', `${HOME}/issues`, text(second!, { labels: ['enhancement'] }));
  assert.equal(github.created.length, 1);
});

test('a label for the kind of work that means a yes in this project is refused at the gate too', async () => {
  const policy = examplePolicy({ eligible_labels: ['Enhancement'] });
  const { github, gate: here, issues } = gate(policy);
  here.agreed('mona');
  const { title, body } = issues[0]!;
  const text = JSON.stringify({ title, body, labels: ['enhancement'] });
  await assert.rejects(here.send('POST', `${HOME}/issues`, text), /only get a label for the kind of work/);
  assert.deepEqual(github.through_gh, []);
});

test('another account that is signed in by the time of the yes creates nothing', async (t) => {
  const here = desk(t);
  const { github, person } = here;
  const choose = person.choose;
  person.choose = async (question) => {
    github.login = 'lea';
    return choose(question);
  };
  const { why, exist } = stopped(await here.post());
  assert.match(why, /signed in with another account now, and not with the one that you said yes to/);
  assert.deepEqual([exist, github.writes], [[], []]);
  assert.equal(here.store.find(REPO, 40)!.posting, null, 'the plan can be changed again');

  // Also between the label and the first issue.
  const later = desk(t);
  later.github.after = (count) => {
    if (count === 1) later.github.login = 'lea';
  };
  assert.match(stopped(await later.post()).why, /another account/);
  assert.deepEqual([later.github.writes.length, later.github.created.length], [1, 0]);
});

test('without a login it says how to get one, and asks nothing else', async (t) => {
  const here = desk(t);
  here.github.gh_signed_in = false;
  const { why, exist } = stopped(await here.post());
  assert.match(why, /"gh" is not signed in at GitHub\. Sign in there first with "gh auth login", or choose/);
  assert.deepEqual([exist, here.asked, here.github.through_gh.length], [[], [], 1]);
});

test('it can end after every single change, and the next run completes it without doing anything twice', async (t) => {
  const whole = desk(t);
  posted(await whole.post());
  const changes = whole.github.writes.length;
  assert.ok(changes >= 13, `${changes} changes`);
  for (const trouble of ['lost', 'broken', 'refused', 'too_fast'] as const)
    for (let at = 1; at <= changes; at++) {
      const here = desk(t);
      here.github.trouble.set(at, trouble);
      const first = await here.post();
      if (trouble !== 'too_fast') {
        const { why } = stopped(first);
        assert.doesNotMatch(why, /Resource|github_pat_|<html>/, 'only a number and our own words');
        posted(await here.post());
      } else posted(first);
      here.complete();
      assert.equal(here.github.created.length, 4, `${trouble} at ${at}`);
    }
});

test('the token can finish what gh began, and the other way round', async (t) => {
  for (const [first, second] of [
    [true, false],
    [false, true],
  ]) {
    const here = desk(t);
    here.by_gh = first!;
    here.github.trouble.set(4, 'lost');
    stopped(await here.post());
    here.by_gh = second!;
    posted(await here.post());
    here.complete();
  }
});

test('missing labels are made for the approval and for the kinds of work in this plan, and no others', async (t) => {
  const here = new Desk(t, 'gh');
  const { without_kind } = posted(await here.post());
  here.complete();
  assert.deepEqual([...here.github.labels.keys()], ['ai-contribution-welcome', 'enhancement', 'tests']);
  assert.deepEqual(without_kind, []);
});

test('an issue under another name ends it, is named, and the next run goes on after it', async (t) => {
  const here = desk(t);
  const { github } = here;
  github.after = () => {
    if (github.created.length === 1) github.login = 'lea';
  };
  const { why, exist } = stopped(await here.post());
  assert.match(
    why,
    /another account in the middle of this\. #42 was created under that name, and nothing after/,
  );
  assert.deepEqual(
    exist.map(({ number }) => number),
    [41, 42],
  );
  github.after = () => undefined;
  assert.match(stopped(await here.post()).why, /begun by mona, and this is the login of lea/);
  github.login = 'mona';
  posted(await here.post());
  here.complete();
});

test('nothing that GitHub wrote is said or kept, only numbers and our own words', async (t) => {
  const here = desk(t);
  const WORD = 'zzz-from-github';
  const { gh } = here.github;
  Object.assign(here.github, {
    gh: (async (args, input) => {
      const { code, out } = await gh(args, input);
      const said = out.replace(/"message":"[^"]*"/, `"message":"${WORD}"`);
      return {
        code,
        out: said.replace('"full_name":"acme/queue"', `"full_name":"acme/queue","x":"${WORD}"`),
      };
    }) satisfies typeof gh,
  });
  here.github.trouble.set(4, 'refused');
  const { why } = stopped(await here.post());
  assert.match(why, /The login of "gh" may not do that in this project, or GitHub cannot find it \(403\)\./);
  const kept = readFileSync(here.paths.splits, 'utf8');
  assert.doesNotMatch([why, kept, ...here.said, JSON.stringify(here.asked)].join('\n'), /zzz-from-github/);
});

test('another account that is signed in after the last issue connects nothing', async (t) => {
  const here = desk(t);
  const { github } = here;
  github.after = () => {
    // The check comes before the next change, so the last issue is still made by the right account.
    if (github.created.length === 4) github.login = 'lea';
  };
  assert.match(stopped(await here.post()).why, /signed in with another account now/);
  assert.equal(github.writes.filter(({ path }) => /sub_issues|blocked_by/.test(path)).length, 0);
});
