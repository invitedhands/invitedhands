import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type IssueSnapshot, POLICY_PATH, PRODUCT, type ResultList } from '@invitedhands/protocol';
import { visit } from './browser.ts';
import { DAY, NOW, Person } from './helpers.ts';
import type { Said } from './public-github.ts';
import { at, atGitHub, board, checkout, entry, ORIGIN, refusal } from './result-list.ts';

/** A project without volunteers: the maintainer's own computer looks why nobody can start. GitHub is a fake. */

const REPO = { owner: 'acme', name: 'queue' };
const POLICY = `version: 1
enabled: true
tasks: {types: [documentation]}
submission: {mode: verified_only}
quality: {test_profile: docs-only}
`;
const LABEL = 'ai-contribution-welcome';

function project(files: Record<string, string> = {}) {
  const github = atGitHub({ [POLICY_PATH]: POLICY, ...files });
  const wish = (number: number, over: Partial<IssueSnapshot> = {}, criteria = true): unknown =>
    github.addIssue(REPO, {
      ...{ number, title: `Wish ${number}`, author: 'mona', created_at: NOW - 3 * DAY, labels: [LABEL] },
      body: `The guide is old.\n${criteria ? '\n## Acceptance criteria\n\n- The guide names version 3\n' : ''}`,
      label_events: [{ label: LABEL, actor: 'mona', at: NOW - 2 * DAY }],
      ...over,
    });
  return { github, wish };
}

