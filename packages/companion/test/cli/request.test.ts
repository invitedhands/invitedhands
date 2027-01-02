import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import {
  acceptanceCriteria,
  checkEligibility,
  POLICY_PATH,
  PRODUCT,
  parsePolicy,
} from '@invitedhands/protocol';
import { Context } from '../../src/context.ts';
import type { AgentJob } from '../../src/contracts.ts';
import { openPage } from '../../src/page/server.ts';
import { browserCommand } from '../../src/platform/index.ts';
import { Browser, decoded } from './browser.ts';
import { type Answer, environment, NOW, offline, put } from './helpers.ts';
import { type Queue, queueProject, reader } from './queue-project.ts';
import { atGitHub, board } from './result-list.ts';

/** From one sentence of a maintainer to GitHub's own form. The assistant is a fake, and no browser is opened. */

const POLICY = `version: 1
enabled: true
tasks: {types: [improvement, bugfix], eligible_labels: [help-us]}
changes: {max_files: 5, max_diff_lines: 300}
submission: {mode: verified_only}
quality: {test_profile: node-test}
`;
const SENTENCE = 'I want to sort the queue by date.';
const DRAFT = {
  title: 'Sort the queue by date',
  what: 'The list in queue.go shows the newest entry first. Ask @octocat. `@decorator` stays.',
  why: 'People look for the newest entry.',
  kind: 'improvement',
  criteria: ['`List` returns the newest entry first.', 'A test covers two entries with the same date.'],
  files: 2,
  lines: 80,
  parts: [],
};
const PARTS = [
  { title: 'Store the date', what: 'Each entry keeps its date.', criteria: ['Entries have a date.'] },
  { title: 'Sort by date', what: 'The list is sorted.', criteria: ['The newest entry is first.'] },
];
const BIG = { ...DRAFT, files: 14, lines: 1200, parts: PARTS };

interface Desk extends Queue {
  jobs: AgentJob[];
  /** Addresses that would have been opened in the browser. */
  opened: string[];
  asked: string[];
}

/** A maintainer in a checkout of acme/queue. */
function desk(
  t: TestContext,
  answer: unknown = DRAFT,
  policy: string | null = POLICY,
  github: typeof globalThis.fetch = offline,
): Desk {
  const { adapter, jobs } = reader(answer);
  const opened: string[] = [];
  const asked: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    asked.push(String(input));
    return github(input, init);
  };
  const openBrowser = async (url: string) => opened.push(url) > 0;
  const runner = { adapters: async () => [adapter] };
  const queue = queueProject(t, { fetch, runner, deps: { openBrowser } });
  const args = ['remote', 'add', 'origin', 'https://github.com/acme/queue.git'];
  execFileSync('git', args, { cwd: queue.repo, env: environment(queue.person.home) });
  if (policy !== null) put(queue.file, policy, 0o644);
  return { ...queue, jobs, opened, asked };
}

/** Whoever opened the form is asked at the end whether to look at the issue. */
const run = (it: Desk, answers: Answer[], args = ['ask'], last: Answer[] = [[/Look now\?/, '']]) =>
  it.person.run(args, [...answers, ...(answers.at(-1) === STOP ? [] : last)], true, { cwd: it.repo });

const formOf = (url: string | undefined) => {
  assert.ok(url);
  const { origin, pathname, searchParams } = new URL(url);
  return { page: origin + pathname, title: searchParams.get('title')!, body: searchParams.get('body') };
};

