import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SuiteResultSchema } from '@invitedhands/protocol';
import { nextLimit, startClock } from '../../src/sandbox/clock.ts';
import { Excerpt } from '../../src/sandbox/commands.ts';
import {
  ContainerSandbox,
  commandPlan,
  containerArguments,
  containerPlan,
  createSimulatedSandbox,
  preparePlan,
} from '../../src/sandbox/index.ts';
import { isPlainNodeTest, lintLockfile, lintNpmProject } from '../../src/sandbox/npm-project.ts';
import { judgeProbe } from '../../src/sandbox/proof.ts';
import { cleanNames, countCommands, NO_REPORT, readReport, toSuiteResult } from '../../src/sandbox/result.ts';
import { sourceArchive } from '../../src/sandbox/tar.ts';
import { MemoryTree } from '../../src/workspace/tree.ts';
import { NO_MODES } from '../system.ts';
import { FIX, memory, PROJECT, REGRESSION_TEST, tempDir } from './helpers.ts';

const INTEGRITY = `sha512-${'A'.repeat(86)}==`;
const entry = (more: object = {}): object => ({
  version: '1.0.0',
  resolved: 'https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz',
  integrity: INTEGRITY,
  ...more,
});
const lock = (packages: Record<string, object>, lockfileVersion = 3): string =>
  JSON.stringify({ lockfileVersion, packages: { '': {}, ...packages } });

test('a lockfile may only name registry archives with a strong hash', () => {
  assert.deepEqual(lintLockfile(lock({ 'node_modules/left-pad': entry() })), []);
  assert.deepEqual(lintLockfile(lock({ 'node_modules/a/node_modules/b': { inBundle: true } })), []);
  const bad: [string, object, string?][] = [
    ['git', entry({ resolved: 'git+ssh://git@github.com/a/b.git#abc' })],
    ['http', entry({ resolved: 'http://registry.npmjs.org/a/-/a-1.0.0.tgz' })],
    ['other host', entry({ resolved: 'https://registry.npmjs.org.evil.example/a/-/a-1.0.0.tgz' })],
    ['user info', entry({ resolved: 'https://registry.npmjs.org@evil.example/a.tgz' })],
    ['climbing path', entry({ resolved: 'https://registry.npmjs.org/../a.tgz' })],
    ['query', entry({ resolved: 'https://registry.npmjs.org/a.tgz?x=1' })],
    ['file', entry({ resolved: 'file:../../home' })],
    ['no address', { version: '1.0.0', integrity: INTEGRITY }],
    ['weak hash', entry({ integrity: 'sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=' })],
    ['no hash', entry({ integrity: undefined })],
    ['link', entry({ link: true })],
    ['workspace', {}, 'packages/a'],
    ['outside', entry(), 'node_modules/../../x'],
  ];
  for (const [name, value, path] of bad)
    assert.equal(lintLockfile(lock({ [path ?? 'node_modules/a']: value })).length, 1, name);
  for (const text of ['', '[]', '{}', lock({}, 1), JSON.stringify({ lockfileVersion: 1, dependencies: {} })])
    assert.equal(lintLockfile(text).length, 1, text);
});

