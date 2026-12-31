import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { componentsWorkflow } from '../../../packages/companion/src/draft/cra-workflow.ts';

/**
 * The finished workflow that adds a list of components to each release. A company shows this list to others, so a list
 * that leaves something out without a word is worse than none. `gh` and `npm` are made up here, and nothing is sent.
 */

const PACK = (more: object = {}): string =>
  JSON.stringify({ name: 'tidy', version: '1.0.0', dependencies: { zod: '4' }, ...more });
const LOCK = JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'packages/a': {} } });
const NPM = { 'package.json': PACK(), 'package-lock.json': LOCK };

function folder(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'component-list-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

function made(t: TestContext, files: Record<string, string>) {
  const found = componentsWorkflow(folder(t, files));
  assert.ok(!('problem' in found));
  return found;
}

/** Whether npm writes the list, and the maintainer reads nothing that a simple project would not say as well. */
function silent(t: TestContext, files: Record<string, string>): boolean {
  const found = made(t, { ...NPM, ...files });
  return found.made_by === 'npm' && found.notes.join() === made(t, NPM).notes.join();
}

test('control: a project that its lock file covers gets a list from npm', (t) => {
  assert.equal(
    silent(t, { 'package.json': PACK({ workspaces: ['packages/*'] }), 'packages/a/package.json': PACK() }),
    true,
  );
});

test('the maintainer hears what the list leaves out', (t) => {
  const cases: [why: string, files: Record<string, string>][] = [
    [
      'a package that is no workspace',
      {
        'package.json': PACK({ workspaces: ['packages/*'] }),
        'server/package.json': PACK({ name: 'server' }),
      },
    ],
    ['copied code', { 'vendor/zlib/zlib.c': 'int x;\n' }],
    ['a language that nobody looked for', { 'android/build.gradle.kts': 'dependencies {}\n' }],
    ['a folder that was too deep to be read', { [`${'d/'.repeat(14)}Cargo.toml`]: '[package]\n' }],
  ];
  assert.deepEqual(
    cases.filter(([, files]) => silent(t, files)).map(([why]) => why),
    [],
  );
});

test('the maintainer hears what the list of GitHub leaves out', (t) => {
  // docs.github.com, "Troubleshooting the dependency graph": at most 150 files, 10 MB for each, and no copied code.
  const go = { 'go.mod': 'module tidy\n' };
  const usual = made(t, go);
  assert.equal(usual.made_by, 'github', 'control');
  const many = Array.from({ length: 160 }, (_, at) => [`services/s${at}/go.mod`, `module s${at}\n`]);
  const large = '# made by a program\n'.repeat(550_000);
  // Nobody can name everything that is missing there, so there is no list at all.
  for (const [why, files] of [
    [/at most 150 files .* has 161/, Object.fromEntries(many)],
    [/`web\/yarn\.lock`, because it is larger than 10 MB/, { 'web/yarn.lock': large }],
    // Both limits count the whole project, also what stands below tests and pages.
    [/larger than 10 MB/, { 'docs/site/yarn.lock': large }],
  ] as const) {
    const found = componentsWorkflow(folder(t, { ...go, ...files }));
    assert.match('problem' in found ? found.problem : 'a list, and not a word', why);
  }
  const cases: Record<string, Record<string, string>> = {
    'extern/': { 'extern/z/Cargo.toml': '[package]\n' },
    'externals/': { 'externals/z/go.mod': 'module z\n' },
    'vendors/': { 'vendors/z/go.mod': 'module z\n' },
    '3rdparty/': { '3rdparty/z/go.mod': 'module z\n' },
  };
  assert.deepEqual(
    Object.keys(cases).filter((why) => made(t, { ...go, ...cases[why] }).notes.join() === usual.notes.join()),
    [],
  );
});

/** Writes down how it was called. `DRAFT` is what GitHub would say about an existing release. */
const GH = `#!/bin/bash
echo "$*" >> "$LOG"
case "$*" in
  *matching-refs*) echo "$THERE" ;;
  *commits/tags/*) echo c0ffee ;;
  *releases/*|*releases\\ *) echo "$DRAFT" ;;
esac
`;

/** Runs the steps in order with the shell that GitHub uses, up to the first one that fails. */
function run(
  t: TestContext,
  facts: Record<string, string>,
  name = 'component-list',
  files: Record<string, string> = {},
): { ok: boolean; calls: string } {
  const root = folder(t, { 'bin/gh': GH, 'bin/npm': '#!/bin/bash\necho {}\n', env: '', ...files });
  for (const program of ['gh', 'npm']) chmodSync(join(root, 'bin', program), 0o755);
  const log = join(root, 'log');
  const job = parse(made(t, NPM).text).jobs[name];
  let ok = true;
  for (const step of job.steps) {
    const kept = Object.fromEntries(
      readFileSync(join(root, 'env'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    const env = {
      PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
      ...{ LOG: log, GITHUB_ENV: join(root, 'env'), GITHUB_STEP_SUMMARY: join(root, 'summary') },
      ...{ GITHUB_REPOSITORY: 'org/tidy', GITHUB_SHA: 'newest', GITHUB_SERVER_URL: 'https://github.com' },
      ...{ THERE: 'false', DRAFT: '', GH_TOKEN: 'made-up' },
      ...kept,
      ...facts,
    };
    ok = spawnSync('bash', ['-e', '-c', step.run], { cwd: root, env }).status === 0;
    if (!ok) break;
  }
  return { ok, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

const LINUX = { skip: process.platform !== 'linux' && 'the workflow runs on Linux' };

test('a tag cannot bring commands, options or lines into the workflow', LINUX, (t) => {
  assert.match(run(t, { TAG: 'v1.0.0' }).calls, /release create v1\.0\.0 /);
  for (const TAG of ['$(touch x)', '`id`', 'v1;id', '-x', '--repo=a/b', 'v1\nCOMMIT=evil', 'v 1', '"', ''])
    assert.deepEqual(run(t, { TAG }), { ok: false, calls: '' }, JSON.stringify(TAG));
});

test('a draft that somebody prepared keeps the commit that they chose', LINUX, (t) => {
  // The draft for 1.x is to be made from its own branch. The workflow was started on the main branch, as usual.
  const { calls } = run(t, { TAG: 'v1.4.1', DRAFT: 'true' });
  assert.doesNotMatch(calls, /release edit v1\.4\.1 .*--target newest/);
});

test('a list that was made before something else was merged is noticed when the release is published', (t) => {
  // GitHub fills in the name of a branch when somebody writes a draft. The list is made on Monday, a new component is
  // merged on Tuesday, and the draft is published on Friday, with the list of Monday.
  const { jobs } = parse(made(t, NPM).text) as { jobs: Record<string, { if?: string }> };
  const skipped =
    "github.event_name != 'release' || !contains(github.event.release.assets.*.name, 'components.spdx.json')";
  const awake = Object.values(jobs).filter((job) => job.if !== skipped);
  assert.notEqual(awake.length, 0, 'nothing runs when a release is published that has a list already');
});

test(
  'the list says from which commit it is, and only the same one passes when the release is published',
  LINUX,
  (t) => {
    const passes = (list: string): boolean =>
      run(t, { TAG: 'v1.0.0' }, 'still-right', { 'components.spdx.json': list }).ok;
    const about = (commit: string): string => JSON.stringify({ comment: `Made from commit ${commit}` });
    assert.equal(passes(about('newest')), true, 'control');
    for (const list of [about('older'), about('newest2'), about('newes'), about('*'), about(''), 'no list'])
      assert.equal(passes(list), false, list);
    // Somebody added a list of their own by hand. That is not ours to judge.
    assert.equal(passes('{}'), true);
    const { jobs } = parse(made(t, NPM).text) as { jobs: Record<string, { permissions: unknown }> };
    assert.deepEqual(jobs['still-right']!.permissions, { contents: 'read' });
  },
);
