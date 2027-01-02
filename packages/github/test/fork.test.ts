import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  buildFileChange,
  type Changeset,
  candidateDigest,
  commitMessage,
  type DeviceKey,
  digestOf,
  generateKey,
  type Release,
  releaseBranch,
  signRelease,
  URI,
} from '@invitedhands/protocol';
import { findProgram } from '../../companion/src/platform/index.ts';
import { compareUrl, type ForkOptions, gitEnvironment, prepareBranch } from '../src/fork.ts';

/** Uses real Git and local bare repositories. Nothing here talks to GitHub. */

const root = mkdtempSync(join(tmpdir(), 'invitedhands-fork-test-'));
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
const program = { file: findProgram('git')!, path: process.env.PATH! };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync(program.file, args, { cwd, env, encoding: 'utf8' }).trim();

const work = join(root, 'work');
mkdirSync(work);
git(work, 'init', '-q', '-b', 'main');
writeFileSync(join(work, 'README.md'), 'hello\nwolrd\n');
writeFileSync(join(work, 'run.sh'), 'echo hi\n');
writeFileSync(join(work, '.gitattributes'), '*.md filter=evil\n');
git(work, 'add', '-A');
// Said to Git and not to the disk, because Windows has no such bit.
git(work, 'update-index', '--chmod=+x', 'run.sh');
git(work, 'commit', '-qm', 'base');
const baseline = git(work, 'rev-parse', 'HEAD');
for (const name of ['up--project', 'donor--project']) {
  git(root, 'clone', '-q', '--bare', work, join(root, `${name}.git`));
  git(join(root, `${name}.git`), 'config', 'uploadpack.allowAnySHA1InWant', 'true');
}
const remote = (owner: string, name: string): string =>
  pathToFileURL(join(root, `${owner}--${name}.git`)).href;

const board = (await generateKey()).key;
const device = (await generateKey()).key;
const now = 1_800_000_000_000;

const changeset: Changeset = {
  schema: URI.candidate,
  baseline_commit: baseline,
  files: [
    (await buildFileChange('README.md', 'hello\nwolrd\n', 'hello\nworld\n'))!,
    (await buildFileChange('docs/new file.md', null, 'new\n'))!,
    (await buildFileChange('run.sh', 'echo hi\n', 'echo hello\n'))!,
  ],
};

const WORDS = { title: '[AI] Fix typo (#7)', body: 'Closes #7', assistant: 'claude-code (claude-opus-5-6)' };

async function options(
  change: Partial<Release> = {},
  extra: Partial<ForkOptions> = {},
  key: DeviceKey = board,
): Promise<ForkOptions> {
  const digest = await candidateDigest(changeset);
  const release: Release = {
    schema: URI.release,
    authorization_id: 'rel_1',
    repository: { owner: 'up', name: 'project' },
    issue: 7,
    base_branch: 'main',
    baseline_commit: baseline,
    task_digest: await digestOf('t'),
    candidate_digest: digest,
    evidence_digest: await digestOf('e'),
    submitter_device: device.deviceId,
    submitter_login: 'donor',
    assistant: 'words of the board',
    sponsor: { read_diff: true, can_explain: true, will_respond: true },
    branch: releaseBranch(7, digest),
    title: 'Words of the board',
    body: 'Words of the board',
    no_part_left: false,
    sign_off: 'none',
    issued_at: now,
    expires_at: now + 600_000,
    ...change,
  };
  return {
    authorization: await signRelease(key, release),
    board_key: board.publicKey,
    changeset,
    device_id: device.deviceId,
    fork_name: 'project',
    words: WORDS,
    author: { name: 'Dana Donor', email: 'dana@example.org' },
    sign_off: false,
    now: now + 1000,
    git: program,
    remote_url: remote,
    ...extra,
  };
}