test('no list inside a lockfile can lead npm to another address', () => {
  const elsewhere = ['git+https://x.example/y', 'http://x.example/y.tgz', 'a/b', 'file:../x', '../x'];
  for (const spec of elsewhere) {
    for (const list of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
      for (const path of ['node_modules/a', '']) {
        const text = JSON.stringify({
          lockfileVersion: 3,
          packages: { '': {}, [path]: { ...(path === '' ? {} : entry()), [list]: { b: spec } } },
        });
        assert.match(
          lintLockfile(text).join(),
          /wants "b" from outside the public website for packages/,
          `${list} ${spec}`,
        );
      }
    // The same tree again, for old versions of npm. Every depth of it counts.
    for (const old of [
      { a: { version: spec } },
      { a: { version: '1.0.0', requires: { b: spec } } },
      { a: { version: '1.0.0', dependencies: { b: { version: spec } } } },
      { a: { version: '1.0.0', resolved: spec } },
    ])
      assert.match(
        lintLockfile(JSON.stringify({ lockfileVersion: 2, packages: {}, dependencies: old })).join(),
        /old versions of npm/,
        JSON.stringify(old),
      );
  }
  const fine = { a: { version: '1.0.0', ...entry(), requires: { b: '^1 || 2.x' } } };
  assert.deepEqual(
    lintLockfile(JSON.stringify({ lockfileVersion: 2, packages: {}, dependencies: fine })),
    [],
  );
});

test('an override can only choose another version from the registry', () => {
  const problems = (overrides: unknown): string[] =>
    lintNpmProject(JSON.stringify({ scripts: { test: 'node --test' }, overrides }), null).problems;
  assert.deepEqual(problems({ a: '1.0.0', b: { '.': '^2', c: '$d' }, e: 'npm:@x/y@3', f: '$@x/y' }), []);
  for (const spec of ['git+ssh://x.example/y', 'file:x', './x', 'x/y', 'https://x.example/y.tgz'])
    for (const overrides of [{ a: spec }, { a: { b: { c: spec } } }])
      assert.match(
        problems(overrides).join(),
        /the override for .* is not a version from the public website for packages/,
        spec,
      );
});

test('only one plain "node --test" command can give exact results', () => {
  for (const script of [
    'node --test',
    'node --test test/',
    'node --test "test/**/*.test.js"',
    "node --experimental-strip-types --test 'test/*.ts' other.js",
    'node --import tsx --test test/a.test.ts',
    'node --import=@scope/pkg/register --test',
  ])
    assert.equal(isPlainNodeTest(script), true, script);
  for (const script of [
    '',
    'jest',
    'node test.js',
    'node --test && curl evil.example',
    'node --test; id',
    'node --test $(id)',
    'node --test `id`',
    'node --test | tee log',
    'node --test > out',
    'node --test --test-reporter=./mine.js',
    'node --test-reporter=./mine.js --test',
    'node --import ./setup.js --test',
    'node --import=../x --test',
    'node --require ./x.js --test',
    'node -e "x" --test',
    'node --env-file=.env --test',
    'NODE_OPTIONS=x node --test',
    'npx node --test',
    'node --test "a b"',
  ])
    assert.equal(isPlainNodeTest(script), false, script);
});

test('an npm project is refused with a reason instead of guessing its results', () => {
  const project = (more: object): string => JSON.stringify({ scripts: { test: 'node --test' }, ...more });
  assert.deepEqual(lintNpmProject(project({}), null), { problems: [], needs_install: false });
  const dependencies = { dependencies: { a: '^1.0.0', b: 'npm:@x/y@1.x || 2' } };
  assert.deepEqual(lintNpmProject(project(dependencies), lock({ 'node_modules/a': entry() })), {
    problems: [],
    needs_install: true,
  });
  const cases: [RegExp, string | null, string | null][] = [
    [/package\.json is missing/, null, null],
    [/not valid/, '{', null],
    [/lock\.json is missing/, project(dependencies), null],
    [/workspaces/, project({ workspaces: ['packages/*'] }), null],
    [/pretest/, project({ scripts: { test: 'node --test', pretest: 'node x.js' } }), null],
    [/no test script/, JSON.stringify({}), null],
    [/plain "node --test"/, project({ scripts: { test: 'mocha' } }), null],
    ...[
      'git+https://x/y',
      'github:a/b',
      'a/b',
      'file:../x',
      'link:../x',
      'https://x/y.tgz',
      'workspace:*',
    ].map((spec): [RegExp, string, string] => [
      /not a version from the public website for packages/,
      project({ dependencies: { a: spec } }),
      lock({}),
    ]),
  ];
  for (const [expected, manifest, lockfile] of cases)
    assert.match(lintNpmProject(manifest, lockfile).problems.join(';'), expected);
});

test('only the line with the secret is believed, and only once', () => {
  const nonce = 'f'.repeat(64);
  const report = { exit_code: 0, timed_out: false, passed: 1, failed: 0, skipped: 0, failed_tests: [] };
  const line = (secret: string, value: unknown): string => `\n@${secret} ${JSON.stringify(value)}\n`;
  const noise = `TAP version 13\nok 1 - fake\n# pass 999\n${line('0'.repeat(64), { ...report, passed: 999 })}`;
  assert.deepEqual(readReport(Buffer.from(noise + line(nonce, report) + noise), nonce), report);
  assert.equal(readReport(Buffer.from(noise), nonce), null);
  assert.equal(readReport(Buffer.from(line(nonce, report) + line(nonce, report)), nonce), null);
  assert.equal(readReport(Buffer.from(line(nonce, { ...report, passed: -1 })), nonce), null);
  assert.equal(readReport(Buffer.from(line(nonce, { ...report, extra: 1 })), nonce), null);
  assert.equal(readReport(Buffer.from(`@${nonce} {"broken`), nonce), null);
});

test('test names lose control characters but stay distinct', async () => {
  const long = 'x'.repeat(400);
  const names = await cleanNames([
    'b\u001b[2J\n@secret',
    'a',
    'a',
    `${long}1`,
    `${long}2`,
    '\u202e',
    '\ud800',
  ]);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) {
    assert.ok(name.length <= 300 && name.isWellFormed());
    assert.doesNotMatch(name, /[\u0000-\u001f\u202e]/);
  }
  assert.deepEqual(names.slice(0, 2), ['a', 'a (2)']);
});

