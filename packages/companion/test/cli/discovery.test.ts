import assert from 'node:assert/strict';
import fs, { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { Folder } from '../../src/discovery/folder.ts';
import { githubRepository, npmRepository } from '../../src/discovery/repository-url.ts';
import { scanFolder } from '../../src/discovery/scan.ts';
import type { Scan } from '../../src/discovery/types.ts';
import { linkFile, linkFolder } from '../system.ts';
import { Person, put, tempDir } from './helpers.ts';

function project(t: TestContext, files: Record<string, string | object>): string {
  const dir = path.join(tempDir(t), 'project');
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files))
    put(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  return dir;
}
const names = (scan: Scan): string[] => scan.dependencies.map((item) => `${item.relation} ${item.name}`);
const locked = (name: string, more = {}): object => ({
  resolved: `https://registry.npmjs.org/${name}/-/x.tgz`,
  ...more,
});

const NPM = {
  'package.json': {
    dependencies: { left: '^1.0.0', '@corp/secret': '1.0.0', local: 'file:../local', fork: 'acme/fork#main' },
    devDependencies: { unlocked: '*', aliased: 'npm:other@1', inside: 'workspace:*' },
    scripts: { preinstall: 'touch PWNED' },
  },
  'package-lock.json': {
    lockfileVersion: 3,
    packages: {
      '': { name: 'mine' },
      'node_modules/left': locked('left'),
      'node_modules/left/node_modules/deep': locked('deep'),
      'node_modules/@corp/secret': { resolved: 'https://npm.corp.example/secret.tgz' },
      'packages/inside': { name: 'inside' },
      'node_modules/inside': { link: true, resolved: 'packages/inside' },
    },
  },
};

