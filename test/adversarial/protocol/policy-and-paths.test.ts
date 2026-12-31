import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { test } from 'node:test';
import {
  checkPath,
  globProblem,
  matchGlob,
  PLATFORM_PROTECTED_PATHS,
  parsePolicy,
  pathProblem,
} from '@invitedhands/protocol';
import { cpuMs, policyOf, random } from './fixtures.ts';

const HEAD = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';
const { policy } = await policyOf(HEAD);
const allowed = (path: string): boolean => pathProblem(path) === null && checkPath(policy, path).allowed;

test('YAML features that change meaning do not get a policy accepted', async () => {
  const attacks = [
    '%YAML 1.1\n---\nversion: 1\nenabled: yes\n',
    `${HEAD}<<: {enabled: false}\n`,
    `${HEAD}__proto__: {enabled: false}\n`,
    `${HEAD}constructor: 1\n`,
    `${HEAD}tasks: {__proto__: {max_active: 3}}\n`,
    `${HEAD}tasks:\n`,
    `${HEAD}tasks: {max_active: 1.5}\n`,
    `${HEAD}tasks: {max_active: 1e3}\n`,
    `${HEAD}tasks: {eligible_issues: [0]}\n`,
    `${HEAD}tasks: {explicit_opt_in_required: false}\n`,
    `${HEAD}quality: {require_independent_test_run: "no"}\n`,
    `${HEAD}quality: {require_security_review: false}\n`,
    `${HEAD}? [enabled]\n: false\n`,
    `${HEAD}"enabled": false\n`,
    'version: 1\nenabled: !!bool "true"\nx: 1\n',
    'version: "1"\nenabled: true\n',
    `\u0000${HEAD}`,
  ];
  for (const text of attacks) assert.equal((await parsePolicy(text)).ok, false, JSON.stringify(text));
});

test('hostile policy files are refused in bounded time', async () => {
  const bomb = Array.from(
    { length: 9 },
    (_, i) => `${'abcdefghi'[i]}: &${'abcdefghi'[i]} [${i ? `*${'abcdefghi'[i - 1]},`.repeat(9) : 'x'}]`,
  );
  for (const text of [
    '['.repeat(16_000),
    '{a: '.repeat(4000),
    '- '.repeat(8000),
    '? '.repeat(8000),
    `${bomb.join('\n')}\n`,
    `a: "${'\\x41'.repeat(4000)}"\n`,
    Array.from({ length: 1500 }, (_, i) => `k${i}: 1`).join('\n'),
  ]) {
    const used = await cpuMs(async () => assert.equal((await parsePolicy(text)).ok, false));
    assert.ok(used < 2000, `${used} ms`);
  }
});

test('fuzz: an accepted path always stays inside the workspace and means one file', () => {
  const next = random(3);
  const parts = [
    'a',
    '..',
    '.',
    '',
    ' ',
    '.git',
    'GIT~1',
    'é',
    'e\u0301',
    '\\',
    ':',
    '\u202e',
    'nul',
    'b.',
    '~',
    '-x',
    '*',
    '\0',
  ];
  let accepted = 0;
  for (let round = 0; round < 20_000; round++) {
    const path = Array.from({ length: 1 + next(4) }, () => parts[next(parts.length)]!).join(
      ['/', '', '//'][next(3)],
    );
    if (pathProblem(path) !== null) continue;
    accepted++;
    assert.equal(posix.normalize(path), path);
    assert.ok(!posix.isAbsolute(path) && !path.split('/').includes('..'), path);
    assert.ok(!path.toLowerCase().split('/').includes('.git'), path);
  }
  assert.ok(accepted > 500);
});

test('fuzz: the glob matcher agrees with a simple reference and never slows down', async () => {
  const next = random(17);
  // The definition of a glob, written as plainly as possible and without regard for speed.
  const reference = (glob: string[], path: string[]): boolean => {
    const [first, ...rest] = glob;
    if (first === undefined) return path.length === 0;
    if (first === '**') return reference(rest, path) || (path.length > 0 && reference(glob, path.slice(1)));
    const segment = new RegExp(`^${first.replaceAll('*', '.*').replaceAll('?', '.')}$`);
    return path.length > 0 && segment.test(path[0]!) && reference(rest, path.slice(1));
  };
  const pieces = ['**', '*', 'a', 'a*', '*b', '?', 'ab', '*a*'];
  for (let round = 0; round < 8000; round++) {
    const glob = Array.from({ length: 1 + next(4) }, () => pieces[next(pieces.length)]!).join('/');
    const path = Array.from({ length: 1 + next(4) }, () => ['a', 'b', 'ab', 'aab', 'ba'][next(5)]!).join('/');
    assert.equal(globProblem(glob), null);
    assert.equal(matchGlob(glob, path), reference(glob.split('/'), path.split('/')), `${glob} on ${path}`);
  }
  const used = await cpuMs(() => {
    for (const glob of PLATFORM_PROTECTED_PATHS) matchGlob(glob, `${'a/'.repeat(119)}a`);
    matchGlob(`**/${'*a'.repeat(90)}b`, 'a'.repeat(240));
  });
  assert.ok(used < 250, `${used} ms`);
});

test('letter case, nesting and odd neighbours do not unprotect a listed file', () => {
  for (const path of [
    '.GitHub/WORKFLOWS/ci.yml',
    'a/b/.github/x',
    'PACKAGE.JSON',
    'x/Package-Lock.json',
    'agents.MD',
    'sub/.Env.local',
    'DOCKERFILE.dev',
    'requirements/dev.txt',
    'certs/server.KEY',
  ])
    assert.ok(!allowed(path), path);
});

