import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { promisify } from 'node:util';
import { serve } from '../../../packages/companion/src/runner/functions/serve.ts';
import { locks, startFunctions } from '../../../packages/companion/src/runner/functions/start.ts';
import { memory, tempDir } from '../../../packages/companion/test/runner/helpers.ts';
import { PolicySchema } from '../../../packages/protocol/src/index.ts';

/** Attacks on the process that answers the functions of an assistant. No assistant is started. */

const rpc = (method: string, params: object = {}): string =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

/** Hands in one new file and gives back the text of it that our program received. */
async function throughTheProcess(t: TestContext, path: string, text: string): Promise<string> {
  const running = await startFunctions(
    {
      ...{ project: memory({ 'a.txt': 'x\n' }), text: 'JOB', marker: 'a'.repeat(32) },
      private_words: { email: null, folders: [] },
      about: {
        kind: 'change',
        commit: 'a'.repeat(40),
        asks: null,
        policy: PolicySchema.parse({ version: 1, enabled: true, tasks: { types: ['documentation'] } }),
      },
    },
    { home: tempDir(t), timeout_ms: 20_000, signal: new AbortController().signal },
  );
  const call = async (name: string, input: object): Promise<string> => {
    const headers = { authorization: `Bearer ${running.key}` };
    const body = rpc('tools/call', { name, arguments: input });
    return (await fetch(running.url, { method: 'POST', headers, body })).text();
  };
  await call('next_job', {});
  const answer = { summary: 'New words.', give_up_reason: null };
  const said = await call('hand_in', { ...answer, files: [{ path, text }] });
  const ended = await running.close();
  assert.ok(ended.state === 'change', said);
  const [file] = ended.changeset?.files ?? [];
  assert.ok(file?.op === 'add');
  return file.hunks.flatMap(({ add }) => add).join('\n');
}

test('a long text arrives as the assistant wrote it, in every language', async (t) => {
  // About 100 KB. With names of an even and of an odd length, a letter of two bytes lies across a border in one of them.
  const text = Array.from({ length: 600 }, (_, line) => `${line} ${'ö'.repeat(80)}`).join('\n');
  const arrived = await Promise.all(
    ['docs/a.md', 'docs/ab.md'].map((path) => throughTheProcess(t, path, `${text}\n`)),
  );
  for (const one of arrived) {
    assert.equal(one.match(/\ufffd/g), null, 'a letter was lost on the way');
    assert.equal(one.trimEnd() === text, true, 'nothing else changed either');
  }
});

test('the lock of the process holds for databases as well', async (t) => {
  const outside = tempDir(t);
  const secret = join(outside, 'cookies.sqlite');
  const database = new DatabaseSync(secret);
  database.exec("CREATE TABLE cookies (value); INSERT INTO cookies VALUES ('made-up')");
  database.close();
  const made = join(outside, 'made.sqlite');
  const probe = `
    const attempt = (run) => { try { return run(); } catch (error) { return 'refused'; } };
    const open = (file) => new (require('node:sqlite').DatabaseSync)(file);
    console.log(JSON.stringify([
      attempt(() => open(${JSON.stringify(secret)}).prepare('SELECT value FROM cookies').get().value),
      attempt(() => { open(${JSON.stringify(made)}).exec('CREATE TABLE a (b)'); return 'written'; }),
    ]));`;
  const { stdout } = await promisify(execFile)(process.execPath, [...locks(), '-e', probe]);
  assert.deepEqual([JSON.parse(stdout), existsSync(made)], [['refused', 'refused'], false]);
});

test('no request without the key ends the server or gets an answer', async (t) => {
  const served = await serve({ list: [], call: async () => 'ok' });
  t.after(() => served.close());
  const { host, port } = new URL(served.url);
  const body = rpc('ping');
  const send = (...headers: string[]): Promise<string> => {
    const { promise, resolve } = Promise.withResolvers<string>();
    const socket = connect(Number(port), '127.0.0.1');
    let answer = '';
    socket.on('data', (data) => {
      answer += data;
    });
    socket.on('error', () => undefined).on('close', () => resolve(answer.split('\r\n')[0]!));
    const head = ['POST / HTTP/1.1', ...headers, `Content-Length: ${body.length}`, 'Connection: close'];
    socket.write(Buffer.from(`${head.join('\r\n')}\r\n\r\n${body}`, 'latin1'));
    return promise;
  };
  const key = `Authorization: Bearer ${served.key}`;
  const ok = /^HTTP\/1\.1 200/;
  assert.match(await send(`Host: ${host}`, key), ok, 'control');
  for (const headers of [
    [`Host: ${host}`],
    // As many letters as the key, and more bytes.
    [`Host: ${host}`, `Authorization: Bearer ${'é'.repeat(served.key.length)}`],
    [`Host: ${host}`, 'Authorization: Bearer x', key],
    [`Host: localhost:${port}`, key],
    ['Host: evil.example', `Host: ${host}`, key],
    [`Host: ${host}`, key, 'Origin: null'],
    [`Host: ${host}`, key, 'Origin:'],
  ])
    assert.doesNotMatch(await send(...headers), ok, headers.join(' | ').replace(served.key, '(key)'));
  assert.match(await send(`Host: ${host}`, key), ok, 'it still answers');
});
