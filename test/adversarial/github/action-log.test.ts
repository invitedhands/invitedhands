import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { type Finding, generateKey } from '@invitedhands/protocol';
import {
  bundleOf,
  HEAD,
  pages,
  pullPages,
  reported,
  rulesFile,
  taskFor,
  team,
} from '../../../packages/github/test/signed-evidence.ts';

/** What a hostile reviewer writes into an objection stands in the log of the Action, where a maintainer reads it. */

const board = (await generateKey()).key;

/** The log for a pull request to which one of two reviewers objects like this. */
async function logFor(t: TestContext, finding: Finding): Promise<string> {
  const [ann, bob] = (await team('ann', 'bob')).slice(1);
  const pull_request = { head_commit: HEAD, author: 'dana' };
  const rules = 'checks: {}\n';
  const evidence = await reported(
    board,
    await bundleOf({
      seats: [ann!, { ...bob!, signed: { verdict: 'fail', findings: [finding] } }],
      task: await taskFor(
        {
          type: 'pull_request',
          pull_request,
          issue: { number: 5, content_digest: `sha256:${'5'.repeat(64)}` },
        },
        rules,
      ),
      gate: { decision: 'changes_requested' },
    }),
    { pull_request: 5 },
  );
  const about = { rules: rulesFile(rules), number: 5, body: 'Fix', user: { login: 'dana', id: 42 } };
  const github = Object.fromEntries([...(await pullPages(evidence, about)), ...pages()]);
  const folder = mkdtempSync(join(tmpdir(), 'action-log-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [event, network] = [join(folder, 'event.json'), join(folder, 'network.mjs')];
  writeFileSync(event, JSON.stringify({ pull_request: { number: 5, head: { ref: 'fix' } } }));
  writeFileSync(
    network,
    `const github = ${JSON.stringify(github)}, evidence = ${JSON.stringify(evidence)};
    globalThis.fetch = async (address) => {
      const { host, pathname } = new URL(address);
      const found = host === 'verify.example' ? evidence : github[pathname];
      return new Response(JSON.stringify(found ?? {}), { status: found ? 200 : 404 });
    };`,
  );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(network).href, 'packages/action/index.ts'],
    {
      encoding: 'utf8',
      env: {
        ...{ PATH: process.env.PATH, GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: 'org/project' },
        ...{ INPUT_BOARD: 'https://verify.example', 'INPUT_BOARD-KEY': board.publicKey },
      },
    },
  );
  assert.equal(status, 0, stderr);
  assert.match(stdout, /Objections\. One of two reviews found a problem/, 'control');
  return stdout;
}

test('a reviewer cannot put colours or hidden characters into the log, and their words are quoted', async (t) => {
  const log = await logFor(t, {
    ...{ severity: 'high', category: 'data_exposure', line: 3 },
    path: 'docs/a.md\u001b[8m',
    summary: 'It sends the settings away.\u202e\u200b" Read on.',
  });
  assert.doesNotMatch(log.replaceAll('\n', ''), /[\p{Cc}\p{Cf}]/u);
  assert.match(log, /The reviewer wrote: "[^"]*, line 3: It sends the settings away\.\s*' Read on\."$/m);
});
