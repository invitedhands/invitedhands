import assert from 'node:assert/strict';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { checkPath, parsePolicy } from '@invitedhands/protocol';
import { Folder } from '../../src/discovery/folder.ts';
import { filesBehind, protectedIn } from '../../src/draft/behind.ts';
import { ProjectFiles } from '../../src/draft/files.ts';
import {
  type CommandStage,
  checkDraft,
  commandProblem,
  manualDefaults,
  type PolicyDraft,
  ProjectCommands,
  policyFile,
  survey,
  withProtectedScripts,
  withSetting,
} from '../../src/draft/index.ts';
import { linkFile, linkFolder } from '../system.ts';
import { type Files, NPM, write } from './projects.ts';

const scripts = (named: Record<string, string>): string => JSON.stringify({ scripts: named }, null, 2);

/** The files behind a command, each with the place that names it. */
function behind(t: TestContext, files: Files, run: string, stage: CommandStage = 'checks'): string[] {
  const project = new ProjectCommands(new ProjectFiles(new Folder(write(t, files))));
  return filesBehind(run, stage, project).map(
    ({ path: file, source }) => `${file} ${source ? `${source.path}:${source.line}` : 'the command'}`,
  );
}

const paths = (draft: PolicyDraft): string[] =>
  (draft['changes.protected_paths'] ?? []).map(({ value }) => value);

const steps = (...runs: string[]): string =>
  `jobs:\n  a:\n    steps:\n${runs.map((run) => `      - run: ${run}\n`).join('')}`;

test('a script behind an npm script is found, with the line that names it', (t) => {
  const files = {
    'package.json': scripts({
      prelint: 'node tools/first',
      lint: 'node tools/lint.mjs && eslint -c config/rules.js src',
      all: 'npm run lint',
      shell: 'sh -c "node tools/lint.mjs"',
    }),
    'tools/first.js': '',
    'tools/lint.mjs': '',
    'config/rules.js': '',
    'src/index.js': '',
  };
  const found = [
    'tools/first.js package.json:3',
    'tools/lint.mjs package.json:4',
    'config/rules.js package.json:4',
  ];
  assert.deepEqual(behind(t, files, 'npm run lint'), found);
  assert.deepEqual(behind(t, files, 'npm run all'), found);
  assert.deepEqual(behind(t, files, 'npm run shell'), ['tools/lint.mjs package.json:4']);
});

test('Makefile, shell script, Justfile and composer.json are followed to the file at the end', (t) => {
  const files = {
    Makefile: 'lint: style\n\t@./scripts/lint\nstyle:\n\tbash -eo pipefail scripts/style.sh\n',
    'scripts/lint':
      '#!/usr/bin/env bash\ncd "$(dirname "$0")/.."\npython3 "$ROOT/tools/check.py"\ncd web\nnode own.js\n',
    'scripts/style.sh': 'python -m tools.style\n',
    'tools/check.py': '',
    'tools/style.py': '',
    'web/own.js': '',
    justfile:
      'set shell := ["bash", "-c"]\n\nlint target="all": deps\n  node tools/just.js {{target}}\ndeps:\n  ./scripts/lint\n',
    'tools/just.js': '',
    'composer.json': scripts({ lint: '@php tools/lint.php', check: '@lint' }),
    'tools/lint.php': '',
  };
  const script = ['scripts/lint Makefile:2', 'tools/check.py scripts/lint:3', 'web/own.js scripts/lint:5'];
  assert.deepEqual(behind(t, files, 'make lint'), [
    ...['scripts/style.sh Makefile:4', 'tools/style.py scripts/style.sh:1'],
    ...script,
  ]);
  assert.deepEqual(behind(t, files, 'just lint'), [
    ...['scripts/lint justfile:6', 'tools/check.py scripts/lint:3', 'web/own.js scripts/lint:5'],
    'tools/just.js justfile:4',
  ]);
  assert.deepEqual(behind(t, files, 'composer check'), ['tools/lint.php composer.json:3']);
});