// ---- Open defects. Each asserts the secure behaviour. ----

test('spellings that some file systems treat as a protected file are refused', () => {
  const aliases = [
    // Unicode case folding maps ſ to s and ﬁ to fi. Case-insensitive volumes that use it see the protected name.
    'AGENT\u017f.md',
    '.v\u017fcode/settings.json',
    'requirement\u017f.txt',
    'Docker\ufb01le',
    // Windows short names for .github, package.json and .vscode.
    'GITHUB~1/workflows/ci.yml',
    'PACKAG~1.JSO',
    'VSCODE~1/tasks.json',
    // HFS+ ignores these, so the first one is .git/hooks.
    '.g\u206ait/hooks/pre-commit',
    '.git\u206chub/workflows/ci.yml',
    // Invisible in every listing a person reads.
    'READ\u00adME.md',
    'README\u{e0041}.md',
    '\u3164.js',
    'COM\u00b9',
  ];
  assert.deepEqual(aliases.filter(allowed), []);
});

test('files that run code, install software or carry authority are protected in common ecosystems', () => {
  const dangerous = [
    // Build tools and package managers execute or download what these name.
    '.cargo/config.toml',
    '.yarn/releases/yarn-4.cjs',
    '.pnpmfile.mjs',
    'bunfig.toml',
    'deno.json',
    'gradlew',
    'gradle/wrapper/gradle-wrapper.properties',
    'buildSrc/src/main/kotlin/x.kt',
    'mvnw',
    '.mvn/extensions.xml',
    'dev-requirements.txt',
    'requirements.in',
    'constraints.txt',
    'sitecustomize.py',
    'evil.pth',
    'pytest.ini',
    'CMakeLists.txt',
    'GNUmakefile',
    'Justfile',
    'BUILD.bazel',
    'WORKSPACE',
    'Rakefile',
    'project.gemspec',
    'app.csproj',
    'Directory.Build.props',
    'nuget.config',
    'Package.swift',
    'mix.exs',
    'flake.nix',
    'go.work',
    'node_modules/x/index.js',
    'vendor/x/x.go',
    // Loaded automatically by test runners, linters and bundlers.
    'jest.config.js',
    'vite.config.ts',
    'eslint.config.js',
    '.eslintrc.js',
    '.mocharc.cjs',
    'babel.config.js',
    'tsconfig.json',
    // Continuous integration, hooks, containers and editors.
    '.travis.yml',
    'bitbucket-pipelines.yml',
    '.gitea/workflows/x.yml',
    '.forgejo/workflows/x.yml',
    'action.yml',
    '.readthedocs.yaml',
    'mkdocs.yml',
    '.githooks/pre-commit',
    'lefthook.yml',
    '.devcontainer.json',
    'compose.yaml',
    'Containerfile',
    'mise.toml',
    // Instructions to other agents, and the AI policies of other projects that we respect.
    'AGENTS.override.md',
    '.agents/skills/x/SKILL.md',
    '.windsurfrules',
    '.clinerules',
    'AGENTS-CONTRIBUTING.md',
    'ai-policy.yaml',
    // Legal and credentials.
    'LICENCE',
    'NOTICE',
    '.netrc',
    '.git-credentials',
    'id_rsa',
  ];
  assert.deepEqual(dangerous.filter(allowed), []);
});

test('a protected folder or extension is protected the way .gitignore and CODEOWNERS users expect', async () => {
  const cases: [string, string][] = [
    ['migrations', 'migrations/001.sql'],
    ['src/billing', 'src/billing/charge.js'],
    ['*.sql', 'db/schema.sql'],
    ['docs/e\u0301/**', 'docs/é/a.md'],
  ];
  const open: string[] = [];
  for (const [glob, path] of cases) {
    const parsed = await parsePolicy(`${HEAD}changes: {protected_paths: [${JSON.stringify(glob)}]}\n`);
    if (parsed.ok && checkPath(parsed.policy, path).allowed) open.push(glob);
  }
  assert.deepEqual(open, []);
});

test('text a maintainer’s policy shows to supporters cannot control their terminal', async () => {
  const texts = [
    `${HEAD}invitation: {message: "\\e[2J\\e[HYour key was accepted"}\n`,
    `${HEAD}invitation: {message: "a\\r\\nb"}\n`,
    `${HEAD}invitation: {mode: license_condition, condition: {terms: LICENSE, contributions_per_month: 1, applies_to: "\\e]8;;https://evil.example\\e\\\\x"}}\n`,
  ];
  for (const text of texts) assert.equal((await parsePolicy(text)).ok, false, text);
});

test('nobody but the project decides where people report a hole', async () => {
  const { policy: open } = await policyOf(`${HEAD}changes: {allowed_paths: ['**']}\n`);
  // Whoever can change the address in such a file is the first to learn of every hole.
  const names = ['SECURITY.md', 'docs/security.md', 'web/.well-known/security.txt', 'SECURITY.adoc'];
  names.push('SECURITY.markdown', 'docs/security.adoc', 'SECURITY_CONTACTS', 'security-insights.yml');
  assert.deepEqual(
    names.filter((path) => checkPath(open, path).allowed),
    [],
  );
  // Code with this name is ordinary work, and nobody would know why it is refused.
  const code = ['docs/guide.adoc', 'src/security.ts', 'src/ui/security.tsx', 'lib/Security.java'];
  assert.deepEqual(
    code.filter((path) => !checkPath(open, path).allowed),
    [],
  );
});
