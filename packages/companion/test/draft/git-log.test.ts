import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Folder } from '../../src/discovery/folder.ts';
import { lastCommits } from '../../src/draft/git-log.ts';
import { survey } from '../../src/draft/index.ts';
import { type Files, NEARLY_NOTHING, write } from './projects.ts';

/** Git is only used here, to make a real repository. The library itself never starts it. */
const ENV = {
  PATH: process.env.PATH,
  HOME: '/nonexistent',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  ...{ GIT_AUTHOR_NAME: 'Somebody', GIT_AUTHOR_EMAIL: 'somebody@example.org' },
  ...{ GIT_COMMITTER_NAME: 'Somebody', GIT_COMMITTER_EMAIL: 'somebody@example.org' },
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
const subjects = (root: string, count = 50): string[] =>
  lastCommits(new Folder(root), count, () => false).map(({ message }) => message.split('\n')[0]!);

test('the last commits are read from single files and from packs, as Git itself lists them', (t) => {
  const root = write(t, NEARLY_NOTHING);
  git(root, 'init', '-q', '-b', 'main');
  for (let index = 0; index < 30; index++)
    git(
      root,
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      `fix(part): number ${index}\n\n${'The same long text. '.repeat(20)}`,
      '-s',
    );
  const expected = git(root, 'log', '--format=%s').trim().split('\n');
  assert.deepEqual(subjects(root), expected);
  assert.deepEqual(subjects(root, 3), expected.slice(0, 3));
  git(root, 'gc', '-q', '--aggressive');
  assert.deepEqual(
    readdirSync(path.join(root, '.git/objects')).filter((name) => name.length === 2),
    [],
  );
  assert.deepEqual(subjects(root), expected);
  git(root, 'commit', '-q', '--allow-empty', '-m', 'docs: after the pack');
  assert.deepEqual(subjects(root), ['docs: after the pack', ...expected]);

  const { commits } = survey(root);
  assert.deepEqual([commits?.read, commits?.conventional, commits?.signed_off], [31, 31, 30]);
  assert.deepEqual(commits?.words, { docs: 1, fix: 30 });
  assert.ok(!JSON.stringify(commits).includes('somebody@example.org'));
});

test('a damaged or strange .git gives no commits and no error', (t) => {
  const broken: Files[] = [
    { '.git': 'gitdir: /etc\n' },
    { '.git/HEAD': 'ref: ../../../../etc/passwd\n' },
    { '.git/HEAD': `${'a'.repeat(40)}\n`, [`.git/objects/aa/${'a'.repeat(38)}`]: 'not compressed' },
    { '.git/HEAD': 'ref: refs/heads/main\n', '.git/packed-refs': `${'b'.repeat(40)} refs/heads/main\n` },
  ];
  for (const files of broken) {
    const root = write(t, { ...NEARLY_NOTHING, ...files });
    assert.deepEqual(subjects(root), []);
  }
});

test('a damaged pack ends the list and nothing else', (t) => {
  const root = write(t, NEARLY_NOTHING);
  git(root, 'init', '-q', '-b', 'main');
  for (let index = 0; index < 5; index++) git(root, 'commit', '-q', '--allow-empty', '-m', `number ${index}`);
  git(root, 'gc', '-q');
  const folder = path.join(root, '.git/objects/pack');
  for (const name of readdirSync(folder)) {
    git(root, 'update-index', '--refresh');
    chmodSync(path.join(folder, name), 0o600);
    writeFileSync(path.join(folder, name), Buffer.alloc(2000, 0xff));
  }
  assert.deepEqual(subjects(root), []);
});
