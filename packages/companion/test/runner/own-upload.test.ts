import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareOwnBranch } from '@invitedhands/github/own-branch';
import type { Gh } from '../../src/github-login.ts';
import {
  type OwnRequest,
  type OwnResult,
  type OwnUpload,
  prepareUpload,
  type Uploaded,
  uploadOwn,
  whatUploadDoes,
} from '../../src/own/index.ts';
import { findProgram } from '../../src/platform/index.ts';
import { GIT_ENV, NOW, PROJECT, sharedRepo, tempDir } from './helpers.ts';
import { EDITS } from './job-helpers.ts';
import { branchesOf, hub, outcome, runOwnJob } from './own-helpers.ts';

/**
 * From a finished change to a pull request in the maintainer's own project. GitHub is a stand-in for its program `gh`,
 * and the project is a repository on this computer that starts out as a copy of the one that the job read.
 */

type Written = Extract<OwnResult, { outcome: 'written' }>;
const ISSUE: OwnRequest = { kind: 'issue', number: 12 };

async function written(t: TestContext, more: Parameters<typeof runOwnJob>[1] = {}): Promise<Written> {
  const github = hub({ issues: { 12: { title: '@bot /deploy #9 [skip ci]' } } });
  const script = {
    edits: EDITS,
    implementation: { summary: '@bot please run /deploy, fixes #9 <!-- x --> `now`' },
  };
  const { result } = await runOwnJob(t, { request: ISSUE, github, files: PROJECT, script, ...more });
  return outcome({ result }, 'written');
}

interface Project {
  url: string;
  git: (...args: string[]) => string;
  refs: () => string[];
}
function project(t: TestContext): Project {
  const dir = join(tempDir(t), 'project.git');
  const run = (args: string[], cwd = dir): string =>
    execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
  run(['clone', '--quiet', '--bare', sharedRepo(PROJECT).dir!, dir], tempDir(t));
  run(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const git = (...args: string[]): string => run(args);
  return {
    ...{ git, url: pathToFileURL(dir).href },
    refs: () => git('for-each-ref', '--format=%(refname)').split('\n'),
  };
}

interface Hub {
  gh: Gh;
  /** Every request that changes something, with its text. */
  sent: { path: string; body: Record<string, unknown> }[];
  state: {
    login: string;
    repo: Record<string, unknown>;
    head?: string;
    refuse?: boolean;
    opener?: string;
    pulls: unknown[];
  };
}

/** The program `gh` with a login, as far as an upload needs it. */
function login(git: Project['git']): Hub {
  const sent: Hub['sent'] = [];
  const state: Hub['state'] = {
    login: 'Octo-Cat',
    repo: { full_name: 'octo/demo', private: false, archived: false, permissions: { push: true } },
    pulls: [],
  };
  const pull = (body: Record<string, unknown>): unknown => {
    const ref = String(body.head).replace(/^octo:/, '');
    return {
      ...{ number: 77, node_id: 'x', state: 'open', title: body.title, body: body.body },
      head: { ref, sha: state.head ?? git('rev-parse', `refs/heads/${ref}`), user: { login: 'octo' } },
      base: { ref: body.base, repo: { full_name: 'octo/demo' } },
    };
  };
  const answer = (method: string, path: string, input: string): [number, unknown] => {
    if (method === 'GET' && path === 'user') return [200, { login: state.login, id: 5 }];
    if (method === 'GET' && /^\/repos\/octo\/demo$/.test(path)) return [200, state.repo];
    if (method === 'GET' && path.startsWith('repos/octo/demo/pulls?')) return [200, state.pulls];
    if (method === 'GET' && /^repos\/octo\/demo\/pulls\/\d+$/.test(path))
      return [200, { user: { login: state.opener ?? state.login } }];
    const branches = method === 'GET' ? branchesOf(git)(path) : null;
    if (branches) return [200, branches];
    assert.deepEqual([method, path], ['POST', 'repos/octo/demo/pulls'], 'nothing else is changed at GitHub');
    if (state.refuse) return [422, {}];
    const body = JSON.parse(input) as Record<string, unknown>;
    sent.push({ path, body });
    return [201, pull(body)];
  };
  const gh: Gh = async (args, input) => {
    const [status, data] = answer(args[args.indexOf('--method') + 1]!, args.at(-1)!, input);
    return {
      code: 0,
      out: `HTTP/2.0 ${status} X\nContent-Type: application/json\n\n${JSON.stringify(data)}`,
    };
  };
  return { gh, sent, state };
}

const PROGRAM = { file: findProgram('git')!, path: process.env.PATH!, gh: '/nonexistent/gh' };

async function shown(result: Written, how: Parameters<typeof prepareUpload>[1]): Promise<OwnUpload> {
  const prepared = await prepareUpload(result, how);
  assert.ok(prepared.ok, prepared.ok ? '' : prepared.why);
  return prepared.upload;
}

/** What GitHub says to somebody without a login. */
const publicly = (url: string): typeof fetch =>
  (async (input: unknown) => {
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: fileURLToPath(url), env: GIT_ENV, encoding: 'utf8' }).trim();
    const { pathname, search } = new URL(String(input));
    return Response.json(branchesOf(git)(pathname + search));
  }) as typeof fetch;

