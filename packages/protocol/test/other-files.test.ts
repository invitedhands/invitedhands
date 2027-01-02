import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namesOtherFile, PROTECTED_BARE_NAMES, protectedEverywhere } from '../src/index.ts';

/** Whether words about a change name a file that is no part of it. */

const OWN = ['docs/guide.md', 'src/login.js'];

test('a file of the change can be named in each usual way', () => {
  for (const text of [
    'Line 2 says it now.',
    'docs/guide.md:2 is right.',
    'Fixed in `src/login.js`, lines 3-5.',
    'See guide.md.',
    './docs/guide.md:2-4!',
    String.raw`docs\guide.md`,
    'It reads req.query and calls user.save() first, e.g. here.',
    'Version 1.2 has it.',
    'It works with Node.js 24, and every .md file is still found.',
    'src/login.js—the check is right, _login.js_ too, and login.js:check() as well.',
    '',
  ])
    assert.equal(namesOtherFile(text, OWN), false, text);
});

test('every other file is found', () => {
  for (const text of [
    'The same hole is in src/auth.js, which accepts an empty password.',
    'src/auth.js:12 has it.',
    '(auth.js)',
    'It is in `lib/session` as well.',
    String.raw`src\auth.js`,
    'other/guide.md',
    'guide.md and Auth.PY',
  ])
    assert.equal(namesOtherFile(text, OWN), true, text);
});

test('a file of the change with signs in its name is no other one', () => {
  const own = ['app/[id]/page.tsx', 'app/(shop)/[...all].ts', 'src/c#.md'];
  for (const text of [
    'app/[id]/page.tsx:12 is right.',
    '`page.tsx` too',
    'See **src/c#.md**.',
    'app/(shop)/[...all].ts',
    '([...all].ts)',
  ])
    assert.equal(namesOtherFile(text, own), false, text);
  for (const text of ['lib/app/[id]/page.tsx', 'app/[id]/other.tsx', 'other/page.tsx', 'app/[slug]/page.tsx'])
    assert.equal(namesOtherFile(text, own), true, text);
});

test('a long text without a file is read at once', () => {
  const start = performance.now();
  for (const long of ['a.b-', '.', 'a', '_', 'a ', '[', '[a', '(a) '])
    assert.equal(namesOtherFile(long.repeat(20_000), OWN), false);
  assert.equal(namesOtherFile('a/.'.repeat(20_000), OWN), true);
  assert.ok(performance.now() - start < 1000);
});

test('files without a usual ending, and names with unseen marks, are found', () => {
  for (const name of [
    'Makefile',
    'go.mod',
    'go.sum',
    '.env',
    '.gitignore',
    '.npmrc',
    'Dockerfile',
    'LICENSE',
    'flake.nix',
    'foo.proto',
    'auth\u0301.js',
    'auth\u200b.js',
    'Make\u200bfile',
  ]) {
    assert.equal(namesOtherFile(`The same flaw is in ${name} today.`, OWN), true, JSON.stringify(name));
    assert.equal(namesOtherFile(`See ${name}.`, [name]), false, JSON.stringify(name));
  }
  assert.equal(namesOtherFile('The license reads process.env and calls list.sum().', OWN), false);
});

test('protected files without a usual ending are found', () => {
  for (const name of [
    ...['Justfile', 'Pipfile', 'Pipfile.lock', 'BUILD', 'BUILD.bazel', 'WORKSPACE', 'WORKSPACE.bazel'],
    ...['MODULE.bazel', 'Earthfile', 'Tiltfile', 'SConstruct', 'SConscript', 'wscript', 'PKGBUILD'],
    ...['./configure', 'configure.ac', 'Cakefile', 'gradlew', 'mvnw', 'Taskfile', 'Package.resolved'],
    ...['Directory.Build.props', 'meson.build', 'build.zig', 'defs.bzl', 'App.csproj'],
  ]) {
    assert.equal(namesOtherFile(`The same flaw is in ${name} today.`, OWN), true, name);
    assert.equal(namesOtherFile(`See ${name}.`, [name]), false, name);
  }
  assert.equal(namesOtherFile('You should configure the timeout.', OWN), false);
  assert.equal(namesOtherFile('See ox.ac.uk for details.', OWN), false);
});

test('names with a further ending that build or describe a project are found', () => {
  for (const name of [
    ...['Makefile.in', 'Makefile.am', 'mvnw.cmd', 'gradlew.bat', 'build.zig.zon', 'Containerfile.dev'],
    ...['Jenkinsfile.release', 'Pipfile.dev', 'a.gemspec', 'build.sbt', 'a.cabal', 'a.rake', 'a.podspec'],
    ...['a.nimble', 'a.rockspec', 'bun.lockb', 'gradle.lockfile', 'a.code-workspace'],
  ]) {
    assert.equal(namesOtherFile(`The same is in ${name} today.`, OWN), true, name);
    assert.equal(namesOtherFile(`See ${name}.`, [name]), false, name);
  }
  assert.equal(namesOtherFile('See ox.ac.uk, and log in.', OWN), false);
});

test('every protected name that is searched for is protected', () => {
  for (const name of PROTECTED_BARE_NAMES) assert.notEqual(protectedEverywhere(name), null, name);
});
