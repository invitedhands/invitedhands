import { matchGlob } from '@invitedhands/protocol';
import type { ProjectFiles } from './files.ts';
import type { CommandKind, FoundTool, Source } from './types.ts';

/** Tools that a project can have configured, how to recognise them in a command, and where their settings live. */

interface Tool {
  name: string;
  kind: CommandKind;
  /** Beginnings of a command. */
  runs: string[];
  /** Settings files that only this tool has, by file name. */
  files?: string[];
  /** Sections and entries in files that several tools share. */
  marks?: [file: string, line: RegExp][];
}

const PY = 'pyproject.toml';
const npm = (name: string): [string, RegExp] => ['package.json', new RegExp(`^\\s*"${name}"\\s*:`)];
const section = (name: string): [string, RegExp] => [PY, new RegExp(`^\\s*\\[tool\\.${name}(?:[.\\]])`)];

const TOOLS: readonly Tool[] = [
  // JavaScript and TypeScript.
  {
    name: 'ESLint',
    kind: 'lint',
    runs: ['eslint'],
    files: ['eslint.config.*', '.eslintrc*'],
    marks: [npm('eslint'), npm('eslintConfig')],
  },
  {
    name: 'Prettier',
    kind: 'format',
    runs: ['prettier'],
    files: ['.prettierrc*', 'prettier.config.*'],
    marks: [npm('prettier')],
  },
  {
    name: 'Biome',
    kind: 'lint',
    runs: ['biome'],
    files: ['biome.json', 'biome.jsonc'],
    marks: [npm('@biomejs/biome')],
  },
  { name: 'Oxlint', kind: 'lint', runs: ['oxlint'], files: ['.oxlintrc.json'], marks: [npm('oxlint')] },
  {
    name: 'Stylelint',
    kind: 'lint',
    runs: ['stylelint'],
    files: ['.stylelintrc*', 'stylelint.config.*'],
    marks: [npm('stylelint')],
  },
  {
    name: 'TypeScript',
    kind: 'types',
    runs: ['tsc', 'vue-tsc'],
    files: ['tsconfig.json'],
    marks: [npm('typescript')],
  },
  { name: 'Vitest', kind: 'test', runs: ['vitest'], files: ['vitest.config.*'], marks: [npm('vitest')] },
  { name: 'Jest', kind: 'test', runs: ['jest'], files: ['jest.config.*'], marks: [npm('jest')] },
  { name: 'Mocha', kind: 'test', runs: ['mocha'], files: ['.mocharc*'], marks: [npm('mocha')] },
  {
    name: 'Playwright',
    kind: 'test',
    runs: ['playwright test'],
    files: ['playwright.config.*'],
    marks: [npm('@playwright/test')],
  },
  // Python.
  {
    name: 'Ruff',
    kind: 'lint',
    runs: ['ruff'],
    files: ['ruff.toml', '.ruff.toml'],
    marks: [section('ruff')],
  },
  { name: 'Black', kind: 'format', runs: ['black'], marks: [section('black')] },
  { name: 'isort', kind: 'format', runs: ['isort'], files: ['.isort.cfg'], marks: [section('isort')] },
  {
    name: 'Flake8',
    kind: 'lint',
    runs: ['flake8'],
    files: ['.flake8'],
    marks: [
      ['setup.cfg', /^\[flake8\]/],
      ['tox.ini', /^\[flake8\]/],
    ],
  },
  {
    name: 'Pylint',
    kind: 'lint',
    runs: ['pylint'],
    files: ['.pylintrc', 'pylintrc'],
    marks: [section('pylint')],
  },
  {
    name: 'mypy',
    kind: 'types',
    runs: ['mypy'],
    files: ['mypy.ini', '.mypy.ini'],
    marks: [section('mypy'), ['setup.cfg', /^\[mypy\]/]],
  },
  {
    name: 'Pyright',
    kind: 'types',
    runs: ['pyright', 'basedpyright'],
    files: ['pyrightconfig.json'],
    marks: [section('pyright')],
  },
  {
    name: 'Bandit',
    kind: 'security',
    runs: ['bandit'],
    files: ['.bandit', 'bandit.yaml', 'bandit.yml'],
    marks: [section('bandit')],
  },
  {
    name: 'pytest',
    kind: 'test',
    runs: ['pytest', 'py.test'],
    files: ['pytest.ini'],
    marks: [section('pytest'), ['setup.cfg', /^\[tool:pytest\]/], ['tox.ini', /^\[pytest\]/]],
  },
  { name: 'unittest', kind: 'test', runs: ['unittest'] },
  { name: 'tox', kind: 'test', runs: ['tox'], files: ['tox.ini'] },
  { name: 'nox', kind: 'test', runs: ['nox'], files: ['noxfile.py'] },
  // Go.
  { name: 'go test', kind: 'test', runs: ['go test', 'gotestsum'] },
  { name: 'go vet', kind: 'lint', runs: ['go vet'] },
  { name: 'gofmt', kind: 'format', runs: ['gofmt', 'gofumpt', 'goimports'] },
  { name: 'golangci-lint', kind: 'lint', runs: ['golangci-lint'], files: ['.golangci.*'] },
  { name: 'staticcheck', kind: 'lint', runs: ['staticcheck'], files: ['staticcheck.conf'] },
  { name: 'gosec', kind: 'security', runs: ['gosec'] },
  // Rust.
  { name: 'cargo test', kind: 'test', runs: ['cargo test', 'cargo nextest'] },
  { name: 'Clippy', kind: 'lint', runs: ['cargo clippy'], files: ['clippy.toml', '.clippy.toml'] },
  {
    name: 'rustfmt',
    kind: 'format',
    runs: ['cargo fmt', 'rustfmt'],
    files: ['rustfmt.toml', '.rustfmt.toml'],
  },
  { name: 'cargo check', kind: 'types', runs: ['cargo check'] },
  { name: 'cargo-deny', kind: 'security', runs: ['cargo deny'], files: ['deny.toml'] },
  // Ruby, PHP, Java, Kotlin, .NET, Elixir, C and C++.
  { name: 'RuboCop', kind: 'lint', runs: ['rubocop'], files: ['.rubocop.yml'] },
  { name: 'RSpec', kind: 'test', runs: ['rspec'], files: ['.rspec'] },
  { name: 'Brakeman', kind: 'security', runs: ['brakeman'] },
  { name: 'PHPStan', kind: 'types', runs: ['phpstan'], files: ['phpstan.neon*'] },
  { name: 'Psalm', kind: 'types', runs: ['psalm'], files: ['psalm.xml*'] },
  { name: 'PHPUnit', kind: 'test', runs: ['phpunit'], files: ['phpunit.xml*'] },
  { name: 'PHP CS Fixer', kind: 'format', runs: ['php-cs-fixer'], files: ['.php-cs-fixer*'] },
  { name: 'Maven', kind: 'test', runs: ['mvn test', 'mvn verify', 'mvnw test', 'mvnw verify'] },
  { name: 'Gradle', kind: 'test', runs: ['gradle test', 'gradle check', 'gradlew test', 'gradlew check'] },
  { name: 'dotnet test', kind: 'test', runs: ['dotnet test'] },
  { name: 'dotnet format', kind: 'format', runs: ['dotnet format'] },
  { name: 'mix test', kind: 'test', runs: ['mix test'] },
  { name: 'Credo', kind: 'lint', runs: ['mix credo'], files: ['.credo.exs'] },
  { name: 'CTest', kind: 'test', runs: ['ctest'] },
  { name: 'clang-format', kind: 'format', runs: ['clang-format'], files: ['.clang-format'] },
  { name: 'clang-tidy', kind: 'lint', runs: ['clang-tidy'], files: ['.clang-tidy'] },
  // For every language.
  { name: 'pre-commit', kind: 'lint', runs: ['pre-commit'], files: ['.pre-commit-config.yaml'] },
  { name: 'ShellCheck', kind: 'lint', runs: ['shellcheck'], files: ['.shellcheckrc'] },
  {
    name: 'markdownlint',
    kind: 'lint',
    runs: ['markdownlint', 'markdownlint-cli2'],
    files: ['.markdownlint*'],
  },
  { name: 'EditorConfig', kind: 'format', runs: ['editorconfig-checker'], files: ['.editorconfig'] },
  {
    name: 'Semgrep',
    kind: 'security',
    runs: ['semgrep'],
    files: ['.semgrep.yml', '.semgrep.yaml', '.semgrepignore'],
  },
  { name: 'Gitleaks', kind: 'security', runs: ['gitleaks'], files: ['.gitleaks.toml'] },
  { name: 'Trivy', kind: 'security', runs: ['trivy'], files: ['trivy.yaml'] },
  { name: 'Snyk', kind: 'security', runs: ['snyk'], files: ['.snyk'] },
  { name: 'SonarQube', kind: 'security', runs: ['sonar-scanner'], files: ['sonar-project.properties'] },
  { name: 'CodeQL', kind: 'security', runs: ['codeql'] },
  { name: 'npm audit', kind: 'security', runs: ['npm audit', 'pnpm audit', 'yarn audit'] },
  { name: 'pip-audit', kind: 'security', runs: ['pip-audit'] },
  { name: 'cargo audit', kind: 'security', runs: ['cargo audit'] },
  { name: 'govulncheck', kind: 'security', runs: ['govulncheck'] },
];

