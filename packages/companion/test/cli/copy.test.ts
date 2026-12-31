import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { Folder } from '../../src/discovery/folder.ts';
import { copyProject, everything, forAssistant } from '../../src/maintainer/copy.ts';
import { restoreEnvironment, standIn } from '../system.ts';
import { environment, put, tempDir } from './helpers.ts';
import { queueProject } from './queue-project.ts';

test('a copy has the files that Git knows, and Git says which of them are programs', async (t) => {
  const { repo, person } = queueProject(t);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: environment(person.home) });
  put(path.join(repo, 'run.sh'), 'exit 0\n', 0o644);
  put(path.join(repo, 'odd name\u00fc.txt'), 'text\n', 0o644);
  git('add', '--all', ':!notes.txt', ':!.env');
  git('update-index', '--chmod=+x', 'run.sh');
  const copy = await copyProject(new Folder(repo), everything);
  const { files } = await copy.project.walk();
  assert.equal(copy.files, files.size);
  assert.equal(String(await copy.project.read('odd name\u00fc.txt')), 'text\n');
  assert.ok(!files.has('notes.txt') && !files.has('.env'));
  const executable = (name: string) => files.get(name)!.executable;
  assert.deepEqual([executable('run.sh'), executable('queue.go')], [true, false]);
});

test('a folder of another account is read once the person allowed Git to do it', async (t) => {
  const { repo } = queueProject(t);
  const [programs, home] = [tempDir(t), tempDir(t)];
  const real = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], {
    encoding: 'utf8',
  })
    .trim()
    .split(/\r?\n/)[0]!;
  // Git has this variable for its own tests. It treats every folder as one of another account.
  standIn(
    programs,
    'git',
    `import { spawnSync } from 'node:child_process';
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^GIT_CONFIG_(?:COUNT|KEY_|VALUE_|PARAMETERS)/i.test(name)),
);
env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
env.GIT_CONFIG_NOSYSTEM = '1';
process.exitCode = spawnSync(${JSON.stringify(real)}, process.argv.slice(2), { env, stdio: 'inherit' }).status;`,
  );
  restoreEnvironment((restore) => t.after(restore));
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    PATH: `${programs}${path.delimiter}${process.env.PATH ?? ''}`,
    XDG_CONFIG_HOME: '',
  });
  const copied = () => copyProject(new Folder(repo), everything);
  await assert.rejects(copied, ({ next }: { next: string }) => /belongs to another account/.test(next));
  const settings = path.join(home, '.gitconfig');
  put(settings, '[safe]\n\tdirectory = /somewhere/else\n');
  await assert.rejects(copied);
  put(settings, `[safe]\n\tdirectory = /somewhere/else\n\tdirectory = ${repo.replaceAll('\\', '/')}\n`);
  assert.ok((await copied()).files > 0);
});

test('an assistant gets no hidden file that might configure it, also one that nobody knows yet', async (t) => {
  const { repo, person } = queueProject(t);
  const left_out = ['.foo', '.mystery/config.json', '.newagent/settings.json'];
  const kept = ['.editorconfig', '.cursorrules', '.cursor/rules/style', 'test/fixtures/.hidden/a.txt'];
  for (const name of [...left_out, ...kept]) put(path.join(repo, name), 'text\n', 0o644);
  execFileSync('git', ['add', '--force', ...left_out, ...kept], { cwd: repo, env: environment(person.home) });
  const copy = await copyProject(new Folder(repo), forAssistant);
  const { files } = await copy.project.walk();
  assert.deepEqual(
    [...left_out, ...kept].filter((name) => files.has(name)),
    kept,
  );
  assert.match(copy.notes.join('\n'), /3 files left out: they are hidden files that may configure a program/);
});
