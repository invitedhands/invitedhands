import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Policy } from '@invitedhands/protocol';
import { PersonalToken } from '../../src/maintainer/personal-token.ts';
import { PlanEditor } from '../../src/maintainer/plan-editor.ts';
import { type FakeIssues, TOKEN } from './fake-issues.ts';
import { examplePlan, examplePolicy, SETUP } from './plan-example.ts';
import { Desk, posted, REPO, stopped } from './posting-desk.ts';

/** Everything here talks to `FakeIssues`. Nothing is posted anywhere. */

test('one yes creates exactly the issues that were shown, with their place and order', async (t) => {
  const desk = new Desk(t);
  const { github } = desk;
  const outcome = posted(await desk.post());

  desk.complete();
  assert.equal(desk.asked.length, 1);
  const facts = desk.asked[0]!.facts.join('\n');
  assert.match(facts, /creates 4 issues in acme\/queue, under the name of mona, exactly as you read them/);
  assert.match(facts, /1\. Give every entry a number\n {2}2\. Read in order/);
  assert.match(facts, /Nobody starts with them yet/);
  const shown = new PlanEditor(examplePlan(), { origin: 'volunteers', parent: 40, policy: desk.policy })
    .issues;
  assert.deepEqual(
    github.created.map(({ title, body }) => ({ title, body })),
    shown.map(({ title, body }) => ({ title, body })),
  );
  assert.deepEqual(
    outcome.parts.map(({ number, own }) => [number, own]),
    [
      [41, false],
      [42, false],
      [43, true],
      [44, false],
    ],
  );
  assert.deepEqual([outcome.changed, outcome.without_kind], [[], []]);
});

test('the program puts the approval on nothing, also when the label for the kind of work has the same name', async (t) => {
  const desk = new Desk(t);
  posted(await desk.post());
  assert.deepEqual(
    desk.github.created.map(({ labels }) => labels),
    [['enhancement'], ['enhancement'], [], ['tests']],
  );
  assert.ok(
    desk.github.labels.has('ai-contribution-welcome'),
    'the project has the label, so that a person can choose it',
  );

  const mixed = new Desk(t);
  mixed.policy = examplePolicy({
    eligible_labels: ['Enhancement'],
    type_labels: { tests: ['ai-plan-welcome'] },
  });
  mixed.policy = { ...mixed.policy, plans: { eligible_labels: ['AI-plan-welcome'], max_active: 1 } };
  const outcome = posted(await mixed.post());
  assert.deepEqual(
    mixed.github.created.map(({ labels }) => labels),
    [[], [], [], []],
  );
  assert.deepEqual(
    outcome.without_kind.map(({ part, label }) => [part.number, label]),
    [
      [41, 'enhancement'],
      [42, 'enhancement'],
      [44, 'ai-plan-welcome'],
    ],
    'the person hears which ones are missing',
  );
  for (const { path, body } of [...desk.github.writes, ...mixed.github.writes]) {
    assert.doesNotMatch(path, /issues\/\d+\/labels/);
    if (path.endsWith('/issues')) assert.doesNotMatch(JSON.stringify(body.labels ?? []), /welcome/i);
  }
});

test('another policy on GitHub stops it before the first change, and the sentence says what differs', async (t) => {
  const cases: [Policy | string | null, RegExp][] = [
    [
      examplePolicy({ eligible_labels: ['enhancement'] }),
      /label that approves an issue: "enhancement" on GitHub, "ai-contribution-welcome" in this folder/,
    ],
    [examplePolicy({ approvers: ['mallory'] }), /Whose label counts: "mallory" on GitHub, everybody who can/],
    [
      examplePolicy({ eligible_issues: [41] }),
      /Issues approved by number: #41 on GitHub, none in this folder/,
    ],
    [
      `${SETUP}checks: {eligible_labels: [Tests]}\n`,
      /asks for a check or a plan on GitHub and not in this folder: "Tests"/,
    ],
    [
      examplePolicy({ types: ['tests'] }),
      /kind of work "improvement": none on GitHub, "enhancement" in this folder/,
    ],
    [null, /Your policy is not on GitHub yet[\s\S]*Commit and push it first/],
    ['version: 7\n', /on GitHub has a mistake/],
  ];
  for (const [there, why] of cases) {
    const desk = new Desk(t);
    desk.setup = there;
    const outcome = stopped(await desk.post());
    assert.match(outcome.why, why);
    assert.deepEqual(
      [desk.github.writes.length, desk.asked.length],
      [0, 0],
      'no question that leads nowhere',
    );
    assert.equal(desk.store.find(REPO, 40)?.posting ?? null, null, 'and the plan can still be changed');
  }
});

