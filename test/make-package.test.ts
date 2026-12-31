import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { PRODUCT } from '@invitedhands/protocol';
import { programPaths } from '../packages/companion/src/platform/index.ts';
import { startsWell } from '../packages/companion/src/program/trial.ts';
import { linkFolder } from '../packages/companion/test/system.ts';
import { type Files, fingerprint, listOf, makePackage } from '../tools/make-package/build.ts';
import { ROOT, readSource } from '../tools/make-package/read.ts';

/** The package for npm, made here and tried from a temporary folder. Nothing is published, and npm takes no part. */

const run = async (args: string[], env: Record<string, string> = {}): Promise<string> => {
  const options = { cwd: ROOT, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...env } };
  return (await promisify(execFile)(process.execPath, args, options)).stdout;
};

const folder = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'make-package-'));
const place = path.join(folder, 'node_modules', 'made');
let made: Files;
before(async () => {
  const source = readSource();
  made = makePackage(source);
  // The second time from a copy, in a process of its own and through the command.
  const copy = path.join(folder, 'source');
  for (const [name, bytes] of source) {
    mkdirSync(path.dirname(path.join(copy, name)), { recursive: true });
    writeFileSync(path.join(copy, name), bytes);
  }
  mkdirSync(path.dirname(place));
  await run(['tools/make-package.mjs', place, copy]);
  // What npm would install next to it, and nothing else: none of our own packages can be found by its name there.
  for (const name of ['zod', 'yaml'])
    linkFolder(path.join(ROOT, 'node_modules', name), path.join(path.dirname(place), name));
});
after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10 }));

test('the same source gives the same bytes, and a list that anybody can check', () => {
  const list = listOf(made);
  assert.equal(readFileSync(`${place}.sha256`, 'utf8'), list);
  assert.match(list, /^(?:[0-9a-f]{64} {2}[\w./-]+\n)+$/);
  for (const [name, bytes] of made)
    assert.deepEqual(readFileSync(path.join(place, name)), Buffer.from(bytes));
});

test('npm runs nothing of it, and the two libraries are fixed with their fingerprints', () => {
  const read = (name: string) => JSON.parse(new TextDecoder().decode(made.get(name)));
  const about = read('package.json');
  assert.deepEqual(Object.keys(about).sort(), [
    ...['bin', 'dependencies', 'description', 'engines', 'license', 'name', 'repository', 'type', 'version'],
  ]);
  assert.equal(about.repository.url, `git+${PRODUCT.home}.git`);
  assert.deepEqual(Object.keys(about.dependencies), ['yaml', 'zod']);
  const { packages } = read('npm-shrinkwrap.json');
  assert.deepEqual(Object.keys(packages), ['', 'node_modules/yaml', 'node_modules/zod']);
  for (const [name, version] of Object.entries(about.dependencies)) {
    assert.match(String(version), /^\d+\.\d+\.\d+$/);
    const library = packages[`node_modules/${name}`];
    assert.equal(library.version, version);
    assert.match(library.integrity, /^sha512-/);
    assert.equal(library.hasInstallScript, undefined);
  }
});

test('the program stays small, because every start reads most of it on the computer of a volunteer', () => {
  const megabytes = [...made.values()].reduce((sum, bytes) => sum + bytes.length, 0) / 1024 ** 2;
  // 3.6 on 29 December 2026. A start then needed less than a second of a slow processor, and an open conversation 100 MB
  // of memory. Before you raise this, measure both again, and look at the table in `docs/guides/supporters.md`.
  assert.ok(megabytes < 4.5, `${megabytes.toFixed(1)} MB`);
});

test('it is a plugin of Claude Code as well, with the same version, and starts from its own folder', () => {
  const read = (name: string) => JSON.parse(new TextDecoder().decode(made.get(name)));
  const { version, bin } = read('package.json');
  assert.equal(read('.claude-plugin/plugin.json').version, version);
  assert.deepEqual(Object.values(bin), ['companion/start.mjs']);
  const [server] = Object.values(read('.mcp.json').mcpServers) as {
    command: string;
    args: string[];
    env: object;
  }[];
  const { command, args, env } = server!;
  assert.deepEqual([command, args.length, args[1]], ['node', 2, 'mcp']);
  // A project can hand on `NODE_OPTIONS`, and that would load its own code into our program.
  // On Windows, `NoDefaultCurrentDirectoryInExePath` keeps child launches out of the project folder.
  assert.deepEqual(env, { NODE_OPTIONS: '', NoDefaultCurrentDirectoryInExePath: '1' });
  const [{ hooks }] = read('hooks/hooks.json').hooks.PostToolUse as [{ hooks: { args: string[] }[] }];
  const inPlugin = (named: string): string | undefined => /^\$\{CLAUDE_PLUGIN_ROOT\}\/(.+)$/.exec(named)?.[1];
  assert.equal(inPlugin(args[0]!), 'companion/start.mjs');
  for (const named of hooks.flatMap((hook) => hook.args)) assert.ok(made.has(inPlugin(named)!), named);
});

