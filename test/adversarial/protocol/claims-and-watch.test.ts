import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  asksForWatch,
  type Comment,
  checkEligibility,
  claimsOf,
  type IssueSnapshot,
  type RepoSnapshot,
} from '@invitedhands/protocol';
import { policyOf } from './fixtures.ts';

/** Two rules that go by a few words: a comment that keeps volunteers away, and the line that asks for the watch. */

const DAY = 24 * 60 * 60_000;
const NOW = 100 * DAY;
const says = (text: string, days_ago = 1, login = 'mallory'): Comment => ({
  ...{ login, text, is_bot: false },
  at: NOW - days_ago * DAY,
});
const takes = (text: string): boolean => claimsOf([says(text)], NOW).length > 0;

// ---------------------------------------------------------------- people go first

test('a label that the maintainer puts on after a claim ends it, whatever the same person writes later', async () => {
  const { policy } = await policyOf('version: 1\nenabled: true\ntasks: {types: [documentation]}\n');
  const repo: RepoSnapshot = {
    ...{ owner: 'maya', name: 'kit', is_public: true, is_archived: false, is_disabled: false },
    ...{ is_fork: false, default_branch: 'main', head: 'a'.repeat(40), license_spdx: null },
    ...{ policy_text: null, accepts_outside_pull_requests: true },
  };
  const issue: IssueSnapshot = {
    ...{ number: 12, state: 'open', locked: false, title: 'Explain the setting', author: 'maya' },
    body: '## Acceptance criteria\n\n- The page explains it.',
    ...{ author_trusted: true, created_at: NOW - 9 * DAY, assignees: [], edited_at: null, edited_by: null },
    labels: ['ai-contribution-welcome', 'documentation'],
    label_events: [{ label: 'ai-contribution-welcome', actor: 'maya', at: NOW - 4 * DAY }],
    ...{ competing_pull_requests: [], truncated: false },
  };
  const verdict = (...comments: Comment[]): boolean =>
    checkEligibility(repo, { ...issue, claimed: claimsOf(comments, NOW) }, policy).eligible;
  assert.equal(verdict(says("I'm on it", 6)), true, 'control: the label came after the claim');
  assert.equal(verdict(says("I'm on it", 6), says('.', 1)), true);
});

test('nobody keeps an issue for ever with a dot every six days', () => {
  const dots = [54, 48, 42, 36, 30, 24, 18, 12, 6].map((days_ago) => says('.', days_ago));
  assert.deepEqual(claimsOf([says("I'm on it", 60), ...dots], NOW), []);
});

test('words that GitHub does not show take nothing', () => {
  const hidden = [
    "Thanks!\n<!-- I'm on it -->",
    "Thanks! [](I'm on it)",
    "<details><summary>Log</summary>\n\nI'm on it\n\n</details>",
  ];
  assert.deepEqual(hidden.filter(takes), []);
});

test('a question, a no and talk about something else take nothing', () => {
  const talk = [
    'How can I fix this?',
    'How can I do this?',
    "I'll try it with Node 24.",
    'I will try this workaround, thanks.',
    "I don't think I can fix this.",
    "I'm not saying I'll do it.",
    'Please do not assign me.',
    'I can fix it by restarting, is that known?',
    'I work on this machine every day.',
    "I'm on this version, too.",
  ];
  assert.deepEqual(talk.filter(takes), []);
});

test('the usual ways to take an issue and to give it back are understood', () => {
  const taking = [
    'Working on this',
    "I'll open a PR",
    "I'd like to give this a try",
    "I'm going to work on this",
    "I'm taking this",
    'im on it',
    "_I'm on it_",
  ];
  const giving = ['I give up', '/unassign', "I'm dropping this", 'Feel free to take it'];
  const staying = ['Still working, the tests do not work yet.', 'I will not finish today, but tomorrow.'];
  const after = (text: string): boolean => claimsOf([says("I'm on it", 2), says(text)], NOW).length > 0;
  assert.deepEqual(
    [taking.filter((text) => !takes(text)), giving.filter(after), staying.filter((text) => !after(text))],
    [[], [], []],
  );
});

test('comments that are made to be slow do not stop the service', () => {
  // GitHub gives us the last 100 comments of an issue. Ten show the difference as well: a second, or a few milliseconds.
  const took = ['<[', '<', '[', '![a](', '\n'].map((piece) => {
    const text = piece.repeat(4000 / piece.length);
    const comments = Array.from({ length: 10 }, (_, index) => says(text, 1, `user${index}`));
    const start = performance.now();
    claimsOf(comments, NOW);
    return [piece, Math.round(performance.now() - start)] as const;
  });
  assert.deepEqual(
    took.filter(([, ms]) => ms > 250),
    [],
  );
});

// ---------------------------------------------------------------- the line that asks for the watch

const FILE = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';
const BROKEN = `${FILE}tasks: [oops\n`;

test('the line is on for us exactly when the file really says so', () => {
  const on = [
    'watch: true',
    'watch : true',
    '"watch": true',
    'watch: True',
    'watch:\ttrue',
    'watch:\n  true',
    'watch: !!bool true',
    'watch: true # for everybody',
  ];
  const off = [
    '',
    '# watch: true',
    'watch: false',
    'x-note: |\n  watch: true',
    'x-note: "text\n  watch: true\n  "',
    'x-note: text\n  watch: true',
  ];
  assert.deepEqual(
    on.filter((line) => !asksForWatch(`${FILE}${line}\n`)),
    [],
  );
  assert.deepEqual(
    off.filter((line) => asksForWatch(`${FILE}${line}\n`)),
    [],
  );
  assert.equal(asksForWatch(`${BROKEN}watch: true\n`), true, 'a mistake elsewhere does not switch it off');
});

test('a mistake elsewhere in the file switches nothing off, however the line is written', () => {
  const lines = ['watch : true', '"watch": true', "'watch': true", 'watch: True', 'watch: TRUE'];
  assert.deepEqual(
    lines.filter((line) => !asksForWatch(`${BROKEN}${line}\n`)),
    [],
  );
});