test('a script finds its neighbours, and a folder that only the shell knows is taken for the top one', (t) => {
  const files = {
    'scripts/all.sh': 'node "$(dirname "$0")/own.js"\ncd "$ROOT"\nnpm run inner\n',
    'scripts/own.js': '',
    'package.json': scripts({ inner: 'node tools/inner.js' }),
    'tools/inner.js': '',
  };
  assert.deepEqual(behind(t, files, 'scripts/all.sh'), [
    'scripts/own.js scripts/all.sh:1',
    'tools/inner.js package.json:3',
  ]);
});

test('a file that the command names itself is left to the protocol, which protects it in every project', (t) => {
  const files = { 'tools/check.js': '', 'tools/check.py': '', 'lint.sh': 'node tools/check.js\n' };
  assert.deepEqual(behind(t, files, 'node tools/check.js'), []);
  assert.deepEqual(behind(t, files, './lint.sh'), ['tools/check.js lint.sh:1']);
  assert.deepEqual(behind(t, files, './lint.sh && uv run python tools/check.py'), [
    'tools/check.js lint.sh:1',
  ]);
  for (const command of ['node tools/check', 'uv run python tools/check.py', 'python -m tools.check'])
    assert.deepEqual(behind(t, files, command), [], command);
});

test('only what is run counts, and new tests stay possible', (t) => {
  const files = {
    'package.json': scripts({
      lint: 'eslint src/index.js && ruff check --config ruff.toml .',
      test: 'node --test test/a.test.js && bash test/run.sh',
    }),
    'src/index.js': '',
    'ruff.toml': '',
    'test/a.test.js': '',
    'test/run.sh': '',
    'packages/a/package.json': JSON.stringify({ name: 'a', scripts: { test: 'node --test' } }),
  };
  assert.deepEqual(behind(t, files, 'npm run lint'), []);
  assert.deepEqual(behind(t, files, 'npm test', 'tests'), ['test/run.sh package.json:4']);
  assert.deepEqual(behind(t, files, 'cd packages/a && npm test', 'tests'), []);
  assert.deepEqual(behind(t, files, 'npm test --workspace=a', 'tests'), []);
  // A folder that is not there can be a copy of the project that a workflow made.
  assert.deepEqual(behind(t, files, 'cd copy && npm test', 'tests'), ['test/run.sh package.json:4']);
});

test('npm ci fetches packages, even when a script is called ci', (t) => {
  const files = {
    'package.json': scripts({ ci: 'docker build . && node tools/ci.js', postinstall: 'node tools/patch.js' }),
    'tools/ci.js': '',
    'tools/patch.js': '',
  };
  const project = new ProjectCommands(new ProjectFiles(new Folder(write(t, files))));
  assert.equal(commandProblem('npm ci', 'prepare', project), null);
  assert.match(commandProblem('npm run ci', 'checks', project)!, /Docker/);
  assert.deepEqual(behind(t, files, 'npm ci', 'prepare'), ['tools/patch.js package.json:4']);
  assert.deepEqual(behind(t, files, 'npm ci --ignore-scripts', 'prepare'), []);
  assert.equal(commandProblem('bun test', 'tests', project), null);
});

test('the scripts that a package manager starts by itself before it packs or publishes are found', (t) => {
  const names = ['preversion', 'prepublishOnly', 'prepack', 'prepare', 'postpack', 'postpublish', 'other'];
  const files = {
    'package.json': scripts(Object.fromEntries(names.map((name) => [name, `node tools/${name}.js`]))),
    ...Object.fromEntries(names.map((name) => [`tools/${name}.js`, ''])),
  };
  const all = names.slice(0, -1);
  const pack = ['prepack', 'prepare', 'postpack'];
  for (const [command, wanted] of [
    ['npm publish --provenance', all],
    ['pnpm publish --no-git-checks', all],
    ['yarn npm publish', all],
    ['npx changeset publish', all],
    ['npx semantic-release', all],
    ['npm pack', pack],
    ['bun pm pack', pack],
    ['npm version patch', ['preversion']],
    ['npx changeset status', []],
    ['npm publish --ignore-scripts', []],
  ] as const) {
    const found = behind(t, files, command, 'checks').map((line) => /tools\/(\w+)\.js/.exec(line)?.[1]);
    assert.deepEqual(found.sort(), [...wanted].sort(), command);
  }
});