test('the marketplace names this package with one version, which is never newer than the source', () => {
  const { plugins } = JSON.parse(readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  const about = JSON.parse(new TextDecoder().decode(made.get('package.json')));
  const plugin = JSON.parse(new TextDecoder().decode(made.get('.claude-plugin/plugin.json')));
  assert.equal(plugins.length, 1);
  const [{ name, source }] = plugins;
  assert.equal(name, plugin.name);
  assert.deepEqual(Object.keys(source).sort(), ['package', 'source', 'version']);
  assert.deepEqual([source.source, source.package], ['npm', about.name]);
  assert.match(source.version, /^\d+\.\d+\.\d+$/);
  assert.ok(source.version.localeCompare(about.version, 'en', { numeric: true }) <= 0);
});

test('it holds only what the program needs, and every file finds the others', async () => {
  const names = [...made.keys()];
  const others = names.filter((name) => !name.endsWith('.js'));
  assert.deepEqual(others, [
    ...['.claude-plugin/plugin.json', '.mcp.json', 'LICENSE', 'NOTICE', 'README.md'],
    ...['command.sh', 'node-guest.mjs', 'prepare.sh', 'python_guest.py', 'registry-proxy.mjs'].map(
      (name) => `companion/sandbox/guest/${name}`,
    ),
    ...['companion/start.mjs', 'hooks/hooks.json', 'npm-shrinkwrap.json', 'package.json'],
    'scripts/after-install.mjs',
    'scripts/at-start.mjs',
    'scripts/files.mjs',
    ...['offer-help', 'remove', 'set-up-project', 'setup', 'start', 'status', 'stop'].map(
      (name) => `skills/${name}/SKILL.md`,
    ),
  ]);
  assert.ok(!names.some((name) => /fake|\.test\./.test(name)), 'nothing that only tests need');
  // Node itself says what each file asks for. The parser that makes the package takes no part in that.
  const asks = `
    const { readFileSync } = await import('node:fs');
    const { SourceTextModule } = await import('node:vm');
    const wanted = JSON.parse(readFileSync(process.argv[1], 'utf8')).map((file) => {
      const { moduleRequests } = new SourceTextModule(readFileSync(file, 'utf8').replace(/^#!.*/, ''));
      return moduleRequests.map(({ specifier }) => specifier);
    });
    console.log(JSON.stringify(wanted));`;
  const code = names.filter((name) => name.endsWith('.js'));
  const listFile = path.join(folder, 'files.json');
  writeFileSync(listFile, JSON.stringify(code.map((name) => path.join(place, name))));
  const flags = ['--no-warnings', '--experimental-vm-modules', '--input-type=module'];
  const wanted = JSON.parse(await run([...flags, '-e', asks, listFile])) as string[][];
  const found = new Set<string>();
  for (const [index, name] of code.entries())
    for (const asked of wanted[index]!) {
      if (asked === 'yaml' || /^zod(?:\/|$)/.test(asked)) continue;
      if (asked.startsWith('node:')) assert.ok(isBuiltin(asked), `${name}: ${asked}`);
      else found.add(path.posix.join(path.posix.dirname(name), asked)) && assert.match(asked, /^\.{1,2}\//);
    }
  for (const name of found) assert.ok(made.has(name), name);
  assert.ok(found.size > 200, 'control');
});

test('the packed program works like the one in the source', async () => {
  const at = (name: string): string => JSON.stringify(pathToFileURL(path.join(place, name)).href);
  const inside = `
    const { standardRecipeDigest } = await import(${at('companion/runner/recipe.js')});
    const { startFunctions } = await import(${at('companion/runner/functions/start.js')});
    const { MemoryTree } = await import(${at('companion/workspace/tree.js')});
    const running = await startFunctions(
      { project: new MemoryTree([]), text: 'x', marker: 'a'.repeat(32), private_words: { email: null, folders: [] },
        about: { kind: 'question', form: {} } },
      { home: process.argv[1], timeout_ms: 20000, signal: new AbortController().signal },
    );
    console.log(JSON.stringify([await standardRecipeDigest(), new URL(running.url).hostname, (await running.close()).state]));`;
  const home = path.join(folder, 'home');
  mkdirSync(home);
  const { standardRecipeDigest } = await import('../packages/companion/src/runner/recipe.ts');
  const [digest, host, state] = JSON.parse(await run(['--input-type=module', '-e', inside, home]));
  assert.equal(digest, await standardRecipeDigest(), 'so its results count like those of the source');
  assert.deepEqual([host, state], ['127.0.0.1', 'open'], 'its process answered, and nothing was handed in');
});

test('the packed program puts itself where the timer finds it, with its libraries, and starts from there', async () => {
  const at = (name: string): string => JSON.stringify(pathToFileURL(path.join(place, name)).href);
  const home = path.join(folder, 'other home');
  const inside = `
    const { ownFolder, readOwn } = await import(${at('companion/program/own.js')});
    const { ProgramPlace, settle } = await import(${at('companion/program/place.js')});
    const { programPaths } = await import(${at('companion/platform/index.js')});
    const place = new ProgramPlace(programPaths(process.platform, process.argv[1]));
    await settle(place, readOwn(ownFolder()));
    console.log(JSON.stringify([place.paths.folder, place.current]));`;
  const [where, which] = JSON.parse(await run(['--input-type=module', '-e', inside, home]));
  const { version } = JSON.parse(new TextDecoder().decode(made.get('package.json')));
  assert.deepEqual(which, { version, commit: null, package: fingerprint(made), before: null });
  for (const [name, content] of made)
    assert.deepEqual(readFileSync(path.join(where, version, name)), Buffer.from(content), name);
  const source = readFileSync(path.join(where, 'start.mjs'), 'utf8');
  assert.equal(source.split('userInfo().homedir').length, 2, 'control: it asks the account once');
  writeFileSync(
    path.join(where, 'start.mjs'),
    source.replace('userInfo().homedir', () => JSON.stringify(home)),
  );
  // Nothing of the first package may be needed any more.
  const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: '', XDG_STATE_HOME: '', LOCALAPPDATA: '' };
  renameSync(place, `${place}-gone`);
  try {
    assert.match(await run([path.join(where, 'start.mjs'), '--help'], env), /invitedhands setup/);
  } finally {
    renameSync(`${place}-gone`, place);
  }
});

test('before a new version counts, it is started in both ways, and only one that works passes', async () => {
  const { version } = JSON.parse(new TextDecoder().decode(made.get('package.json')));
  const home = path.join(folder, 'home of the trial');
  const program = programPaths(process.platform, home);
  // The start asks the account for the home folder, so this one question gets another answer here. And the program has
  // keys, because only then does it look for the next version.
  const changes: Record<string, [string | RegExp, string]> = {
    'companion/start.mjs': ['userInfo().homedir', JSON.stringify(home)],
    'protocol/publisher-keys.js': [/(?<=PUBLISHER_KEYS +)=[^;]+/, "= { daily: 'x', paper: 'y' }"],
  };
  const write = (to: string, number: string): void => {
    for (const [name, content] of made) {
      const file = path.join(program.folder, to, name);
      const [from, by] = changes[name] ?? ['', ''];
      const text = new TextDecoder().decode(content);
      const changed = text.replace(from, () => by);
      assert.equal(changed !== text, name in changes, `control: ${name}`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, changed);
    }
    const about = path.join(program.folder, to, 'package.json');
    writeFileSync(about, JSON.stringify({ ...JSON.parse(readFileSync(about, 'utf8')), version: number }));
  };
  write('0.0.1', '0.0.1');
  write('new', version);
  linkFolder(path.dirname(place), path.join(home, 'node_modules'));
  writeFileSync(program.which, JSON.stringify({ version: '0.0.1' }));
  const fresh = path.join(program.folder, 'new');
  const names = readdirSync(fresh);
  assert.equal(await startsWell(fresh, version), true);
  assert.deepEqual(readdirSync(fresh), names, 'nothing of the trial stays');
  assert.equal(await startsWell(fresh, '99.0.0'), false, 'it says another version');

  const cases: [why: string, name: string, change: (text: string) => string][] = [
    ['the program itself', 'companion/cli.js', () => "throw new Error('broken');"],
    ['the start', 'companion/start.mjs', (text) => text.replace("'node:os'", "'node:nothing'")],
    // Next to its version it works. Only the timer needs this folder.
    ['the start, for the timer', 'companion/start.mjs', (text) => text.replaceAll("'program'", "'other'")],
    ['what fetches the next version', 'companion/program/update.js', () => 'export const readList = ;'],
    ['a newer Node.js', 'package.json', (text) => text.replace(/>=[\d.]+/, '>=99.0.0')],
  ];
  for (const [why, name, change] of cases) {
    const file = path.join(fresh, name);
    const before = readFileSync(file, 'utf8');
    assert.notEqual(change(before), before, `control: ${why}`);
    writeFileSync(file, change(before));
    assert.equal(await startsWell(fresh, version), false, why);
    writeFileSync(file, before);
  }
});

// All tests that start the real program can run with `PACKED_CLI`. These two start it in different ways.
test('the packed program passes tests that start the real program', async () => {
  const names = [
    'the real program sets up, reports, pauses and removes itself in a temporary home',
    'a host can discover the server, list its tools and call one, through the real program',
  ];
  const said = await run(
    [
      ...['--test', '--test-reporter=tap', ...names.map((name) => `--test-name-pattern=^${name}$`)],
      ...['commands', 'mcp'].map((name) => `packages/companion/test/cli/${name}.test.ts`),
    ],
    { PACKED_CLI: path.join(place, 'companion/start.mjs') },
  );
  for (const name of names) assert.match(said, new RegExp(`^ *ok \\d+ - ${name}$`, 'm'));
});

// ---------------------------------------------------------------- made-up source

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const manifest = (name: string, more: object = {}): string =>
  JSON.stringify({ name: `@made-up/${name}`, version: '1.0.0', description: 'x', ...more });
const SOURCE: Record<string, string> = {
  ...{ LICENSE: 'x', NOTICE: 'x', 'README.md': 'x', 'package.json': '{"engines":{"node":">=24"}}' },
  'package-lock.json': JSON.stringify({
    lockfileVersion: 3,
    packages: { 'node_modules/yaml': { version: '2.0.0', integrity: 'sha512-x' } },
  }),
  'packages/github/package.json': manifest('github', { exports: {} }),
  'packages/interop/package.json': manifest('interop', { exports: {} }),
  'packages/protocol/package.json': manifest('protocol', { exports: { '.': './src/index.ts' } }),
  'packages/protocol/src/index.ts': 'export const one: number = 1;\n',
  'packages/companion/package.json': manifest('companion', {
    ...{ bin: { made: './src/cli.ts' }, exports: {}, dependencies: { yaml: '2.0.0' } },
    ...{ scripts: { postinstall: 'node evil.js' }, devDependencies: { evil: '1.0.0' } },
  }),
  'packages/companion/src/flow/a.ts': '',
  'packages/companion/src/flow/unused.ts': '',
  'packages/companion/src/flow/unused.test.ts': '',
};
const makeWith = (cli: string, more: Record<string, string> = {}): Map<string, string> => {
  const files = { ...SOURCE, 'packages/companion/src/cli.ts': cli, ...more };
  const result = makePackage(new Map(Object.entries(files).map(([name, text]) => [name, bytes(text)])));
  return new Map([...result].map(([name, content]) => [name, new TextDecoder().decode(content)]));
};

test('only the code changes its names, and a text or a comment that looks like code stays', () => {
  const lines = [
    '#!/usr/bin/env node',
    "import { one } from '@made-up/protocol';",
    "import 'node:fs'; import './flow/a.ts'; export * from \"./flow/a.ts\"",
    "const all: string[] = [await import('./flow/a.ts'), import.meta.resolve('./flow/a.ts')];",
    "// import './flow/a.ts'; and import('./flow/b.ts')",
    "const text = `import './flow/a.ts'; import('./flow/b.ts')`;",
    "const other = \"import('./flow/b.ts') from './flow/b.ts'\";",
    "const apart = 'it comes from ', [next] = [', and goes'];",
    "const rule = /from '.\\/a.ts'/, mine = { from: './b' };",
  ];
  const made = makeWith(lines.join('\n'));
  assert.deepEqual(
    [...made.keys()].filter((name) => name.endsWith('.js')),
    [...['companion/cli.js', 'companion/flow/a.js', 'protocol/index.js']],
  );
  assert.deepEqual(made.get('companion/cli.js')!.split('\n'), [
    lines[0],
    "import { one } from '../protocol/index.js';",
    "import 'node:fs'; import './flow/a.js'; export * from \"./flow/a.js\"",
    "const all           = [await import('./flow/a.js'), import.meta.resolve('./flow/a.js')];",
    ...lines.slice(4),
  ]);
  assert.doesNotMatch(made.get('package.json')!, /evil|scripts/);
});

test('what could not be found later, or was not named before, stops it', () => {
  for (const [cli, why] of [
    ["import './none.ts';", /none\.ts is missing/],
    ["import '../../../outside.ts';", /outside\.ts is missing/],
    ["import evil from 'evil';", /src\/cli\.ts:1: "evil" is not in the dependencies/],
    ["import '@made-up/protocol/secret';", /offers no "\/secret"/],
    [
      "const x = new URL('./flow/a.ts', import.meta.url);",
      /names '\.\/flow\/a\.ts'\. Use import\.meta\.resolve/,
    ],
    ["const x = find('@made-up/protocol');", /names '@made-up\/protocol'/],
    ["import(/* x */ './flow/a.ts');", /names '\.\/flow\/a\.ts'/],
    ["import 'yaml';\r\n", /line endings of Windows/],
    ['enum A { B }', /not supported/],
  ] as const)
    assert.throws(() => makeWith(cli), why, cli);
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: { 'node_modules/yaml': { version: '2.0.1' } },
  });
  assert.throws(() => makeWith("import 'yaml';", { 'package-lock.json': lock }), /no fingerprint for yaml/);
});

