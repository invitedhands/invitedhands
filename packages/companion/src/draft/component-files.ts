/**
 * Files in which a project names what it is built from. Whoever adds one says who reads it, and what is in it: the exact
 * version of every component, or names with open versions. `other` is for those whose name does not tell.
 */
interface Files {
  exact: readonly string[];
  open: readonly string[];
  other: readonly string[];
}

/** docs.github.com, "Dependency graph supported package ecosystems". Workflows are left out. */
const GITHUB: Files = {
  exact: [
    ...['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'deno.lock', 'Pipfile.lock', 'poetry.lock'],
    ...['Cargo.lock', 'composer.lock', 'go.mod', 'Gemfile.lock', 'pubspec.lock', 'Package.resolved'],
  ],
  open: [
    ...['package.json', 'requirements.txt', 'Pipfile', 'setup.py', 'pyproject.toml', 'Cargo.toml'],
    ...['composer.json', 'Gemfile', 'pubspec.yaml'],
  ],
  other: ['deno.json', 'pom.xml', 'packages.config', 'MODULE.bazel'],
};

/** Neither npm nor GitHub reads these. Nobody knows all of them. */
const NOBODY: Files = {
  exact: [
    ...['bun.lock', 'bun.lockb', 'uv.lock', 'pdm.lock', 'mix.lock', 'gradle.lockfile', 'packages.lock.json'],
    ...['conda-lock.yml', 'flake.lock'],
  ],
  open: ['setup.cfg', 'mix.exs'],
  other: [
    ...['build.gradle', 'build.gradle.kts', 'libs.versions.toml', 'build.sbt', 'ivy.xml', 'WORKSPACE'],
    ...['CMakeLists.txt', 'conanfile.txt', 'conanfile.py', 'vcpkg.json', 'meson.build', 'rebar.config'],
    ...['Podfile', 'Podfile.lock', 'Cartfile', 'Package.swift', 'environment.yml', 'environment.yaml'],
    ...['deps.edn', 'project.clj', 'stack.yaml', 'cabal.project', 'cpanfile', 'DESCRIPTION', 'renv.lock'],
    ...['Project.toml', 'Manifest.toml', 'shard.yml', 'dub.json', 'build.zig.zon', 'flake.nix'],
    ...['Directory.Packages.props', 'paket.dependencies', 'dune-project', 'gleam.toml'],
    ...['Dockerfile', 'Containerfile', '.gitmodules'],
  ],
};

/** npm itself reads them. The first one wins when both are there. */
export const NPM_LOCKS: readonly string[] = ['npm-shrinkwrap.json', 'package-lock.json'];

const all = ({ exact, open, other }: Files): string[] => [...exact, ...open, ...other];
export const EXACT: ReadonlySet<string> = new Set([...GITHUB.exact, ...NOBODY.exact, ...NPM_LOCKS]);
export const OPEN: ReadonlySet<string> = new Set([...GITHUB.open, ...NOBODY.open]);
export const GITHUB_READS: ReadonlySet<string> = new Set(all(GITHUB));
export const UNREAD: ReadonlySet<string> = new Set(all(NOBODY));
export const COMPONENT_FILES: ReadonlySet<string> = new Set([...GITHUB_READS, ...UNREAD, ...NPM_LOCKS]);