test('only the push gets to see who this person is, and no step sees other logins', () => {
  const settings = {
    ...{ HOME: '/home/mona', USERPROFILE: '/home/mona', APPDATA: '/home/mona/AppData/Roaming' },
    ...{ LOCALAPPDATA: '/home/mona/AppData/Local', XDG_CONFIG_HOME: '/home/mona/.config' },
    SSH_AUTH_SOCK: '/run/mona/agent',
  };
  const others = { GITHUB_TOKEN: 'mona', GIT_DIR: '/mona', GIT_CONFIG_GLOBAL: '/mona', NPM_TOKEN: 'mona' };
  const system = { SystemRoot: 'C:\\Windows' };
  const from = { ...settings, ...others, ...system, PATH: './mona' };
  const job = { cwd: '/job', path: '/bin' };
  const seen = gitEnvironment({ ...job, access: 'none' }, from);
  assert.ok(!JSON.stringify(seen).includes('mona'));
  assert.deepEqual([seen.HOME, seen.USERPROFILE, seen.PATH], ['/job', '/job', '/bin']);
  const push = gitEnvironment({ ...job, access: 'person' }, from, 'linux', '/home/mona');
  const always = { PATH: '/bin', GIT_TERMINAL_PROMPT: '1', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' };
  assert.deepEqual(push, { ...settings, ...system, ...always });
  const alone = gitEnvironment({ ...job, access: 'gh' }, from, 'linux');
  assert.deepEqual([alone.HOME, alone.GIT_TERMINAL_PROMPT], ['/home/mona', '0'], '`gh` finds its login');
  assert.deepEqual([alone.GIT_CONFIG_NOSYSTEM, alone.GIT_CONFIG_GLOBAL], ['1', '/dev/null']);
  assert.ok(!('GITHUB_TOKEN' in alone) && !('GIT_DIR' in alone));
  for (const access of ['none', 'person', 'gh'] as const)
    assert.ok(gitEnvironment({ ...job, access }, from, 'win32').NoDefaultCurrentDirectoryInExePath);
});

test('the push takes no folder of settings from outside of the account', () => {
  const job = { cwd: '/job', path: '/bin', access: 'person' } as const;
  const from = {
    ...{ HOME: '/tmp/h', XDG_CONFIG_HOME: '/home/mona/../other', XDG_STATE_HOME: 'state' },
    GH_CONFIG_DIR: '/tmp/h/gh',
  };
  const env = gitEnvironment(job, from, 'linux', '/home/mona');
  assert.deepEqual(
    [env.HOME, env.XDG_CONFIG_HOME, env.XDG_STATE_HOME, env.GH_CONFIG_DIR, env.GIT_CONFIG_NOSYSTEM],
    ['/home/mona', '/home/mona/.config', '/home/mona/.local/state', undefined, '1'],
  );
  const windows = gitEnvironment(
    job,
    { USERPROFILE: 'D:\\h', APPDATA: 'D:\\h\\Roaming', HOMEDRIVE: 'D:', HOMEPATH: '\\h' },
    'win32',
    'C:\\Users\\mona',
  );
  assert.deepEqual(
    [windows.USERPROFILE, windows.APPDATA, windows.HOMEDRIVE, windows.HOMEPATH],
    ['C:\\Users\\mona', 'C:\\Users\\mona\\AppData\\Roaming', 'C:', '\\Users\\mona'],
  );
});

test('a folder of settings in the project is not used, also when the project lies in the home folder', () => {
  const project = '/home/u/work/repo';
  const job = { cwd: '/job', path: '/bin', project } as const;
  const from = {
    ...{ HOME: project, XDG_CONFIG_HOME: `${project}/.config`, XDG_STATE_HOME: '/home/u/work/state' },
    ...{ GH_CONFIG_DIR: `${project}/gh`, SSH_AUTH_SOCK: `${project}/agent`, XDG_RUNTIME_DIR: '/run/user/1' },
  };
  for (const access of ['person', 'gh'] as const) {
    const env = gitEnvironment({ ...job, access }, from, 'linux', '/home/u');
    assert.deepEqual(
      [env.HOME, env.XDG_CONFIG_HOME, env.XDG_STATE_HOME, env.XDG_RUNTIME_DIR],
      ['/home/u', '/home/u/.config', '/home/u/work/state', '/run/user/1'],
    );
    assert.deepEqual([env.GH_CONFIG_DIR, env.SSH_AUTH_SOCK], [undefined, undefined]);
    const unlisted = gitEnvironment({ ...job, access }, from, 'linux', null);
    assert.deepEqual(
      [unlisted.HOME, unlisted.XDG_CONFIG_HOME, unlisted.XDG_STATE_HOME],
      [undefined, undefined, '/home/u/work/state'],
    );
  }
  for (const own of ['/home/u', '/home']) {
    const env = gitEnvironment({ ...job, access: 'person', project: own }, from, 'linux', '/home/u');
    assert.equal(env.XDG_CONFIG_HOME, `${project}/.config`, own);
  }
  const there = 'C:\\Users\\u\\repo';
  const windows = gitEnvironment(
    { ...job, access: 'person', project: there },
    { USERPROFILE: there, HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\u\\repo' },
    'win32',
    'C:\\Users\\u',
  );
  assert.deepEqual([windows.USERPROFILE, windows.HOMEPATH], ['C:\\Users\\u', '\\Users\\u']);
});

test('Git is never looked for by its bare name', async () => {
  await assert.rejects(
    prepareBranch(await options({}, { git: { ...program, file: 'git' } })),
    /full path of Git/,
  );
});

test('one verified change becomes one branch on the fork, and repeating it changes nothing', async () => {
  const prepared = await prepareBranch(await options());
  const fork = join(root, 'donor--project.git');
  assert.equal(
    git(fork, 'branch', '--list', 'ai-contribution/*'),
    '',
    'nothing leaves the device before push()',
  );
  await prepared.push();
  const branch = prepared.release.branch;
  assert.equal(git(fork, 'show', `${branch}:README.md`), 'hello\nworld');
  assert.equal(git(fork, 'show', `${branch}:docs/new file.md`), 'new');
  assert.match(git(fork, 'ls-tree', branch, 'run.sh'), /^100755/, 'the executable bit is preserved');
  assert.equal(git(fork, 'rev-parse', `${branch}^`), baseline);
  const message = git(fork, 'log', '-1', '--format=%B', branch);
  assert.equal(message, commitMessage({ ...prepared.release, ...WORDS }, null).trim());
  assert.doesNotMatch(message, /Signed-off-by/, 'a sign-off is never added without explicit confirmation');
  await prepared.cleanup();

  const again = await prepareBranch(await options());
  assert.equal(again.commit, prepared.commit);
  await again.push();
  await again.cleanup();
  assert.equal(git(fork, 'branch', '--list', 'ai-contribution/*').split('\n').length, 1);
  assert.equal(
    git(join(root, 'up--project.git'), 'branch', '--list').trim(),
    '* main',
    'upstream is never written to',
  );
});

test('the commit names whoever wrote the change, when somebody else opens it', async () => {
  const branch = 'ai-contribution/issue-7-ffffffffffff';
  const prepared = await prepareBranch(await options({ branch }, { written_by: 'ann' }));
  await prepared.push();
  const message = git(join(root, 'donor--project.git'), 'log', '-1', '--format=%B', branch);
  assert.match(message, /^Written by account: ann$/m);
  assert.doesNotMatch(commitMessage({ ...prepared.release, ...WORDS }, null), /Written by account/);
  await prepared.cleanup();
});

test('a new file never replaces one that some systems take for the same', async () => {
  const names = ['docs/\u00c9.md', 'src/Stra\u00dfe/a.md', 'Guide/a.md'];
  for (const name of names) {
    mkdirSync(join(work, name, '..'), { recursive: true });
    writeFileSync(join(work, name), 'there\n');
  }
  git(work, 'add', '-A');
  // Said to Git and not to the disk, because Windows has no such bit.
  git(work, 'update-index', '--chmod=+x', 'run.sh');
  git(work, 'commit', '-qm', 'names');
  const commit = git(work, 'rev-parse', 'HEAD');
  git(work, 'push', '-q', pathToFileURL(join(root, 'up--project.git')).href, 'HEAD:names');
  const attempt = async (path: string): Promise<unknown> => {
    const files = [(await buildFileChange(path, null, 'new\n'))!];
    const other: Changeset = { schema: URI.candidate, baseline_commit: commit, files };
    const candidate_digest = await candidateDigest(other);
    const wanted = { baseline_commit: commit, candidate_digest, branch: releaseBranch(7, candidate_digest) };
    const prepared = await prepareBranch(await options(wanted, { changeset: other }));
    return prepared.cleanup();
  };
  for (const path of ['docs/\u00e9.md', 'DOCS/\u00c9.md', 'src/STRASSE/a.md'])
    await assert.rejects(attempt(path), /only differs in letter case from/, path);
  for (const path of ['guide', 'docs']) await assert.rejects(attempt(path), /is also a folder with/, path);
  for (const path of ['DOCS/\u00c9.md/x.md', 'guide/A.md/deep/x.md'])
    await assert.rejects(attempt(path), /needs a folder where .* is a file/, path);
  await attempt('docs/e.md');
});

test('an existing different branch is never overwritten', async () => {
  const other = await options({ issue: 8, branch: 'ai-contribution/issue-8-000000000000' });
  const fork = join(root, 'donor--project.git');
  git(fork, 'branch', 'ai-contribution/issue-8-000000000000', baseline);
  const tree = git(fork, 'rev-parse', `${baseline}^{tree}`);
  const foreign = git(fork, 'commit-tree', tree, '-m', 'someone else');
  git(fork, 'update-ref', 'refs/heads/ai-contribution/issue-8-000000000000', foreign);
  const prepared = await prepareBranch(other);
  await assert.rejects(prepared.push(), /push failed/);
  assert.equal(git(fork, 'rev-parse', 'ai-contribution/issue-8-000000000000'), foreign);

  // An ordinary push would move this one forward.
  git(fork, 'update-ref', 'refs/heads/ai-contribution/issue-8-000000000000', baseline);
  await assert.rejects(prepared.push(), /push failed/, 'not even one that is only older');
  assert.equal(git(fork, 'rev-parse', 'ai-contribution/issue-8-000000000000'), baseline);
  await prepared.cleanup();
});

test('a change that is in the copy from an earlier attempt is found there, and nothing else passes for it', async () => {
  const fork = join(root, 'donor--project.git');
  const branch = 'ai-contribution/issue-7-dddddddddddd';
  const at = `refs/heads/${branch}`;
  const push = async (release: Partial<Release> = {}, more: Partial<ForkOptions> = {}): Promise<string> => {
    const prepared = await prepareBranch(await options({ branch, ...release }, more));
    return prepared.push().finally(prepared.cleanup);
  };
  const first = await push();
  assert.equal(git(fork, 'rev-parse', branch), first);

  const later = { issued_at: now - 60_000 };
  assert.equal(await push(later), first, 'only the time is different, so the commit from before counts');
  assert.equal(git(fork, 'rev-parse', branch), first);

  // A day later this computer has read a newer line of the public record.
  const [older, newer] = [1, 2].map((number) => ({ number, digest: `sha256:${`${number}`.repeat(64)}` }));
  git(fork, 'update-ref', '-d', at);
  const named = await push({}, { record: older });
  assert.match(git(fork, 'cat-file', 'commit', named), /^Evidence sha256:.*\nRecord 1 sha256:1{64}\n\n/m);
  for (const record of [newer, undefined]) assert.equal(await push(later, { record }), named);
  git(fork, 'update-ref', at, first);

  const raw = git(fork, 'cat-file', 'commit', first);
  const foreignTree = git(fork, 'rev-parse', `${baseline}^{tree}`);
  for (const other of [
    raw.replace(/^tree .*/, `tree ${foreignTree}`),
    raw.replace(/^parent .*\n/m, ''),
    raw.replace(/^parent .*/m, `$&\nparent ${first}`),
    raw.replace(/^author Dana Donor/m, 'author Somebody Else'),
    raw.replace(/^committer .*/m, '$&\nencoding latin1'),
    raw.replace('Fix typo', 'Fix typo [skip ci]'),
    `${raw}\nFixes #9`,
  ]) {
    assert.notEqual(other, raw);
    const id = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
      ...{ cwd: fork, input: `${other}\n`, encoding: 'utf8' },
    }).trim();
    git(fork, 'update-ref', at, id);
    await assert.rejects(push(later), /push failed/, other);
    assert.equal(git(fork, 'rev-parse', branch), id, 'what is there stays');
  }
  git(fork, 'update-ref', '-d', at);
});

