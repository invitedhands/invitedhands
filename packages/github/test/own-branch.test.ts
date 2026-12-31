import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildFileChange, type Changeset, candidateDigest, URI } from '@invitedhands/protocol';
import { findProgram } from '../../companion/src/platform/index.ts';
import {
  type OwnBranchOptions,
  ownBranchName,
  ownCommitMessage,
  prepareOwnBranch,
  SubmissionError,
} from '../src/own-branch.ts';

/** Real Git and a repository on this computer. Nothing here talks to GitHub. */

const program = { file: findProgram('git')!, path: process.env.PATH! };

interface Place {
  git: (...args: string[]) => string;
  dir: string;
  base: string;
  /** Every branch and tag with its commit. */
  refs: () => string[];
}

function place(t: TestContext): Place {
  const root = mkdtempSync(join(tmpdir(), 'invitedhands-own-branch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...{ PATH: process.env.PATH!, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
    ...{ GIT_AUTHOR_NAME: 'Up', GIT_AUTHOR_EMAIL: 'up@example.org' },
    ...{ GIT_COMMITTER_NAME: 'Up', GIT_COMMITTER_EMAIL: 'up@example.org' },
  };
  const at = (cwd: string, ...args: string[]): string =>
    execFileSync(program.file, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const work = join(root, 'work');
  const dir = join(root, 'project.git');
  mkdirSync(work);
  at(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'README.md'), 'hello\nwolrd\n');
  at(work, 'add', '-A');
  at(work, 'commit', '-qm', 'base');
  at(root, 'clone', '-q', '--bare', work, dir);
  at(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const git = (...args: string[]): string => at(dir, ...args);
  return {
    ...{ git, dir, base: git('rev-parse', 'main') },
    refs: () => git('for-each-ref', '--format=%(refname) %(objectname)').split('\n'),
  };
}

async function optionsFor(
  { dir, base }: Place,
  more: Partial<OwnBranchOptions> = {},
): Promise<OwnBranchOptions> {
  const change = await buildFileChange('README.md', 'hello\nwolrd\n', 'hello\nworld\n');
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: base, files: [change!] };
  return {
    ...{ repository: { owner: 'octo', name: 'demo' }, changeset, issue: 12, at: 1_800_000_000_000 },
    candidate_digest: await candidateDigest(changeset),
    assistant: 'claude-code (claude-opus-5-6)',
    author: { name: 'octo', email: '1+octo@users.noreply.github.com' },
    ...{ sign_off: false, git: program, remote_url: () => pathToFileURL(dir).href },
    ...more,
  };
}

test('one change becomes one new branch, and nothing else in the project moves', async (t) => {
  const project = place(t);
  const options = await optionsFor(project);
  const branch = await prepareOwnBranch(options);
  assert.deepEqual(project.refs(), [`refs/heads/main ${project.base}`], 'nothing before the push');
  const commit = await branch.push();
  await branch.cleanup();
  assert.match(branch.branch, /^invitedhands\/issue-12-[0-9a-f]{12}$/);
  assert.deepEqual(project.refs(), [
    `refs/heads/${branch.branch} ${commit}`,
    `refs/heads/main ${project.base}`,
  ]);
  assert.equal(project.git('rev-parse', `${commit}^`), project.base);
  assert.equal(project.git('show', `${commit}:README.md`), 'hello\nworld');
  assert.equal(
    project.git('log', '-1', '--format=%an %ae%n%B', commit),
    `octo 1+octo@users.noreply.github.com\nChange for issue 12\n\nThe maintainer's own AI wrote this.\n\nAssisted-by: claude-code (claude-opus-5-6)`,
  );
  const later = await prepareOwnBranch({ ...options, at: options.at + 60_000 });
  assert.equal(await later.push(), commit, 'a second time finds it');
  await later.cleanup();
});

test('a folder of the project cannot get a second spelling', async (t) => {
  const project = place(t);
  const paths = async (...names: string[]) => {
    const files = await Promise.all(names.map(async (path) => (await buildFileChange(path, null, 'x\n'))!));
    const changeset: Changeset = { schema: URI.candidate, baseline_commit: project.base, files };
    return optionsFor(project, { changeset, candidate_digest: await candidateDigest(changeset) });
  };
  const first = await prepareOwnBranch(await paths('docs/sub/a.md'));
  project.git('update-ref', 'refs/heads/main', await first.push());
  await first.cleanup();
  const base = project.git('rev-parse', 'main');
  project.base = base;
  const more = async (...names: string[]) => prepareOwnBranch(await paths(...names));
  for (const names of [['DOCS/b.md'], ['docs/Sub/b.md'], ['Docs/sub/b.md'], ['A/x.md', 'a/y.md']])
    await assert.rejects(more(...names), /only differs in letter case/, names.join(' '));
  const good = await more('docs/sub/b.md', 'docs/other/c.md');
  await good.cleanup();
});

test('a branch with this name that is there already never moves, not even one that is only older', async (t) => {
  const project = place(t);
  const branch = await prepareOwnBranch(await optionsFor(project));
  project.git('branch', branch.branch, 'main');
  const before = project.refs();
  await assert.rejects(branch.push(), /git push failed/);
  await branch.cleanup();
  assert.deepEqual(project.refs(), before);
});

test('the name of a branch and the words of a commit can hold nothing of an issue', async (t) => {
  const project = place(t);
  const digest = `sha256:${'a1'.repeat(32)}`;
  assert.equal(ownBranchName(null, digest), 'invitedhands/change-a1a1a1a1a1a1');
  const options = await optionsFor(project);
  for (const wrong of [
    { candidate_digest: digest },
    { issue: 1.5 },
    { issue: -1 },
    { assistant: 'x\n\nFixes #9' },
    { author: { name: 'a\nb', email: 'a@b.c' } },
    { author: { name: '[]', email: '@' } },
    { repository: { owner: 'octo', name: '../other' } },
  ])
    await assert.rejects(prepareOwnBranch({ ...options, ...wrong }), JSON.stringify(wrong));
  assert.doesNotMatch(ownCommitMessage({ issue: 9, assistant: 'codex' }, null), /#|@/);
  const signed = await prepareOwnBranch({
    ...options,
    ...{ sign_off: true, author: { name: 'Mona [skip ci]', email: 'mona@example.org' } },
  });
  await signed.push();
  await signed.cleanup();
  const words = project.git('log', '-1', '--format=%B', signed.commit);
  assert.match(words, /\nSigned-off-by: Mona skip ci <mona@example\.org>$/);
});

test('with the login of gh, the reason of GitHub becomes a sentence that helps', {
  skip: process.platform === 'win32' && 'the stand-in for GitHub is a script for a shell',
}, async (t) => {
  const project = place(t);
  const hook = join(project.dir, 'hooks', 'pre-receive');
  mkdirSync(join(project.dir, 'hooks'), { recursive: true });
  const options = await optionsFor(project, { ask: false, git: { ...program, gh: '/nonexistent/gh' } });
  for (const [says, wanted] of [
    ['error: GH013: Repository rule violations found for refs/heads/x.', /a rule of your project/],
    [
      'refusing to allow an OAuth App to create or update workflow `.github/workflows/a.yml` without `workflow` scope',
      /gh auth refresh --scopes workflow/,
    ],
    ['Permission to octo/demo.git denied to mona.', /this account may not write/],
    ['something else', /GitHub did not take the branch/],
  ] as const) {
    writeFileSync(hook, `#!/bin/sh\necho '${says}' >&2\nexit 1\n`);
    chmodSync(hook, 0o755);
    const branch = await prepareOwnBranch(options);
    await assert.rejects(branch.push(), (error) => {
      assert.ok(error instanceof SubmissionError);
      assert.match(error.message, wanted);
      return true;
    });
    await branch.cleanup();
  }
  assert.equal(project.refs().length, 1);
  await assert.rejects(prepareOwnBranch({ ...options, git: { ...program, gh: 'gh' } }), /"gh" is needed/);
  const broken = { ...options, author: { name: 'mona', email: '#@example.org' } };
  await assert.rejects(prepareOwnBranch(broken), /not valid/, 'an address that is none without its sign');
});
