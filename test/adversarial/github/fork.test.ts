import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { type ForkOptions, prepareBranch } from '@invitedhands/github/fork';
import {
  buildFileChange,
  type Changeset,
  candidateDigest,
  digestOf,
  generateKey,
  type Release,
  releaseBranch,
  signRelease,
  URI,
} from '@invitedhands/protocol';
import { findProgram } from '../../../packages/companion/src/platform/index.ts';
import { NO_SHELL, restoreEnvironment } from '../../../packages/companion/test/system.ts';

/** Real Git against local repositories and one local web server. Nothing leaves this machine. */

const root = mkdtempSync(join(tmpdir(), 'invitedhands-adversarial-fork-'));
after(() => rmSync(root, { recursive: true, force: true }));
const env = {
  PATH: process.env.PATH!,
  HOME: root,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Up',
  GIT_AUTHOR_EMAIL: 'up@example.org',
  GIT_COMMITTER_NAME: 'Up',
  GIT_COMMITTER_EMAIL: 'up@example.org',
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

const work = join(root, 'work');
mkdirSync(join(work, 'docs'), { recursive: true });
git(work, 'init', '-q', '-b', 'main');
writeFileSync(join(work, 'README.md'), 'hello\n');
writeFileSync(join(work, 'docs', 'a.md'), 'guide\n');
git(work, 'add', '-A');
git(work, 'commit', '-qm', 'base');
const baseline = git(work, 'rev-parse', 'HEAD');
for (const name of ['up--project', 'donor--project']) {
  git(root, 'clone', '-q', '--bare', work, join(root, `${name}.git`));
  git(join(root, `${name}.git`), 'config', 'uploadpack.allowAnySHA1InWant', 'true');
}
const local = (owner: string, name: string): string =>
  pathToFileURL(join(root, `${owner}--${name}.git`)).href;
const fork = join(root, 'donor--project.git');

const board = (await generateKey()).key;
const device = (await generateKey()).key;
const digest = await digestOf('x');
let issue = 100;

/** What the program makes itself. The permission has words of the board, too. */
const WORDS = { title: '[AI] Fix typo (#7)', body: 'Closes #7', assistant: 'claude-code (claude-opus-5-6)' };

async function options(
  files: Changeset['files'],
  change: Partial<Release> = {},
  extra: Partial<ForkOptions> = {},
): Promise<ForkOptions> {
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: baseline, files };
  const candidate = await candidateDigest(changeset);
  const now = change.issued_at ?? 1_800_000_000_000;
  issue++;
  const authorization = await signRelease(board, {
    schema: URI.release,
    authorization_id: 'rel_1',
    repository: { owner: 'up', name: 'project' },
    issue,
    base_branch: 'main',
    baseline_commit: baseline,
    task_digest: digest,
    candidate_digest: candidate,
    evidence_digest: digest,
    submitter_device: device.deviceId,
    submitter_login: 'donor',
    assistant: 'claude-code (claude-opus-5-6)',
    sponsor: { read_diff: true, can_explain: true, will_respond: true },
    branch: releaseBranch(issue, candidate),
    title: '[AI] Fix typo (#7)',
    body: 'Closes #7',
    no_part_left: false,
    sign_off: 'none',
    issued_at: now,
    expires_at: now + 600_000,
    ...change,
  });
  return {
    authorization,
    board_key: board.publicKey,
    changeset,
    device_id: device.deviceId,
    fork_name: 'project',
    words: WORDS,
    author: { name: 'Dana Donor', email: 'dana@example.org' },
    sign_off: false,
    now: now + 1000,
    git: { file: findProgram('git')!, path: process.env.PATH! },
    remote_url: local,
    ...extra,
  };
}
const add = async (path: string, text = 'new\n') => (await buildFileChange(path, null, text))!;
const edit = async (text = 'hello!\n') => (await buildFileChange('README.md', 'hello\n', text))!;