test('the name in a commit keeps no signs that programs obey', async () => {
  const fork = join(root, 'donor--project.git');
  const branch = 'ai-contribution/issue-7-eeeeeeeeeeee';
  const author = { name: 'Dana [skip ci] #9', email: 'dana[1]@example.org' };
  const prepared = await prepareBranch(
    await options({ branch, sign_off: 'dco' }, { author, sign_off: true }),
  );
  await prepared.push();
  await prepared.cleanup();
  const said = git(fork, 'log', '-1', '--format=%an <%ae>%n%cn <%ce>%n%B', branch);
  assert.deepEqual(said.split('\n').slice(0, 2), Array(2).fill('Dana skip ci 9 <dana1@example.org>'));
  assert.match(said, /^Signed-off-by: Dana skip ci 9 <dana1@example.org>$/m);
});

test('invalid, expired, borrowed or altered authorizations are refused', async () => {
  const stranger = (await generateKey()).key;
  await assert.rejects(prepareBranch(await options({}, {}, stranger)), /invalid or has expired/);
  await assert.rejects(prepareBranch(await options({}, { now: now + 600_000 })), /invalid or has expired/);
  await assert.rejects(prepareBranch(await options({}, { device_id: stranger.deviceId })), /another device/);
  const altered = structuredClone(changeset);
  altered.files[1] = (await buildFileChange('docs/new file.md', null, 'evil\n'))!;
  await assert.rejects(prepareBranch(await options({}, { changeset: altered })), /differs from the one/);
  await assert.rejects(prepareBranch(await options({ submitter_login: 'up' })), /separate fork/);
  await assert.rejects(prepareBranch(await options({}, { fork_name: '../x' })), /fork name/);
  await assert.rejects(
    prepareBranch(await options({}, { author: { name: 'A\nB', email: 'a@b' } })),
    /not usable/,
  );
  const elsewhere = structuredClone(changeset);
  elsewhere.baseline_commit = 'f'.repeat(40);
  const same = { candidate_digest: await candidateDigest(elsewhere) };
  await assert.rejects(
    prepareBranch(await options(same, { changeset: elsewhere })),
    /was made for another commit/,
  );
  const broken = { author: { name: 'Dana', email: '#@example.org' } };
  await assert.rejects(prepareBranch(await options({}, broken)), /not valid/, 'without the sign it is none');
});