test('numbers that reach the gate agree with each other, and a dead harness is never dressed up', async () => {
  const report = { exit_code: 0, timed_out: false, passed: 1, failed: 0, skipped: 0, failed_tests: [] };
  const twice = await toSuiteResult({ ...report, failed: 1, failed_tests: ['a', 'a'] }, '');
  assert.deepEqual([twice.exit_code, twice.failed, twice.failed_tests], [1, 2, ['a', 'a (2)']]);
  const unnamed = await toSuiteResult({ ...report, exit_code: 1, failed: 3, failed_tests: ['a'] }, '');
  assert.deepEqual([unnamed.failed, unnamed.failed_tests.length], [3, 1], 'missing names are not made up');
  const dead = await toSuiteResult({ ...report, exit_code: NO_REPORT, passed: 0 }, '');
  assert.deepEqual([dead.exit_code, dead.failed, dead.failed_tests], [NO_REPORT, 0, []]);
  // Test names are redacted by the protocol, which must not make one too long or merge two.
  const url = 'http://user:hunter22@example.com/';
  const names = await cleanNames([url.repeat(9), `${url}a`, `${url.replace('22', '33')}a`]);
  for (const name of names) assert.equal(SuiteResultSchema.shape.failed_tests.parse([name])[0], name);
  assert.equal(new Set(names).size, 3);
});

const RUN = { name: 'name', expires: '0' };

test('every container is started with the same protections', () => {
  for (const task of ['node-test', 'npm-test', 'python-unittest', 'python-pytest', 'probe'] as const) {
    const args = containerArguments({ kind: 'docker', runtime: null }, containerPlan(task), RUN);
    for (const wanted of [
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user=65534:65534',
      '--pids-limit=256',
      '--log-driver=none',
      '--pull=never',
    ])
      assert.ok(args.includes(wanted), `${task} ${wanted}`);
    assert.doesNotMatch(
      args.join('\n'),
      /--volume|--mount|^-v|--privileged|unconfined|--device|--pid=|docker\.sock/m,
    );
    assert.match(args.join(' '), /@sha256:[0-9a-f]{64}/);
  }
  const fetch = containerArguments({ kind: 'docker', runtime: null }, containerPlan('npm-fetch'), {
    ...RUN,
    joins: 'closed',
  });
  assert.ok(fetch.includes('--network=closed'));
  assert.throws(
    () => containerArguments({ kind: 'docker', runtime: null }, containerPlan('npm-fetch'), RUN),
    /network name/,
    'never an open network by accident',
  );
  const gvisor = { name: 'runsc', strength: 'user_space_kernel' } as const;
  assert.ok(
    containerArguments({ kind: 'podman', runtime: gvisor }, containerPlan('probe'), RUN).includes(
      '--runtime=runsc',
    ),
  );
});