test('a file that would take the place of another one, or that nobody expects, stops it', () => {
  const at = (name: string): string => `packages/companion/src/${name}`;
  const cli = "import './flow/a.ts';";
  for (const [name, why] of [
    ...[
      'flow/a.js',
      'flow/A.js',
      'flow/a.mjs',
      'flow/a.ts.json',
      'package.json',
      'other.sh',
      'flow/.a.ts',
    ].map((name) => [at(name), /has no place in the package/] as const),
    [
      at('flow/A.ts'),
      /flow\/A\.ts would take the place of .*flow\/a\.ts|flow\/a\.ts would take .*flow\/A\.ts/,
    ],
    [at('FLOW/a.ts'), /would take the place of/],
    [at('node_modules/yaml/index.ts'), /no place/],
    [at('flow/Node_Modules/yaml/index.ts'), /no place/],
    ['packages/protocol/src/node_modules/yaml/package.json', /no place/],
    ['packages/plugins/claude-code/companion/cli.js', /no place/],
    ['packages/plugins/claude-code/package.json', /no place/],
    ['packages/plugins/claude-code/.npmrc', /no place/],
    ['packages/plugins/claude-code/hooks/other.json', /no place/],
  ] as const)
    assert.throws(() => makeWith(cli, { [name]: '{}' }), why, name);
  assert.ok(
    makeWith(cli, { [at('sandbox/guest/new-one.sh')]: 'true\n' }).has('companion/sandbox/guest/new-one.sh'),
  );
});