test('a setup that changes on GitHub while the question is open stops it as well', async (t) => {
  const desk = new Desk(t);
  const { choose } = desk.person;
  desk.person.choose = async (question) => {
    desk.github.setup = JSON.stringify(examplePolicy({ eligible_labels: ['enhancement'] }));
    return choose(question);
  };
  assert.match(stopped(await desk.post()).why, /label that approves an issue: "enhancement" on GitHub/);
  assert.deepEqual([desk.asked.length, desk.github.writes.length], [1, 0]);
});

test('a number that is approved before its issue exists could hit one of ours, so it comes first', async (t) => {
  const desk = new Desk(t);
  desk.policy = examplePolicy({ eligible_issues: [12, 43] });
  assert.match(stopped(await desk.post()).why, /approves #43 by its number, and there is no #43 yet/);
  assert.deepEqual(desk.github.writes, []);
  desk.policy = examplePolicy({ eligible_issues: [12, 40] });
  posted(await desk.post());
});

test('what has nothing to do with an approval may differ, such as an amount that was just changed', async (t) => {
  const desk = new Desk(t);
  desk.policy = { ...desk.policy, plans: { eligible_labels: ['ai-plan-welcome'], max_active: 1 } };
  const { submission } = desk.policy;
  desk.setup = { ...examplePolicy(), submission: { ...submission, max_open_pull_requests: 1 } };
  desk.policy.submission = { ...submission, max_open_pull_requests: 3 };
  posted(await desk.post());
  desk.complete();
});

test('GitHub gets one request at a time, a pause between two changes, and never follows somewhere else', async (t) => {
  const desk = new Desk(t);
  posted(await desk.post());
  const { writes, requests } = desk.github;
  for (const [index, write] of writes.entries())
    if (index > 0) assert.ok(write.at - writes[index - 1]!.at >= 1000, `change ${index + 1} came too early`);
  assert.ok(requests.every(({ redirect }) => redirect === 'error'));
  assert.ok(requests.every(({ url }) => !url.includes('github_pat_')));
});

test('no is no, and nothing was changed', async (t) => {
  const desk = new Desk(t);
  desk.answer = 'no';
  assert.deepEqual(await desk.post(), { kind: 'declined' });
  assert.deepEqual(desk.github.writes, []);
  assert.throws(() => desk.token.header, /already dropped/);
});

test('it can end after every single change, and the next run completes it without doing anything twice', async (t) => {
  const whole = new Desk(t);
  posted(await whole.post());
  const changes = whole.github.writes.length;
  assert.ok(changes >= 14, `${changes} changes`);

  for (const trouble of ['lost', 'broken', 'refused'] as const)
    for (let at = 1; at <= changes; at++) {
      const desk = new Desk(t);
      desk.github.trouble.set(at, trouble);
      const first = stopped(await desk.post());
      assert.throws(() => desk.token.header, /already dropped/);
      const numbers = first.exist.map(({ number }) => number);
      const really = desk.github.created.map(({ number }) => number);
      assert.deepEqual(
        numbers,
        trouble === 'lost' ? really.slice(0, numbers.length) : really,
        'it says what exists',
      );
      assert.doesNotMatch(first.why, /github_pat_/);
      const second = posted(await desk.post());
      desk.complete();
      assert.deepEqual(second.changed, [], `${trouble} at ${at}`);
    }
});

test('a pause that GitHub asks for is kept, and then it goes on by itself', async (t) => {
  const desk = new Desk(t);
  desk.github.trouble.set(5, 'too_fast');
  posted(await desk.post());
  desk.complete();
  const { writes } = desk.github;
  assert.equal(writes[5]!.path, writes[4]!.path);
  assert.ok(writes[5]!.at - writes[4]!.at >= 30_000);
  assert.match(desk.said.join('\n'), /GitHub wants a pause of 31 seconds/);
});

test('Stop ends it before the next change and names the issues that exist', async (t) => {
  const desk = new Desk(t);
  desk.github.after = (count) => {
    if (count === 5) desk.stop();
  };
  const first = stopped(await desk.post());
  assert.equal(desk.github.writes.length, 5);
  assert.equal(first.why, 'You stopped it.');
  assert.deepEqual(
    first.exist.map(({ number }) => number),
    [41, 42],
  );
  desk.github.after = () => undefined;
  posted(await desk.post());
  desk.complete();
  assert.match(desk.asked[1]!.facts.join('\n'), /already agreed to these 4 issues, and 2 of them exist/);
});

test('once a part exists, another plan or another account cannot go on from there', async (t) => {
  const desk = new Desk(t);
  desk.github.trouble.set(5, 'broken');
  stopped(await desk.post());
  const before = desk.github.writes.length;
  const other = stopped(await desk.post((editor) => editor.drop('read')));
  assert.match(other.why, /another version of this plan/);
  desk.github.login = 'lea';
  assert.match(stopped(await desk.post()).why, /begun by mona, and this is the login of lea/);
  assert.equal(desk.github.writes.length, before);
  desk.github.login = 'mona';
  posted(await desk.post());
  desk.complete();
});

test('a refusal before the first issue leaves the plan open for changes', async (t) => {
  const desk = new Desk(t);
  desk.github.trouble.set(1, 'refused');
  const { why, exist } = stopped(await desk.post());
  assert.deepEqual(exist, []);
  assert.match(why, /needs the permission "Issues: Read and write"/);
  assert.match(why, /GitHub says: Resource not accessible by \[your token\]/, 'and never repeats the token');
  assert.equal(desk.store.find(REPO, 40)!.posting, null);
  posted(await desk.post((editor) => editor.drop('read')));
  assert.equal(desk.github.created.length, 3);
});

test('what somebody else changes in the meantime is named, and a missing place is an error', async (t) => {
  const desk = new Desk(t);
  const { github } = desk;
  github.after = (count) => {
    if (count === github.writes.length && github.created.length === 4)
      github.issue(42).body += '\nAlso do this.';
  };
  const outcome = posted(await desk.post());
  assert.deepEqual(
    outcome.changed.map(({ number }) => number),
    [42],
  );

  const moved = new Desk(t);
  moved.github.after = () => {
    const whole = moved.github.created[3];
    if (whole?.blocked_by.length === 2) whole.blocked_by = whole.blocked_by.slice(1);
  };
  assert.match(stopped(await moved.post()).why, /does not show #44 in its place yet/);
  moved.github.after = () => undefined;
  posted(await moved.post());
  moved.complete();
});

test('nothing starts in a project or an issue where it cannot work', async (t) => {
  const cases: [(github: FakeIssues) => void, RegExp][] = [
    [(github) => (github.settings = { ...github.settings, archived: true }), /is archived/],
    [(github) => (github.settings = { ...github.settings, has_issues: false }), /Issues are turned off/],
    [
      (github) => (github.settings = { ...github.settings, permissions: { push: false, triage: false } }),
      /mona may not organise issues/,
    ],
    [(github) => (github.issue(40).state = 'closed'), /#40 is closed/],
    [(github) => (github.issue(40).pull_request = {}), /is a pull request/],
    [(github) => github.issue(40).parts.push(...Array.from({ length: 98 }, () => 9040)), /allows 100 parts/],
  ];
  for (const [change, expected] of cases) {
    const desk = new Desk(t);
    change(desk.github);
    assert.match(stopped(await desk.post()).why, expected);
    assert.deepEqual([desk.asked.length, desk.github.writes.length], [0, 0]);
  }
});

test('the person hears about parts that exist already, and they stay', async (t) => {
  const desk = new Desk(t);
  const old = desk.github.open('An older part', 'Something');
  desk.github.issue(40).parts.push(old.id);
  posted(await desk.post());
  assert.match(desk.asked[0]!.facts.join('\n'), /#40 has 1 other part already, such as #41/);
  assert.equal(desk.github.issue(40).parts.length, 5);
});

test('the token is on no disk, in no sentence and in no question', async (t) => {
  const desk = new Desk(t);
  desk.github.trouble.set(6, 'refused');
  const outcome = stopped(await desk.post());
  const saved = readFileSync(desk.paths.splits, 'utf8');
  for (const text of [
    saved,
    ...desk.said,
    JSON.stringify(desk.asked),
    outcome.why,
    JSON.stringify(desk.token),
  ])
    assert.doesNotMatch(text, /github_pat_[A-Za-z0-9]/);
  posted(await desk.post());
  assert.ok(!existsSync(desk.paths.splits), 'at the end nothing is kept');
});

test('only a token for single projects is taken, and it is not repeated', () => {
  for (const wrong of ['', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'secret', `${TOKEN} x`, 'github_pat_'])
    assert.throws(
      () => PersonalToken.read(wrong),
      (error: Error) => !error.message.includes(wrong || '\0') || wrong === 'github_pat_',
    );
  assert.equal(PersonalToken.read(` ${TOKEN}\n`).header, `Bearer ${TOKEN}`);
});