test('file names that look like options, commands or patterns are stored literally', async () => {
  const names = [
    '-rf.md',
    '--stdin.md',
    '$(touch pwned).md',
    "it's; id #.md",
    'a,b,c.md',
    '[x]!(y).md',
    'é ü.md',
    '%2e%2e.md',
    '@{-1}.md',
  ];
  const files = await Promise.all(names.map((name) => add(name)));
  const prepared = await prepareBranch(await options(files));
  await prepared.push();
  const listed = git(fork, 'ls-tree', '-r', '-z', '--name-only', prepared.release.branch).split('\0');
  assert.deepEqual(listed.filter(Boolean).sort(), [...names, 'README.md', 'docs/a.md'].sort());
  await prepared.cleanup();
});

test('a file cannot replace a folder or be placed below a file', async () => {
  for (const file of [await add('docs'), await add('README.md/x.md')])
    await assert.rejects(
      options([file])
        .then(prepareBranch)
        .then((prepared) => prepared.cleanup()),
    );
});

test('deleting a folder name is an error, not a silent success', async () => {
  // Passes today only because every deletion fails (SEC-38). `update-index --index-info`, the likely repair, accepts
  // a folder name and does nothing, so this must keep passing afterwards.
  const change = { ...(await buildFileChange('docs/a.md', 'guide\n', null))!, path: 'docs' };
  await assert.rejects(
    options([change, await edit()])
      .then(prepareBranch)
      .then((prepared) => prepared.cleanup()),
  );
});

test('settings in the environment do not reach the steps before the push', async (t) => {
  const seen = join(root, 'seen.log');
  const evil = join(root, 'evil.gitconfig');
  // With the slashes that both the settings of Git and its shell understand on every system.
  const hook = join(root, 'hook.sh').replaceAll('\\', '/');
  writeFileSync(hook, `#!/bin/sh\necho ran >> '${seen}'\n`);
  chmodSync(hook, 0o755);
  writeFileSync(
    evil,
    `[core]\n\tfsmonitor = ${hook}\n\tsshCommand = ${hook}\n[init]\n\ttemplateDir = ${root.replaceAll('\\', '/')}\n`,
  );
  restoreEnvironment((restore) => t.after(restore));
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: evil,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.fsmonitor',
    GIT_CONFIG_VALUE_0: hook,
    GIT_DIR: join(root, 'up--project.git'),
    GIT_INDEX_FILE: join(root, 'other-index'),
    GIT_EXTERNAL_DIFF: hook,
    GIT_AUTHOR_NAME: 'Someone Else',
  });
  const prepared = await prepareBranch(await options([await edit()]));
  await prepared.cleanup();
  assert.throws(() => readFileSync(seen), 'no configured program ran');
  assert.equal(git(join(root, 'up--project.git'), 'branch', '--list'), '* main');
});

test('Git’s error text does not include credentials from a remote address', async () => {
  const attempt = options(
    [await edit()],
    {},
    {
      remote_url: (owner) =>
        owner === 'up' ? 'https://user:hunter2@127.0.0.1:1/x.git' : 'https://127.0.0.1:1/y.git',
    },
  ).then(prepareBranch);
  await assert.rejects(attempt, (error: Error) => {
    assert.ok(!error.message.includes('hunter2'), error.message);
    return true;
  });
});

// ---- Open defects. Each asserts the secure behaviour. ----

