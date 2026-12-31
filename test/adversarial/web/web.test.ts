import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { parsePolicy } from '@invitedhands/protocol';
import { random } from '../protocol/fixtures.ts';

/** Attacks on the page that writes a policy: what somebody types must never become settings, an address or markup. */

const folder = new URL('../../../packages/web/', import.meta.url);
const source = (name: string): string => readFileSync(new URL(name, folder), 'utf8');

interface Wizard {
  DEFAULTS: Record<string, unknown>;
  policyText(answers: Record<string, unknown>): string;
  problemsWith(answers: Record<string, unknown>): [string, string][];
  parseRepository(text: string): { owner: string; name: string } | null;
  badBranch(text: string): boolean;
  editorAddress(repository: { owner: string; name: string }, branch: string, text: string): string;
}
const sandbox = createContext({ URL, URLSearchParams });
runInContext(source('policy.js'), sandbox);
const wizard = (sandbox as unknown as { PolicyWizard: Wizard }).PolicyWizard;

const PARTS = [
  ...[
    '"',
    "'",
    '\\',
    '\n',
    '\r',
    '\t',
    ':',
    '#',
    '- ',
    '{',
    '}',
    '[',
    ']',
    ',',
    '&a',
    '*a',
    '!!js',
    '%',
    '|',
    '>',
  ],
  ...[
    'enabled: true',
    'mode: verified_only',
    '\\"',
    '\\n',
    '\u2028',
    '\u0085',
    '\ufeff',
    '\u0000',
    'x',
    ' ',
    'é',
    '🙂',
  ],
];

test('nothing that the page accepts can change another setting of the file', async () => {
  const pick = random(99);
  const text = (): string => Array.from({ length: 1 + pick(6) }, () => PARTS[pick(PARTS.length)]!).join('');
  let accepted = 0;
  for (let round = 0; round < 1500; round++) {
    const label = text().trim();
    const message = text().trim() || null;
    const applies = text().trim();
    const answers = {
      ...wizard.DEFAULTS,
      wants: ['work'],
      label,
      message,
      protected_paths: pick(2) ? [text().trim()].filter(Boolean) : [],
      condition: pick(2)
        ? { terms: 'LICENSE', contributions_per_month: 1, applies_to: applies, alternative_url: null }
        : null,
    };
    if (wizard.problemsWith(answers).length > 0) continue;
    accepted++;
    const file = wizard.policyText(answers);
    const result = await parsePolicy(file);
    assert.ok(result.ok, file);
    const { tasks, changes, submission, invitation } = result.policy;
    assert.deepEqual(tasks.eligible_labels, [label]);
    assert.deepEqual(changes.protected_paths, answers.protected_paths);
    assert.equal(invitation.message ?? null, message);
    if (answers.condition) assert.equal(invitation.condition?.applies_to, applies);
    // The careful first answers stay as they are.
    assert.equal(submission.mode, 'preview');
    assert.deepEqual([tasks.types, tasks.max_active, changes.max_files], [['documentation'], 1, 5]);
  }
  assert.ok(accepted > 50, `control: some answers are accepted (${accepted})`);
});

test('the link at the end always leads to the editor of the named repository on GitHub', () => {
  assert.deepEqual(
    { ...wizard.parseRepository('https://github.com/octo/repo') },
    { owner: 'octo', name: 'repo' },
  );
  for (const text of [
    'https://github.com.evil.example/a/b',
    'https://github.com@evil.example/a/b',
    'http://github.com/a/b',
    'a/..',
    'a/b/../../c',
    'a/b?x=1',
    'a/b#x',
    'a\\b',
    'javascript:alert(1)//a/b',
    'a/b c',
  ])
    assert.equal(wizard.parseRepository(text), null, text);
  for (const branch of ['', '../x', 'a/../../b', 'x?y', 'x#y', '/x', 'x/', 'a b', '%2e%2e', 'a//b'])
    assert.ok(wizard.badBranch(branch), branch);
  const url = new URL(wizard.editorAddress({ owner: 'octo', name: 'repo' }, 'main', 'a&filename=x#y'));
  assert.equal(url.origin + url.pathname, 'https://github.com/octo/repo/new/main');
  assert.deepEqual([...url.searchParams.keys()], ['filename', 'value']);
});

test('the pages load nothing from elsewhere, send nothing and never turn text into markup', () => {
  const pages = readdirSync(folder).filter((name) => name.endsWith('.html'));
  assert.ok(pages.length > 0);
  for (const name of pages) {
    const page = source(name);
    const rules = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)?.[1] ?? '';
    assert.match(rules, /default-src 'none'/, name);
    assert.doesNotMatch(rules, /unsafe|https?:|\*|data:/, name);
    // The list of a maintainer comes from the board that serves the page. No other page asks anybody.
    const asks = name === 'list.html' ? [["connect-src 'self'"]] : [];
    assert.deepEqual(
      [...rules.matchAll(/connect-src[^;]*/g)].map(([rule]) => [rule]),
      asks,
      name,
    );
    assert.doesNotMatch(page, /<(?:script|link|img|iframe)[^>]+(?:src|href)="(?:https?:)?\/\//, name);
    assert.doesNotMatch(page, /\son\w+=|\sstyle=|javascript:/i, name);
  }
  const scripts = readdirSync(folder).filter((name) => name.endsWith('.js'));
  assert.deepEqual(scripts.sort(), ['app.js', 'list.js', 'policy.js', 'words.js']);
  for (const name of scripts) {
    assert.doesNotMatch(
      source(name),
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function|XMLHttpRequest|sendBeacon|localStorage|cookie/,
      name,
    );
    assert.equal([...source(name).matchAll(/\bfetch\(/g)].length, name === 'list.js' ? 1 : 0, name);
  }
});