async function list(
  t: TestContext,
  { github }: ReturnType<typeof project>,
  {
    said = [],
    results = [],
    ...lists
  }: { said?: Said[]; results?: ResultList['results'] } & Partial<
    Pick<ResultList, 'refused' | 'open_checks' | 'under_way'>
  > = {},
) {
  const { fetch, looked } = board([results], undefined, { github, said, lists });
  const person = new Person(t, 'mona', { fetch, now: () => NOW });
  const { code, text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  assert.equal(code, 0, text);
  /** The lines from this heading to the next empty one. */
  const below = (heading: RegExp): string => text.split('\n\n').find((part) => heading.test(part)) ?? '';
  return { text, looked, below };
}
const FIRST = /^Nobody can start on these before you do something:/;
const OPEN = /^Volunteers can start on these:/;
const BEGUN = /^Somebody is working on these:/;
const WAIT = /^These wait, and you have to do nothing:/;
const numbers = (part: string): number[] =>
  [...part.matchAll(/^ {2}#(\d+),/gm)].map(([, one]) => Number(one));

test('a project where no volunteer has been yet learns what is in the way of each issue', async (t) => {
  const it = project();
  it.wish(1);
  it.wish(2, {}, false);
  it.wish(3, { label_events: [{ label: LABEL, actor: 'mona', at: NOW - 3 * DAY + 5000 }] });
  it.wish(4, { assignees: ['ann'] });
  it.wish(5, { labels: [] });
  it.wish(6, { state: 'closed' });
  const { text, looked, below } = await list(t, it);
  assert.match(
    text,
    /^Nothing is ready for you yet: 2 need something from you first, 1 waits for something else, 1 is open to volunteers\./,
  );
  assert.deepEqual(numbers(below(FIRST)), [3, 2]);
  assert.match(
    below(FIRST),
    /#2, [^\n]*\n[^\n]*Wish 2\n {4}Your own computer looked[^\n]*\n[^\n]*Acceptance criteria/,
  );
  assert.match(below(FIRST), /#3, [^\n]*\n[^\n]*\n[^\n]*\n[^\n]*(?:template|two minutes)/);
  assert.deepEqual(numbers(below(WAIT)), [4]);
  assert.deepEqual(numbers(below(OPEN)), [1]);
  assert.match(below(OPEN), /change the text after you put the label on/);
  // The project, its policy, two places for rules about AI, the list, and the history of two issues.
  assert.equal(looked.length, 7, looked.join('\n'));
});

test('an issue with a change that waits for its reviews is not offered as one that nobody has started', async (t) => {
  const it = project();
  it.wish(1);
  it.wish(2);
  const change = { kind: 'issue' as const, number: 2, title: 'Wish 2', since: NOW - DAY, yours_from: null };
  const { text, below } = await list(t, it, { open_checks: [{ ...change, missing: ['correctness'] }] });
  assert.deepEqual(numbers(below(OPEN)), [1]);
  assert.equal(text.match(/#2,/g)?.length, 1, text);
});

test('an issue that somebody has begun is not offered, and each one is named once', async (t) => {
  const it = project();
  for (const number of [1, 2, 3]) it.wish(number);
  const change = { kind: 'issue' as const, number: 2, title: 'Wish 2', since: NOW - DAY, yours_from: null };
  const { text, below } = await list(t, it, {
    open_checks: [{ ...change, missing: ['correctness'] }],
    under_way: [2, 3],
  });
  assert.match(text, /1 is being worked on, 1 waits for somebody, 1 is open to volunteers\./);
  assert.deepEqual(numbers(below(OPEN)), [1]);
  assert.deepEqual(numbers(below(BEGUN)), [3]);
  assert.match(below(BEGUN), /Wish 3/);
  assert.equal(text.match(/#2,/g)?.length, 1, text);
});

test('who wants to do an issue is named, and only two issues for one person', async (t) => {
  const it = project();
  for (const number of [1, 2, 3, 4, 5]) it.wish(number);
  const wants = (issue: number, login: string, over: Partial<Said> = {}): Said => ({
    ...{ issue, login, text: "I'm on it", at: NOW - DAY + issue, ...over },
  });
  const said = [
    ...[wants(1, 'greedy'), wants(2, 'greedy'), wants(3, 'greedy')],
    ...[wants(4, 'ann', { hidden: true }), wants(5, 'ann', { text: 'How can I fix this?' }), wants(9, 'bob')],
  ];
  // The board knows about this one, and leaves out who it is.
  it.wish(9);
  const refused = [refusal('issue', 9, { reason: { says: 'wanted_by_somebody' } })];
  const { below } = await list(t, it, { said, refused });
  assert.deepEqual(numbers(below(FIRST)), [9, 2, 1]);
  assert.match(below(FIRST), /#9, an issue that you want help with, and bob wants to do it\./);
  assert.match(
    below(FIRST),
    /#2, an issue that you want help with, and greedy wants to do it\.[\s\S]*Assign them/,
  );
  assert.deepEqual(numbers(below(OPEN)), [5, 4, 3]);
});

test('what stops the whole project is said once and first', async (t) => {
  const cases: [name: string, files: Record<string, string>, said: RegExp][] = [
    [
      'a mistake',
      { [POLICY_PATH]: 'version: 1\nenabled: maybe\n' },
      /has a mistake[^\n]*To see it: \w+ policy check\n/,
    ],
    ['switched off', { [POLICY_PATH]: POLICY.replace('true', 'false') }, /switched this off/],
    ['rules for people', { 'AI_POLICY.md': 'No AI, please.' }, /rules about AI that are written for people/],
  ];
  for (const [name, files, said] of cases) {
    const it = project(files);
    it.wish(1);
    const { text } = await list(t, it);
    assert.match(text, new RegExp(`^Nothing waits for you in acme/queue\\.\\n[^\\n]*${said.source}`), name);
  }
  const without = project();
  delete without.github.repo(REPO).files[POLICY_PATH];
  assert.match((await list(t, without)).text, /has no `[^`]+` on its main branch[^\n]*policy init\n/);
  const named = project({
    [POLICY_PATH]: `${POLICY}guidelines: [AI_POLICY.md]\n`,
    'AI_POLICY.md': 'AI is welcome.',
  });
  named.wish(1);
  assert.deepEqual(
    numbers((await list(t, named)).below(OPEN)),
    [1],
    'the maintainer has said that it allows this',
  );
});

const CHECKS = POLICY.replace('[documentation]', '[]').concat(
  'checks: {eligible_labels: [please-check], pull_requests: labelled}\n',
);
/** A project that wants pull requests checked, with a label on one of them. */
function checking(policy = CHECKS) {
  const it = project({ [POLICY_PATH]: policy });
  const pull = (number: number, days: number, actor: string | null = 'mona'): Promise<void> =>
    it.github.addPullRequest(REPO, {
      number,
      snapshot: {
        ...{ title: `Change ${number}`, created_at: NOW - 30 * DAY, labels: ['please-check'] },
        label_events: [{ label: 'please-check', actor, at: NOW - days * DAY }],
      },
    });
  return { ...it, pull };
}
const YOURS = /^Volunteers have not finished these\. You can do it now:/;

test('a pull request that nobody has begun to check is in the list, with the day from which the own AI can do it', async (t) => {
  const it = checking();
  await it.pull(7, 2);
  await it.pull(8, 9);
  await it.pull(9, 2, null);
  const { text, below, looked } = await list(t, it);
  assert.match(
    text,
    /^1 can be finished by you now, 1 needs something from you first, 1 is open to volunteers\./,
  );
  assert.match(
    below(OPEN),
    /#7, a pull request that you asked to have checked\. No volunteer has begun\. It has waited since \S[^.]*\. From [^.]* on, your own AI can do it\. https:\/\/github\.com\/acme\/queue\/pull\/7\n[^\n]*Change 7/,
  );
  assert.doesNotMatch(below(OPEN), /change the text/, 'a commit is checked, whatever the text says');
  assert.match(below(YOURS), /#8, [^\n]*No volunteer has begun\.[^\n]*pull\/8/);
  assert.match(below(YOURS), new RegExp(`${PRODUCT.bin} finish acme/queue 8`));
  assert.match(below(FIRST), /#9, a pull request that you asked to have checked, and nobody can start on it/);
  // The project, its policy, two places for rules about AI, the list, and the history of three.
  assert.equal(looked.length, 8, looked.join('\n'));
});

test('the policy says when, and whether at all, the own AI may check a pull request', async (t) => {
  const quality = 'quality: {test_profile: docs-only';
  const never = checking(CHECKS.replace(quality, `${quality}, own_checks_after_days: never`));
  await never.pull(7, 20);
  assert.match(
    (await list(t, never)).below(OPEN),
    /#7, [^\n]*Your policy leaves this to volunteers, however long it takes\./,
  );
  const now = checking(CHECKS.replace(quality, `${quality}, own_checks_after_days: 0`));
  await now.pull(7, 0);
  assert.deepEqual(numbers((await list(t, now)).below(YOURS)), [7]);
});

test('a pull request with an answer is not offered again before the label is put on anew', async (t) => {
  const it = checking();
  for (const number of [1, 2, 3]) await it.pull(number, 2);
  const results = [
    entry(1, 'in_progress', { kind: 'check', decided_at: null }),
    entry(2, 'objections', { kind: 'check', decided_at: NOW - DAY }),
    entry(3, 'outdated', { kind: 'check', decided_at: NOW - 3 * DAY }),
  ];
  const { below } = await list(t, it, { results });
  assert.deepEqual(numbers(below(OPEN)), [3]);
});

test('the oldest pull requests are among those that are looked at, because the maintainer can finish them', async (t) => {
  const it = checking();
  for (const number of [1, 2, 3]) await it.pull(number, 20);
  for (const number of [11, 12, 13, 14, 15]) await it.pull(number, 1);
  const { text, below } = await list(t, it);
  assert.deepEqual(numbers(below(YOURS)), [2, 1]);
  assert.deepEqual(numbers(below(OPEN)), [15, 14, 13]);
  assert.match(text, /There are more pull requests with your label/);
});

test('issues and pull requests are looked at together', async (t) => {
  const it = checking(CHECKS.replace('types: []', 'types: [documentation]'));
  it.wish(1);
  for (let number = 11; number <= 17; number++) await it.pull(number, 1);
  const { text, below } = await list(t, it);
  assert.deepEqual(numbers(below(OPEN)), [1, 17, 16, 15, 12, 11]);
  assert.match(below(OPEN), /change the text after you put the label on/);
  assert.match(text, /There are more pull requests with your label\. Your computer looked at 5 of them\./);
  assert.match(text, /Volunteers check 1 pull request at a time in your project, and the others wait/);
  const { fetch } = board([[]], undefined, { github: it.github });
  const person = new Person(t, 'ann', { fetch, now: () => NOW });
  const preview = await person.run(['policy', 'preview', 'acme/queue'], [], false);
  assert.match(preview.text, /#1 Wish 1\n {2}#17 Change 17 \(a pull request to check\)\n/);
});

test('when GitHub does not answer, the list of the board is still there', async (t) => {
  const it = project();
  it.wish(1);
  it.github.outage = 'down';
  const { text, below } = await list(t, it, { refused: [refusal('issue', 7, {})] });
  assert.match(text, /GitHub did not answer now, so this computer could not look at your issues/);
  assert.deepEqual(numbers(below(FIRST)), [7]);
});

/** GitHub as it is, apart from what `change` makes of an answer. */
async function changed(
  t: TestContext,
  it: ReturnType<typeof project>,
  change: (path: string) => Response | null,
) {
  const { fetch } = board([[]], undefined, { github: it.github });
  const asked: string[] = [];
  const answer: typeof fetch = async (input, init) => {
    const { hostname, pathname } = new URL(input instanceof Request ? input.url : String(input));
    if (hostname === 'api.github.com') asked.push(pathname);
    return (hostname === 'api.github.com' && change(pathname)) || fetch(input, init);
  };
  const person = new Person(t, 'mona', { fetch: answer, now: () => NOW });
  const { text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
  return { text, asked, person };
}

test('one issue with a very long history does not take the rest of the list down', async (t) => {
  const it = project();
  for (const number of [1, 2, 3]) it.wish(number);
  const next = { link: '<https://api.github.com/x?page=9>; rel="next"' };
  const { text } = await changed(t, it, (path) =>
    path.endsWith('/issues/2/events') ? Response.json([], { headers: next }) : null,
  );
  assert.match(
    text,
    /^This computer could not see everything at GitHub.* So far: 2 are open to volunteers\./,
  );
  assert.match(text, /cannot tell anything about #2, because there is too much to read about it at GitHub/);
  assert.doesNotMatch(text, /did not answer|stopped answering/);
});

test('when GitHub stops in the middle, what was seen stays, and nothing more is asked', async (t) => {
  const it = project();
  for (const number of [1, 2, 3, 4]) it.wish(number);
  let histories = 0;
  const { text, asked } = await changed(t, it, (path) =>
    path.endsWith('/events') && ++histories > 1 ? new Response('{}', { status: 403 }) : null,
  );
  assert.match(
    text,
    /So far: 1 is open to volunteers\.[\s\S]*GitHub stopped answering.*60 questions an hour/,
  );
  assert.equal(asked.filter((path) => path.endsWith('/events')).length, 2);
});

test('nobody reads that nothing waits when this computer could not look', async (t) => {
  for (const part of ['/repos/acme/queue', '/repos/acme/queue/issues']) {
    const it = project();
    it.wish(1);
    const { text } = await changed(t, it, (path) =>
      path === part ? new Response('{}', { status: 403 }) : null,
    );
    assert.doesNotMatch(text, /Nothing waits/);
    assert.match(
      text,
      /could not see everything.*The board knows of nothing that waits for you in acme\/queue\./,
    );
    assert.match(text, /60 questions an hour\. Try again later/);
  }
});

test('a second look reads only what has changed since', async (t) => {
  const it = project();
  for (const number of [1, 2, 3]) it.wish(number);
  const { person, asked } = await changed(t, it, () => null);
  const { browser } = await visit(t, person);
  const again = async (): Promise<string[]> => {
    asked.length = 0;
    await browser.press('Look again', { repository: 'acme/queue' });
    return asked.filter((path) => path.endsWith('/events'));
  };
  await browser.get(`${browser.base}inbox`);
  await browser.press('Show the list', { repository: 'acme/queue', board: ORIGIN });
  assert.deepEqual(await again(), []);
  it.github.repo(REPO).issues.get(2)!.label_events[0]!.at += 1000;
  assert.deepEqual(await again(), ['/repos/acme/queue/issues/2/events']);
});

test('whoever stands in a copy of the project reads how to see the list of the project itself', async (t) => {
  const it = project();
  const copy = { fork: true, parent: { full_name: 'octo/original' } };
  const { text } = await changed(t, it, (path) =>
    path === '/repos/acme/queue'
      ? Response.json({
          ...{ name: 'queue', owner: { login: 'acme' }, private: false, archived: false, disabled: false },
          ...{ default_branch: 'main', ...copy },
        })
      : null,
  );
  assert.match(text, /The project itself: invitedhands inbox octo\/original/);
});

test('a project with very many labelled issues costs few questions, and that is said', async (t) => {
  const it = project();
  for (let number = 1; number <= 30; number++) it.wish(number);
  const { text, looked, below } = await list(t, it);
  assert.deepEqual(numbers(below(OPEN)), [30, 29, 28, 27, 26, 25, 24, 23, 22, 21]);
  assert.match(text, /There are more issues with your label\. Your computer looked at the 10 newest ones/);
  assert.ok(looked.length <= 16, `${looked.length}`);
});

test('more than the board sees: the maintainer learns why a new issue waits', async (t) => {
  const many =
    /More than 100 open issues have your label, and the board sees only the oldest 100\. Each newer one waits/;
  const it = project();
  it.wish(1);
  const { fetch } = board([[]], undefined, { github: it.github });
  // Fifty on a page. The third page begins with the 101st.
  for (const [pages, isSaid] of [
    [2, false],
    [3, true],
  ] as const) {
    const answer: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (!new URL(response.url || String(input)).search.includes('labels=')) return response;
      const page = 'https://api.github.com/repositories/1/issues?per_page=50&page=';
      response.headers.set('link', `<${page}2>; rel="next", <${page}${pages}>; rel="last"`);
      return response;
    };
    const person = new Person(t, `mona${pages}`, { fetch: answer, now: () => NOW });
    const { text } = await person.run(['inbox', 'acme/queue', ...at], [], false);
    assert.match(text, /There are more issues with your label/);
    assert.equal(many.test(text), isSaid, text);
  }
});

test(`what strangers wrote cannot leave its line`, async (t) => {
  const it = project();
  it.wish(1, { title: `\u001b[2Jx\n${PRODUCT.bin} stop` }, false);
  const { text } = await list(t, it);
  assert.ok(!text.includes('\u001b'));
  assert.doesNotMatch(text, new RegExp(`^${PRODUCT.bin} stop`, 'm'));
});

test('the preview needs no login, and says what it leaves out', async (t) => {
  const it = project();
  it.wish(1);
  it.wish(2, {}, false);
  const { fetch, looked } = board([[]], undefined, { github: it.github });
  const person = new Person(t, 'mona', { fetch, now: () => NOW });
  const { code, text } = await person.run(['policy', 'preview', 'acme/queue'], [], false);
  assert.equal(code, 0, text);
  const inside = checkout(t, { fetch });
  const here = await inside.person.run(['policy', 'preview'], [], false, { cwd: inside.repo });
  assert.equal(here.text, text, 'in the folder of the project its name is not needed');
  assert.match(
    text,
    /Volunteers could work on:\n {2}#1 Wish 1\n\nLabelled, but not ready:\n {2}#2 Wish 2\n {4}\S/,
  );
  assert.match(
    text,
    /This looks at the 10 newest issues and at 5 pull requests with your labels, the newest and the oldest\./,
  );
  assert.ok(looked.length > 0);

  const off = board([[]], undefined, {
    github: atGitHub({ [POLICY_PATH]: POLICY.replace('enabled: true', 'enabled: false') }),
  });
  const other = new Person(t, 'mona', { fetch: off.fetch, now: () => NOW });
  const closed = await other.run(['policy', 'preview', 'acme/queue'], [], false);
  assert.equal(closed.code, 1, closed.text);
  assert.doesNotMatch(
    closed.text,
    /is ready for volunteers/,
    'what is in the way of all of them stands there alone',
  );
});
