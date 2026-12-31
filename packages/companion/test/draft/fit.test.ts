import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLATFORM_LIMITS, parsePolicy } from '@invitedhands/protocol';
import { fitted } from '../../src/draft/fit.ts';
import {
  type Entry,
  manualDefaults,
  type PolicyDraft,
  policyFile,
  type Setting,
  survey,
} from '../../src/draft/index.ts';
import { NEARLY_NOTHING, write } from './projects.ts';

const entries = (...values: string[]): Entry[] =>
  values.map((value) => ({ value, by: 'assistant', reason: null, source: null }));

function fit(draft: PolicyDraft): { draft: PolicyDraft; dropped: string[] } {
  const dropped: string[] = [];
  const kept = fitted(draft, (what, value, why) => void dropped.push(`${what} ${value}: ${why}`));
  return { draft: kept, dropped };
}
const values = (draft: PolicyDraft, setting: Setting): string[] =>
  (draft[setting] ?? []).map(({ value }) => value);

test('each entry that the format refuses goes alone, with the reason', async () => {
  const { draft, dropped } = fit({
    'changes.protected_paths': entries('legal', '*.[ch]', 'src/../x', '*.sql'),
    'submission.titles.bugfix': entries('fix: {title} @somebody'),
    'submission.titles.tests': entries('test: {title} (#{issue})'),
    'submission.titles.documentation': entries('docs: {title} [skip ci]'),
    'submission.titles.improvement': entries('{title}, see other/repo#{issue}'),
  });
  assert.deepEqual(values(draft, 'changes.protected_paths'), ['legal', '*.sql']);
  assert.deepEqual(values(draft, 'submission.titles.tests'), ['test: {title} (#{issue})']);
  assert.deepEqual(
    Object.keys(draft).filter((name) => name.startsWith('submission')),
    ['submission.titles.tests'],
  );
  assert.equal(dropped.length, 5);
  for (const line of dropped) assert.match(line, /: \S/);
  assert.ok((await parsePolicy(policyFile(draft))).ok);
});

test('a list that is too long loses its last entries', () => {
  const names = Array.from({ length: 13 }, (_, index) => `docs/page${index}.md`);
  const { draft, dropped } = fit({ guidelines: entries(...names) });
  assert.deepEqual(values(draft, 'guidelines'), names.slice(0, 10));
  assert.deepEqual(
    dropped,
    [12, 11, 10].map((index) => `guidelines docs/page${index}.md: it is over the limit of 10`),
  );
});

test('in a file that is too large the longest texts give way, and protected files stay', async () => {
  const text = (length: number): Entry[] =>
    entries(...Array.from({ length }, (_, index) => `- Rule ${index}: ${'word '.repeat(30).trim()}`));
  const names = Array.from({ length: 80 }, (_, index) => `source/${'a-long-name'.repeat(9)}/file${index}.js`);
  const { draft, dropped } = fit({
    'instructions.general': text(24),
    'instructions.bugfix': text(2),
    'instructions.reviews': text(24),
    'changes.protected_paths': entries(...names),
  });
  assert.ok(Buffer.byteLength(policyFile(draft)) <= PLATFORM_LIMITS.policyBytes);
  assert.deepEqual(values(draft, 'changes.protected_paths'), names);
  assert.equal(values(draft, 'instructions.bugfix').length, 2);
  assert.ok(dropped.length > 0);
  for (const line of dropped) assert.match(line, /^instructions\.(?:general|reviews) .*at most 16 KB$/);
  assert.ok((await parsePolicy(policyFile(draft))).ok);
});

test('what fits is not touched', () => {
  const draft: PolicyDraft = { 'changes.protected_paths': entries('legal') };
  assert.deepEqual(fit(draft), { draft, dropped: [] });
});

test('a pattern that only Git understands is left out and noted, and the file stays valid', async (t) => {
  const root = write(t, {
    ...NEARLY_NOTHING,
    '.gitattributes': '*.[ch] linguist-generated\n*.svg linguist-generated\n',
  });
  const found = survey(root);
  const draft = manualDefaults(found);
  assert.deepEqual(values(draft, 'changes.protected_paths'), ['*.svg']);
  assert.ok((await parsePolicy(policyFile(draft))).ok);
  assert.deepEqual(found.coverage.notes, [
    '.gitattributes:1 has a pattern that a policy cannot hold: "*.[ch]"',
  ]);
});