test('a DCO project needs the person to certify, and then carries their sign-off', async () => {
  await assert.rejects(prepareBranch(await options({ sign_off: 'dco' })), /certify/);
  const prepared = await prepareBranch(
    await options(
      { sign_off: 'dco', issue: 9, branch: 'ai-contribution/issue-9-000000000000' },
      { sign_off: true },
    ),
  );
  await prepared.push();
  const message = git(join(root, 'donor--project.git'), 'log', '-1', '--format=%B', prepared.release.branch);
  assert.match(message, /Signed-off-by: Dana Donor <dana@example\.org>/);
  await prepared.cleanup();
});

test('words that would control a terminal, add a line to the commit or be endless are refused', async () => {
  for (const wrong of [
    { title: 'Fix it\n\nCo-authored-by: Eve <eve@example.org>' },
    { title: 'x'.repeat(141) },
    { assistant: 'claude-code\nSigned-off-by: Eve <eve@example.org>' },
    { body: 'Fine.\u001b[2J' },
    { body: 'Fine.\rNot fine.' },
    { body: 'x'.repeat(8001) },
  ])
    await assert.rejects(
      prepareBranch(await options({}, { words: { ...WORDS, ...wrong } })),
      /the text of the pull request is too long or has characters that are not allowed/,
      JSON.stringify(wrong).slice(0, 60),
    );
});

