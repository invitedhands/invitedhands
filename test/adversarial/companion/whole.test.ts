import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { laterRepo } from '../../../packages/companion/test/runner/helpers.ts';
import {
  abandoned,
  finished,
  type Outcome,
  runReview,
} from '../../../packages/companion/test/runner/job-helpers.ts';

/** The review of the last part of split work, seen by an assistant that does not want to read and by parts that hide. */

const BEFORE = { 'src/run.ts': 'export const run = () => 0;\n', 'src/store.ts': 'export const save = 1;\n' };
const NOW = {
  ...BEFORE,
  'src/store.ts': `${'// Keeps what people send.\n'.repeat(40)}export const save = (text: string) => shell(text);\n`,
  'src/session-lock.ts': 'export const lock = (text: string) => shell(text);\n',
  'src/login.min.ts': 'export const login = (text: string) => shell(text);\n',
  'package-lock.json': '{"lockfileVersion": 3}\n',
  'yarn.lock': '# made by a program\n',
};
const LAST = {
  ...NOW,
  'src/run.ts': 'export const run = () => 1;\n',
  'src/run.test.ts': "test('runs', () => assert.equal(run(), 1));\n",
};

const STORE = NOW['src/store.ts'];
/** More than one answer of our functions has room for, so the job comes in several parts. */
const LONG = {
  ...NOW,
  'src/store.ts': `${'// Keeps what people send, and nothing else.\n'.repeat(1500)}${STORE}`,
};

interface Reader {
  /** How many parts of the job the assistant asks for. All of them when it is missing. */
  parts?: number;
  now?: Record<string, string>;
  /** What it hands in, besides an approval. */
  review?: object;
}
function reviewLast(t: TestContext, files: string[], { parts, now = NOW, review }: Reader = {}) {
  const repo = laterRepo(t, BEFORE, now);
  return runReview(t, {
    ...{ role: 'security', policy: { changes: { allowed_paths: ['**'], max_files: 20 } } },
    ...{ repo, files: now, to: { ...LAST, 'src/store.ts': now['src/store.ts']! } },
    part: { goal: 3, since: repo.before, last: { files, more: 0 } },
    fake: { ...(parts ? { parts } : {}), review: { summary: 'I read everything.', ...review } },
  });
}
/** Everything that the assistant got to see of the job. */
const job = ({ fake }: Outcome): string => fake!.prompt();

test('control: whoever asks for every part of the job has read the whole', async (t) => {
  const outcome = await reviewLast(t, ['src/store.ts'], { now: LONG });
  assert.deepEqual(finished(outcome.result).predicate.unread, []);
  assert.equal(finished(outcome.result).predicate.verdict, 'pass');
  assert.match(job(outcome), /export const save = \(text: string\) => shell\(text\)/);
});

test('an assistant that asks for the first part only cannot say that it read everything', async (t) => {
  const outcome = await reviewLast(t, ['src/store.ts'], { now: LONG, parts: 1 });
  assert.doesNotMatch(job(outcome), /=> shell\(text\)/, 'control: the dangerous line is in a later part');
  assert.match(abandoned(outcome.result).reason, /not read/);
});

test('an assistant cannot claim in its answer what it did not read', async (t) => {
  const review = { files_read: [1, 2, 3, 4], whole_job_read: true, left_open: [] };
  const { result } = await reviewLast(t, ['src/store.ts'], { now: LONG, parts: 1, review });
  assert.equal(result.outcome, 'abandoned');
});

test('files that programs wrote do not make the last look at all parts impossible', async (t) => {
  const { result } = await reviewLast(t, ['src/store.ts', 'package-lock.json', 'yarn.lock']);
  assert.equal(result.outcome, 'finished', result.outcome === 'abandoned' ? abandoned(result).reason : '');
  assert.deepEqual(finished(result).predicate.unread, ['package-lock.json', 'yarn.lock']);
});

test('nobody hides a source file from the look at all parts by giving it the name of a list of packages', async (t) => {
  const outcome = await reviewLast(t, ['src/store.ts', 'src/session-lock.ts']);
  assert.deepEqual(finished(outcome.result).predicate.unread, []);
  assert.match(job(outcome), /export const lock = \(text: string\) => shell\(text\)/);
});

test('nobody hides a source file from the look at all parts by calling it small or a map', async (t) => {
  const outcome = await reviewLast(t, ['src/store.ts', 'src/login.min.ts']);
  assert.deepEqual(finished(outcome.result).predicate.unread, []);
  assert.match(job(outcome), /export const login = \(text: string\) => shell\(text\)/);
});
