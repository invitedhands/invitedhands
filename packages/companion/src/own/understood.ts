import path from 'node:path';
import { isDocPath, isTestPath } from '@invitedhands/protocol';
import { jsonFields } from '../draft/files.ts';
import type { ProjectCommands } from '../draft/project.ts';
import type { Ran, RanLine } from '../draft/walk.ts';
import { inner, programOf } from '../draft/words.ts';
import { type ReadWorkflows, STARTS_MORE } from '../draft/workflow-files.ts';

/**
 * Whether everything that a workflow runs is understood. A name that nobody here knows can start any file of the
 * project, so it counts as "no". That is the usual answer for a release, and it is the honest one: "nothing else runs
 * there" may only be said where every command is known to start nothing, or was followed to its end.
 */

interface Understood {
  sure: boolean;
  /** It runs tests, and with them all code that they load. */
  tests: boolean;
  /** Programs of the project in JavaScript that it starts. Whoever asks has to look at what they load. */
  scripts: string[];
}

const set = (...names: string[]): ReadonlySet<string> => new Set(names.flatMap((name) => name.split(' ')));

/** They start nothing, whatever they are told. */
const STARTS_NOTHING = set(
  'echo printf cat ls mkdir rmdir rm touch chmod true false : test [ [[ exit set unset export readonly local return',
  'shift cd pushd popd pwd sleep wait read date basename dirname realpath readlink head tail cut sort uniq wc tr grep',
  'egrep fgrep diff cmp comm paste seq sha256sum sha512sum shasum md5sum base64 gzip gunzip uname whoami id',
  'hostname which type curl wget twine tsc for',
);
const TAKES_ANY_WORD = set('echo printf cat ls test [ [[ export local readonly dirname basename for');
const GIT = set(
  'add commit push tag fetch pull checkout switch restore status diff log show describe rev-parse rev-list branch',
  'ls-files ls-remote merge reset stash symbolic-ref shortlog name-rev cat-file show-ref',
);
const GH = set('release pr api issue auth run workflow label repo variable secret attestation search cache');
const DOCKER = set('login logout pull push tag images inspect manifest version info');
const TESTERS = set(
  'jest vitest mocha ava tap jasmine karma pytest tox nox rspec phpunit pest ctest gotestsum cypress uvu qunit bats',
);
/** Building runs the tests as well there. */
const BUILDS_AND_TESTS: readonly [RegExp, RegExp][] = [
  [/^mvnw?$/, /^(?:verify|package|install|deploy)$/],
  [/^gradlew?$/, /^(?:build|check|publish\w*)$/],
];
const SHELLS = set('sh bash zsh dash');
const PACKAGE_MANAGERS = set('npm pnpm yarn bun');

/** Actions of others that start nothing of the project. */
const HARMLESS_ACTION =
  /^(?:actions\/(?:checkout|setup-(?:node|python|go|java|dotnet)|cache(?:\/\w+)?|upload-artifact|download-artifact|create-release|upload-release-asset|attest(?:-[\w-]+)?|configure-pages|deploy-pages|upload-pages-artifact|create-github-app-token)|softprops\/action-gh-release|docker\/(?:login-action|setup-buildx-action|setup-qemu-action|metadata-action)|pnpm\/action-setup|oven-sh\/setup-bun|aws-actions\/configure-aws-credentials|google-github-actions\/auth|azure\/login|pypa\/gh-action-pypi-publish|step-security\/harden-runner)@/i;

export function understand(
  { sure, lines, actions, programs }: ReadWorkflows,
  project: ProjectCommands,
): Understood {
  const found: Understood = { sure, tests: false, scripts: [...programs] };
  // `run_install` of pnpm/action-setup, `pip-install` of actions/setup-python
  for (const { uses, inputs } of actions)
    if (!HARMLESS_ACTION.test(uses) || inputs.some((name) => /install|command|script|run|args/i.test(name)))
      found.sure = false;
  for (const line of lines) {
    if (!isPlain(line)) found.sure = false;
    for (const command of line.commands) {
      const it = judge(command, project);
      if (it.unknown) found.sure = false;
      if (it.tests) found.tests = true;
      if (it.script) found.scripts.push(it.script);
    }
  }
  // Tests load what they test, and nobody follows that here.
  return { ...found, sure: found.sure && !found.tests };
}

/** `python -m echo` and `npx --package ./x tsc` start something else than the word that is left of them. */
const HIDES_A_PROGRAM =
  /\bxargs\b|\b(?:npx|(?:npm|bun)\s+(?:exec|x))\b.{0,200}\s(?:-p|-c|--package|--call)\b|\bpython[\d.]*\s+-m\b|\b(?:uv|poetry|pipenv|pdm|hatch|rye)\s+run\b|\bbundle\s+exec\b|\benv\s+-S/;

