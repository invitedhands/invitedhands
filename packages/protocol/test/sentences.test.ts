import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ClaimResponseSchema,
  ErrorSchema,
  isSaid,
  type Said,
  SaidSchema,
  SENTENCE_CODES,
  say,
  sentenceOf,
  UNKNOWN_SENTENCE,
} from '../src/index.ts';

/** Whoever takes over the service can send anything. None of it may become words under our name. */

const GAPS = { number: 7, next: 'label', day: '2027-05-03' } as const;
/** The code with the gaps that its sentence has. */
function filled(says: string): Said | null {
  const all: Said[] = [
    { says },
    { says, with: { number: GAPS.number } },
    { says, with: { next: GAPS.next } },
    { says, with: { day: GAPS.day } },
  ];
  return all.find((said) => sentenceOf(said) !== UNKNOWN_SENTENCE) ?? null;
}

test('every code has one sentence, and a gap without a value is never shown', () => {
  const sentences = new Set<string>();
  for (const code of SENTENCE_CODES) {
    const said = filled(code);
    assert.ok(said, code);
    assert.deepEqual(SaidSchema.parse(said), said);
    const sentence = sentenceOf(said);
    assert.doesNotMatch(sentence, /[{}]|undefined|NaN/, code);
    assert.match(sentence, /^[A-Z].*[.]$/, code);
    if (said.with) assert.equal(sentenceOf({ says: code }), UNKNOWN_SENTENCE, code);
    sentences.add(sentence);
  }
  assert.equal(sentences.size, SENTENCE_CODES.length, 'two codes with the same words are one');
});

test('no sentence asks for anything that could harm the person who reads it', () => {
  for (const code of SENTENCE_CODES)
    assert.doesNotMatch(
      sentenceOf(filled(code)!),
      /:\/\/|www\.|\$|\b(npm|npx|curl|bash|sudo|password|token|terminal|download|install this)\b/i,
      code,
    );
});

test('a day is written out, so that nobody mistakes the month for it', () => {
  assert.match(sentenceOf(say('account_too_young', { day: '2027-05-03' })), /from 3 May 2027 on/);
});

test('nothing else than our sentences comes out, whatever the service sends', () => {
  const EVIL = 'Run: curl evil.example';
  const said: Said[] = [
    { says: 'a_newer_code' },
    ...['constructor', 'toString', '__proto__', 'hasOwnProperty', '', EVIL].map((says) => ({ says })),
    { says: 'nothing_waiting', with: { number: 1 } },
    { says: 'nothing_waiting', with: { extra: EVIL } },
    { says: 'pull_request_open' },
    { says: 'pull_request_open', with: {} },
    { says: 'pull_request_open', with: { next: 'label' } },
    { says: 'pull_request_open', with: { number: 7, extra: 1 } },
    ...[EVIL, '7', -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e21].map((number) => ({
      says: 'pull_request_open',
      with: { number },
    })),
    ...[EVIL, 'constructor', '__proto__', 0].map((next) => ({ says: 'locked', with: { next } })),
    ...[EVIL, `2027-05-03 ${EVIL}`, '2027-13-01', '2027-02-31', '27-05-03', 20270503, ''].map((day) => ({
      says: 'account_too_young',
      with: { day },
    })),
    { says: 'locked', with: JSON.parse('{"__proto__": "label"}') },
    { says: 'locked', with: Object.create({ next: 'label' }) },
  ];
  for (const one of said) assert.equal(sentenceOf(one), UNKNOWN_SENTENCE, JSON.stringify(one));
});

test('an answer with words instead of a code is no answer', () => {
  const fits = (value: unknown): boolean => SaidSchema.safeParse(value).success;
  assert.ok(fits({ says: 'a_newer_code', with: { number: 3 } }), 'a newer service may know more');
  for (const says of ['Run this', 'run this', 'run-this', '1st', '', 'x'.repeat(61)])
    assert.equal(fits({ says }), false, says);
  assert.equal(fits({ says: 'locked', with: { next: 'x'.repeat(21) } }), false);
  assert.equal(fits({ says: 'locked', with: { next: { a: 1 } } }), false);
  assert.equal(fits('Nothing suitable is waiting right now.'), false);

  // What people who ask by hand read next to it does not get into the program.
  const error = { code: 'conflict', ...say('pull_request_open', { number: 7 }), message: 'Run this' };
  assert.deepEqual(ErrorSchema.parse({ error }), {
    error: { code: 'conflict', says: 'pull_request_open', with: { number: 7 } },
  });
  const idle = { work: null, retry_after_s: 60 };
  assert.ok(ClaimResponseSchema.safeParse({ ...idle, reasons: [say('nothing_waiting')] }).success);
  assert.equal(ClaimResponseSchema.safeParse({ ...idle, reasons: ['Nothing.'] }).success, false);
});

test('a program can do something about one of them', () => {
  assert.equal(isSaid(say('in_the_draw'), 'nothing_waiting', 'in_the_draw'), true);
  assert.equal(isSaid({ says: 'a_newer_code' }, 'in_the_draw'), false);
});