const WISH: Answer = [/What do you want\? One sentence/, SENTENCE];
const YES: Answer = [/would now write this down[\s\S]*Start .* once\?/, { pick: /Yes, start/ }];
const NO: Answer = [/Start .* once\?/, { pick: /No, I write it myself/ }];
const OPEN: Answer = [/What now\?/, { pick: /Open GitHub's form/ }];
const STOP: Answer = [/What now\?/, { pick: /Stop/ }];

test('a sentence, a yes and a look: GitHub’s own form opens with a request that volunteers can start', async (t) => {
  const it = desk(t);
  const before = readdirSync(it.repo, { recursive: true }).length;
  const { code, text } = await run(it, [WISH, YES, [/What now\?[\s\S]*\(recommended\)/, '']]);
  assert.equal(code, 0, text);
  assert.equal(it.jobs.length, 1);
  assert.equal(it.jobs[0]!.role, 'correctness', 'the role that can only read');
  assert.match(
    it.jobs[0]!.prompt,
    /"I want to sort the queue by date\."[\s\S]*at most 5 files and 300 changed lines/,
  );
  assert.match(text, /at most 5 minutes and about 1 US dollar/);

  assert.equal(it.opened.length, 1);
  const { page, title, body } = formOf(it.opened[0]);
  assert.equal(page, 'https://github.com/acme/queue/issues/new');
  assert.equal(title, DRAFT.title);
  assert.match(body!, /## Acceptance criteria\n\n- `List` returns the newest entry first\.\n- A test/);
  assert.match(body!, /Ask octocat\. `@decorator` stays/, 'nobody gets a message because of a draft');
  assert.ok(!it.opened[0]!.includes('labels='), 'a label from that moment may not count');
  assert.match(
    text,
    /two minutes have to pass\. The first time, use them to create the label "help-us": https:\/\/github\.com\/acme\/queue\/labels\n[\s\S]*as its description[\s\S]*just comment "I'm on it"\n[\s\S]*Two minutes later or more, choose these labels[\s\S]*"enhancement" and "help-us"\. The last one is your approval/,
  );

  // The real rules decide about exactly this text.
  const policy = await parsePolicy(POLICY);
  assert.ok(policy.ok);
  const at = Date.parse('2026-12-28T12:00:00Z');
  const verdict = checkEligibility(
    {
      ...{ owner: 'acme', name: 'queue', is_public: true, is_archived: false, is_disabled: false },
      ...{ is_fork: false, accepts_outside_pull_requests: true, default_branch: 'main' },
      ...{ head: 'a'.repeat(40), license_spdx: 'MIT', policy_text: POLICY },
    },
    {
      ...{
        number: 1,
        state: 'open',
        locked: false,
        title,
        body: body!,
        author: 'mona',
        author_trusted: false,
      },
      ...{ created_at: at, assignees: [], labels: ['enhancement', 'help-us'], truncated: false },
      label_events: ['enhancement', 'help-us'].map((label) => ({ label, actor: 'mona', at: at + 180_000 })),
      ...{ edited_at: null, edited_by: null, competing_pull_requests: [] },
    },
    policy.policy,
  );
  assert.ok(verdict.eligible, JSON.stringify(verdict));

  assert.deepEqual(it.asked, [], 'this program sends nothing anywhere');
  assert.equal(
    readdirSync(it.repo, { recursive: true }).length,
    before,
    'and writes nothing into the project',
  );
});

test('the assistant has no tools of its own, and is told how it sees the project', async (t) => {
  const it = desk(t);
  await run(it, [WISH, YES, STOP]);
  assert.match(
    it.jobs[0]!.prompt,
    /^You read and search the project with the function read_project\. .*hand_in\. You have no other tools\.\n\nA maintainer wants/,
  );
});

test('without a yes no AI starts, and the same parts can be written by hand', async (t) => {
  const it = desk(t);
  const { code, text } = await run(it, [
    WISH,
    NO,
    // Only what this project accepts, and nothing is asked twice: the form at GitHub shows all of it once more.
    [/What is it about\?\s+1\. Something new or better\s+2\. Something is broken\s+(?!3)/, ''],
    [/What must be true at the end\?[\s\S]*1\./, '- [ ] The newest entry is first.'],
    [/2\./, ''],
  ]);
  assert.equal(code, 0, text);
  assert.doesNotMatch(text, /Why do|What now/);
  assert.equal(it.jobs.length, 0);
  const { title, body } = formOf(it.opened[0]);
  assert.equal(title, 'I want to sort the queue by date');
  const forPeople = `AI of volunteers can do this, through [${PRODUCT.name}](${PRODUCT.home}). People go first: if you would like to do it yourself, write "I'm on it" in a comment, and they leave it to you.`;
  assert.equal(
    body,
    `${SENTENCE}\n\n## Acceptance criteria\n\n- The newest entry is first.\n\n---\n\n${forPeople}`,
  );
  assert.deepEqual(acceptanceCriteria(body!), ['The newest entry is first.']);
});

test('something too big is said, and one part after the other can be asked for instead', async (t) => {
  const it = desk(t, BIG);
  const { code, text } = await run(it, [
    WISH,
    YES,
    [
      /too big for one change: about 14 files and 1,?200 lines\. Your project allows 5 files and 300 lines[\s\S]*What now\?/,
      { pick: /Ask only for this part: Store the date/ },
    ],
    OPEN,
    [/ask for the next part now\?/, 'y'],
    OPEN,
  ]);
  assert.equal(code, 0, text);
  assert.deepEqual(
    it.opened.map((url) => formOf(url).title),
    ['Store the date', 'Sort by date'],
  );
  assert.equal(it.jobs.length, 1, 'one run is enough for all parts');
});

test('what would keep volunteers away is said before the issue exists', async (t) => {
  const secret = desk(t, { ...DRAFT, what: 'Fix the security vulnerability in the login.' });
  const first = await run(secret, [WISH, YES, STOP]);
  assert.match(
    first.text,
    /sounds like a security hole[^\n]*draft advisory at GitHub: https:\/\/github\.com\/acme\/queue\/security\/advisories\/new/,
  );
  assert.match(first.text, /Nothing was opened, and nothing appears on GitHub/);
  assert.equal(secret.opened.length, 0);

  const kind = desk(t, { ...DRAFT, kind: 'documentation' });
  const second = await run(kind, [WISH, YES, STOP]);
  assert.match(second.text, /does not accept this kind of work yet[\s\S]*policy init/);

  const vague = desk(t);
  const third = await run(vague, [
    WISH,
    NO,
    [/What is it about\?/, ''],
    [/1\./, ''],
    [/Say what must be true at the end[\s\S]*What now\?(?![\s\S]*Open GitHub)/, { pick: /Change something/ }],
    [/What do you want to change\?/, { pick: /What must be true/ }],
    // There is no list to choose from yet, so nothing asks which one.
    [/What must be true at the end\? $/, 'The newest entry is first.'],
  ]);
  assert.equal(third.code, 0, third.text);
  assert.doesNotMatch(third.text, /Which one\?/);
});

test('a project that accepts one kind of work is not asked about the kind', async (t) => {
  const only = POLICY.replace('[improvement, bugfix]', '[bugfix]');
  const it = desk(t, DRAFT, only);
  const { code, text } = await run(it, [WISH, NO, [/1\./, 'It is sorted.'], [/2\./, '']]);
  assert.equal(code, 0, text);
  assert.match(text, /Your policy accepts only this: Something is broken\.[\s\S]*policy init/);
  assert.doesNotMatch(text, /What is it about/);

  // The AI took it for something else. The person can say what it is, also when there is only one answer.
  const browser = await onPage(t, desk(t, DRAFT, only));
  await browser.press(WITH_AI, { sentence: SENTENCE });
  await browser.press(/Yes, start/);
  assert.match(browser.text, /does not accept this kind of work yet/);
  await browser.press('Use my changes', { kind: 'bugfix' });
  assert.doesNotMatch(browser.text, /does not accept/);
});

test('an answer of the AI that is no use leaves the person where they were', async (t) => {
  const it = desk(t, { title: 'Only a title' });
  const { code, text } = await run(it, [
    WISH,
    YES,
    [/nothing in its answer could be used[\s\S]*You can write it yourself[\s\S]*What is it about\?/, ''],
    [/1\./, 'It is sorted.'],
    [/2\./, ''],
  ]);
  assert.equal(code, 0, text);
  assert.equal(formOf(it.opened[0]).title, 'I want to sort the queue by date');
});

test('a text that is too long for a link is pasted instead of cut', async (t) => {
  const what = `\u001b[31m${'All of this matters. '.repeat(180)}`;
  const it = desk(t, {
    ...DRAFT,
    what,
    criteria: Array.from({ length: 12 }, (_, i) => `Point ${i}: ${'ü'.repeat(200)}`),
  });
  const { text } = await run(it, [WISH, YES, OPEN]);
  assert.equal(formOf(it.opened[0]).body, null);
  assert.match(
    text,
    /too long for a link\. Copy it from here[\s\S]*Point 11[\s\S]*Paste the text into the form/,
  );
  assert.ok(!text.includes('\u001b'), 'control characters are written out');
  assert.match(text, /\\u\{1b\}\[31m/);
});

test('outside of the project it works too, and says which limits it uses', async (t) => {
  const it = desk(t);
  const { code, text } = await run(it, [WISH, YES, OPEN], ['ask', 'acme/other']);
  assert.equal(code, 0, text);
  assert.match(text, /no policy for this project in this folder, so the usual limits apply/);
  assert.match(text, /only gets your sentence/);
  assert.match(it.jobs[0]!.prompt, /You do not have the project/);
  assert.doesNotMatch(it.jobs[0]!.prompt, /read_project/);
  assert.equal(formOf(it.opened[0]).page, 'https://github.com/acme/other/issues/new');
  assert.match(text, /"ai-contribution-welcome"/);
});

test('a policy with a mistake, or one that is switched off, is not called missing', async (t) => {
  const broken = await run(desk(t, DRAFT, 'version: 1\nenabled: perhaps\n'), [WISH, YES, STOP]);
  assert.match(broken.text, /Your policy in this folder has a mistake[\s\S]*policy check/);
  assert.doesNotMatch(broken.text, /There is no policy/);
  const off = await run(desk(t, DRAFT, POLICY.replace('enabled: true', 'enabled: false')), [WISH, YES, STOP]);
  assert.match(off.text, /Volunteers could not start: policy is disabled/);
});

test('only a person at a terminal is asked', async (t) => {
  const it = desk(t);
  const { code, text } = await it.person.run(['ask', 'acme/queue'], [], false, { cwd: it.repo });
  assert.equal(code, 2);
  assert.match(text, /need a terminal/);
  assert.equal(it.jobs.length + it.opened.length, 0);
});

async function onPage(t: TestContext, it: Desk): Promise<Browser> {
  const page = await openPage(new Context({ ...it.person.deps(), cwd: it.repo }));
  t.after(() => page.close());
  const browser = await Browser.open(page.freshLink());
  await browser.get(`${browser.base}ask`);
  return browser;
}

const linkOn = (browser: Browser): string => {
  const link = /<a href="(https:\/\/github\.com[^"]+)" target="_blank" rel="noopener noreferrer">/.exec(
    browser.html,
  );
  assert.ok(link, browser.text);
  return decoded(link[1]!);
};
const WITH_AI = 'Continue. My AI writes it down, and I check it';
const BY_HAND = 'Continue. I write it myself';

test('on the page: a sentence, two buttons and one link', async (t) => {
  const it = desk(t);
  const browser = await onPage(t, it);
  assert.match(browser.html, /name="repository"[^>]*value="acme\/queue"/);
  await browser.press(WITH_AI, { sentence: SENTENCE });
  assert.equal(it.jobs.length, 0, 'nothing starts before the yes');
  assert.match(browser.text, /Your provider \(anthropic\) receives what it reads/);
  await browser.press(/Yes, start/);
  assert.equal(it.jobs.length, 1);
  assert.match(browser.text, /Your request is ready[\s\S]*Two minutes later or more/);
  assert.equal(formOf(linkOn(browser)).title, DRAFT.title);

  await browser.press('Use my changes', { title: 'Newest first', criteria: 'One\r\n\r\nTwo' });
  const changed = formOf(linkOn(browser));
  assert.equal(changed.title, 'Newest first');
  assert.match(changed.body!, /- One\n- Two\n\n---\n\nAI of volunteers/);
  assert.deepEqual([it.asked, it.opened], [[], []], 'only the person follows the link');
});

test('on the page by hand it is one form, and the link comes when the text is complete', async (t) => {
  const it = desk(t);
  const browser = await onPage(t, it);
  await browser.press(BY_HAND, { sentence: SENTENCE });
  assert.ok(!browser.html.includes('issues/new'));
  await browser.press('Continue', {});
  assert.match(browser.text, /Say what must be true at the end/);
  assert.ok(!browser.html.includes('issues/new'));
  await browser.press('Continue', { criteria: 'The newest entry is first.' });
  assert.match(formOf(linkOn(browser)).body!, /The newest entry is first/);
  assert.equal(it.jobs.length, 0);
  await browser.press('Start again');
  assert.match(browser.text, /One sentence is enough/);
});

test('on the page an older tab cannot change the request that took its place', async (t) => {
  const it = desk(t);
  const browser = await onPage(t, it);
  await browser.press(BY_HAND, { sentence: SENTENCE });
  const old = browser.form('Continue', { title: 'From the old tab', criteria: 'Old.' });
  await browser.press('Start again');
  await browser.press(BY_HAND, { sentence: SENTENCE });
  await browser.post(old.path, old.body);
  await browser.get(`${browser.base}ask`);
  assert.match(browser.text, /That button was for another request\. Nothing was changed\./);
  assert.doesNotMatch(browser.html, /From the old tab/);
});

test('on the page a big wish offers its parts, and a no to the run leaves the form', async (t) => {
  const it = desk(t, BIG);
  const browser = await onPage(t, it);
  await browser.press(WITH_AI, { sentence: SENTENCE });
  await browser.press(/Yes, start/);
  assert.match(browser.text, /probably too big for one change/);
  await browser.press('Store the date');
  assert.equal(formOf(linkOn(browser)).title, 'Store the date');
  assert.doesNotMatch(browser.text, /too big/);
  await browser.press('Sort by date');
  assert.equal(formOf(linkOn(browser)).title, 'Sort by date');

  await browser.press('Start again');
  await browser.press(WITH_AI, { sentence: SENTENCE });
  await browser.press(/No, I write it myself/);
  assert.equal(it.jobs.length, 1);
  assert.match(browser.html, /name="criteria"/);
});

test('text of an AI cannot leave the form or the link', async (t) => {
  const it = desk(t, {
    ...DRAFT,
    title: '"><script>alert(1)</script>&labels=ai-contribution-welcome',
    what: '</pre><b>bold</b>&assignees=evil\u001b[2J',
  });
  const browser = await onPage(t, it);
  await browser.press(WITH_AI, { sentence: SENTENCE });
  await browser.press(/Yes, start/);
  assert.ok(!browser.html.includes('<script>') && !browser.html.includes('<b>bold'));
  const link = linkOn(browser);
  assert.deepEqual([...new URL(link).searchParams.keys()], ['title', 'body']);
  const { text } = await run(desk(t, { ...DRAFT, title: 'A\u001b[2Jb' }), [WISH, YES, STOP]);
  assert.ok(!text.includes('\u001b'));
});

test('only our own page and that one form are ever opened in a browser', () => {
  const env = { SystemRoot: 'C:\\Windows' };
  const command = (url: string, platform: NodeJS.Platform = 'darwin') =>
    browserCommand(url, String, { platform, env });
  const form = `https://github.com/acme/queue/issues/new?${new URLSearchParams({ title: 'a "b" & c', body: '- ü\n$(id) `x`' })}`;
  assert.deepEqual(command(form), ['/usr/bin/open', [form]]);
  assert.equal(command(form, 'win32')?.[1][1], form);
  for (const url of [
    'https://github.com/acme/queue',
    'https://github.com/acme/queue/issues/new',
    'https://github.com.evil.example/acme/queue/issues/new?title=a',
    'https://github.com/acme/../evil/issues/new?title=a',
    'https://github.com/acme/queue/issues/new?title=a&labels=b',
    'https://github.com/acme/queue/issues/new?title=a b',
    'https://github.com/acme/queue/issues/new?title=a"b',
    'http://github.com/acme/queue/issues/new?title=a',
    'file:///etc/passwd',
  ])
    assert.equal(command(url), null, url);
  assert.equal(command(`${form}${'a'.repeat(2000)}`, 'win32'), null, 'too long for Windows');
});

test('after the label is on, the person hears at once whether volunteers can start', async (t) => {
  const github = atGitHub({ [POLICY_PATH]: POLICY });
  const network = board([[]], undefined, { github });
  const it = desk(t, DRAFT, POLICY, network.fetch);
  const put = (at: number): string => {
    const { title, body } = formOf(it.opened[0]);
    const labels = ['enhancement', 'help-us'];
    github.addIssue(
      { owner: 'acme', name: 'queue' },
      {
        ...{ number: 31, title, body: body!, author: 'mona', created_at: NOW, labels },
        label_events: labels.map((label) => ({ label, actor: 'mona', at })),
      },
    );
    return '2';
  };
  const { code, text } = await run(
    it,
    [WISH, YES, OPEN],
    ['ask'],
    [
      [/your label is on the issue[\s\S]*Look now\?/, { pick: /Yes, the label is on/ }],
      // Too early, as many will do it the first time.
      [/GitHub shows no open issue with this title and your label[\s\S]*Look now\?/, () => put(NOW + 5000)],
      [
        /Nobody can start on #31 yet\.\n[^\n]*(?:template|two minutes)[\s\S]*Look now\?/,
        () => put(NOW + 180_000),
      ],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /Volunteers can start on #31 now\.\n$/);

  const page = desk(t, DRAFT, POLICY, network.fetch);
  const browser = await onPage(t, page);
  await browser.press(BY_HAND, { sentence: SENTENCE });
  await browser.press('Continue', { title: DRAFT.title, criteria: 'The newest entry is first.' });
  await browser.press('Look now');
  assert.match(browser.text, /Volunteers can start on #31 now\./);
});