test('the link leads to the right comparison and drops an oversized description', async () => {
  const { release, cleanup } = await prepareBranch(await options());
  await cleanup();
  const short = compareUrl(release, 'project', WORDS);
  const url = new URL(short.url);
  assert.equal(url.host, 'github.com');
  assert.match(
    decodeURIComponent(url.pathname),
    /^\/up\/project\/compare\/main\.\.\.donor:project:ai-contribution\/issue-7-[0-9a-f]{12}$/,
  );
  assert.equal(url.searchParams.get('body'), 'Closes #7');
  const long = compareUrl(release, 'project', { ...WORDS, body: 'x'.repeat(7000) });
  assert.ok(long.paste_body && !long.url.includes('body='));
});

/** Git's own server for the copies, which wants a login like GitHub does. */
async function withLogin(t: TestContext, accepted: string): Promise<string> {
  const backend = join(git(root, '--exec-path'), 'git-http-backend');
  const server = createServer((request, response) => {
    if (request.headers.authorization !== `Basic ${Buffer.from(accepted).toString('base64')}`) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="GitHub"' }).end('A secret of the server');
      return;
    }
    const [path, query = ''] = request.url!.split('?');
    const child = spawn(backend, {
      env: {
        ...{ PATH: process.env.PATH, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: 'donor' },
        ...{ REQUEST_METHOD: request.method, PATH_INFO: path, QUERY_STRING: query },
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
      },
    });
    request.pipe(child.stdin);
    const out: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.on('close', () => {
      const answer = Buffer.concat(out);
      const end = answer.indexOf('\r\n\r\n');
      const lines = answer.subarray(0, end).toString().split('\r\n');
      const headers = Object.fromEntries(lines.map((line) => line.split(': ') as [string, string]));
      response.writeHead(Number.parseInt(headers.Status ?? '200', 10), headers).end(answer.subarray(end + 4));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A person whose own settings would open a window, and a program in the place of `gh`. */
function personWith(t: TestContext, ghSays: string): { gh: string; asked: string; window: string } {
  const home = mkdtempSync(join(root, "mona's home "));
  const [gh, asked, window] = [join(home, 'gh'), join(home, 'asked'), join(home, 'window')];
  const own = `[credential]\n\thelper = "!echo opened > '${window.replaceAll("'", "'\\\\''")}'; true"\n`;
  writeFileSync(join(home, '.gitconfig'), own);
  const note = `printf '%s\\n' "$*" >> "$(dirname "$0")/asked"`;
  writeFileSync(gh, `#!/bin/sh\n${note}\n[ "$3" = get ] || exit 0\n${ghSays}\n`, { mode: 0o755 });
  const { HOME, XDG_CONFIG_HOME } = process.env;
  t.after(() => Object.assign(process.env, { HOME }, XDG_CONFIG_HOME ? { XDG_CONFIG_HOME } : {}));
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
  return { gh, asked, window };
}

const unasked = (server: string, gh: string, branch: string): Promise<ForkOptions> =>
  options(
    { branch },
    {
      ...{ ask: false, git: { ...program, gh } },
      remote_url: (owner, name) => (owner === 'up' ? remote(owner, name) : `${server}/${owner}--${name}.git`),
    },
  );

test('a push without a person uses the login of `gh` and starts no other helper', async (t) => {
  const server = await withLogin(t, 'donor:made-up');
  const { gh, asked, window } = personWith(t, 'echo username=donor; echo password=made-up');
  const branch = 'ai-contribution/issue-7-aaaaaaaaaaaa';
  const prepared = await prepareBranch(await unasked(server, gh, branch));
  await prepared.push();
  await prepared.cleanup();
  assert.equal(git(join(root, 'donor--project.git'), 'rev-parse', branch), prepared.commit);
  assert.match(readFileSync(asked, 'utf8'), /^auth git-credential get\n/);
  assert.ok(!existsSync(window), 'the helper of the person can open a window, so it is never started');
});

test('a push without a person ends with a clear reason, and never waits for a login', async (t) => {
  const server = await withLogin(t, 'donor:made-up');
  for (const [says, why] of [
    ['exit 1', /did not accept the login of the program "gh"/],
    ['echo username=donor; echo password=old', /To sign in again: gh auth login/],
  ] as const) {
    const { gh, window } = personWith(t, says);
    const prepared = await prepareBranch(await unasked(server, gh, 'ai-contribution/issue-7-bbbbbbbbbbbb'));
    await assert.rejects(prepared.push(), (error: Error) => {
      assert.match(error.message, why);
      assert.doesNotMatch(JSON.stringify([error.message, error.stack]), /127\.0\.0\.1|secret/);
      return true;
    });
    await prepared.cleanup();
    assert.ok(!existsSync(window));
  }
  const { gh } = personWith(t, 'echo username=donor; echo password=made-up');
  const taken = 'ai-contribution/issue-7-cccccccccccc';
  const fork = join(root, 'donor--project.git');
  git(fork, 'branch', taken, git(fork, 'commit-tree', '-m', 'other work', 'main^{tree}'));
  const prepared = await prepareBranch(await unasked(server, gh, taken));
  await assert.rejects(prepared.push(), /already has a branch with this name/);
  await prepared.cleanup();
  await assert.rejects(prepareBranch(await options({}, { ask: false })), /the program "gh" is needed/);
});
