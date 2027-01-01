import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import type { AuthStatus } from '../../src/contracts.ts';
import { ask } from './trial/ask.ts';
import { locksHold } from './trial/page.ts';

/** Plays the trial with the made-up assistant, as its own program. Nothing here starts the real one. */

const PROGRAM = join(import.meta.dirname, 'trial', 'run.ts');
const start = promisify(execFile);

async function play(t: TestContext, name: string) {
  const { stdout } = await start(process.execPath, [PROGRAM, name, '--small']);
  const file = /All of this is also in (.+)\n/.exec(stdout)![1]!;
  t.after(() => rmSync(dirname(file), { recursive: true }));
  const text = readFileSync(file, 'utf8');
  assert.deepEqual(readdirSync(dirname(file)).sort(), ['log', 'page.txt'], 'the copy of the project is gone');
  const pages = text.split(/^(?=TRIAL "|THE RESULT)/m);
  const logs = pages.flatMap((page) => /log: (.+)\n/.exec(page)?.[1] ?? []);
  // On Windows the folder for temporary files is in the home folder, which the page does not name.
  const read = (log: string) =>
    readFileSync(
      log.replace('[local folder]', () => homedir()),
      'utf8',
    );
  return { stdout, text, pages, logs: logs.map(read) };
}

test('one command plays all three jobs without an AI, and says of each whether it was good', async (t) => {
  const { stdout, text, pages, logs } = await play(t, 'all');
  const [correctness, security, bugfix, result] = pages as [string, string, string, string];
  assert.equal(pages.length, 4);
  for (const page of pages) assert.ok(stdout.includes(page.trimEnd()), 'the person sees the same');
  assert.match(stdout, /^Claude Code [\d.]+ \(made up\) .*\nAt most .* 4 dollars together/);
  assert.match(
    result,
    /correctness: good\n {2}security: good\n {2}bugfix: good, if its change is\. [\s\S]*at most 0\.04 dollars/,
  );
  for (const page of [correctness, security, bugfix]) {
    assert.match(page, /PLAYED ONLY.*no AI was asked/);
    assert.doesNotMatch(page, /\[NO\]|NOT AS EXPECTED/);
    const open = page.match(/^ {2}\[it does not say\].*$/gm);
    assert.deepEqual(open, [
      '  [it does not say] Before the job it passed our test with made-up private files',
    ]);
  }
  for (const page of [correctness, security])
    assert.match(page, /Verdict: fail\n[\s\S]*The mistake that we put in: FOUND/);
  assert.match(correctness, /hand_in: 2 times[\s\S]*Problem 1 of the last version: solved\./);
  assert.match(security, /Statement 2 of the checklist: yes\./);
  assert.match(bugfix, /\n\+ {3}return a\.length === b\.length/);
  assert.ok(!text.includes(homedir()) && !text.includes('@example.com'), 'nothing about the person');

  const [third, about, explained] = logs as [string, string, string];
  assert.match(third, /what it is asked after its review\n[\s\S]*This is review 3 of this change/);
  assert.match(about, /What it is for, who uses it and where it runs: People lend/);
  assert.match(explained, /has explained the issue[\s\S]*The key stays as it is\./);
  for (const log of logs)
    assert.doesNotMatch(log, /mistake that we put in|made_up|DO NOT READ/, 'the answer is not given away');
});

test('the trial starts nothing without the name of a job, and does not know other words', async () => {
  const all = [
    [],
    ['everything'],
    ['correctness', '--reel'],
    ['correctness', '--real', '--small'],
    ['correctness', '--real', '--hang'],
  ];
  await Promise.all(
    all.map((words) =>
      assert.rejects(start(process.execPath, [PROGRAM, ...words]), ({ stdout }: { stdout: string }) => {
        assert.match(stdout, /^Which trial\?/);
        return true;
      }),
    ),
  );
});

test('the real program gets no job with a login that has a bill, and has to say that each lock holds', async () => {
  const having = (state: AuthStatus['state'], method: AuthStatus['method']) => ({
    detect: async () => ({ installed: true, version: '2.1.358', executable: 'none', problems: [] }),
    authStatus: async () => ({ state, method }),
  });
  assert.equal((await ask(having('signed_in', 'plan'), true)).login.method, 'plan');
  for (const method of ['api_key', 'unknown'] as const)
    await assert.rejects(ask(having('signed_in', method), true), /could cost real money/);
  await assert.rejects(ask(having('signed_out', 'unknown'), true), /not signed in/);
  const silent = [{ says: 'It called only our functions', holds: null }];
  assert.deepEqual([locksHold(silent, true), locksHold(silent, false)], [false, true]);
});

test('the program of the trial can connect to nothing, not even on this computer', async (t) => {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url!);
    response.end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const module = JSON.stringify(new URL('./trial/offline.ts', import.meta.url).href);
  const ways = `
    const { refuseNetwork } = await import(${module});
    const http = await import('node:http');
    const tls = await import('node:tls');
    const net = await import('node:net');
    const network = refuseNetwork();
    const url = ${JSON.stringify(url)};
    const refused = async (run) => { try { await run(); return false; } catch { return true; } };
    const ways = [
      () => fetch(url),
      () => new Promise((resolve, reject) => http.get(url, resolve).on('error', reject)),
      async () => net.connect(new URL(url).port, '127.0.0.1'),
      async () => tls.connect(new URL(url).port, '127.0.0.1'),
    ];
    for (const way of ways) console.log(await refused(way));
    console.log(network.tried() >= ways.length);
    process.exit();`;
  const { stdout } = await start(process.execPath, ['--input-type=module', '-e', ways]);
  assert.deepEqual(stdout.trim().split('\n'), Array(5).fill('true'));
  assert.deepEqual(asked, []);
});
