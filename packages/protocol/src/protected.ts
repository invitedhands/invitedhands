/** Protected files that an ending from the usual list does not give away. Text about a change is searched for them. */
export const PROTECTED_BARE_NAMES: readonly string[] = [
  ...['Justfile', 'Pipfile', 'BUILD', 'BUILD.bazel', 'WORKSPACE', 'WORKSPACE.bazel', 'MODULE.bazel'],
  ...['Earthfile', 'Tiltfile', 'SConstruct', 'SConscript', 'wscript', 'PKGBUILD', 'configure.ac', 'Cakefile'],
  ...['gradlew', 'mvnw', 'Taskfile', 'Package.resolved', 'Directory.Build.props', 'meson.build', 'build.zig'],
];
/** Endings of protected files that are not common among other files. */
export const PROTECTED_ENDINGS: readonly string[] = [
  'bzl',
  'csproj',
  'fsproj',
  'vbproj',
  'gradle',
  'cmake',
  'mk',
];

/** Files that run by themselves, grant authority, steer other agents, or change what gets installed. */
const PROTECTED_FILES = [
  // Every dot file: Git, CI, editors, agents, credentials and tool settings.
  '.*',
  // CI, publishing and review rules.
  ...['*-pipelines.y*ml', 'appveyor.y*ml', 'action.y*ml', 'mkdocs.y*ml', 'lefthook*.y*ml'],
  ...['Jenkinsfile*', 'CODEOWNERS', 'cloudbuild.y*ml', 'buildspec*.y*ml', 'bitrise.y*ml', 'renovate.json*'],
  // Deployment and infrastructure.
  ...['vercel.json', 'netlify.toml', 'wrangler.toml', 'wrangler.json*', 'firebase.json', 'serverless.y*ml'],
  ...['*.tf', '*.tfvars', 'Procfile', 'Vagrantfile', 'app.y*ml', 'fly.toml'],
  // Instructions to agents, and rules about AI from other projects.
  ...['AGENTS*.md', 'CLAUDE*.md', 'GEMINI*.md', 'opencode.json*', '*ai-policy*', '*ai_policy*'],
  ...['SKILL.md', 'mcp.json', 'hooks.json'],
  ...[
    'AGENT.md',
    'WARP.md',
    'QWEN*.md',
    'CRUSH*.md',
    'crush.json',
    'firebender.json',
    'replit.md',
    '*.code-workspace',
  ],
  // Keys.
  ...['*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ecdsa*', 'id_ed25519*'],
  // Settings that tools load and run, such as jest.config.js.
  ...['*.config', '*.config.*', '*.conf.?s', '*.conf.?js', 'tsconfig*.json', 'jsconfig*.json', 'conf.py'],
  // JavaScript.
  ...['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-*.yaml', 'bunfig.toml', 'bun.lock*'],
  ...['package.yaml', 'package.json5', 'shrinkwrap.yaml', 'jsr.json*', 'import_map.json', 'bower.json'],
  ...['deno.json*', '*.lock', 'gulpfile.*', 'Gruntfile.*', 'jest.setup.*', 'vitest.workspace.*'],
  ...['turbo.json', 'nx.json', 'project.json', 'angular.json', 'lerna.json'],
  // Python.
  ...[
    'pyproject.toml',
    'setup.py',
    'setup.cfg',
    '*requirements*.txt',
    '*requirements*.in',
    'constraints*.txt',
  ],
  ...['Pipfile*', 'tox.ini', 'pytest.ini', 'noxfile.py', 'conftest.py', '*.pth', 'pip.conf'],
  ...['pixi.toml', 'sitecustomize.py', 'usercustomize.py', 'environment.y*ml', 'MANIFEST.in', 'tasks.py'],
  // Rust, Go, C and C++.
  ...['Cargo.toml', 'build.rs', 'go.mod', 'go.sum', 'go.work*', 'CMakeLists.txt', '*.cmake', 'meson.build'],
  ...['configure', 'configure.ac', 'Makefile', 'Makefile.*', 'GNUmakefile', '*.mk', 'Justfile'],
  ...['BUILD', 'BUILD.bazel', 'WORKSPACE', 'WORKSPACE.bazel', 'MODULE.bazel', '*.bzl', 'SConstruct'],
  ...['build.zig*', 'Taskfile.y*ml', 'Earthfile', 'Tiltfile'],
  // Other programs that run tasks: mage, rake, doit, jake, fab, waf, Cake, danger, melos, phing, robo, ninja, premake.
  ...['magefile.go', '*.rake', 'dodo.py', 'Jakefile*', 'fabfile.py', 'wscript', '*.cake', 'Cakefile'],
  ...[
    'dangerfile*',
    'melos.yaml',
    'moon.y*ml',
    'phing.xml',
    'RoboFile.php',
    '*.ninja',
    'premake*.lua',
    'xmake.lua',
  ],
  // Java, Kotlin, Scala, .NET, Swift, Dart, Ruby, PHP, Elixir and Nix.
  ...['*.sbt', 'project/*.scala', 'pubspec.yaml', 'Podfile*'],
  ...['pom.xml', 'mvnw*', 'gradlew*', '*.gradle*', 'gradle.properties', '*.*proj', '*.sln*'],
  ...['Directory.*.props', 'Directory.*.targets', 'Package.swift', 'Package.resolved'],
  ...['Cartfile*', 'paket.*', 'gems.rb', 'gems.locked', 'Brewfile*'],
  ...['Gemfile*', 'Rakefile', '*.gemspec', 'composer.json', 'mix.exs', '*.nix', 'mise*.toml'],
  ...['stack.yaml', '*.cabal', 'cabal.project*', 'project.clj', 'deps.edn', 'dune-project', 'build.xml'],
  ...['conanfile.*', 'vcpkg*.json', 'global.json', 'rust-toolchain*'],
  // Linters and scanners. One line in such a file can switch off the rule that would object.
  ...['ruff.toml', 'mypy.ini', 'pylintrc', 'bandit.y*ml', 'biome.json*', 'tslint.json', 'clippy.toml'],
  ...['rustfmt.toml', 'deny.toml', 'golangci.y*ml', 'phpunit*.xml*', 'phpstan*.neon*', 'psalm*.xml*'],
  ...['phpcs*.xml*', 'checkstyle*.xml', 'pmd*.xml', 'spotbugs*.xml', 'detekt*.y*ml', 'semgrep*.y*ml'],
  ...['sonar-project.properties', 'gitleaks.toml', 'osv-scanner.toml', 'trivy*.y*ml', 'codecov.y*ml'],
  // The same for smaller languages and package managers. Nobody knows all of them.
  ...['packages.lock.json', '*.lockfile', '*.lockb', 'libs.versions.toml', 'ivy*.xml', '*.nuspec'],
  ...['conda-lock.y*ml', 'uv.toml', 'poetry.toml', 'hatch.toml', 'requirements.y*ml', 'DESCRIPTION'],
  ...['renv/activate.R', 'cpanfile*', 'Build.PL', 'Project.toml', 'Manifest.toml', 'shard.yml'],
  ...['dub.json', 'dub.sdl', 'dub.selections.json', 'gleam.toml', 'elm*.json', 'haxelib.json', 'bb.edn'],
  ...['opam', '*.opam', '*.rockspec', '*.podspec*', '*.nimble', 'rescript.json', 'bsconfig.json'],
  ...['spago.*', 'packages.dhall', 'lakefile.*', 'lake-manifest.json', 'lean-toolchain'],
  ...['foundry.toml', 'remappings.txt', 'soldeer.toml', 'Move.toml', 'Scarb.toml', 'Nargo.toml'],
  ...['Anchor.toml', 'Packages/manifest.json', 'Chart.yaml', 'galaxy.yml'],
  ...['PKGBUILD', 'snapcraft.y*ml', 'debian/rules', 'debian/control'],
  // People pipe it from the internet into their shell.
  ...['install.sh', 'install.ps1'],
  // Containers.
  ...['Dockerfile', 'Dockerfile.*', '*.Dockerfile', 'Containerfile', 'Containerfile.*', '*compose*.y*ml'],
  // Legal and security statements.
  ...['LICENSE*', 'LICENCE*', 'COPYING*', 'NOTICE', 'NOTICE.md', 'NOTICE.txt'],
  // Whoever changes the address in one of these hears of every hole first.
  // Only the forms of a page: `security.ts` is code like any other.
  ...['SECURITY', 'SECURITY.md', 'SECURITY.markdown', 'SECURITY.rst', 'SECURITY.adoc', 'SECURITY.org'],
  ...['SECURITY.txt', 'SECURITY.html', 'SECURITY_CONTACTS*', 'security-insights.y*ml'],
];
const PROTECTED_FOLDERS = [
  '.*',
  'node_modules',
  'vendor',
  'gradle',
  'buildSrc',
  'magefiles',
  'jakelib',
  'fabfile',
];