test('the version of the plugin is the one of the package, whatever its file says', () => {
  const plugin = 'packages/plugins/claude-code/.claude-plugin/plugin.json';
  const made = makeWith('', { [plugin]: '{"name":"x","version":"9.9.9"}' });
  assert.deepEqual(JSON.parse(made.get('.claude-plugin/plugin.json')!), { name: 'x', version: '1.0.0' });
});

test('a link in the source is refused, so nothing from outside gets into the package', {
  skip: process.platform === 'win32',
}, (t) => {
  const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'linked-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'source', 'packages', 'companion', 'src');
  const outside = path.join(root, 'outside');
  mkdirSync(src, { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'start.mjs'), 'outside\n');
  symlinkSync(path.join(outside, 'start.mjs'), path.join(src, 'start.mjs'));
  assert.throws(() => readSource(path.join(root, 'source')), /start\.mjs is a link/);

  // The same when a folder above the file is the link.
  rmSync(src, { recursive: true });
  symlinkSync(outside, src);
  writeFileSync(path.join(root, 'source', 'package.json'), '{}');
  const read = (): string[] => {
    try {
      return [...readSource(path.join(root, 'source')).keys()];
    } catch (error) {
      assert.match((error as Error).message, /is a link or lies behind one/);
      return [];
    }
  };
  assert.ok(!read().some((name) => name.startsWith('packages/companion/src/')));
});

test('a hard link in the source is refused as well', (t) => {
  const root = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'hard-linked-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'source', 'packages', 'companion', 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(path.join(root, 'outside'), 'outside\n');
  linkSync(path.join(root, 'outside'), path.join(src, 'start.mjs'));
  assert.throws(() => readSource(path.join(root, 'source')), /start\.mjs is a hard link/);
});
