import assert from 'node:assert/strict';
import { test } from 'node:test';
import { manualDefaults, survey } from '../../src/draft/index.ts';
import { type Files, write } from './projects.ts';

/** What a project says it works on. The projects are made up, and nothing in them is run. */

const found = (t: Parameters<typeof write>[0], files: Files): string[] =>
  survey(write(t, files)).supports.map(({ value, source }) => `${value} (${source.path}:${source.line})`);

test('lowest versions become words, and other ranges stay as they are', (t) => {
  const engines = (node: string): Files => ({
    'package.json': `{\n  "name": "x",\n  "config": { "node": "1" },\n  "engines": {\n    "node": "${node}"\n  }\n}\n`,
  });
  assert.deepEqual(found(t, engines('>=20.0.0')), ['Node.js 20 and newer (package.json:5)']);
  assert.deepEqual(found(t, engines('^18.18 || >=20')), ['Node.js ^18.18 || >=20 (package.json:5)']);
  for (const node of ['*', 'lts', '>=20; rm -rf /', 'latest || VERSION'])
    assert.deepEqual(found(t, engines(node)), []);
});

test('each language says it in its own file', (t) => {
  const cases: [Files, string][] = [
    [
      { 'pyproject.toml': '[project]\nrequires-python = ">=3.9"\n' },
      'Python 3.9 and newer (pyproject.toml:2)',
    ],
    [
      { 'pyproject.toml': '[tool.poetry.dependencies]\npython = "^3.10"\n' },
      'Python ^3.10 (pyproject.toml:2)',
    ],
    [{ 'setup.cfg': '[options]\npython_requires = >=3.8, <4\n' }, 'Python >=3.8, <4 (setup.cfg:2)'],
    [{ 'setup.py': "setup(\n    python_requires='>=3.8',\n)\n" }, 'Python 3.8 and newer (setup.py:2)'],
    [{ 'go.mod': 'module example.com/x\n\ngo 1.21\n' }, 'Go 1.21 and newer (go.mod:3)'],
    [{ 'Cargo.toml': '[package]\nrust-version = "1.70.0"\n' }, 'Rust 1.70 and newer (Cargo.toml:2)'],
    [
      { 'composer.json': '{\n  "require": {\n    "php": ">=8.1"\n  }\n}\n' },
      'PHP 8.1 and newer (composer.json:3)',
    ],
  ];
  for (const [files, expected] of cases) assert.deepEqual(found(t, files), [expected]);
});

test('browsers are taken from either place', (t) => {
  assert.deepEqual(found(t, { '.browserslistrc': '# ours\nlast 2 versions\nnot dead # really\n' }), [
    'Browsers: last 2 versions, not dead (.browserslistrc:2)',
  ]);
  assert.deepEqual(found(t, { 'package.json': '{\n  "browserslist": ["> 0.5%", "not dead"]\n}\n' }), [
    'Browsers: > 0.5%, not dead (package.json:2)',
  ]);
});

const workflow = (os: string, run = 'go test ./...'): Files => ({
  'main.go': 'package main\n',
  '.github/workflows/ci.yml': `on: [push]\njobs:\n  test:\n    strategy:\n      matrix:\n        os: ${os}\n    runs-on: \${{ matrix.os }}\n    steps:\n      - run: ${run}\n`,
});

test('systems count only when the tests run on several of them', (t) => {
  assert.deepEqual(found(t, workflow('[ubuntu-latest, windows-latest, macos-14]')), [
    'Linux, Windows and macOS (.github/workflows/ci.yml:6)',
  ]);
  assert.deepEqual(found(t, workflow('[ubuntu-latest, ubuntu-22.04]')), []);
  assert.deepEqual(found(t, workflow('[ubuntu-latest] # windows-latest is broken')), []);
  assert.deepEqual(found(t, workflow('[ubuntu-latest, windows-latest]', './release.sh')), []);
  assert.deepEqual(
    found(t, workflow('[ubuntu-latest, windows-latest]', '|\n          go test \\\n            ./...')),
    ['Linux and Windows (.github/workflows/ci.yml:6)'],
  );
});

test('a job that only builds does not say where the tests pass', (t) => {
  const jobs = (...all: [name: string, system: string, run: string][]): Files => ({
    'main.go': 'package main\n',
    '.github/workflows/ci.yml': `on: [push]\njobs:\n${all
      .map(([name, system, run]) => `  ${name}:\n    runs-on: ${system}\n    steps:\n      - run: ${run}\n`)
      .join('\n')}env:\n  OTHER: macos-14\n`,
  });
  const test: [string, string, string] = ['test', 'ubuntu-latest', 'go test ./...'];
  assert.deepEqual(found(t, jobs(test, ['build', 'windows-latest', './release.sh'])), []);
  assert.deepEqual(found(t, jobs(['build', 'windows-latest', './release.sh'], test)), []);
  assert.deepEqual(found(t, jobs(test, ['test-windows', 'windows-2025', 'go test ./...'])), [
    'Linux and Windows (.github/workflows/ci.yml:9)',
  ]);
});

test('a threat model is found by its name, and not in examples or when it is empty', (t) => {
  const model = (files: Files): string | null => survey(write(t, files)).threat_model;
  assert.equal(model({ 'docs/security/threat-model.md': '# Threats\n' }), 'docs/security/threat-model.md');
  assert.equal(model({ 'THREAT_MODEL.md': 'x\n', 'docs/threat-model.md': 'y\n' }), 'THREAT_MODEL.md');
  assert.equal(model({ 'examples/threat-model.md': 'x\n', 'docs/threat-model.md': '\n' }), null);
});

test('whoever fills in everything by hand finds both in the draft, with the place', (t) => {
  const root = write(t, { 'go.mod': 'module example.com/x\n\ngo 1.21\n', 'docs/threat-model.md': '# T\n' });
  const draft = manualDefaults(survey(root));
  assert.deepEqual(draft['about.supports'], [
    {
      ...{ value: 'Go 1.21 and newer', by: 'files', reason: null },
      source: { path: 'go.mod', line: 3, quote: 'go 1.21' },
    },
  ]);
  assert.equal(draft['about.threat_model']?.[0]?.value, 'docs/threat-model.md');
});
