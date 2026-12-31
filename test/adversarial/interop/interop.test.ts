import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesAny, type Policy, parsePolicy, protectedBy } from '@invitedhands/protocol';
import type { Limits } from '../../../packages/interop/src/contract.ts';
import { intersectGlobs, tighten } from '../../../packages/interop/src/limits.ts';
import { plain } from '../../../packages/interop/src/text.ts';
import { random } from '../protocol/fixtures.ts';

/** Rules from other formats may only make ours stricter, and their text is only ever shown. */

const parsed = await parsePolicy('version: 1\nenabled: true\ntasks: {types: [documentation]}\n');
assert.ok(parsed.ok);
const own = parsed.policy;

const GLOBS = [
  ...['**', 'docs/**', 'Docs/**', 'docs/*.md', '**/*.md', 'src/**', 'src/a/**', 'src/a/b.ts', '*.md', '?.md'],
  ...['docs/**/x', '**/docs/**', 'docs', 'a/**/b/**', 'src/*/c.ts', '**/a/*.ts'],
];
const PATHS = [
  ...[
    'docs/a.md',
    'DOCS/a.md',
    'docs/x',
    'docs/q/x',
    'a.md',
    'src/a/b.ts',
    'src/a/c.ts',
    'src/z/c.ts',
    'docs',
  ],
  ...['x/docs/y', 'a/q/b/z', 'a/b/c', 'src/a', 'SRC/A/B.TS', 'docs/deep/er/a.md', 'q/a/x.ts'],
];

test('what two lists of allowed paths have in common is inside both of them', () => {
  let shared = 0;
  for (const a of GLOBS)
    for (const b of GLOBS)
      for (const path of PATHS) {
        if (matchesAny(intersectGlobs([a], [b]), path) === null) continue;
        shared++;
        assert.ok(matchesAny([a], path) && matchesAny([b], path), `${a} and ${b} let ${path} through`);
      }
  assert.ok(shared > 100, 'control: something is shared');
});

test('combining a policy with any other rule never allows more than either of them', () => {
  const pick = random(7);
  const some = <T>(items: readonly T[]): T[] => items.filter(() => pick(3) === 0);
  let combined = 0;
  for (let round = 0; round < 400; round++) {
    const base: Policy = {
      ...own,
      tasks: { ...own.tasks, types: ['documentation', 'tests'], max_active: 1 + pick(5) },
      changes: {
        ...own.changes,
        allowed_paths: ['**', ...some(GLOBS)].slice(pick(2)),
        protected_paths: some(GLOBS),
        max_files: 1 + pick(20),
        max_diff_lines: 1 + pick(1000),
      },
    };
    if (base.changes.allowed_paths.length === 0) continue;
    const limits: Limits = {
      ...(pick(2) ? { allowed_paths: ['docs/**', ...some(GLOBS)] } : {}),
      ...(pick(2) ? { protected_paths: some(GLOBS) } : {}),
      ...(pick(2) ? { max_files: 1 + pick(30) } : {}),
      ...(pick(2) ? { max_diff_lines: 1 + pick(2000) } : {}),
      ...(pick(2) ? { max_active: 1 + pick(9) } : {}),
      ...(pick(2) ? { types: ['documentation'] } : {}),
    };
    const { policy } = tighten(base, limits);
    if (!policy) continue;
    combined++;
    assert.ok(policy.changes.max_files <= Math.min(base.changes.max_files, limits.max_files ?? 99));
    assert.ok(
      policy.changes.max_diff_lines <= Math.min(base.changes.max_diff_lines, limits.max_diff_lines ?? 9999),
    );
    assert.ok(policy.tasks.max_active <= Math.min(base.tasks.max_active, limits.max_active ?? 99));
    assert.ok(policy.tasks.types.every((type) => base.tasks.types.includes(type)));
    for (const path of PATHS) {
      const allows = ({ allowed_paths, protected_paths }: Limits): boolean =>
        (!allowed_paths || matchesAny(allowed_paths, path) !== null) &&
        protectedBy(protected_paths ?? [], path) === null;
      if (allows(policy.changes)) assert.ok(allows(base.changes) && allows(limits), path);
    }
  }
  assert.ok(combined > 100, 'control: many rules can be combined');
});

test('text from another platform is shown without characters that a reader cannot see', () => {
  assert.equal(plain('a\u200bb', 20), 'a b', 'control');
  // "Tag" characters can carry a whole hidden sentence, which a model reads and a person does not see.
  const hidden = ['\u00ad', '\u034f', '\u061c', '\u115f', '\u180e', '\u3164', '\ufe0f', '\u{e0041}'];
  assert.deepEqual(
    hidden
      .filter((char) => plain(`a${char}b`, 20).includes(char))
      .map((char) => char.codePointAt(0)?.toString(16)),
    [],
  );
});