/**
 * Protected like the files above. The prompts of the published standard setup name that list, so these join it with the
 * next version of the setup.
 */
export const PROTECTED_BESIDE_PROMPTS: readonly string[] = ['**/SConscript', '**/Taskfile'];

export const PLATFORM_PROTECTED_FOLDERS: readonly string[] = PROTECTED_FOLDERS.map((name) => `**/${name}/**`);
/** Paths no candidate may touch, whatever the repository policy says. */
export const PLATFORM_PROTECTED_PATHS: readonly string[] = [
  ...PROTECTED_FILES.map((name) => `**/${name}`),
  // Lists of packages. A folder of this name can also hold pages about what a product must do.
  ...['**/requirements/**/*.txt', '**/requirements/**/*.in'],
  ...PLATFORM_PROTECTED_FOLDERS,
];

/** Files that programs write. The review of all parts together leaves them out. Every one of them is protected above. */
export const WRITTEN_BY_PROGRAMS: readonly string[] = [
  // One by one, and only lists of packages: a pattern such as `*-lock.*` or `*.min.*` would also fit code.
  ...['**/package-lock.json', '**/npm-shrinkwrap.json', '**/pnpm-lock.y*ml', '**/packages.lock.json'],
  ...['**/conda-lock.y*ml', '**/*.lockfile', '**/.terraform.lock.hcl', '**/Package.resolved'],
  ...['**/*.lock', '**/*.lockb', '**/go.sum'],
];
