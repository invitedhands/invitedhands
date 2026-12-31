import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildFileChange,
  type Changeset,
  candidateDigest,
  commitMessage,
  digestOf,
  generateKey,
  type Release,
  releaseBranch,
  signRelease,
  URI,
} from '@invitedhands/protocol';
import { findProgram } from '../../../packages/companion/src/platform/index.ts';
import { prepareBranch } from '../../../packages/github/src/fork.ts';

/** The check of a pull request compares every character of the commit. So Git must not change any of them. */

const root = mkdtempSync(join(tmpdir(), 'invitedhands-commit-names-'));
after(() => rmSync(root, { recursive: true, force: true }));
const program = { file: findProgram('git')!, path: process.env.PATH! };
const person = { NAME: 'Up', EMAIL: 'up@example.org' };
const env = {
  ...{ PATH: program.path, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
  ...{ GIT_AUTHOR_NAME: person.NAME, GIT_AUTHOR_EMAIL: person.EMAIL },
  ...{ GIT_COMMITTER_NAME: person.NAME, GIT_COMMITTER_EMAIL: person.EMAIL },
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync(program.file, args, { cwd, env, encoding: 'utf8' });

const work = join(root, 'work');
mkdirSync(work);
git(work, 'init', '-q', '-b', 'main');
writeFileSync(join(work, 'README.md'), 'hello\nwolrd\n');
git(work, 'add', '-A');
git(work, 'commit', '-qm', 'base');
const baseline_commit = git(work, 'rev-parse', 'HEAD').trim();
const bare = (owner: string): string => join(root, `${owner}.git`);
for (const owner of ['up', 'dana']) {
  git(root, 'clone', '-q', '--bare', work, bare(owner));
  git(bare(owner), 'config', 'uploadpack.allowAnySHA1InWant', 'true');
}

const [board, device] = [(await generateKey()).key, (await generateKey()).key];
const changeset: Changeset = {
  ...{ schema: URI.candidate, baseline_commit },
  files: [(await buildFileChange('README.md', 'hello\nwolrd\n', 'hello\nworld\n'))!],
};
const now = 1_800_000_000_000;
let number = 0;

/** Pushes with our program and says whether the check, which reads the commit at GitHub, would find the same words. */
async function survives(name: string, title = '[AI] Fix it (#7)'): Promise<boolean> {
  const candidate_digest = await candidateDigest(changeset);
  const issue = ++number;
  const release: Release = {
    ...{ schema: URI.release, authorization_id: `rel_${issue}`, issue, base_branch: 'main', baseline_commit },
    ...{ repository: { owner: 'up', name: 'project' }, task_digest: await digestOf('t'), candidate_digest },
    ...{ evidence_digest: await digestOf('e'), submitter_device: device.deviceId, submitter_login: 'dana' },
    ...{ assistant: 'claude-code (claude-opus-5-6)', branch: releaseBranch(issue, candidate_digest) },
    sponsor: { read_diff: true, can_explain: true, will_respond: true },
    ...{
      title,
      body: 'Closes #7',
      no_part_left: false,
      sign_off: 'dco',
      issued_at: now,
      expires_at: now + 600_000,
    },
  };
  const branch = await prepareBranch({
    ...{ authorization: await signRelease(board, release), board_key: board.publicKey, changeset },
    ...{ device_id: device.deviceId, fork_name: 'project', author: { name, email: 'dana@example.org' } },
    ...{ words: release, sign_off: true, now: now + 1000, git: program },
    remote_url: (owner) => pathToFileURL(bare(owner)).href,
  });
  await branch.push();
  await branch.cleanup();
  const [author, email, ...message] = git(
    ...([bare('dana'), 'log', '-1', '--format=%an%n%ae%n%B', release.branch] as const),
  ).split('\n');
  const ours = commitMessage(release, { name: author!, email: email! });
  return message.join('\n').trimEnd() === ours.trimEnd();
}

test('whatever an issue is called, our own commit is found genuine', async () => {
  const lost: string[] = [];
  for (const title of [
    ...['[AI] [skip ci] (#7)', '[AI] # (#7)', '[AI] --- (#7)', '[AI] "Fix, it:" (#7)', '[AI] Fix it. (#7)'],
    ...[`[AI] ${'ü'.repeat(134)}`, `[AI] ${'a'.repeat(70)}😀😀 (#7)`, '[AI] e\u0301te\u0301 (#7)'],
  ])
    if (!(await survives('Dana Smith', title))) lost.push(title);
  assert.deepEqual(lost, []);
});

test('a person with an unusual name signs off, and the commit is still found genuine', async () => {
  assert.ok(await survives('Dana Smith'), 'control');
  const lost: string[] = [];
  for (const name of [
    'Dana Smith Jr.',
    'Dana "D"',
    "Dana O'",
    'Dana Smith, PhD,',
    'Dana;',
    "'t Hooft",
    'Dana \\',
  ])
    if (!(await survives(name))) lost.push(name);
  assert.deepEqual(lost, []);
});
