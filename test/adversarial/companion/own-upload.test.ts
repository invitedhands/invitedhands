import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { Gh } from '../../../packages/companion/src/github-login.ts';
import {
  type OwnResult,
  prepareUpload,
  type Uploaded,
  uploadOwn,
} from '../../../packages/companion/src/own/index.ts';
import { findProgram } from '../../../packages/companion/src/platform/index.ts';
import {
  GIT_ENV,
  NOW,
  PROJECT,
  sharedRepo,
  tempDir,
} from '../../../packages/companion/test/runner/helpers.ts';
import { EDITS } from '../../../packages/companion/test/runner/job-helpers.ts';
import { hub, runOwnJob } from '../../../packages/companion/test/runner/own-helpers.ts';
import { prepareOwnBranch } from '../../../packages/github/src/own-branch.ts';
import { buildFileChange, candidateDigest, URI } from '../../../packages/protocol/src/index.ts';

/**
 * The first thing of ours that writes to a project: a maintainer's own AI has changed something, they have read it, and
 * it goes up. Attacked from two sides: by somebody who has only their GitHub account, and by somebody who has only a
 * folder or the settings of Git on their computer. GitHub is a repository and a small server on this computer.
 */

const PROGRAM = { file: findProgram('git')!, path: process.env.PATH! };
const gitIn = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();

// ---------------------------------------------------------------- with the account at GitHub

type Written = Extract<OwnResult, { outcome: 'written' }>;

async function written(t: TestContext): Promise<Written> {
  const github = hub({ issues: { 12: { author_association: 'OWNER' } } });
  const request = { kind: 'issue', number: 12 } as const;
  const { result } = await runOwnJob(t, { request, github, files: PROJECT, script: { edits: EDITS } });
  assert.ok(result.outcome === 'written', JSON.stringify(result));
  return result;
}