function isPlain({ text, commands, unread }: RanLine): boolean {
  if (unread !== null || STARTS_MORE.test(text) || HIDES_A_PROGRAM.test(text)) return false;
  if (/GITHUB_ENV\b/.test(text) && !isFixedVariable(text, commands)) return false;
  if (commands.some(({ wrappers }) => wrappers.some((name) => name !== 'sudo'))) return false;
  // Every `$(...)` was looked at only when none of them stands inside another one.
  const calls = text.replace(/\$\(\([^()]*\)\)/g, '').match(/\$\(|`/g) ?? [];
  const seen = inner(text).length;
  if (calls.filter((one) => one !== '`').length + calls.filter((one) => one === '`').length / 2 !== seen)
    return false;
  return !text.replace(HARMLESS_TARGET, '').includes('>');
}

/** Anywhere else it could be a program of the project, or the settings of one, such as `~/.npmrc`. */
const HARMLESS_TARGET =
  /[\d&]?>{1,2}\s{0,9}(?:&\d|\/dev\/null|"?\$\{?GITHUB_(?:OUTPUT|STEP_SUMMARY|ENV)\}?"?|"?[\w./-]{1,200}\.(?:md|txt|log)"?)(?=[\s;|&)]|$)/g;

/** `echo "VERSION=${GITHUB_REF#refs/tags/}" >> $GITHUB_ENV`. The words of a file could set any variable there. */
const isFixedVariable = (text: string, commands: readonly Ran[]): boolean =>
  commands.length > 0 &&
  commands.every(({ words }) => words[0] === 'echo' || words[0] === 'printf') &&
  !/[$`]/.test(
    text.replace(
      /\$(?:GITHUB_(?:ENV|REF\w*|SHA|REPOSITORY)\b|\{GITHUB_(?:ENV|REF\w*|SHA|REPOSITORY)\b[^{}$`]*\})/g,
      '',
    ),
  );

const join = (folder: string, name: string): string => path.posix.normalize(path.posix.join(folder, name));

interface Judged {
  unknown: boolean;
  tests?: boolean;
  script?: string;
}
const FINE: Judged = { unknown: false };
const UNKNOWN: Judged = { unknown: true };
const only = (fine: boolean): Judged => (fine ? FINE : UNKNOWN);

function judge(command: Ran, project: ProjectCommands): Judged {
  const { opened, folder } = command;
  const [word = '', ...args] = command.words;
  const name = programOf(word);
  // A program with a folder in front of it is one of the project, or one that a step before has made.
  if (word.includes('/') && !/^\/(?:usr\/)?(?:local\/)?bin\/[\w.-]+$/.test(word)) {
    if (opened) return FINE;
    const file = join(folder, word);
    const first = project.files.text(file)?.split('\n', 1)[0] ?? '';
    return /^#!.*\bnode\b/.test(first) ? { unknown: false, script: file } : UNKNOWN;
  }
  const facts = factsOf(project);
  if (facts.programs.has(name)) return UNKNOWN;
  // What `$(...)` gives becomes words of the command when it has no quotes around it, and a word can be an option.
  if (args.some((arg) => arg.endsWith('$')) && !TAKES_ANY_WORD.has(name)) return UNKNOWN;
  if (STARTS_NOTHING.has(name)) return FINE;
  if (SHELLS.has(name))
    return only(opened && args.every((arg) => !/^[-+]/.test(arg) || /^[-+][a-z]+$/.test(arg)));
  if (name === 'node' || name === 'tsx') return judgeNode(args, folder, project);
  if (PACKAGE_MANAGERS.has(name) && judgePackages(args, command, facts)) return FINE;
  if (isHarmless(name, args, (file) => project.files.has(join(folder, file)))) return FINE;
  return { unknown: true, tests: !opened && runsTests(name, args) };
}

const runsTests = (name: string, args: readonly string[]): boolean =>
  TESTERS.has(name) ||
  args.slice(0, 3).some((arg) => /^(?:tests?|unit|spec)(?:[-:_.]|$)|[-:]tests?$/i.test(arg)) ||
  BUILDS_AND_TESTS.some(([program, action]) => program.test(name) && args.some((arg) => action.test(arg)));

/** Harmless as long as they are not told to start something. */
function isHarmless(name: string, args: readonly string[], isFile: (name: string) => boolean): boolean {
  const [first = '', second = ''] = args;
  switch (name) {
    case 'git':
      if (first === 'config')
        return args.some((arg) => /^(?:user\.(?:name|email)|safe\.directory)$/.test(arg));
      if (first === 'remote') return second !== '';
      return GIT.has(first);
    case 'gh':
      return GH.has(first);
    case 'docker':
      return DOCKER.has(first);
    case 'corepack':
      return /^(?:enable|prepare|install)$/.test(first);
    case 'jq':
      return !args.some((arg) => /^(?:-[a-zA-Z]*[fL]|--from-file|--library-path)/.test(arg));
    case 'sed':
      // GNU `sed` can start commands, so what a file gave may not become a part of its program.
      return !args.some((arg) =>
        /^(?:-[a-zA-Z]*f|--file)|\/[gpiI\d]*e[gpiI\d]*$|\$(?!\{?GITHUB_)[\w{(]/.test(arg),
      );
    case 'find':
      return !args.some((arg) => /^-(?:exec|ok)|\$/.test(arg));
    case 'tar':
      return (
        !args.some((arg) => arg.includes('$')) &&
        /^-?[zjJv]*c[zjJvf]*$/.test(first) &&
        !args.slice(1).some((arg) => /^-(?!C$)/.test(arg))
      );
    case 'tee':
      return args.every((arg) => /^-|GITHUB_(?:OUTPUT|STEP_SUMMARY)|\.(?:log|txt)$/.test(arg));
    case 'zip':
      return !args.some((arg) => /^-\w*T|\$/.test(arg));
    case 'cp': {
      const files = args.filter((arg) => !arg.startsWith('-'));
      const place = files.at(-1) ?? '';
      // A text that takes the place of a program can be started afterwards.
      return (
        files.slice(0, -1).every(isText) && (isText(place) || (/^[\w@./-]+$/.test(place) && !isFile(place)))
      );
    }
    case 'apt':
    case 'apt-get':
      return !args.some((arg) => arg.includes('/') || /^(?:-o|-c)/.test(arg));
    default:
      return false;
  }
}
const isText = (file: string): boolean => isDocPath(path.posix.normalize(file)) && !file.includes('$');

const NODE_OPTION =
  /^--(?:no-warnings|enable-source-maps|no-deprecation|experimental-strip-types|experimental-transform-types|max-old-space-size=\d+)$/;
/** `node -p "require('./package.json').version"` */
const READS_A_NUMBER = /^require\((['"])\.\/[\w./-]+\.json\1\)(?:\.\w+)*$/;

function judgeNode(args: readonly string[], folder: string, project: ProjectCommands): Judged {
  if (args.includes('--test')) return { unknown: true, tests: true };
  if (/^(?:-p|-pe|--print)$/.test(args[0] ?? '')) return only(READS_A_NUMBER.test(args[1] ?? ''));
  if (/^(?:-v|--version)$/.test(args[0] ?? '')) return FINE;
  const at = args.findIndex((arg) => !NODE_OPTION.test(arg));
  const given = args[at] ?? '';
  if (!/^[\w@./-]+$/.test(given) || given.startsWith('-')) return UNKNOWN;
  // Such a folder can name another file as its start.
  if (project.files.has(join(folder, `${given}/package.json`))) return UNKNOWN;
  const script = [given, `${given}.js`, `${given}/index.js`]
    .map((name) => join(folder, name))
    .find((name) => project.files.has(name));
  if (script === undefined) return UNKNOWN;
  return { unknown: false, tests: isTestPath(script), script };
}

// ---------------------------------------------------------------- package managers

const STARTS_SCRIPTS = /^(?:ci|i|install|add|publish|pack|version)$/;
const QUIET =
  /^(?:whoami|login|logout|adduser|ping|view|info|show|ls|list|outdated|dist-tag|owner|access|token|audit|search|help)$/;
const PLACES =
  /^(?:-w|--workspaces?|--workspace=.*|-r|--recursive|-F|--filter|--filter=.*|--prefix|--prefix=.*|-C|--dir|--cwd|--cwd=.*)$/;

/** Whether it starts only scripts of package.json that were found, and nothing by a setting. */
function judgePackages(args: readonly string[], { opened, folder }: Ran, facts: Facts): boolean {
  if (facts.odd || args.some((arg) => PLACES.test(arg))) return false;
  if (args.length === 1 && /^(?:-v|--version)$/.test(args[0]!)) return true;
  const [first = 'install', ...rest] = args.filter(
    (arg, at) => !arg.startsWith('-') && !/^--(?:access|tag|otp|registry)$/.test(args[at - 1] ?? ''),
  );
  if (QUIET.test(first)) return !args.includes('--fix');
  if (first === 'config')
    return rest[0] !== 'edit' && /^(?:get|list|delete|set)$/.test(rest[0] ?? '') && isSafeSetting(rest);
  if (first === 'pkg') return rest[0] === 'get';
  if (STARTS_SCRIPTS.test(first)) {
    // Without a name it is this folder. Another one can have scripts that nobody has seen.
    if (/^(?:publish|pack)$/.test(first) && rest.length > 0) return false;
    // Other packages of the project have scripts that run then too. A name with a folder is one of them.
    const others = [...facts.with_own_scripts].some((place) => place !== folder);
    return !others && rest.every((name) => /^(?:@[\w-]+\/)?[\w.^~-]+(?:@[\w.^~*-]+)?$/.test(name));
  }
  const called = first === 'run' || first === 'run-script' ? rest : [first, ...rest];
  const options = args.filter((arg) => arg.startsWith('-'));
  return opened && called.length === 1 && options.every((arg) => /^(?:-s|--silent|--if-present)$/.test(arg));
}

const isSafeSetting = (rest: readonly string[]): boolean =>
  rest[0] !== 'set' || /^(?:\/\/|registry\b|provenance\b|access\b|@[\w-]+:registry)/.test(rest[1] ?? '');

interface Facts {
  /** Names of programs that a package of the project brings along. They come before those of the system. */
  programs: ReadonlySet<string>;
  /** Names of packages that are a folder of the project. */
  packages: ReadonlySet<string>;
  /** Folders with a package.json that has scripts which start by themselves. */
  with_own_scripts: ReadonlySet<string>;
  /** A setting starts something, or a package could not be read. */
  odd: boolean;
}

const BY_ITSELF =
  /^(?:(?:pre|post)?(?:install|prepare|pack|publish|version|dependencies|uninstall)|prepublishOnly)$/;
const MOST_PACKAGES = 500;
const STARTS_BY_SETTING =
  /script-shell|node-options|onload-script|pnpmfile|globalconfig|userconfig|yarnPath|yarn-path|^[ \t]*plugins\s*:|patchedDependencies|configDependencies|^[ \t]*(?:shell|git|node-gyp|prefix)\s*=/im;
/** A version that names a folder of the project, or a change to a package that lies in it. */
const FROM_HERE = /^(?:file|link|portal|workspace|patch):|^\.{0,2}\//;

export const factsOf = (project: ProjectCommands): Facts =>
  project.once('own facts', () => {
    const { files, tree } = project;
    const lists = tree.files.filter((file) => path.posix.basename(file) === 'package.json');
    const settings = ['.npmrc', '.yarnrc', '.yarnrc.yml', 'pnpm-workspace.yaml', 'bunfig.toml'];
    const facts = {
      programs: new Set<string>(),
      packages: new Set<string>(),
      with_own_scripts: new Set<string>(),
      odd:
        lists.length > MOST_PACKAGES ||
        ['.pnpmfile.cjs', '.pnpmfile.mjs', 'binding.gyp'].some((file) => files.has(file)) ||
        settings.some((file) => files.has(file) && STARTS_BY_SETTING.test(files.text(file) ?? 'pnpmfile')) ||
        tree.files.some((file) => /(?:^|\/)node_modules\//.test(file)),
    };
    for (const file of lists.slice(0, MOST_PACKAGES)) {
      const list = jsonFields(files.text(file));
      if (list === null) facts.odd = true;
      else addFacts(list, path.posix.dirname(file).replace(/^\.$/, ''), facts);
    }
    return facts;
  });

type List = Record<string, unknown>;
const isRecord = (value: unknown): value is List => typeof value === 'object' && value !== null;

function addFacts(
  list: List,
  folder: string,
  facts: { programs: Set<string>; packages: Set<string>; with_own_scripts: Set<string>; odd: boolean },
): void {
  const { name, bin, scripts } = list;
  if (typeof name === 'string') {
    facts.packages.add(name);
    if (typeof bin === 'string') facts.programs.add(name.replace(/^@[^/]*\//, ''));
  }
  if (isRecord(bin)) for (const one of Object.keys(bin)) facts.programs.add(one);
  if (isRecord(scripts) && Object.keys(scripts).some((one) => BY_ITSELF.test(one)))
    facts.with_own_scripts.add(folder);
  for (const kind of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'overrides',
    'resolutions',
  ]) {
    const versions = list[kind];
    if (!isRecord(versions)) continue;
    for (const [one, version] of Object.entries(versions)) {
      if (typeof version !== 'string' || !FROM_HERE.test(version)) continue;
      facts.packages.add(one);
      if (!version.startsWith('workspace:')) facts.odd = true;
    }
  }
  if (isRecord(list.pnpm) || 'patchedDependencies' in list) facts.odd = true;
}
