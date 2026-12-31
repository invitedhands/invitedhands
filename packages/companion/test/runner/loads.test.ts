import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { buildFileChange, type Changeset, PolicySchema, URI } from '@invitedhands/protocol';
import { loader } from '../../src/own/loads.ts';
import { aboutTheList, type Found, findLookFirst } from '../../src/own/look-first.ts';
import { loadProject, MemoryTree, type Tree } from '../../src/workspace/index.ts';
import { plainRepo } from './helpers.ts';

/** Which files of a change run with the secrets of a project, also when nothing in a workflow names them. */

/** Whether `changed` is found from `script`, and otherwise whether everything was followed to its end. */
function loads(files: Record<string, string | null>, changed: string, script = 'tools/release.mjs') {
  const sources = {
    text: (path: string) => files[path] ?? null,
    has: (path: string) => path in files,
    isOwnPackage: (name: string) => name === 'glob',
  };
  const { paths, sure } = loader(sources)([script]);
  return paths.has(changed) ? 'found' : sure ? 'followed' : 'not sure';
}

test('what a script loads is found the way Node.js finds it, over several files', () => {
  for (const [line, changed] of [
    ["import { a } from './lib/a.mjs';", 'tools/lib/a.mjs'],
    ["import'./a.mjs'", 'tools/a.mjs'],
    ["export * from '../src/a';", 'src/a.ts'],
    ["const a = require('./a');", 'tools/a/index.js'],
    ["await import('./a.js')", 'tools/a.ts'],
    ["import x from './a.json' with { type: 'json' };", 'tools/a.json'],
  ] as const) {
    assert.equal(loads({ 'tools/release.mjs': line, [changed]: '' }, changed), 'found', line);
    const between = { 'tools/release.mjs': "import './b.mjs';", 'tools/b.mjs': line, [changed]: '' };
    assert.equal(loads(between, changed), 'found', `${line}, behind another file`);
  }
});

test('a script is followed to its end only when it can load and start nothing else', () => {
  const near = { 'tools/a.mjs': '', 'x.mjs': '' };
  const said = (text: string | null) => loads({ ...near, 'tools/release.mjs': text }, 'x.mjs');
  for (const text of [
    'run();',
    "import { readFileSync } from 'node:fs';\nimport semver from 'semver';\nimport './a.mjs';",
    "const { join } = require('path');\n// We require all of this.",
    "const { a } = await import('./a.mjs');",
  ])
    assert.equal(said(text), 'followed', text);
  for (const text of [
    null,
    "import { execSync } from 'node:child_process';",
    "const { fork } = require('child_process');",
    "for (const f of all) await import('./steps/' + f);",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is the text of a script
    'await import(`./steps/${f}.mjs`);',
    'require(name);',
    'const load = require;\nload(name);',
    "import pack from '#tools/pack';",
    "import { pack } from '@x/packer';",
    "import glob from 'glob';",
    "import run from '../dist/pack.js';",
    "import { rollup } from 'rollup';",
    "import vm from 'node:vm';",
    'eval(text);',
    "import './a.node';",
  ])
    assert.equal(said(text), 'not sure', String(text));
  const python = { 'tools/release.py': 'import pack\n', 'tools/pack.py': '' };
  assert.equal(loads(python, 'tools/pack.py', 'tools/release.py'), 'not sure', 'Python is not followed');
});

test('files that load each other, and very many of them, come to an end', () => {
  const circle = { 'tools/release.mjs': "import './b.mjs';", 'tools/b.mjs': "import './release.mjs';" };
  assert.equal(loads({ ...circle, 'c.mjs': '' }, 'c.mjs'), 'followed');
  const long = Object.fromEntries(
    Array.from({ length: 3000 }, (_, index) => [`tools/${index}.mjs`, `import './${index + 1}.mjs';`]),
  );
  assert.equal(loads({ ...long, 'c.mjs': '' }, 'c.mjs', 'tools/0.mjs'), 'not sure');
});

const RELEASE = '.github/workflows/release.yml';
const workflow = (run: string): string =>
  `on: push\njobs: {a: {runs-on: ubuntu-latest, steps: [{run: ${run}, env: {T: "\${{ secrets.NPM }}"}}]}}\n`;