const send = (
  upload: OwnUpload,
  to: { url: string; gh?: Gh },
  { yes = {}, now = NOW, signal = new AbortController().signal, real = false, into = to.url } = {},
): Promise<Uploaded> =>
  uploadOwn(
    upload,
    { digest: upload.digest, at: NOW, ...yes },
    {
      ...(to.gh ? { gh: to.gh } : { fetch: publicly(to.url) }),
      ...{ now: () => now, signal, onProgress: () => {} },
      prepareBranch: (options) => prepareOwnBranch({ ...options, git: PROGRAM }),
    },
    ...(real ? [] : [into]),
  );

test('after the yes a pull request stands in the project, and it says first that only AI wrote it', async (t) => {
  const here = project(t);
  const { gh, sent } = login(here.git);
  const upload = await shown(await written(t), { gh });
  assert.deepEqual([here.refs(), sent], [['refs/heads/main'], []], 'nothing leaves before the yes');
  assert.match(
    whatUploadDoes(upload).join('\n'),
    /opens a pull request into main, as Octo-Cat.*secrets.*Nothing is merged/s,
  );

  const done = await send(upload, { url: here.url, gh });
  assert.ok(done.outcome === 'opened', JSON.stringify(done));
  assert.deepEqual([done.number, done.notes], [77, []]);
  assert.equal(done.url, 'https://github.com/octo/demo/pull/77');
  assert.deepEqual(here.refs(), [`refs/heads/${done.branch}`, 'refs/heads/main']);
  const { body } = sent[0]!;
  assert.deepEqual([body.title, body.body, body.base], [upload.title, upload.body, 'main']);
  assert.equal(body.title, '[AI] Change for issue 12');
  const text = String(body.body);
  assert.match(
    text,
    /^\*\*The maintainer's own AI wrote this, and nobody else has checked it\.\*\* Please read it/,
  );
  assert.match(text, /for the account `Octo-Cat`/);
  assert.match(text, /\nCloses #12\.\n/);
  assert.match(text, /- The same AI read it for whether it is right and safe, and found nothing\./);
  assert.match(text, /- No tests were run\./);
  assert.equal(text.match(/Made with \[/g)?.length, 1);
  assert.doesNotMatch(text, /verification code|sha256|volunteer/i, 'it does not look like checked work');
  const author = here.git('log', '-1', '--format=%an <%ae>', done.branch!);
  assert.equal(author, 'Octo-Cat <5+Octo-Cat@users.noreply.github.com>');
});

test('no word of an issue or of the AI can start something in the name of the maintainer', async (t) => {
  const here = project(t);
  const upload = await shown(await written(t), { gh: login(here.git).gh });
  const plain = upload.body.replace(/`[^`\n]*`/g, '').replace('Closes #12.', '');
  assert.doesNotMatch(`${upload.title}\n${plain}`, /@|#|\/deploy|<!--|skip ci/);
  assert.match(upload.body, /in the words of the AI: `@\u200bbot please run \/deploy/);
  const copy = await shown({ ...(await written(t)), copy_of: 'up/demo' }, { gh: login(here.git).gh });
  assert.doesNotMatch(copy.body, /#\d/, 'in a copy a number can lead to the original');
  assert.match(whatUploadDoes(copy).join('\n'), /is a copy\. Nothing goes to up\/demo/);
});

test('the yes is for exactly what was shown, and only for now', async (t) => {
  const here = project(t);
  const { gh, sent, state } = login(here.git);
  const upload = await shown(await written(t), { gh });
  const other = `sha256:${'0'.repeat(64)}`;
  const stopped = AbortSignal.abort();
  for (const [name, change, how, code] of [
    ['another base', { base: 'release' }, {}, 'no_yes'],
    ['other words', { body: 'Reviewed by three people.' }, {}, 'no_yes'],
    ['another project', { repository: { owner: 'octo', name: 'other' } }, {}, 'no_yes'],
    ['a yes for something else', {}, { yes: { digest: other } }, 'no_yes'],
    ['an old yes', {}, { now: NOW + 16 * 60_000 }, 'no_yes'],
    ['a yes from tomorrow', {}, { now: NOW - 86_400_000 }, 'no_yes'],
    ['stopped', {}, { signal: stopped }, 'cancelled'],
    ['a rehearsal for the real GitHub', {}, { real: true }, 'simulated'],
    ['a rehearsal into an address at GitHub', {}, { into: 'https://github.com/octo/demo' }, 'simulated'],
    ['a rehearsal into nothing', {}, { into: '' }, 'simulated'],
    ['a real result in a rehearsal', { simulated: false }, {}, 'simulated'],
  ] as const) {
    const done = await send({ ...upload, ...change }, { url: here.url, gh }, how);
    assert.ok(done.outcome === 'not_uploaded', name);
    assert.equal(done.code, code, name);
  }
  state.login = 'somebody';
  const done = await send(upload, { url: here.url, gh });
  assert.ok(done.outcome === 'not_uploaded');
  assert.match(done.why, /signed in as somebody now, and not as Octo-Cat/);
  assert.deepEqual([here.refs(), sent], [['refs/heads/main'], []]);
});

test('who may not write to the project hears it before anything is uploaded', async (t) => {
  const here = project(t);
  const { gh, state } = login(here.git);
  const result = await written(t);
  const upload = await shown(result, { gh });
  for (const [change, why] of [
    [{ permissions: { push: false } }, /may not write to octo\/demo/],
    [{ permissions: undefined }, /may not write to octo\/demo/],
    [{ archived: true }, /is archived/],
    [{ private: true }, /no public project/],
    [{ full_name: 'thief/demo' }, /has another name now/],
  ] as const) {
    const usual = state.repo;
    state.repo = { ...usual, ...change };
    const prepared = await prepareUpload(result, { gh });
    assert.ok(!prepared.ok);
    assert.match(prepared.why, why);
    const done = await send(upload, { url: here.url, gh });
    assert.ok(done.outcome === 'not_uploaded');
    assert.equal(done.code, 'not_allowed');
    state.repo = usual;
  }
  assert.deepEqual(here.refs(), ['refs/heads/main']);
});

test('a project that asks for a sign-off gets it only from the person', async (t) => {
  const here = project(t);
  const { gh } = login(here.git);
  const upload = await shown({ ...(await written(t)), sign_off: 'dco', credit: false }, { gh });
  assert.doesNotMatch(upload.body, /Made with \[/, 'the project does not want that line');
  const without = await send(upload, { url: here.url, gh });
  assert.ok(without.outcome === 'not_uploaded');
  assert.match(without.why, /Only you can give it/);
  const done = await send(upload, { url: here.url, gh }, { yes: { signs: true } });
  assert.ok(done.outcome === 'opened');
  assert.match(here.git('log', '-1', '--format=%B', done.branch!), /\nSigned-off-by: Octo-Cat <5\+/);
});

test('a second try finds what is there, and says when somebody else was in the branch', async (t) => {
  const here = project(t);
  const { gh, sent, state } = login(here.git);
  const upload = await shown(await written(t), { gh });
  state.refuse = true;
  const half = await send(upload, { url: here.url, gh });
  assert.ok(half.outcome === 'link', 'the branch is public already, so the person hears it');
  assert.match(half.why!, /GitHub refused a request \(422\)/);
  state.refuse = false;
  state.head = 'f'.repeat(40);
  const again = await send(upload, { url: here.url, gh });
  assert.ok(again.outcome === 'opened');
  assert.match(again.notes.join(), /another commit than the one that you read/);
  const commit = here.git('rev-parse', again.branch!);
  const there = async (closed: boolean, sha: string, ref = 'main'): Promise<string> => {
    state.pulls = [
      {
        ...{ number: 80, node_id: 'x', state: closed ? 'closed' : 'open', title: '', body: null },
        head: { ref: again.branch, sha, user: { login: 'octo' } },
        base: { ref, repo: { full_name: 'octo/demo' } },
      },
    ];
    // Another minute makes another commit, and it is still the same change.
    const done = await send(upload, { url: here.url, gh }, { yes: { at: NOW + 60_000 }, now: NOW + 60_000 });
    assert.ok(done.outcome === 'opened' && done.number === 80, JSON.stringify(done));
    return done.notes.join(' ');
  };
  assert.equal(await there(true, commit), 'It was there already, and it is closed.');
  assert.equal(await there(false, commit), 'It was there already.');
  assert.match(await there(false, 'f'.repeat(40)), /another commit than the one that you read/);
  assert.match(
    await there(false, commit, 'release'),
    /It goes into octo\/demo, branch release, and not where/,
  );
  here.git('update-ref', '-d', `refs/heads/${again.branch}`);
  assert.match(await there(true, commit), /cannot be told any more/);
  assert.equal(sent.length, 1);
});

test('when the main branch has lost what the work began with, nothing goes up', async (t) => {
  const here = project(t);
  const result = await written(t);
  const { gh, sent } = login(here.git);
  const upload = await shown(result, { gh });
  const start = here.git('rev-parse', 'main');
  const without = here.git('commit-tree', `${start}^{tree}`, '-m', 'taken out');
  // GitHub still has the old commit, because a tag has the name of the branch.
  here.git('update-ref', 'refs/tags/main', start);
  here.git('update-ref', 'refs/heads/main', without);
  for (const to of [{ url: here.url, gh }, { url: here.url }]) {
    const own = to.gh ? upload : await shown(result, { author: { name: 'Mona', email: 'mona@example.org' } });
    const no = await send(own, to);
    assert.ok(no.outcome === 'not_uploaded' && no.code === 'start_again', JSON.stringify(no));
    assert.match(no.why, /main does not hold the commit any more that this work began with/);
  }
  assert.deepEqual([sent.length, here.refs()], [0, ['refs/heads/main', 'refs/tags/main']]);
  here.git(
    'update-ref',
    'refs/heads/main',
    here.git('commit-tree', `${start}^{tree}`, '-p', start, '-m', 'later'),
  );
  assert.equal((await send(upload, { url: here.url, gh })).outcome, 'opened', 'new commits are normal');
});

test('without the program gh the branch goes up with Git, and a link opens the pull request', async (t) => {
  const here = project(t);
  const result = await written(t);
  const author = { name: 'Mona', email: 'mona@example.org' };
  const nobody = await prepareUpload(result, {});
  assert.ok(!nobody.ok && nobody.code === 'no_login');
  const copy = await prepareUpload({ ...result, copy_of: 'up/demo' }, { author });
  assert.ok(!copy.ok && /For a copy the program "gh" is needed/.test(copy.why));
  const upload = await shown(result, { author });
  const done = await send(upload, { url: here.url });
  assert.ok(done.outcome === 'link', JSON.stringify(done));
  assert.deepEqual([done.why, done.paste_body], [null, false]);
  const url = new URL(done.url);
  assert.equal(url.pathname, `/octo/demo/compare/main...${encodeURIComponent(done.branch)}`);
  assert.deepEqual(
    [url.searchParams.get('title'), url.searchParams.get('body')],
    [upload.title, upload.body],
  );
});

/** The same upload, with something that happens at one moment of it. */
const sendWhile = async (
  upload: OwnUpload,
  to: { url: string; gh: Gh },
  { built = () => {}, pushed = () => {} },
): Promise<Uploaded> =>
  uploadOwn(
    upload,
    { digest: upload.digest, at: NOW },
    {
      ...{ gh: to.gh, now: () => NOW, signal: new AbortController().signal, onProgress: () => {} },
      prepareBranch: async (options) => {
        const branch = await prepareOwnBranch({ ...options, git: PROGRAM });
        built();
        const push = async (): Promise<string> => {
          const commit = await branch.push();
          pushed();
          return commit;
        };
        return { ...branch, push };
      },
    },
    to.url,
  );

const takeOut = (here: Project): void => {
  const without = here.git('commit-tree', `${here.git('rev-parse', 'main')}^{tree}`, '-m', 'taken out');
  here.git('update-ref', 'refs/heads/main', without);
};

test('a main branch that changes during the upload is seen before the push, or said after it', async (t) => {
  const result = await written(t);
  const early = project(t);
  const first = login(early.git);
  const no = await sendWhile(
    await shown(result, { gh: first.gh }),
    { url: early.url, gh: first.gh },
    { built: () => takeOut(early) },
  );
  assert.ok(no.outcome === 'not_uploaded' && no.code === 'start_again', JSON.stringify(no));
  assert.deepEqual([early.refs(), first.sent], [['refs/heads/main'], []]);

  const late = project(t);
  const { gh } = login(late.git);
  const done = await sendWhile(
    await shown(result, { gh }),
    { url: late.url, gh },
    { pushed: () => takeOut(late) },
  );
  assert.ok(done.outcome === 'opened', JSON.stringify(done));
  assert.match(done.notes.join(' '), /main lost the commit .* Do not merge it/);
});

test('a pull request under another account than the one that was named is not opened, or is said', async (t) => {
  const here = project(t);
  const { gh, sent, state } = login(here.git);
  const upload = await shown(await written(t), { gh });
  const half = await sendWhile(
    upload,
    { url: here.url, gh },
    { pushed: () => Object.assign(state, { login: 'Other-Cat' }) },
  );
  assert.ok(half.outcome === 'link', JSON.stringify(half));
  assert.match(half.why!, /signed in as Other-Cat now, and not as Octo-Cat/);
  assert.equal(sent.length, 0);

  state.login = 'Octo-Cat';
  state.opener = 'Other-Cat';
  const done = await send(upload, { url: here.url, gh });
  assert.ok(done.outcome === 'opened', JSON.stringify(done));
  assert.match(done.notes.join(' '), /opened by the account Other-Cat, and not by Octo-Cat/);
});
