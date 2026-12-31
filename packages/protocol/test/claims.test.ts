import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLAIM_MS,
  CLAIM_WORDS,
  type Comment,
  checkEligibility,
  claimsOf,
  type IssueSnapshot,
  LONGEST_CLAIM_MS,
  parsePolicy,
  type RepoSnapshot,
  sentencesOf,
} from '../src/index.ts';

const DAY = 24 * 60 * 60_000;
const NOW = 100 * DAY;
const said = (text: string, login: string | null = 'ada', at = NOW - DAY): Comment => ({
  ...{ login, at, text },
  is_bot: false,
});

test('a person who says that they do it themselves is understood', () => {
  for (const text of [
    CLAIM_WORDS,
    'I’m on it!',
    'Hi, I am on this.',
    '/assign',
    'Nice idea.\n\n.take',
    'Could you assign this to me?',
    'Please assign me.',
    "I'd like to work on this issue",
    'I would love to give it a try. I will fix this tomorrow.',
    'Can I take this one?',
    "Is anyone working on this? If not, I'd like to pick up this issue.",
    "I'm currently working on it",
    "I've started working on this",
    'let me try to fix that',
  ])
    assert.deepEqual(claimsOf([said(text)], NOW), [{ login: 'ada', since: NOW - DAY }], text);
});

test('talking about an issue is not taking it', () => {
  for (const text of [
    'Is anyone working on this?',
    'Are you working on it?',
    "I'm not working on this",
    'This does not work on my computer.',
    "I'd like to see this fixed",
    'I can reproduce it.',
    'I can work around it with a newer Node.',
    'It fails when I take the second path.',
    'Nobody is on it.',
    "> I'm on it\n\nAny news?",
    "Run `echo I'm on it`",
    "```\nI'm on it\n```",
    '',
  ])
    assert.deepEqual(claimsOf([said(text)], NOW), [], text);
});

test('the first one who asked keeps it, until they give it back or are not heard of for a week', () => {
  const who = (...comments: Comment[]): string =>
    claimsOf(comments, NOW)
      .map(({ login }) => login)
      .join();
  const first = said(CLAIM_WORDS, 'ada', NOW - 9 * DAY);
  const second = said("I'll take this", 'grace', NOW - 2 * DAY);
  assert.equal(who(first), '');
  assert.equal(who(second, first), 'grace');
  const news = said('Nearly done, one test is missing.', 'ada', NOW - DAY);
  assert.equal(who(second, news, first), 'ada,grace');
  const back = said("Sorry, I can't continue this week.", 'ada', NOW - DAY);
  assert.equal(who(first, back, second), 'grace');
  assert.equal(who(first, back), '');
  assert.equal(who(said(CLAIM_WORDS, 'ada', NOW - CLAIM_MS)), '');
});

test('nothing that a person writes later makes their claim younger', () => {
  const asked = said(CLAIM_WORDS, 'ada', NOW - 20 * DAY);
  const [claim] = claimsOf([asked, said('I give up.', 'grace'), said(CLAIM_WORDS)], NOW);
  assert.deepEqual(claim, { login: 'ada', since: NOW - 20 * DAY });
  // Giving back and asking again would otherwise get around a label that the maintainer put on.
  const again = [asked, said('I give up.', 'ada', NOW - 10 * DAY), said(CLAIM_WORDS)];
  assert.deepEqual(claimsOf(again, NOW), []);
  assert.deepEqual(claimsOf([said(CLAIM_WORDS, 'ada', NOW - LONGEST_CLAIM_MS), said('.')], NOW), []);
});

test('programs and accounts that are gone take nothing, and a long text is read quickly', () => {
  assert.deepEqual(claimsOf([{ ...said(CLAIM_WORDS), is_bot: true }], NOW), []);
  assert.deepEqual(claimsOf([{ ...said(CLAIM_WORDS), is_bot: null }], NOW), []);
  assert.deepEqual(claimsOf([said(CLAIM_WORDS, null)], NOW), []);
  const started = performance.now();
  for (const piece of [
    "i'm ",
    '`',
    '```',
    "i'll do ",
    '> ',
    'not a ',
    "i'd like to i'd ",
    '[',
    '<',
    '<!--',
    '. ',
    '*',
  ])
    claimsOf([said(piece.repeat(20_000))], NOW);
  assert.ok(performance.now() - started < 1000);
});

test('people go first, unless the maintainer asks for volunteers again', async () => {
  const parsed = await parsePolicy('version: 1\nenabled: true\ntasks: {types: [documentation]}\n');
  assert.ok(parsed.ok);
  const labelled = NOW - 5 * DAY;
  const repo: RepoSnapshot = {
    ...{
      owner: 'maya',
      name: 'kit',
      is_public: true,
      is_archived: false,
      is_disabled: false,
      is_fork: false,
    },
    ...{
      default_branch: 'main',
      head: 'a'.repeat(40),
      license_spdx: null,
      policy_text: null,
      accepts_outside_pull_requests: true,
    },
  };
  const issue: IssueSnapshot = {
    ...{ number: 12, state: 'open', locked: false, title: 'Explain the setting', author: 'maya' },
    body: '## Acceptance criteria\n\n- The page explains it.',
    ...{ author_trusted: true, created_at: NOW - 6 * DAY, assignees: [], edited_at: null, edited_by: null },
    labels: ['ai-contribution-welcome', 'documentation'],
    label_events: [{ label: 'ai-contribution-welcome', actor: 'maya', at: labelled }],
    ...{ competing_pull_requests: [], truncated: false },
  };
  const verdict = (claimed: IssueSnapshot['claimed']) =>
    checkEligibility(repo, { ...issue, claimed }, parsed.policy);
  for (const nobody of [undefined, [], [{ login: 'ada', since: labelled - 1 }]])
    assert.equal(verdict(nobody).eligible, true);
  // A label ends only the claims before it.
  const taken = verdict([
    { login: 'ada', since: labelled - 1 },
    { login: 'grace', since: labelled + DAY },
  ]);
  assert.ok(!taken.eligible);
  assert.match(
    sentencesOf(taken.reasons).join(),
    /^@grace wants to do this; assign them, or put the label on again/,
  );
});