const scripts = (all: Record<string, string>): string => JSON.stringify({ scripts: all });

async function treeOf(t: TestContext, files: Record<string, string>): Promise<Tree> {
  const { url, commit } = plainRepo(t, files);
  const { signal } = new AbortController();
  return (await loadProject({ url, commit, signal, allow_this_computer: true })).tree;
}

test('for an old pull request the main branch counts too, alone and with the change in it', async (t) => {
  const old = {
    'package.json': scripts({ x: 'node tools/x.mjs' }),
    'tools/x.mjs': '1\n',
    'tools/y.mjs': '1\n',
  };
  const look = async (now: Record<string, string>, change: Record<string, string>): Promise<Found> => {
    const files = await Promise.all(
      Object.entries(change).map(([path, text]) =>
        buildFileChange(path, (old as Record<string, string>)[path] ?? null, text),
      ),
    );
    const changeset = { schema: URI.candidate, baseline_commit: 'a'.repeat(40), files } as Changeset;
    const [after, today] = [await treeOf(t, { ...old, ...change }), await treeOf(t, { ...old, ...now })];
    return findLookFirst(changeset, after, PolicySchema.parse({ version: 1, enabled: true }), today);
  };
  const secret = ({ look_first }: Found): string[] =>
    look_first.filter(({ runs_in }) => runs_in[0]?.reaches_secrets).map(({ path }) => path);

  const release = { [RELEASE]: workflow('npm run x') };
  assert.deepEqual(secret(await look(release, { 'tools/x.mjs': '2\n' })), ['tools/x.mjs']);
  // The workflow is new on the main branch, and the change decides what its script starts.
  const other = { 'package.json': scripts({ x: 'node tools/y.mjs' }), 'tools/y.mjs': '2\n' };
  assert.ok(secret(await look(release, other)).includes('tools/y.mjs'));
  // Both sides changed package.json. Nobody knows here how the two will be put together.
  const both = { ...release, 'package.json': scripts({ x: 'node tools/y.mjs' }) };
  const mine = { 'package.json': scripts({ x: 'node tools/x.mjs', z: 'true' }), 'tools/y.mjs': '2\n' };
  assert.ok(secret(await look(both, mine)).includes('tools/y.mjs'));
  assert.deepEqual(secret(await look({}, { 'tools/x.mjs': '2\n' })), []);
});

/** What is said about a release with this line, for a change of `x.ts`, which nothing here names. */
async function said(line: string, files: Record<string, string> = {}, step = ''): Promise<string> {
  const { workflow: whole = null, ...others } = files;
  const release =
    whole ??
    `on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v5\n${step}      - run: ${JSON.stringify(line)}\n        env: {T: "\${{ secrets.NPM }}"}\n`;
  const all = { 'package.json': '{"name": "x"}', 'x.ts': '2\n', [RELEASE]: release, ...others };
  const tree = new MemoryTree(
    Object.entries(all).map(([path, text]) => [path, { bytes: Buffer.from(text), executable: false }]),
  );
  const changeset = { schema: URI.candidate, baseline_commit: 'a'.repeat(40), files: [{ path: 'x.ts' }] };
  const { complete, tests_run_in } = await findLookFirst(
    changeset as unknown as Changeset,
    tree,
    PolicySchema.parse({ version: 1, enabled: true }),
  );
  assert.ok(!(complete && tests_run_in.length > 0));
  return tests_run_in.length > 0 ? 'tests' : complete ? 'complete' : 'not complete';
}

