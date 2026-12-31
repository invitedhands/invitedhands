import { matchesAny } from '@invitedhands/protocol';

/**
 * Files with which a repository can instruct or configure a coding agent, or have a program started. They are left out
 * of every folder in which an agent or a person works, at every depth. The tests of a project still get them, inside
 * the container. Candidates may not change those that are settings: the platform's protected paths cover them.
 */
export const AGENT_FILES: readonly string[] = [
  '**/.claude/**',
  '**/CLAUDE*.md',
  '**/AGENTS*.md',
  '**/GEMINI*.md',
  '**/.mcp.json',
  '**/.agents/**',
  '**/.codex/**',
  '**/.opencode/**',
  '**/opencode.json*',
  '**/.gemini/**',
  '**/.cursor/**',
  '**/.cursorrules',
  '**/.windsurfrules',
  '**/.clinerules/**',
  '**/.github/copilot-instructions.md',
  '**/.github/instructions/**',
  '**/.github/agents/**',
  '**/.github/prompts/**',
  '**/.github/chatmodes/**',
  '**/.github/hooks/**',
  '**/.github/skills/**',
  '**/.github/extensions/**',
  '**/.github/mcp.json',
  // Tools that this program does not start. Some of these files can name commands that such a tool then runs.
  '**/AGENT.md',
  '**/QWEN*.md',
  '**/WARP.md',
  '**/CRUSH*.md',
  '**/crush.json',
  '**/.crush.json',
  '**/firebender.json',
  '**/replit.md',
  '**/.agent/**',
  '**/.aiassistant/**',
  '**/.aider*',
  '**/.aider*/**',
  '**/.amazonq/**',
  '**/.amp/**',
  '**/.augment/**',
  '**/.augment-guidelines',
  '**/.cline/**',
  '**/.clinerules',
  '**/.claude-plugin/**',
  '**/.cody/**',
  '**/.codebuddy/**',
  '**/.continue/**',
  '**/.continuerules',
  '**/.copilot/**',
  '**/.crush/**',
  '**/.factory/**',
  '**/.firebender/**',
  '**/.goose/**',
  '**/.goosehints',
  '**/.junie/**',
  '**/.kilocode/**',
  '**/.kilocodemodes',
  '**/.kiro/**',
  '**/.openhands/**',
  '**/.openhands_instructions',
  '**/.qodo/**',
  '**/.qwen/**',
  '**/.replit',
  '**/.roo/**',
  '**/.roomodes',
  '**/.rovodev/**',
  '**/.roorules*',
  '**/.rules',
  '**/.sourcegraph/**',
  '**/.tabnine/**',
  '**/.trae/**',
  '**/.warp/**',
  '**/.windsurf/**',
  '**/.zencoder/**',
  '**/.zed/**',
  // Editors, and containers that editors start.
  '**/.vscode/**',
  '**/*.code-workspace',
  '**/.idea/**',
  '**/.fleet/**',
  '**/.vs/**',
  '**/.devcontainer/**',
  '**/.devcontainer.json',
  '**/.dir-locals.el',
  '**/.exrc',
  '**/.helix/**',
  '**/.nvim/**',
  '**/.vim/**',
  '**/.nvim.lua',
  '**/.nvimrc',
  '**/.envrc',
  // Windows looks for a program in the current folder first, so `git` could start a git.exe of the project.
  '**/*.exe',
  '**/*.com',
  '**/*.scr',
  '**/*.pif',
  '**/*.dll',
  // For scripts that matters only where people and agents start. Elsewhere they are ordinary files of a project.
  '*.cmd',
  '*.bat',
  // Windows reads these, or fetches what they name, as soon as somebody opens the folder.
  '**/*.lnk',
  '**/*.url',
  '**/*.scf',
  '**/*.library-ms',
  '**/*.searchConnector-ms',
  '**/desktop.ini',
  '**/autorun.inf',
];

/**
 * Hidden files at the top of a project that are known to be harmless and worth reading. All others are left out, because
 * an agent that is newer than the list above could take its settings from them. Nobody loses more than the sight of
 * them: volunteers may not change any hidden file.
 *
 * Further down, hidden files stay. Agents look for settings where they start, and what lies deeper is mostly material
 * for tests, such as `test/fixtures/.hidden/a.js`, without which an agent cannot understand these tests.
 */
export const HARMLESS_HIDDEN: readonly string[] = [
  // What Git and GitHub read.
  ...['.git*', '.mailmap', '.github/*.md', '.github/*.yml', '.github/*.yaml', '.github/CODEOWNERS'],
  ...['.github/workflows/**', '.github/actions/**', '.github/scripts/**', '.github/codeql/**'],
  ...['.github/*_TEMPLATE/**', '.github/renovate.json*', '.github/assets/**'],
  // Other services that build and check, and what goes into a release.
  ...['.circleci/**', '.gitlab/**', '.azure-pipelines/**', '.buildkite/**', '.travis.yml', '.cirrus.yml'],
  ...['.readthedocs.y*ml', '.codecov.y*ml', '.goreleaser*', '.releaserc*', '.changeset/**', '.changes/**'],
  // How the code of the project is written.
  ...['.editorconfig', '.*ignore', '.*lint*', '.*fmt*', '.*format*', '.prettierrc*', '.pre-commit-*'],
  ...['.golangci*', '.rubocop*', '.clang-tidy*', '.flake8', '.php-cs-fixer*', '.credo.exs', '.stylua*'],
  ...['.luacheckrc', '.luarc.json', '.codespellrc', '.typos.toml', '.cspell*', '.vale.ini'],
  // How it is built, tested and documented.
  ...['.*-version', '.nvmrc', '.tool-versions', '.npmrc', '.yarnrc*', '.pnpmfile.*', '.cargo/**', '.mvn/**'],
  ...['.config/nextest.toml', '.babelrc*', '.swcrc', '.browserslistrc', '.postcssrc*', '.bazelrc'],
  ...['.mocharc*', '.nycrc*', '.c8rc*', '.coveragerc', '.rspec', '.simplecov', '.yardopts', '.sqlx/**'],
  ...['.storybook/**', '.vitepress/**', '.vuepress/**', '.well-known/**', '.husky/**'],
  // Examples of settings. The real ones can name an address to which a program then sends its login.
  ...['.env.example', '.env.sample', '.env.template', '.env.dist'],
];

/** Whether a file is left out of the folder in which an agent or a person works. */
export const isAgentFile = (path: string): boolean =>
  matchesAny(AGENT_FILES, path) !== null || (path.startsWith('.') && !matchesAny(HARMLESS_HIDDEN, path));