/** `simple` is one simple command as text, such as `ruff format --check .`. */
export function toolOf(simple: string): { name: string; kind: CommandKind } | null {
  const tool = TOOLS.find(({ runs }) =>
    runs.some((start) => simple === start || simple.startsWith(`${start} `)),
  );
  if (!tool) return null;
  // Two tools do both, and which one it is depends on the first argument.
  const formats = /^(?:ruff|biome) format\b/.test(simple);
  return { name: tool.name, kind: formats ? 'format' : tool.kind };
}

export function configuredTools(files: ProjectFiles, paths: readonly string[]): FoundTool[] {
  const found: FoundTool[] = [];
  const top = paths.filter((path) => !path.includes('/'));
  for (const { name, kind, files: own = [], marks = [] } of TOOLS) {
    const file = top.find((path) => own.some((glob) => matchGlob(glob, path)));
    const source =
      marks.map(([path, line]) => (top.includes(path) ? files.find(path, line) : null)).find(Boolean) ??
      (file ? firstLine(files, file) : null);
    if (source) found.push({ name, kind, source });
  }
  return found;
}

/** The first line that says something, so that a settings file as a whole has a place to point at. */
function firstLine(files: ProjectFiles, path: string): Source | null {
  return files.find(path, /[A-Za-z0-9]/);
}