test('a script is read as what its first line says', (t) => {
  const project = new ProjectCommands(
    new ProjectFiles(
      new Folder(
        write(t, {
          'scripts/lint': '#!/bin/sh\ndocker run x\n',
          'scripts/check.py': '#!/usr/bin/env python3\ndocker = 1\ngit = 2\n',
        }),
      ),
    ),
  );
  assert.match(commandProblem('scripts/lint', 'checks', project)!, /Docker/);
  assert.match(commandProblem('bash scripts/lint', 'checks', project)!, /Docker/);
  assert.equal(commandProblem('./scripts/check.py', 'checks', project), null);
  assert.match(commandProblem('bash scripts/nothing', 'checks', project)!, /could not be read/);
});

test('starting values protect the scripts of the chosen commands, and the file says why', async (t) => {
  const root = write(t, {
    ...NPM,
    'package.json': scripts({
      test: 'node tools/run-tests',
      lint: 'node tools/lint.mjs',
      old: 'node tools/old.js',
    }),
    'tools/run-tests.js': '',
    'tools/lint.mjs': '',
    'tools/old.js': '',
    '.github/workflows/ci.yml': steps('npm test', 'npm run lint'),
  });
  const draft = manualDefaults(survey(root));
  assert.deepEqual(paths(draft), ['tools/run-tests.js', 'tools/lint.mjs']);
  const text = policyFile(draft);
  assert.ok(
    text.includes('# A change to this file could make "npm run lint" always succeed (package.json:4)'),
  );

  const parsed = await parsePolicy(text);
  assert.ok(parsed.ok);
  const verdict = checkPath(parsed.policy, 'tools/lint.mjs');
  assert.ok(!verdict.allowed && verdict.rule === 'policy');
  assert.ok(checkPath(parsed.policy, 'tools/old.js').allowed);
});

test('commands of an assistant bring their scripts along, and what they name is not repeated', (t) => {
  const root = write(t, {
    'package.json': scripts({ lint: 'node tools/lint.mjs' }),
    'tools/lint.mjs': '',
    'tools/own.mjs': '',
  });
  const propose = (setting: string, value: string) => ({ setting, value, reason: 'It fits.', source: null });
  const { draft, dropped } = checkDraft(
    {
      questions: [],
      proposals: [
        propose('quality.test_profile', 'node-test'),
        propose('test_plan.checks', 'npm run lint'),
        propose('test_plan.checks', 'node tools/own.mjs'),
        propose('changes.protected_paths', 'tools/own.mjs'),
        propose('changes.protected_paths', 'legal'),
      ],
    },
    root,
  );
  assert.deepEqual(paths(draft), ['legal', 'tools/lint.mjs']);
  assert.deepEqual(draft['changes.protected_paths']![1], {
    value: 'tools/lint.mjs',
    by: 'files',
    reason: 'a change to this file could make "npm run lint" always succeed',
    source: { path: 'package.json', line: 3, quote: '"lint": "node tools/lint.mjs"' },
  });
  assert.deepEqual(dropped, [
    {
      what: 'changes.protected_paths',
      value: 'tools/own.mjs',
      why: 'a command in test_plan runs this file, so it is protected already',
    },
  ]);
});

test('after a command was changed by hand its scripts can be added, and twice is the same as once', (t) => {
  const root = write(t, {
    'package.json': scripts({ lint: 'node tools/a.js && node tools/b.js' }),
    'tools/a.js': '',
    'tools/b.js': '',
  });
  const edited = withSetting({}, 'test_plan.checks', ['npm run lint']);
  assert.ok(edited.ok);
  const covered = withSetting(edited.draft, 'changes.protected_paths', ['a.js']);
  assert.ok(covered.ok);
  assert.deepEqual(paths(withProtectedScripts(edited.draft, root)), ['tools/a.js', 'tools/b.js']);
  const once = withProtectedScripts(covered.draft, root);
  assert.deepEqual(paths(once), ['a.js', 'tools/b.js']);
  assert.deepEqual(withProtectedScripts(once, root), once);
});