test("the maintainer's commands get the same protections, and only `prepare` gets a network", () => {
  const image = `docker.io/library/x@sha256:${'a'.repeat(64)}`;
  const engine = { kind: 'docker', runtime: null } as const;
  const volumes = ['/data', '/tmp', '/work/', '/var/lib/x'];
  const command = containerArguments(engine, commandPlan(image, { folder: 'project' }, 'make "x y"'), {
    ...RUN,
    volumes,
  });
  const prepare = preparePlan(image, ['a', 'b c'], 'http://10.0.0.2:3128');
  const fetch = containerArguments(engine, prepare, { ...RUN, joins: 'closed' });
  assert.throws(() => containerArguments(engine, prepare, RUN), /network name/);
  assert.ok(command.includes('--network=none') && fetch.includes('--network=closed'));
  for (const args of [command, fetch]) {
    for (const wanted of [
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--user=65534:65534',
      '--pids-limit=1024',
      '--memory=4096m',
      '--memory-swap=4096m',
      '--log-driver=none',
      '--pull=never',
      // The name servers and the domain of this computer stay out of the container.
      '--dns=127.0.0.1',
      '--dns-search=.',
    ])
      assert.ok(args.includes(wanted), wanted);
    assert.doesNotMatch(
      args.join('\n'),
      /--volume|--mount|^-v|--privileged|unconfined|--device|docker\.sock/m,
    );
  }
  // The text of the maintainer is one argument after the image, so it can never become an option of the engine.
  assert.deepEqual(command.slice(-2), ['project', 'make "x y"']);
  assert.deepEqual(fetch.slice(-2), ['a', 'b c']);
  // A folder that the image declares would otherwise be on the disk of this computer, without a limit.
  const covered = command.filter((text) => text.startsWith('--tmpfs=')).map((text) => text.split(/[=:]/)[1]);
  assert.deepEqual(covered, ['/work', '/tmp', '/data', '/var/lib/x']);
  assert.doesNotMatch(command.join(' '), /http_proxy|proxyHost/i);
});

test('the archive of a project arrives complete, with long names and executable files', async (t) => {
  const long = `${'folder-with-a-long-name/'.repeat(8)}file.txt`;
  const files = { 'a.txt': 'x'.repeat(1000), [long]: 'ü', empty: '' };
  const from = new MemoryTree(
    Object.entries({ ...files, 'run.sh': '#!/bin/sh\n' }).map(([path, text]) => [
      path,
      { bytes: Buffer.from(text), executable: path === 'run.sh' },
    ]),
  );
  const archive: Uint8Array[] = [];
  for await (const chunk of sourceArchive(from, { end: true })) archive.push(chunk);
  const to = tempDir(t);
  // Windows has this program as well. Its list is the same everywhere, the bits on the disk are not.
  const tar = (...args: string[]) => execFileSync('tar', args, { input: Buffer.concat(archive) }).toString();
  assert.match(tar('-tvf', '-'), /^-rwx.* run\.sh\r?$/m);
  tar('-xf', '-', '-C', to);
  for (const [path, text] of Object.entries({ ...files, 'run.sh': '#!/bin/sh\n' })) {
    assert.equal(readFileSync(join(to, path), 'utf8'), text, path);
    if (!NO_MODES) assert.equal((statSync(join(to, path)).mode & 0o111) !== 0, path === 'run.sh', path);
  }
});

test('of a long output the start and the end are kept', () => {
  const output = new Excerpt();
  output.add(Buffer.from('START'));
  for (let count = 0; count < 100; count++) output.add(Buffer.alloc(10_000, 'x'));
  output.add(Buffer.from('END'));
  const text = output.toString();
  assert.ok(text.startsWith('STARTx') && text.endsWith('xEND'));
  assert.ok(text.length < 2 * Excerpt.PART + 100);
  const left_out = Number(/\((\d+) bytes left out\)/.exec(text)?.[1]);
  assert.equal(left_out, 1_000_008 - 2 * Excerpt.PART);
  const short = new Excerpt();
  short.add(Buffer.from('all of it'));
  assert.equal(String(short), 'all of it');
});

