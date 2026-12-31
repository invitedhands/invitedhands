import { checkPath, foldName, matchesAny, POLICY_PATH, type Policy } from '@invitedhands/protocol';
import type { Asks } from '../contracts.ts';

/** Which files the author of a change may touch, for a volunteer and for a maintainer's own AI. */

/** Files that say what gets installed, and the programs that read them. */
export const LISTS: readonly { files: readonly string[]; read_by: readonly string[] }[] = [
  {
    files: [
      ...[
        'package.json',
        'package-lock.json',
        'npm-shrinkwrap.json',
        'pnpm-*.yaml',
        'yarn.lock',
        'bun.lock*',
      ],
      ...['.npmrc', '.yarnrc*', '.pnpmfile.*', 'bunfig.toml', 'deno.json*', 'deno.lock'],
      ...['package.yaml', 'package.json5', 'shrinkwrap.yaml', 'jsr.json*', 'import_map.json', 'bower.json'],
    ],
    read_by: ['npm', 'npx', 'pnpm', 'yarn', 'bun', 'bunx', 'deno', 'corepack', 'bower'],
  },
  {
    files: [
      ...['pyproject.toml', 'setup.py', 'setup.cfg', '*requirements*.txt', '*requirements*.in', 'Pipfile*'],
      ...['constraints*.txt', 'environment.y*ml', 'pip.conf', '*.pth', 'poetry.lock', 'uv.lock', 'pdm.lock'],
      ...['uv.toml', 'poetry.toml', 'hatch.toml', 'conda-lock.y*ml'],
    ],
    read_by: [
      'pip',
      'pip3',
      'uv',
      'uvx',
      'poetry',
      'pipenv',
      'pdm',
      'hatch',
      'tox',
      'nox',
      'conda',
      'mamba',
      'conda-lock',
      'python',
    ],
  },
  { files: ['Cargo.toml', 'Cargo.lock'], read_by: ['cargo'] },
  { files: ['go.mod', 'go.sum', 'go.work*'], read_by: ['go', 'goreleaser'] },
  { files: ['Gemfile*', 'gems.rb', 'gems.locked', '*.gemspec'], read_by: ['bundle', 'bundler', 'gem'] },
  { files: ['composer.json', 'composer.lock'], read_by: ['composer'] },
  { files: ['mix.exs', 'mix.lock'], read_by: ['mix'] },
  {
    files: [
      ...[
        'pom.xml',
        '*.gradle*',
        'gradle.properties',
        '*.sbt',
        'libs.versions.toml',
        '*.lockfile',
        'ivy*.xml',
      ],
    ],
    read_by: ['mvn', 'mvnw', 'gradle', 'gradlew', 'sbt', 'ivy', 'ant'],
  },
  {
    files: [
      ...['*.*proj', 'Directory.*.props', 'nuget.config', 'packages.config', 'paket.*'],
      ...['packages.lock.json', '*.nuspec'],
    ],
    read_by: ['dotnet', 'nuget', 'msbuild', 'paket'],
  },
  { files: ['pubspec.yaml', 'pubspec.lock'], read_by: ['dart', 'flutter'] },
  {
    files: ['Podfile*', '*.podspec*', 'Package.swift', 'Package.resolved', 'Cartfile*'],
    read_by: ['pod', 'swift', 'xcodebuild', 'fastlane', 'carthage'],
  },
  { files: ['conanfile.*', 'vcpkg*.json'], read_by: ['conan', 'vcpkg', 'cmake'] },
  { files: ['Brewfile*'], read_by: ['brew'] },
  { files: ['pixi.toml', 'pixi.lock'], read_by: ['pixi'] },
  { files: ['*.nix', 'MODULE.bazel', 'flake.lock'], read_by: ['nix', 'bazel', 'bazelisk'] },
  // Smaller languages and package managers.
  { files: ['requirements.y*ml', 'galaxy.yml', 'Chart.yaml'], read_by: ['ansible-galaxy', 'helm'] },
  { files: ['DESCRIPTION', 'renv/activate.R'], read_by: ['R', 'Rscript'] },
  { files: ['cpanfile*', 'Build.PL'], read_by: ['cpan', 'cpanm', 'carton'] },
  { files: ['Project.toml', 'Manifest.toml'], read_by: ['julia'] },
  { files: ['shard.yml'], read_by: ['shards'] },
  { files: ['dub.json', 'dub.sdl', 'dub.selections.json'], read_by: ['dub'] },
  { files: ['gleam.toml', 'rebar.config'], read_by: ['gleam', 'rebar3'] },
  { files: ['elm*.json', 'rescript.json', 'bsconfig.json'], read_by: ['elm', 'rescript'] },
  { files: ['haxelib.json'], read_by: ['haxelib'] },
  { files: ['deps.edn', 'bb.edn', 'project.clj'], read_by: ['clojure', 'clj', 'bb', 'lein'] },
  { files: ['stack.yaml', '*.cabal', 'cabal.project*'], read_by: ['stack', 'cabal'] },
  { files: ['opam', '*.opam', 'dune-project'], read_by: ['opam', 'dune'] },
  { files: ['*.rockspec'], read_by: ['luarocks'] },
  { files: ['*.nimble'], read_by: ['nimble'] },
  { files: ['spago.*', 'packages.dhall'], read_by: ['spago'] },
  { files: ['lakefile.*', 'lake-manifest.json', 'lean-toolchain'], read_by: ['lake', 'lean'] },
  { files: ['foundry.toml', 'remappings.txt', 'soldeer.toml'], read_by: ['forge', 'soldeer'] },
  {
    files: ['Move.toml', 'Scarb.toml', 'Nargo.toml', 'Anchor.toml'],
    read_by: ['sui', 'aptos', 'scarb', 'nargo', 'anchor'],
  },
  { files: ['Packages/manifest.json'], read_by: ['unity'] },
];
export const anywhere = (names: readonly string[]): string[] => names.map((name) => `**/${name}`);

/**
 * No yes opens these. What gets installed: a new package runs its own code everywhere, and nobody can see that in the
 * change. Logins and keys. And the file with these rules.
 */
const NEVER = anywhere([
  ...LISTS.flatMap(({ files }) => files),
  '*.lock',
  ...['.env*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ecdsa*', 'id_ed25519*', '.netrc'],
]);
const NEVER_BELOW = ['requirements', 'vendor', 'node_modules', '.cargo', '.yarn'].map(
  (name) => `**/${name}/**`,
);

export const canBeAsked = (path: string): boolean =>
  foldName(path) !== foldName(POLICY_PATH) && matchesAny([...NEVER, ...NEVER_BELOW], path) === null;

/** What the author of a change hears at once, and what is looked at again when the change is there. */
export const mayChange = (policy: Policy, path: string, asks: Asks | null): boolean =>
  checkPath(policy, path).allowed || (asks !== null && canBeAsked(path) && !asks.not.includes(path));