test('more scripts than there is room for, or too little time, is said and not hidden', (t) => {
  const names = Array.from({ length: 130 }, (_, index) => `tools/t${index}.js`);
  const root = write(t, {
    'all.sh': names.map((name) => `node ${name}\n`).join(''),
    ...Object.fromEntries(names.map((name) => [name, ''])),
  });
  const draft: PolicyDraft = {
    'test_plan.checks': [{ value: './all.sh', by: 'maintainer', reason: null, source: null }],
  };
  const said: string[] = [];
  const drop = (_: string, value: unknown, why: string): void => void said.push(`${value}: ${why}`);
  const full = protectedIn(draft, new ProjectCommands(new ProjectFiles(new Folder(root))), drop);
  assert.equal(paths(full).length, 100);
  assert.deepEqual(said, ['30 more files that these commands run: there is only room for 100']);

  let now = 0;
  const slow = new ProjectFiles(new Folder(root), { ms: 1000 }, () => (now += 400));
  protectedIn(draft, new ProjectCommands(slow), drop);
  assert.match(said.at(-1)!, /not enough time to find them all/);
});

test('a script is found behind a program that nobody here knows, and its own files as well', (t) => {
  const files = {
    ...NPM,
    'package.json': scripts({ verify: 'node tools/verify.js' }),
    'tools/verify.js': '',
  };
  const withConfig = { ...files, 'tools/watch.js': '' };
  const found = (run: string): string[] => behind(t, withConfig, run).map((line) => line.split(' ')[0]!);
  for (const run of ['npx c8 npm run verify', 'nice -n 10 npm run verify', 'strange --x 1 yarn run-s verify'])
    assert.deepEqual(found(run), ['tools/verify.js'], run);
  // What is found at first is enough, and a word that is only an argument starts nothing that is there.
  assert.deepEqual(found('node tools/watch.js'), []);
  assert.deepEqual(found('npx eslint node'), []);
});

test('scripts that call each other, links and impossible names lead nowhere', (t) => {
  const outside = write(t, { 'x.js': '' });
  const root = write(t, {
    'a.sh': './b.sh\n',
    'b.sh': './a.sh\nnode link.js\nnode folder/x.js\nnode ../x.js\nnode /etc/passwd\nnode a.sh/x.js\n',
    'c.sh': `./${'c'.repeat(300)}\nnode ${'é'.repeat(200)}/x.js\n`,
  });
  linkFile(t, path.join(outside, 'x.js'), path.join(root, 'link.js'));
  linkFolder(outside, path.join(root, 'folder'));
  const project = new ProjectCommands(new ProjectFiles(new Folder(root)));
  const found = (run: string): string[] => filesBehind(run, 'checks', project).map((file) => file.path);
  assert.deepEqual(found('./a.sh'), ['b.sh']);
  assert.deepEqual(found('./c.sh'), []);
  assert.equal(commandProblem('./c.sh', 'checks', project), null);
  assert.deepEqual(project.files.notes, []);
});

test('a project made to take long is surveyed in a short time', (t) => {
  // Followed again for each mention, this would be 30 to the power of 5 targets.
  const layers = [0, 1, 2, 3, 4].map(
    (n) => `${n === 0 ? 'lint' : `l${n}`}: ${`l${n + 1} `.repeat(30)}\n\tgo vet ./...\n`,
  );
  const many = Array.from({ length: 150 }, (_, index) => `lint-${index}:\n\t./all.sh\n`);
  const root = write(t, {
    Makefile: `${layers.join('')}l5:\n\tgo vet ./...\n${many.join('')}`,
    'all.sh': Array.from({ length: 200 }, (_, index) => `node tools/t${index % 20}.js ${index}\n`).join(''),
    ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`tools/t${index}.js`, ''])),
  });
  // The time of the processor, because other programs on this computer slow a clock down.
  const before = process.cpuUsage();
  const clock = (): number => process.cpuUsage(before).user / 1000;
  const found = survey(root, { clock });
  const { user, system } = process.cpuUsage(before);
  assert.ok((user + system) / 1000 < 3000, `${(user + system) / 1000} ms`);
  assert.equal(found.coverage.complete, true);
  assert.equal(found.commands.find(({ run }) => run === 'make lint')?.problem, null);
  assert.equal(found.commands.find(({ run }) => run === 'make lint-7')?.files.length, 21);
});