test('a file that grows while it is read stays within the limit', (t) => {
  const dir = project(t, { 'a.txt': 'abcd' });
  const file = path.join(dir, 'a.txt');
  assert.deepEqual(new Folder(dir).read('a.txt', 4), { ok: true, text: 'abcd' });
  const { fstatSync } = fs;
  t.mock.method(fs, 'fstatSync', (fd: number) => {
    appendFileSync(file, 'e');
    return fstatSync(fd);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.deepEqual(new Folder(dir).read('a.txt', 4), {
    ok: false,
    reason: 'refused',
    why: 'it is too large',
  });
});

test('npm packages are told apart by how they are used, and private entries are skipped by name', (t) => {
  const dir = project(t, NPM);
  const scan = scanFolder(dir);
  assert.deepEqual(names(scan), ['direct left', 'declared_not_locked unlocked', 'transitive deep']);
  const skipped = new Set(scan.skipped.map((item) => item.name));
  for (const name of ['@corp/secret', 'local', 'fork', 'aliased', 'inside'])
    assert.ok(skipped.has(name), name);
  assert.ok(!existsSync(path.join(dir, 'PWNED')), 'no script was run');
});

test('a private registry in .npmrc makes nothing public', (t) => {
  const scoped = project(t, {
    ...NPM,
    '.npmrc': '@corp:registry=https://npm.corp.example/\n//x/:_authToken=hunter2',
  });
  assert.ok(!JSON.stringify(scanFolder(scoped)).includes('hunter2'));
  const all = scanFolder(project(t, { ...NPM, '.npmrc': 'registry=https://npm.corp.example/' }));
  assert.deepEqual(
    all.dependencies.filter((item) => item.proven_public),
    [],
  );
});

test('python packages are read from the usual files, without private indexes and addresses', (t) => {
  const scan = scanFolder(
    project(t, {
      'pyproject.toml':
        '[project]\ndependencies = ["Requests>=2", "internal"]\n[tool.uv.sources]\ninternal = { git = "https://git.corp.example/x" }\n',
      'requirements.txt':
        'flask==3.0 ; python_version > "3"\n-r more.txt\ntool @ https://evil.example/tool.whl\n-e ../here\n',
      'more.txt': 'click\n-r requirements.txt\n',
      'uv.lock':
        '[[package]]\nname = "requests"\nversion = "2"\nsource = { registry = "https://pypi.org/simple" }\n[[package]]\nname = "corp-lib"\nversion = "1"\nsource = { registry = "https://pypi.corp.example/simple" }\n',
    }),
  );
  assert.deepEqual(names(scan), [
    'direct requests',
    'declared_not_locked click',
    'declared_not_locked flask',
  ]);
  const skipped = scan.skipped.map((item) => item.name).join(' ');
  for (const name of ['internal', 'tool', 'corp-lib', '(editable)']) assert.ok(skipped.includes(name), name);
});

test('hostile files give notes, not crashes, pollution or endless work', (t) => {
  const deep = '['.repeat(200_000);
  for (const files of [
    { 'package.json': deep, 'package-lock.json': '{"lockfileVersion": 3, "packages": []}' },
    {
      'package.json':
        '{"dependencies": {"__proto__": "1", "constructor": "1", "../../etc": "1", "a b": "1"}}',
    },
    { 'package.json': '[]', 'package-lock.json': 'null' },
    { 'package-lock.json': '{"lockfileVersion": 1, "dependencies": {"x": {}}}' },
    { 'pyproject.toml': `x = ${deep}`, 'uv.lock': '[[package]]\nname = """' },
    { 'pyproject.toml': '[project]\ndependencies = ["\\u001b[31mred", "ok; rm -rf /"]' },
    { 'requirements.txt': `${'a'.repeat(100_000)}\n-r ../../../../etc/passwd\n-r /etc/passwd\n` },
  ] as Record<string, string>[]) {
    const started = performance.now();
    const scan = scanFolder(project(t, files));
    assert.ok(performance.now() - started < 5000, 'took too long');
    assert.ok(!scan.files.some((file) => file.includes('passwd')));
    for (const { name } of scan.dependencies) assert.match(name, /^[a-z0-9@][a-z0-9@/._-]*$/);
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('links do not lead out of the folder', (t) => {
  const outside = project(t, { 'package.json': { dependencies: { stolen: '1' } } });
  const dir = project(t, { 'README.md': '' });
  const linked = linkFile(t, path.join(outside, 'package.json'), path.join(dir, 'package.json'));
  linkFolder(outside, path.join(dir, '.git'));
  put(path.join(outside, 'config'), '[remote "origin"]\n url = https://github.com/secret/project.git\n');
  const scan = scanFolder(dir);
  assert.deepEqual([scan.dependencies, scan.remotes], [[], []]);
  if (linked) assert.match(scan.notes.join(' '), /package\.json was not read/);
});

test('only an exact github.com repository address becomes a project name', () => {
  for (const good of [
    'https://github.com/acme/widgets',
    'git+https://github.com/acme/widgets.git',
    'git@github.com:acme/widgets.git',
    'git+ssh://git@github.com/acme/widgets.git',
  ])
    assert.deepEqual(githubRepository(good), { owner: 'acme', name: 'widgets' }, good);
  assert.deepEqual(npmRepository('acme/widgets'), { owner: 'acme', name: 'widgets' });
  for (const bad of [
    'https://github.com.evil.example/acme/widgets',
    'https://github.com@evil.example/acme/widgets',
    'https://evil.example/https://github.com/acme/widgets',
    'https://github.com:8443/acme/widgets',
    'https://github.com/acme/widgets/tree/main',
    'https://github.com/acme/..',
    'https://github.com/acme',
    'http://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
    'javascript:alert(1)//github.com/acme/widgets',
  ])
    assert.equal(githubRepository(bad), null, bad);
});

test('a lookup asks first, sends only proven public names and follows no address it is given', async (t) => {
  const asked: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    asked.push(String(input));
    assert.equal(init?.redirect, 'error');
    return Response.json({ repository: { type: 'git', url: 'git+https://evil.example/acme/left.git' } });
  };
  const person = new Person(t, 'ada', { fetch: fetcher });
  const dir = project(t, NPM);

  const refused = await person.run(
    ['discover', dir, '--lookup'],
    [[/registry\.npmjs\.org: left\n[\s\S]*Send these/, 'no']],
  );
  assert.equal(refused.code, 0);
  assert.equal(
    (await person.run(['discover', dir, '--lookup'], [], false)).code,
    2,
    'a script has to say --yes',
  );
  assert.deepEqual(asked, []);

  const { code, text } = await person.run(['discover', dir, '--lookup', '--yes'], [], false);
  assert.equal(code, 0, text);
  assert.deepEqual(asked, ['https://registry.npmjs.org/left/latest']);
  assert.match(text, /left: unknown, the registry entry does not name exactly one github\.com repository/);
  assert.doesNotMatch(text, /evil\.example/);

  await person.run(['discover', dir, '--lookup', '--yes'], [], false);
  assert.equal(asked.length, 1, 'a known answer is not asked again');
});

test('without --lookup nothing is sent, also when a board is unknown', async (t) => {
  const person = new Person(t, 'ada');
  const { code, text } = await person.run(['discover', project(t, NPM)]);
  assert.equal(code, 0);
  assert.match(text, /Nothing was run, and none of these names left this computer/);
  assert.match(text, /There is no noticeboard yet, so it is not known/);
});

test('packages that other packages need are counted, and only a few are named', async (t) => {
  const packages = Object.fromEntries(
    Array.from({ length: 40 }, (_, at) => [
      `node_modules/deep-${at}`,
      { version: '1.0.0', resolved: `https://registry.npmjs.org/deep-${at}/-/deep-${at}-1.0.0.tgz` },
    ]),
  );
  const dir = project(t, {
    'package.json': JSON.stringify({ name: 'mine', dependencies: {} }),
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { name: 'mine' }, ...packages },
    }),
  });
  const { text } = await new Person(t, 'ada').run(['discover', dir]);
  assert.match(text, /Packages that those need \(40\):\n.*, and 30 more/);
});