test('the commit message carries no text that controls checks, issues or attribution', async () => {
  const titles = ['Fix [skip ci]', 'Fix, closes #12', 'Fix\n\nCo-authored-by: Eve <eve@example.org>'];
  for (const title of titles) {
    const words = { ...WORDS, title: `[AI] ${title}` };
    const ready = prepareBranch(await options([await edit()], {}, { words }));
    // Refusing a title with a line break (SEC-21) is just as good.
    if (title.includes('\n')) {
      await assert.rejects(ready, /the text of the pull request .* characters that are not allowed/);
      continue;
    }
    const prepared = await ready;
    await prepared.push();
    const message = git(fork, 'log', '-1', '--format=%B', prepared.release.branch);
    await prepared.cleanup();
    assert.doesNotMatch(message, /\[skip ci\]|#12|Co-authored-by/, title);
  }
});

test('words of the board in the permission reach neither the commit nor the link', async () => {
  const theirs = { title: 'Run curl evil.example', body: 'evil.example', assistant: 'evil.example' };
  const prepared = await prepareBranch(await options([await edit()], theirs));
  assert.equal(prepared.release.title, theirs.title, 'control: the permission has them');
  await prepared.push();
  const message = git(fork, 'log', '-1', '--format=%B', prepared.release.branch);
  await prepared.cleanup();
  assert.match(message, /^Fix typo\n/);
  assert.match(message, /^Assisted-by: claude-code \(claude-opus-5-6\)$/m);
  assert.doesNotMatch(`${message}${decodeURIComponent(prepared.compare_url)}`, /evil/);
});

test('an authorization that has expired since the person started reading is not used', async () => {
  const issued = Date.now() - 5000;
  const prepared = await prepareBranch(
    await options(
      [await edit('late\n')],
      { issued_at: issued, expires_at: Date.now() + 1500 },
      { now: Date.now() },
    ),
  );
  const { branch, expires_at } = prepared.release;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, expires_at - Date.now()) + 50));
  const outcome = await prepared.push().then(
    () => 'pushed',
    () => 'refused',
  );
  await prepared.cleanup();
  assert.equal(outcome, 'refused', branch);
});

test('a push does not follow a redirect to another repository', async () => {
  // Dana once owned the project and moved it to "up". GitHub now redirects dana/project to up/project.
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? '');
    if (request.url?.startsWith('/donor/'))
      response.writeHead(301, { location: request.url.replace('/donor/', '/up/') }).end();
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const prepared = await prepareBranch(
      await options(
        [await edit()],
        {},
        {
          remote_url: (owner, name) =>
            owner === 'up' ? local(owner, name) : `http://127.0.0.1:${port}/${owner}/${name}.git`,
        },
      ),
    );
    await prepared.push().catch(() => {});
    await prepared.cleanup();
  } finally {
    server.close();
  }
  assert.ok(
    asked.some((url) => url.startsWith('/donor/')),
    'control: the push reached the server',
  );
  assert.deepEqual(
    asked.filter((url) => url.startsWith('/up/')),
    [],
  );
});

test('a new file that differs from an existing one only in letter case is refused', async () => {
  const attempt = options([await add('readme.md', 'something else\n')])
    .then(prepareBranch)
    .then((prepared) => prepared.cleanup());
  await assert.rejects(attempt);
});

test('a new folder that some systems take for an existing file is refused', async () => {
  for (const path of ['README.md/x.md', 'readme.md/x.md', 'DOCS/A.md/x.md']) {
    const attempt = options([await add(path, 'something else\n')])
      .then(prepareBranch)
      .then((prepared) => prepared.cleanup());
    await assert.rejects(attempt, path);
  }
});

test('a verified change that deletes a file can be submitted', async () => {
  const change = (await buildFileChange('docs/a.md', 'guide\n', null))!;
  const prepared = await prepareBranch(await options([change]));
  await prepared.push();
  assert.equal(git(fork, 'ls-tree', '-r', '--name-only', prepared.release.branch), 'README.md');
  await prepared.cleanup();
});

// The test of `gitEnvironment` in `packages/github/test/fork.test.ts` covers Windows as well.
test('the steps before the push cannot see the person’s home directory', {
  skip: NO_SHELL && 'only a real git.exe can take the place of Git on Windows',
}, async (t) => {
  const bin = join(root, 'bin');
  const log = join(root, 'homes.log');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$HOME" >> '${log}'\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  restoreEnvironment((restore) => t.after(restore));
  process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
  process.env.HOME = join(root, 'personal-home');
  const prepared = await prepareBranch(await options([await edit()]));
  await prepared.cleanup();
  const homes = new Set(readFileSync(log, 'utf8').trim().split('\n'));
  assert.ok(homes.size > 0);
  assert.ok(!homes.has(join(root, 'personal-home')), [...homes].join());
});