test('with own commands the result counts exactly the commands', async () => {
  const long = `make ${'x'.repeat(480)}`;
  const outcome = (run: string, how: 'pass' | 'fail' | 'timeout') =>
    ({ kind: 'test', run, outcome: how, exit_code: null, duration_ms: 1 }) as const;
  const result = await countCommands(
    [outcome(long, 'fail'), outcome('a', 'timeout'), outcome('a', 'timeout'), outcome('b', 'pass')],
    'log',
  );
  assert.deepEqual(
    [result.exit_code, result.passed, result.failed, result.skipped, result.failed_tests],
    [1, 1, 3, 0, [long, 'a', 'a']],
  );
  assert.ok(SuiteResultSchema.safeParse(result).success);
  assert.equal((await countCommands([outcome('b', 'pass')], '')).exit_code, 0);
});

test('the probe fails as soon as one protection is missing', () => {
  const good = {
    uid: 65534,
    gid: 65534,
    interfaces: ['lo'],
    dns_resolved: false,
    connected: [],
    root_write: ['EROFS', 'EROFS'],
    work_write: 'ok',
    tmp_exec: 'EACCES',
    visible_host_paths: [],
    mounts: ['/', '/proc', '/proc/kcore', '/dev/shm', '/work', '/etc/hosts'],
    environment: ['PATH', 'HOME'],
    capabilities: ['0000000000000000'],
    no_new_privs: '1',
    seccomp: '2',
    kernel: '6',
    pids_max: '256',
    memory_max: '1000',
  };
  assert.deepEqual(judgeProbe(good).problems, []);
  for (const change of [
    { interfaces: ['lo', 'eth0'] },
    { dns_resolved: true },
    { connected: ['1.1.1.1:443'] },
    { root_write: ['EROFS', 'ok'] },
    { root_write: ['EACCES'] },
    { uid: 0 },
    { visible_host_paths: ['/home/me'] },
    { mounts: ['/', '/mnt/c/Users/me'] },
    { mounts: ['/', '/etc/ssl'] },
    { mounts: ['/', '/workspace'] },
    { mounts: [] },
    { environment: ['GITHUB_TOKEN'] },
    { capabilities: ['0000000000000001'] },
    { no_new_privs: '0' },
    { seccomp: '0' },
    { pids_max: 'max' },
    { memory_max: null },
    { tmp_exec: 'ok' },
  ])
    assert.equal(judgeProbe({ ...good, ...change }).problems.length, 1, JSON.stringify(change));
});

test('nothing starts with less than a second left, and that says nothing about the project', () => {
  const late = { left_ms: 60_000, deadline: Date.now() + 900 };
  assert.throws(() => nextLimit(late), { code: 'no_time' });
  const { wall_clock_ms, own } = nextLimit({ ...late, deadline: Date.now() + 30_000 });
  assert.ok(own && wall_clock_ms <= 30_000 && wall_clock_ms > 1000);
  assert.deepEqual(nextLimit({ left_ms: 5000, deadline: Date.now() + 30_000 }), {
    wall_clock_ms: 5000,
    own: false,
  });
  assert.ok(startClock({ wall_clock_ms: 30_000 } as Parameters<typeof startClock>[0]).left_ms === Infinity);
});

test('no container is started for a project that names no tests', async () => {
  const files = memory({ 'README.md': 'x' });
  await assert.rejects(new ContainerSandbox().run('docs-only', files, { wall_clock_ms: 1000 }), {
    ...{ code: 'unavailable', message: 'the project names no tests.' },
  });
});

test('the simulated sandbox tells baseline, tests-only and candidate apart and says what it is', async () => {
  const sandbox = createSimulatedSandbox();
  const probe = await sandbox.probe();
  assert.deepEqual([probe.kind, probe.strength], ['simulated', 'none']);
  const run = async (files: Record<string, string>) =>
    (await sandbox.run('node-test', memory(files), { wall_clock_ms: 1000 })).result;
  const regression = { 'test/sum.test.js': REGRESSION_TEST };
  assert.equal((await run(PROJECT)).passed, 1);
  assert.deepEqual((await run({ ...PROJECT, ...regression })).failed_tests, [
    'test/sum.test.js > adds two numbers',
  ]);
  assert.equal((await run({ ...PROJECT, ...regression, 'src/sum.js': FIX })).passed, 2);
});