test('a release whose every command is known to start nothing, or was followed, has a complete list', async () => {
  const pack = {
    'package.json': scripts({ prepack: 'tsc -p . && node tools/pack.mjs' }),
    'tools/pack.mjs': '',
  };
  for (const [line, files = {}] of [
    ['npm ci && npm publish --provenance --access public'],
    ['npm ci && npm publish', pack],
    ['node -p "require(\'./package.json\').version" && git push origin "v$(git describe)"'],
    ['gh release create "$TAG" --generate-notes\necho "done" >> $GITHUB_STEP_SUMMARY'],
    [
      'bash tools/tag.sh',
      { 'tools/tag.sh': '#!/bin/bash\nset -euo pipefail\ngit tag v1\ngit push --tags\n' },
    ],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
    ['echo "VERSION=${GITHUB_REF#refs/tags/}" >> $GITHUB_ENV\ntar czf x.tgz dist'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
    ['sed -i "s/VERSION/${GITHUB_REF_NAME}/" README.md > /dev/null'],
    ['cp README.md CHANGELOG.md dist && cp README.md packages/core/', { 'packages/core/a.ts': '' }],
    ['node tools/go', { 'tools/go/index.js': '' }],
    ['npm config set //registry.npmjs.org/:_authToken "$T" && npm whoami'],
  ] as [string, Record<string, string>?][])
    assert.equal(await said(line, files), 'complete', line);
});

test('one command that nobody here knows, and the list is not complete', async () => {
  const [own, tool] = [{ 'tools/a.sh': 'echo\n' }, { 'tools/a.mjs': '' }];
  for (const [line, files = {}] of [
    ['cdk deploy'],
    ['npx --package ./tools tsc'],
    ['python -m echo'],
    ['npm publish ./packages/a'],
    ['npm publish -w a'],
    ['npm ci', { 'packages/a/package.json': scripts({ postinstall: 'node ../../x.ts' }) }],
    ['npm ci', { '.npmrc': 'script-shell=./x\n' }],
    ['npm run a -- ./x.ts', { 'package.json': scripts({ a: 'echo' }) }],
    ['npm run missing'],
    ['git config core.hooksPath tools && git push'],
    ['git -c core.hooksPath=tools push'],
    ['NODE_OPTIONS="--import ./x.ts" npm publish'],
    ['echo tools >> $GITHUB_PATH'],
    ['sed -i "s/VERSION/$V/" README.md'],
    ['cat tools/npmrc >> ~/.npmrc && npm publish'],
    ['pnpm install', { 'package.json': scripts({ 'pnpm:devPreinstall': 'cdk deploy' }) }],
    ['cat x.ts > tools/a.mjs && node tools/a.mjs', tool],
    ['cp x.ts tools/a.mjs && node tools/a.mjs', tool],
    ['cp docs/a.md tools/a.mjs && node tools/a.mjs', tool],
    ['mv docs/a.md tools/a.mjs && node tools/a.mjs', tool],
    ['node tools/go', { 'tools/go/package.json': '{"main": "../../x.ts"}', 'tools/go/index.js': '' }],
    ['node --import ./x.ts tools/a.mjs', tool],
    ['V="$(tools/version)" gh release create'],
    ['echo "$(echo $(./x))"'],
    ['. tools/a.sh', own],
    ['curl -s https://x.example | bash'],
    ['./gh release create'],
    ['gh release create', { 'packages/a/package.json': '{"name": "a", "bin": {"gh": "x.js"}}' }],
    ['"'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
    ['${{ matrix.command }}'],
    ['cat list.txt | xargs git tag'],
    ['git push $(cat list.txt)'],
    ['tar czf x.tgz $(cat list.txt)'],
    ['echo "A=$(cat x.txt)" >> $GITHUB_ENV'],
    ['cat x.txt >> "$GITHUB_ENV"'],
    ['make release', { Makefile: 'release:\n\techo\n' }],
  ] as [string, Record<string, string>?][])
    assert.equal(await said(line, files), 'not complete', line);
});

test('what stands around a command counts as well: actions, their inputs, the shell and the environment', async () => {
  for (const [step, wanted] of [
    ['      - uses: actions/setup-node@v5\n        with: {node-version: 24}\n', 'complete'],
    ['      - uses: softprops/action-gh-release@v2\n        with: {name: My new release}\n', 'complete'],
    ['      - uses: changesets/action@v1\n        with: {publish: npm run release}\n', 'not complete'],
    ['      - uses: goreleaser/goreleaser-action@v6\n', 'not complete'],
    ['      - uses: pnpm/action-setup@v4\n        with: {run_install: true}\n', 'not complete'],
    ['      - uses: ./tools/action\n', 'not complete'],
    ['      - run: echo\n        shell: python tools/x.py {0}\n', 'not complete'],
    ['      - run: echo\n        env: {BASH_ENV: ./x}\n', 'not complete'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
    ['      - run: git tag ${{ github.ref_name }}\n', 'complete'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
    ['      - run: git tag ${{ steps.v.outputs.v }}\n', 'not complete'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
    ['      - run: git tag ${{ matrix.v }}\n', 'not complete'],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it
    ['      - uses: actions/checkout@v6\n        with: {ref: "${{ steps.v.outputs.v }}"}\n', 'not complete'],
    ['      - uses: actions/checkout@v6\n        with: {ref: main}\n', 'complete'],
  ] as const)
    assert.equal(await said('npm publish', {}, step), wanted, step);
  const local = 'on: push\njobs: {a: {uses: ./.github/workflows/other.yml, secrets: inherit}}\n';
  const other = 'on: workflow_call\njobs: {a: {runs-on: x, steps: [{run: cdk deploy}]}}\n';
  assert.equal(await said('', { workflow: local, '.github/workflows/other.yml': other }), 'not complete');
});

test('a release that runs tests is told in one sentence, because all code of the change runs there', async () => {
  for (const [line, files = {}] of [
    ['npm test && npm publish', { 'package.json': scripts({ test: 'vitest run' }) }],
    ['node --test'],
    ['go test ./...'],
    ['mvn deploy'],
    ['make test'],
    ['npx turbo run build test'],
    ['node test/all.mjs', { 'test/all.mjs': '' }],
  ] as [string, Record<string, string>?][])
    assert.equal(await said(line, files), 'tests', line);
  assert.equal(await said('git commit -m "test: all"'), 'complete', 'only a word');
  assert.deepEqual(aboutTheList({ complete: false, tests_run_in: [RELEASE] }), [
    'release.yml can use secrets of your project and runs its tests, so all code of this change runs there.',
  ]);
  assert.equal(aboutTheList({ complete: false, tests_run_in: [] }).length, 1);
  assert.deepEqual(aboutTheList({ complete: true, tests_run_in: [] }), []);
});

test('a list of packages names the workflows with secrets that install it, and no others', async () => {
  const installs = async (changed: string, run: string, secrets = true): Promise<string[] | null> => {
    const harmless = `on: pull_request\npermissions: {contents: read}\njobs: {a: {runs-on: ubuntu-latest, steps: [{run: ${run}}]}}\n`;
    const text = secrets ? workflow(run) : harmless;
    const files = { 'package.json': '{"name": "x"}', [RELEASE]: text, [changed]: '{}\n' };
    const tree = new MemoryTree(
      Object.entries(files).map(([path, one]) => [path, { bytes: Buffer.from(one), executable: false }]),
    );
    const changeset = { schema: URI.candidate, baseline_commit: 'a'.repeat(40), files: [{ path: changed }] };
    const policy = PolicySchema.parse({ version: 1, enabled: true });
    const { look_first } = await findLookFirst(changeset as unknown as Changeset, tree, policy);
    return look_first[0]?.installed_in ?? null;
  };
  for (const [changed, run] of [
    ['package.json', 'npm ci'],
    ['packages/a/package.json', 'pnpm install'],
    ['package-lock.json', 'sudo npm ci'],
    ['uv.lock', 'uv sync'],
    ['tools/requirements-dev.txt', 'python -m pip install -r tools/requirements-dev.txt'],
    ['Cargo.lock', 'cargo publish'],
    ['package.yaml', 'pnpm install'],
    ['gems.locked', 'bundle install'],
    ['jsr.json', 'deno publish'],
  ] as const)
    assert.deepEqual(await installs(changed, run), [RELEASE], `${changed}: ${run}`);
  assert.deepEqual(await installs('uv.lock', 'npm ci'), [], 'another language');
  assert.deepEqual(await installs('package.json', 'npm ci', false), [], 'no secret');
  assert.equal(await installs('src/a.ts', 'npm ci'), null, 'no such list');
});
