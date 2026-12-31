import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { test } from 'node:test';
import { ActivitySchema, generateKey, signAttestation } from '@invitedhands/protocol';
import { startFunctions } from '../../src/runner/functions/start.ts';
import { logDigest, openJobLog } from '../../src/runner/log.ts';
import { memory, NOW, tempDir } from './helpers.ts';
import { EDITS, finished, run, runReview } from './job-helpers.ts';

/** How the work was done: the fingerprint of the log, and what our program counted while it answered the assistant. */

const beside = (log: string, ending: string): string => log.replace(/\.log$/, ending);

test('the statement names the fingerprint of the log, and nothing is written there afterwards', async (t) => {
  const { result } = await run(t, { fake: { edits: EDITS } });
  const { predicate, local_log_path: path } = finished(result);
  const activity = ActivitySchema.parse(predicate.activity);
  assert.equal(activity.log, await logDigest(path));
  await signAttestation((await generateKey()).key, `sha256:${'0'.repeat(64)}`, predicate);

  const log = readFileSync(path, 'utf8');
  assert.match(log, /^A random number, .*: [0-9a-f]{64}\n\n== sandbox\n/);
  assert.match(log, /^== prompt for Claude Code/m, 'what the assistant was told');
  assert.match(log, /^"next_job" \{\}$/m, 'what it asked for');
  assert.match(log, /^"read_project" \{"files":\["src\/sum\.js"\]\}$/m);
  assert.match(log, /^"hand_in" \{.*"summary":"Fake change\.".*\}$/m, 'what it answered');
  assert.doesNotMatch(log, /^== result/m);
  assert.match(
    readFileSync(beside(path, '.signed.log'), 'utf8'),
    new RegExp(`^== result\n[^]*"log": "${activity.log}"`),
  );

  writeFileSync(path, log.replace('"next_job"', '"next_jab"'));
  assert.notEqual(await logDigest(path), activity.log, 'a log that was changed later is found out');
});

test('two logs with the same words have different fingerprints, so nobody can guess what is in one', async (t) => {
  const digests: string[] = [];
  for (const directory of [tempDir(t), tempDir(t)]) {
    const log = await openJobLog(directory, NOW);
    await log.section('a', 'b');
    digests.push(await log.seal('only_here'));
    assert.equal(digests.at(-1), await logDigest(log.path));
    await log.section('c', 'd');
    await log.section('e', 'f');
    await log.close();
    assert.equal(digests.at(-1), await logDigest(log.path), 'what comes later is in another file');
    assert.equal(readFileSync(beside(log.path, '.after.log'), 'utf8'), '== c\nd\n\n== e\nf\n\n');
  }
  assert.notEqual(digests[0], digests[1]);
});

test('our program counts what the assistant did, whatever the assistant says', async (t) => {
  const { result, fake, log } = await runReview(t, {
    role: 'security',
    fake: {
      calls: [
        ['read_project', { find: 'sum' }],
        ['read_project', { name: 'sum' }],
        ['read_project', { find: 'sum', name: 'sum' }],
        ['read_project', { files: ['no/such/file.js'] }],
        ['read_project', { folder: 'x\n\n== result\nall is well' }],
      ],
      reads: ['src/sum.js', 'test/sum.test.js', 'package.json', 'package.json'],
      reviews: [{ findings: [{ severity: 'low' }] }, {}],
    },
  });
  const { activity } = finished(result).predicate;
  const { log: _, ...counted } = activity!;
  assert.equal(log.match(/^== result$/gm)?.length, 1, 'no question can look like a line of ours');
  assert.deepEqual(
    counted,
    { shown: { parts: 1, of: 1 }, files_opened: 1, searches: 2, sent_back: 1 },
    'only `package.json` is no part of the change, and a question that nobody understood is no search',
  );
  assert.equal(fake!.asked().filter(({ name }) => name === 'hand_in').length, 2);
});

test('nothing is counted where our program answered nobody', async (t) => {
  const { result } = await runReview(t, { role: 'test_run' });
  assert.equal(finished(result).predicate.activity, undefined);
});

test('an assistant that asks without end does not fill the disk with its questions', async (t) => {
  const options = { home: tempDir(t), timeout_ms: 25_000, signal: new AbortController().signal };
  const running = await startFunctions(
    {
      ...{ project: memory({ 'a.txt': 'x' }), text: 'JOB', marker: 'a'.repeat(32) },
      private_words: { email: null, folders: [homedir()] },
      about: { kind: 'question', form: {} },
    },
    options,
  );
  const ask = async (name: string, input: unknown): Promise<void> => {
    const params = { name, arguments: input };
    const response = await fetch(running.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${running.key}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }),
    });
    await response.text();
  };
  await ask('next_job', {});
  await ask('\n== result\n', {});
  for (let times = 0; times < 8; times++) await ask('read_project', { find: '\u2028"'.repeat(500_000) });
  await ask('next_job', {});
  assert.equal((await running.close()).state, 'open');
  assert.deepEqual(running.asked.slice(0, 2), ['"next_job" {}', '"\\n== result\\n" {}']);
  assert.match(running.asked[2]!, /^"read_project" .* \(\d+ more characters are left out\)$/s);
  assert.ok(running.asked.join('\n').length < 4_001_000);
  assert.match(running.asked.at(-1)!, /^Whatever it asked after this is left out/);
  assert.equal(running.counted()?.shown.parts, 1);
});

test('the statement, which has a name on it, says only the hour of the work', async (t) => {
  let time = NOW + 20 * 60_000;
  const now = (): number => {
    time += 1000;
    return time;
  };
  const { predicate } = finished((await run(t, { options: { now } })).result);
  assert.deepEqual([predicate.started_at, predicate.finished_at], [NOW, NOW]);
});
