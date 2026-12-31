import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPath, parsePolicy, WRITTEN_BY_PROGRAMS } from '@invitedhands/protocol';
import { COMPONENT_FILES } from '../../src/draft/component-files.ts';
import { LISTS } from '../../src/runner/may-change.ts';

/**
 * Three places know files that say what gets installed. Each needs a list of its own, but a name that one of them knows
 * and the protection does not is a way in.
 */

const parsed = await parsePolicy('version: 1\nenabled: true\ntasks: {types: [documentation]}\n');
assert.ok(parsed.ok);
const { policy } = parsed;
const isOpen = (path: string): boolean => checkPath(policy, path).allowed;
/** One file that fits the pattern. */
const example = (pattern: string): string => pattern.replace('**/', '').replaceAll('*', 'a');

test('no volunteer can change a file that says what gets installed, whichever part of us knows it', () => {
  const lists = {
    'files that programs write': WRITTEN_BY_PROGRAMS,
    'files that name components': COMPONENT_FILES,
    'closed for the own AI of a maintainer': LISTS.flatMap(({ files }) => files),
  };
  for (const [list, names] of Object.entries(lists))
    for (const name of [...names].map(example))
      for (const path of [name, `deep/down/${name}`])
        assert.equal(isOpen(path), false, `${path}, from ${list}`);
});

test('ordinary files with similar names stay open', () => {
  for (const path of [
    ...['docs/requirements.md', 'src/requirements.ts', 'src/project.ts', 'docs/manifest.md'],
    ...['src/manifest.json', 'docs/chart.md', 'src/description.ts', 'DESCRIPTION.md', 'src/move.ts'],
    ...['debian/changelog', 'docs/debian/rules.md', 'src/opam.ml', 'src/dub.ts', 'fixtures/elm.txt'],
  ])
    assert.ok(isOpen(path), path);
});