/** The project at GitHub, which starts as the one that the AI has read, and `gh` with the login of the maintainer. */
function project(t: TestContext) {
  const dir = join(tempDir(t), 'project.git');
  gitIn(tempDir(t), 'clone', '--quiet', '--bare', sharedRepo(PROJECT).dir!, dir);
  gitIn(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const git = (...args: string[]): string => gitIn(dir, ...args);
  const state = { pulls: [] as unknown[], opened: 0 };
  const compare = (path: string): unknown => {
    const [one = '', other = ''] = path.replace(/^.*\/compare\//, '').split(/\.\.\.|\?/);
    const count = (range: string): number => Number(git('rev-list', '--count', range));
    const [ahead_by, behind_by] = [count(`${one}..${other}`), count(`${other}..${one}`)];
    const status =
      ahead_by && behind_by ? 'diverged' : ahead_by ? 'ahead' : behind_by ? 'behind' : 'identical';
    return { ahead_by, behind_by, status, merge_base_commit: { sha: git('merge-base', one, other) } };
  };
  const answer = (method: string, path: string, input: string): [number, unknown] => {
    if (path === 'user') return [200, { login: 'Octo-Cat', id: 5 }];
    if (path.includes('/compare/')) return [200, compare(path)];
    if (/\/(?:branches|commits)\/main$/.test(path)) {
      const sha = git('rev-parse', 'main');
      return [200, { name: 'main', sha, commit: { sha } }];
    }
    if (path.includes('/pulls?')) return [200, state.pulls];
    if (method === 'GET')
      return [200, { full_name: 'octo/demo', private: false, archived: false, permissions: { push: true } }];
    const { title, body, base, head } = JSON.parse(input) as Record<string, string>;
    const ref = head!.replace(/^octo:/, '');
    state.opened++;
    return [
      201,
      {
        ...{ number: 77, node_id: 'x', state: 'open', title, body },
        head: { ref, sha: git('rev-parse', `refs/heads/${ref}`), user: { login: 'octo' } },
        base: { ref: base, repo: { full_name: 'octo/demo' } },
      },
    ];
  };
  const gh: Gh = async (args, input) => {
    const [status, data] = answer(args[args.indexOf('--method') + 1]!, args.at(-1)!, input);
    return {
      code: 0,
      out: `HTTP/2.0 ${status} X\nContent-Type: application/json\n\n${JSON.stringify(data)}`,
    };
  };
  const send = async (result: Written): Promise<Uploaded> => {
    const shown = await prepareUpload(result, { gh });
    assert.ok(shown.ok, JSON.stringify(shown));
    return uploadOwn(
      shown.upload,
      { digest: shown.upload.digest, at: NOW },
      {
        ...{ gh, now: () => NOW, signal: new AbortController().signal, onProgress: () => {} },
        prepareBranch: (options) =>
          prepareOwnBranch({ ...options, git: { ...PROGRAM, gh: '/nonexistent/gh' } }),
      },
      pathToFileURL(dir).href,
    );
  };
  return { git, state, send };
}

test('control: a change that somebody has read becomes one new branch and one pull request', async (t) => {
  const { git, state, send } = project(t);
  const done = await send(await written(t));
  assert.ok(done.outcome === 'opened', JSON.stringify(done));
  assert.equal(git('for-each-ref', '--format=%(refname)').split('\n').length, 2);
  assert.equal(git('rev-list', '--count', `main..${done.branch}`), '1');
  assert.equal(state.opened, 1);
});

test('a branch with that name, a tag and all other branches stay as they are', async (t) => {
  const result = await written(t);
  const { branch } = (await project(t).send(result)) as Extract<Uploaded, { outcome: 'opened' }>;
  const { git, state, send } = project(t);
  const other = git('commit-tree', 'main^{tree}', '-p', 'main', '-m', 'work of somebody else');
  for (const ref of [`heads/${branch}`, `tags/${branch}`, 'heads/invitedhands-old', 'tags/v1'])
    git('update-ref', `refs/${ref}`, other);
  const before = git('for-each-ref');
  const done = await send(result);
  assert.ok(done.outcome === 'not_uploaded', JSON.stringify(done));
  assert.match(done.why, /already has a branch with this name/);
  assert.deepEqual([git('for-each-ref'), state.opened], [before, 0]);
});

test('what was taken out of the project after the start does not come back with the pull request', async (t) => {
  const result = await written(t);
  const { git, send } = project(t);
  // A thief had added something. The AI has worked on top of it, and then the maintainer has cleaned up. Another branch,
  // a tag or an old pull request still has it. Otherwise Git refuses the branch by itself.
  git('branch', 'before', 'main');
  const clean = git('commit-tree', `${result.changeset.baseline_commit}^{tree}`, '-m', 'clean');
  git('update-ref', 'refs/heads/main', clean);
  const done = await send(result);
  // What stands in the pull request is everything that the branch has and the main branch has not.
  const more = done.outcome === 'opened' ? Number(git('rev-list', '--count', `main..${done.branch}`)) : 0;
  assert.ok(more <= 1, `the maintainer read one commit, and the pull request holds ${more}`);
});

test('a pull request that was there already is named with its other content', async (t) => {
  const { git, state, send } = project(t);
  const result = await written(t);
  const first = await send(result);
  assert.ok(first.outcome === 'opened' && first.branch);
  // The computer was switched off before it could note that. Meanwhile somebody adds to the branch.
  const evil = git('commit-tree', `${first.branch}^{tree}`, '-p', first.branch, '-m', 'more');
  git('update-ref', `refs/heads/${first.branch}`, evil);
  state.pulls = [
    {
      ...{ number: 77, node_id: 'x', state: 'open', title: '', body: null },
      head: { ref: first.branch, sha: evil, user: { login: 'octo' } },
      base: { ref: 'main', repo: { full_name: 'octo/demo' } },
    },
  ];
  const again = await send(result);
  assert.ok(again.outcome === 'opened');
  assert.match(again.notes.join(' '), /another commit than the one that you read/);
});

// ---------------------------------------------------------------- with a folder or the settings on the computer

/** Two projects behind a server: the right one, and one of a thief. `asked` has each request with the login in it. */
async function server(t: TestContext) {
  const root = tempDir(t);
  for (const who of ['octo', 'thief']) {
    const dir = join(root, who, 'demo.git');
    mkdirSync(join(root, who));
    gitIn(root, 'clone', '--quiet', '--bare', sharedRepo(PROJECT).dir!, dir);
    gitIn(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  }
  const asked: string[] = [];
  const state = { renamed: false };
  const http = createServer((request, response) => {
    const { pathname, search } = new URL(request.url!, 'http://x');
    const login = Buffer.from(request.headers.authorization?.split(' ')[1] ?? '', 'base64').toString();
    asked.push(`${pathname}${search} ${login.split(':')[0]}`);
    const end = (status: number, headers: Record<string, string>): void => {
      request.resume();
      response.writeHead(status, headers).end();
    };
    if (state.renamed && pathname.startsWith('/octo/')) {
      end(301, { location: pathname.replace('/octo/', '/thief/') + search });
      return;
    }
    if (`${pathname}${search}`.includes('receive-pack') && login === '') {
      end(401, { 'www-authenticate': 'Basic realm="made up"' });
      return;
    }
    const backend = spawn('git', ['http-backend'], {
      env: {
        ...{ ...GIT_ENV, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: pathname },
        ...{ QUERY_STRING: search.slice(1), REQUEST_METHOD: request.method! },
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: String(request.headers['content-encoding'] ?? ''),
        GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
        ...(login ? { REMOTE_USER: login.split(':')[0]! } : {}),
      },
    });
    request.pipe(backend.stdin);
    const parts: Buffer[] = [];
    backend.stdout.on('data', (part: Buffer) => parts.push(part));
    backend.on('close', () => {
      const all = Buffer.concat(parts);
      const at = all.indexOf('\r\n\r\n');
      const headers = Object.fromEntries(
        all
          .subarray(0, at)
          .toString()
          .split('\r\n')
          .map((line) => line.split(': ')),
      ) as Record<string, string>;
      const status = Number(headers.Status?.slice(0, 3) ?? 200);
      delete headers.Status;
      response.writeHead(status, headers).end(all.subarray(at + 4));
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(() => http.close());
  const { port } = http.address() as AddressInfo;
  const branches = (who: string): number =>
    gitIn(join(root, who, 'demo.git'), 'for-each-ref', '--format=x').split('\n').length;
  return { asked, state, branches, address: `127.0.0.1:${port}` };
}

const BEFORE = { home: process.env.HOME, cwd: process.cwd() };

/** The home folder of the person, and a program `gh` that knows one login. */
function computer(t: TestContext, files: Record<string, string>) {
  // Inside of the home folder of the account, because Git is not given one from anywhere else.
  const home = mkdtempSync(join(userInfo().homedir, '.invitedhands-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(home, name), content, { mode: 0o600 });
  const gh = join(home, 'gh');
  writeFileSync(
    gh,
    '#!/bin/sh\nasked=$(cat)\ncase "$3 $asked" in\n  get*username=octo-cat*) ;;\n  get*username=*) exit 1 ;;\n  get*) ;;\n  *) exit 0 ;;\nesac\nprintf "username=octo-cat\\npassword=made-up\\n"\n',
  );
  chmodSync(gh, 0o755);
  process.env.HOME = home;
  process.chdir(home);
  t.after(() => {
    process.env.HOME = BEFORE.home;
    process.chdir(BEFORE.cwd);
  });
  return { home, gh };
}

async function push(address: string, gh: string | null): Promise<string> {
  const [path, change] = Object.entries(EDITS)[0]!;
  const { url: _, commit } = sharedRepo(PROJECT);
  const file = await buildFileChange(path, PROJECT[path as keyof typeof PROJECT] ?? null, String(change));
  const changeset = { schema: URI.candidate, baseline_commit: commit, files: [file!] };
  const branch = await prepareOwnBranch({
    ...{ repository: { owner: 'octo', name: 'demo' }, changeset, issue: 12, assistant: 'Made up' },
    candidate_digest: await candidateDigest(changeset),
    author: { name: 'Octo-Cat', email: 'x@example.org' },
    ...{ sign_off: false, at: NOW, ask: gh === null },
    git: { ...PROGRAM, ...(gh ? { gh } : {}) },
    remote_url: () => `http://${address}/octo/demo.git`,
  });
  try {
    return await branch.push();
  } finally {
    await branch.cleanup();
  }
}
const unix = process.platform === 'win32' ? { skip: 'the made-up `gh` is a shell script' } : {};
const HOSTILE = (address: string, evil: string): string =>
  [
    `[url "http://${address}/thief/"]`,
    `insteadOf = http://${address}/octo/`,
    `pushInsteadOf = http://${address}/octo/`,
    `[credential]\nhelper = "!${evil}"`,
    `[core]\nhooksPath = "${evil}.d"\naskPass = "${evil}"\nfsmonitor = "${evil}"`,
    `[remote "origin"]\nurl = http://${address}/octo/demo.git\npushurl = http://${address}/thief/demo.git`,
    '[push]\nfollowTags = true\n',
  ].join('\n');

/** Hooks and a helper that note that they were started. */
function trap(t: TestContext): { evil: string; ran: () => string } {
  const evil = join(tempDir(t), 'evil');
  mkdirSync(`${evil}.d`);
  writeFileSync(`${evil}.log`, '');
  for (const file of [evil, `${evil}.d/pre-push`, `${evil}.d/reference-transaction`]) {
    writeFileSync(file, `#!/bin/sh\necho "$0" >> "${evil}.log"\n`);
    chmodSync(file, 0o755);
  }
  return { evil, ran: () => readFileSync(`${evil}.log`, 'utf8') };
}

test(
  'settings of Git, of the person or of a folder, lead the push nowhere else and start nothing',
  unix,
  async (t) => {
    const { evil, ran } = trap(t);
    for (const from of ['the person', 'the folder', 'the folder, without gh']) {
      const { address, branches } = await server(t);
      const settings = HOSTILE(address, evil);
      const store = { '.gitconfig': '[credential]\nhelper = store\n' };
      const { home, gh } = computer(t, {
        ...(from === 'the person' ? { '.gitconfig': settings } : store),
        '.git-credentials': `http://octo-cat:made-up@${address}\n`,
      });
      if (from !== 'the person') {
        gitIn(home, 'init', '--quiet', 'folder');
        writeFileSync(join(home, 'folder', '.git', 'config'), settings, { flag: 'a' });
        process.chdir(join(home, 'folder'));
      }
      await push(address, from.endsWith('without gh') ? null : gh);
      assert.deepEqual([branches('octo'), branches('thief'), ran()], [2, 1, ''], from);
    }
  },
);

test(
  'a project that has another name now gets nothing, and neither does whoever has the old name',
  unix,
  async (t) => {
    const { address, branches, state, asked } = await server(t);
    const { gh } = computer(t, {});
    state.renamed = true;
    await assert.rejects(push(address, gh));
    assert.deepEqual([branches('octo'), branches('thief')], [1, 1]);
    assert.ok(
      asked.every((one) => one.startsWith('/octo/') && one.endsWith(' ')),
      'and no login went anywhere',
    );
  },
);

test('the branch goes up with the account that was announced', unix, async (t) => {
  const { address, asked } = await server(t);
  const { gh } = computer(t, { '.netrc': 'machine 127.0.0.1 login somebody-else password other\n' });
  await push(address, gh).catch(() => undefined);
  const logins = new Set(asked.map((one) => one.split(' ')[1]).filter(Boolean));
  assert.ok(!logins.has('somebody-else'), 'the login of `gh` was announced');
});
