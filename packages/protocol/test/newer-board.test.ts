import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResultListSchema } from '../src/index.ts';

/** The board changes at once for everybody, and a program only when it is brought up to date. */
test('a program still reads the list of a project when the board has words in it that came later', () => {
  const counted = [{ says: 'many_versions', with: { number: 10 } }];
  const entry = {
    ...{ issue: 1, title: 'A title', versions: 10, review: 3, points: [], safety: { open: 0, solved: 0 } },
    ...{ test: null, since: 0, put_aside_at: null },
  };
  const chosen = { how_many: 2, of: 3, words: null };
  const { went_back } = ResultListSchema.parse({
    repository: { owner: 'octo', name: 'lib' },
    next: null,
    open_pull_requests: { now: 0, limit: 3 },
    results: [],
    refused: [],
    about_goals: [],
    left_out: { refused: 0, previews: 0 },
    went_back: [
      { ...entry, state: 'asks_project', counted, chosen: { ...chosen, reason: 'too_large' } },
      {
        ...{ ...entry, state: 'asks_somebody_else', chosen: { ...chosen, reason: 'too_expensive' } },
        counted: [{ says: 'too_slow', with: { days: 3 } }, ...counted],
      },
    ],
  });
  assert.deepEqual(
    went_back!.map((one) => [one.state, one.chosen!.reason, one.counted]),
    [
      ['asks_project', 'too_large', counted],
      ['newer', 'other', counted],
    ],
  );
});