/** Programs that many projects use and that the official image of their language does not have. Read 2026-12-28. */
const NOT_IN_IMAGE: Readonly<Record<string, RegExp>> = {
  golang: /^(golangci-lint|staticcheck|gosec|gotestsum|gofumpt|goimports|just)\b/,
  rust: /^(?:cargo )?(clippy|fmt|rustfmt|deny|nextest|hack|llvm-cov|machete|udeps|just)\b/,
  python: /^(uv|poetry|pdm|hatch|pipenv|just)\b/,
  node: /^(pnpm|bun|just)\b/,
};

/** How a missing program gets there, where a package registry has it. It goes to the home folder, which can be written. */
export const INSTALL_WITH: Readonly<Record<string, string>> = {
  pnpm: 'npm install --global --prefix "$HOME/.local" pnpm',
  uv: 'python -m pip install uv',
  poetry: 'python -m pip install poetry',
  pdm: 'python -m pip install pdm',
  hatch: 'python -m pip install hatch',
  pipenv: 'python -m pip install pipenv',
};

/** The first program that is missing in this image, unless a `prepare` command installs it. */
export function missingIn(
  image: string,
  simple: readonly string[],
  prepare: readonly string[],
): string | null {
  const pattern = Object.hasOwn(NOT_IN_IMAGE, image) ? NOT_IN_IMAGE[image]! : null;
  for (const text of pattern ? simple : []) {
    const name = pattern!.exec(text)?.[1];
    if (name && !prepare.some((run) => !run.startsWith(name) && run.includes(name))) return name;
  }
  return null;
}
