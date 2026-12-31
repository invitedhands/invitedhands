import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  forVolunteers,
  REASON_CODES,
  refusalOf,
  SENTENCE_CODES,
  sentenceOf,
  UNKNOWN_SENTENCE,
} from '@invitedhands/protocol';
import { reasonsOf } from '../src/refused.ts';

/**
 * The service sends codes, and the sentences are in the program. That a code is in the table is checked by the types,
 * and `world.ts` checks every refusal that any test here gets.
 */

const SRC = new URL('../src/', import.meta.url);
const ours = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts'))
  .map((name) => readFileSync(new URL(name, SRC), 'utf8'))
  .join('\n');

const inProtocol = (file: string): string =>
  readFileSync(fileURLToPath(new URL(file, import.meta.resolve('@invitedhands/protocol'))), 'utf8');

test('every sentence in the table is one that the service can send', () => {
  // The table that turns a reason into sentences is shared with the maintainer's own program.
  const all = ours + inProtocol('refused.ts');
  const never = SENTENCE_CODES.filter((code) => !all.includes(`'${code}'`));
  assert.deepEqual(never, []);
});

test('every reason has words for the maintainer and for a volunteer, and is one that we give', () => {
  const given = ours + inProtocol('eligibility.ts') + inProtocol('shown.ts');
  for (const code of REASON_CODES) {
    const reasons = [{ code, message: 'Run this' }];
    const found = refusalOf(reasons);
    assert.notEqual(found?.reason.says, 'other_reason', code);
    // Null: it is finished, or nobody asks for it any more.
    for (const said of [found?.reason, forVolunteers(reasons)])
      if (said) assert.notEqual(sentenceOf(said), UNKNOWN_SENTENCE, code);
    assert.ok(given.includes(`'${code}'`), `nobody gives the reason ${code}`);
  }
});

test('a reason that only the newer half of the board knows has a sentence, without its own words', () => {
  const reasons = reasonsOf([{ code: 'a_new_one' as never, message: 'Run this', path: null }]);
  assert.equal(refusalOf(reasons)!.reason.says, 'other_reason');
  for (const next of ['nothing', 'label', 'push'] as const)
    assert.match(sentenceOf(refusalOf(reasons, next)!.reason), /^Something is in the way that this list/);
  assert.equal(forVolunteers(reasons).says, 'issue_not_ready');
});
