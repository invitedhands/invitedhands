import { oneLine, shorten } from '@invitedhands/protocol';
import { inside, neverFails } from './outcome.ts';
import { placeOf } from './parts.ts';
import { calledScript, hasTarget, INTERPRETERS, PACKAGE_RUNNERS, ProjectCommands } from './project.ts';
import type { CommandKind, CommandStage } from './types.ts';
import { type Ran, type RanLine, START, Walk } from './walk.ts';
import { givenToShell, namesIn, programOf, setOf, simpleCommands } from './words.ts';

/**
 * Judges a command from its text. The container is what keeps a volunteer safe: it has no network, no privileges and only
 * a copy of the files. These rules exist so that a maintainer does not publish a command that can only fail there, or
 * that was never meant to run on somebody else's computer.
 */

export { type CommandStage, ProjectCommands, simpleCommands };

const CONTAINERS = setOf(
  'docker podman docker-compose nerdctl buildah kubectl helm kind minikube k3d vagrant act skaffold',
);
const NETWORK = setOf('curl wget ssh scp sftp rsync nc netcat telnet ftp ping dig nslookup gh glab hub');
const CLOUD = setOf(
  'aws gcloud gsutil az heroku fly flyctl vercel netlify wrangler firebase terraform tofu pulumi ansible ansible-playbook serverless sls eb cdk doctl railway surge',
);
const PRIVILEGED = setOf('sudo su doas mount umount systemctl service chroot useradd groupadd');
const SYSTEM_PACKAGES = setOf(
  'apt apt-get aptitude apk yum dnf microdnf zypper pacman brew snap choco winget port',
);
const PUBLISHERS = setOf(
  'twine goreleaser semantic-release release-it np auto changesets gh-release lerna-publish',
);
const ACCOUNTS = setOf(
  'snyk sonar-scanner codecov codecovcli coveralls fossa trunk circleci chromatic percy',
);
/** They compare with a list of known problems that they download each time. */
const ONLINE_SCANNERS = setOf(
  'pip-audit safety osv-scanner govulncheck trivy grype cargo-audit bundler-audit bundle-audit',
);
const TASK_RUNNERS = setOf(
  'make gmake just task rake gradle gradlew mvn mvnw composer invoke inv nox tox mage bazel',
);
const DELIVERY =
  /^(?:deploy|publish|release|upload|ship|promote|rollout)(?:[-:_.]|$)|[-:_](?:deploy|publish|release|upload)$/i;
/** `dev:check` is a check for developers, and not a server for them. */
const ENDLESS =
  /^(?!dev[-:_.](?:check|lint|tests?|types|typecheck|format)$)(?:start|dev|serve|server|watch|preview|storybook)(?:[-:_.]|$)|[-:_.]watch$/i;

const INSTALLS: Readonly<Record<string, RegExp>> = {
  npm: /^(?:ci|i|install|add|update)$/,
  pnpm: /^(?:i|install|add|update|fetch|dlx)$/,
  yarn: /^(?:install|add|dlx|upgrade)$/,
  bun: /^(?:i|install|add|update)$/,
  pip: /^(?:install|download|wheel)$/,
  pip3: /^(?:install|download|wheel)$/,
  uv: /^(?:sync|pip|add|lock|tool)$/,
  poetry: /^(?:install|add|update|lock)$/,
  pdm: /^(?:install|sync|add|update)$/,
  pipenv: /^(?:install|sync)$/,
  cargo: /^(?:fetch|install|add|update|vendor)$/,
  go: /^(?:get|install|mod)$/,
  bundle: /^(?:install|update)$/,
  gem: /^(?:install|update)$/,
  composer: /^(?:install|update|require)$/,
  mix: /^(?:deps\.get|local\.hex|local\.rebar)$/,
  dotnet: /^(?:restore|tool)$/,
  rustup: /./,
};
/** Known only by a name in a registry, so they are fetched when they run. */
const DOWNLOAD_AND_RUN = setOf('pipx uvx bunx');
const PUBLISH: Readonly<Record<string, RegExp>> = {
  npm: /^(?:publish|unpublish|login|adduser|token|deprecate|dist-tag|owner|access)$/,
  pnpm: /^(?:publish|login)$/,
  yarn: /^(?:publish|npm|login)$/,
  bun: /^publish$/,
  lerna: /^(?:publish|version)$/,
  changeset: /^(?:publish|version|tag)$/,
  cargo: /^(?:publish|login|yank|owner|release)$/,
  poetry: /^publish$/,
  uv: /^publish$/,
  hatch: /^publish$/,
  flit: /^publish$/,
  pdm: /^publish$/,
  gem: /^(?:push|yank|signin)$/,
  dotnet: /^nuget$/,
  helm: /^push$/,
  mvn: /^(?:deploy|release:.*)$/,
  mvnw: /^(?:deploy|release:.*)$/,
};
/** Names come from files of others, so "constructor" must not find what every object has. */
const listed = (table: Readonly<Record<string, RegExp>>, name: string, action: string): boolean =>
  Object.hasOwn(table, name) && table[name]!.test(action);
/** `CACHE_KEY` is the name of a cache, and everybody may know a public key. */
const SECRET_NAME =
  /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIALS?|(?:^|(?<!CACHE|PUBLIC)_)(?:KEY|AUTH|PAT|DSN))$/;

/** Why this command cannot be part of the policy, as the end of a sentence. Null when nothing speaks against it. */
export function commandProblem(
  command: string,
  stage: CommandStage,
  project: ProjectCommands,
): string | null {
  const problem =
    firstProblem(command, stage, project) ?? (stage === 'prepare' ? null : neverFails(command, project));
  // It can repeat names from the files of the project.
  return problem && shorten(oneLine(problem), 300);
}

function firstProblem(command: string, stage: CommandStage, project: ProjectCommands): string | null {
  const lines: RanLine[] = [];
  for (const line of new Walk(project).line(command, START)) {
    // Whatever is only a guess, or starts without being named, says too little to refuse a command.
    if (!line.is_named) continue;
    const problem =
      textProblem(line, line.from === null && lines.length === 0) ??
      firstOf(line.commands, (ran) => programProblem(ran, stage, project));
    if (problem) return withPlace(line, problem);
    lines.push(line);
  }
  if (lines.length === 0) return 'it is empty';
  // Checked last, because "it deploys" explains more than "it opens an address".
  return firstOf(lines, (line) => {
    const problem = addressProblem(line.text, stage);
    return problem && withPlace(line, problem);
  });
}

const withPlace = ({ within }: RanLine, problem: string): string =>
  within === null ? problem : inside(within, problem);

function firstOf<T>(items: readonly T[], problemOf: (item: T) => string | null): string | null {
  for (const item of items) {
    const problem = problemOf(item);
    if (problem) return problem;
  }
  return null;
}

/** `isWhole`: it is the command itself. Scripts have syntax that is not understood here, and that is no mistake. */
function textProblem({ text, unread, commands }: RanLine, isWhole: boolean): string | null {
  if (unread === 'late') return 'there was not enough time to check it';
  if (unread === 'loop') return 'it calls other commands too many times to be checked';
  if (unread === 'long') return 'it is too long to be checked';
  if (/\$\{\{|\$\{?(?:GITHUB|RUNNER|CI|CIRCLE)_/.test(text))
    return 'it uses a value that exists only in your CI';
  const secret = [...text.matchAll(/\$\{?([A-Za-z_]\w*)/g)].find(([, name = '']) => SECRET_NAME.test(name));
  if (secret) return `it needs the secret ${secret[1]}, and nobody else may have it`;
  if (!isWhole) return null;
  if (unread === 'quote') return 'it has a quote that is not closed';
  return commands.length === 0 ? 'it is empty' : null;
}

function addressProblem(text: string, stage: CommandStage): string | null {
  const addresses = text.match(/\b(?:https?|git|ssh|ftp)(?:\+\w+)?:\/\/[^\s'"]+|\bgit@[\w.-]+:/g) ?? [];
  if (!addresses.some((address) => !/^https?:\/\/(?:localhost|127\.0\.0\.1)\b/.test(address))) return null;
  return stage === 'prepare'
    ? 'it names an address, and only the public package registries can be reached'
    : 'it opens an address, and there is no network';
}

/** About one program. What it runs in the project is looked at by itself. */
function programProblem(ran: Ran, stage: CommandStage, project: ProjectCommands): string | null {
  const [word = '', ...args] = ran.words;
  const name = programOf(word);
  const plain = args.filter((arg) => !arg.startsWith('-'));
  const action = plain[0] ?? '';
  if (PRIVILEGED.has(name) || ran.wrappers.some((one) => PRIVILEGED.has(one)))
    return 'it needs administrator rights';
  if (CONTAINERS.has(name)) return 'it needs Docker or a cluster, and there is none inside the container';
  if (SYSTEM_PACKAGES.has(name)) return 'it installs system packages. Choose an image that already has them';
  if (CLOUD.has(name)) return 'it works on a cloud service';
  if (PUBLISHERS.has(name) || listed(PUBLISH, name, action)) return 'it publishes something';
  if (ACCOUNTS.has(name)) return 'it needs an account at a service';
  if (ONLINE_SCANNERS.has(name) || isOnlineAudit(name, args))
    return 'it downloads a list of known problems, and there is no network';
  if (name === 'git') return 'it needs Git, and the container holds only the files of the project';
  if (NETWORK.has(name)) return 'it uses the network';
  if (name === 'eval' || name === 'source' || name === '.') return 'it runs text that cannot be checked';
  const more = needsMore(name, args);
  if (more) return more;
  if (stage !== 'prepare' && downloads(ran.words)) return 'it downloads packages. That belongs under prepare';
  if (args.some((arg) => arg === '--watch' || arg === '--watchAll'))
    return 'it waits for changes and never ends';
  if (stage === 'checks' && changesFiles(name, args))
    return 'it changes files instead of reporting a problem';
  if (INTERPRETERS.has(name)) {
    const { text, script } = givenToShell(args);
    if (text === undefined && script === undefined) return 'it runs text that cannot be checked';
    return ran.opened ? null : `the script ${script} could not be read`;
  }
  if (PACKAGE_RUNNERS.has(name)) return scriptProblem(name, ran, project);
  if (!TASK_RUNNERS.has(name)) return null;
  return nameProblem(plain) ?? (name === 'make' || name === 'gmake' ? targetProblem(ran, project) : null);
}

function targetProblem({ words, folder }: Ran, project: ProjectCommands): string | null {
  const place = placeOf(words, folder, project);
  if (!place) return null;
  const { targets } = place.part;
  if (targets === null) return `there is no Makefile${inFolder(place.folder)}`;
  const missing = namesIn(place.rest.slice(1)).find((target) => !hasTarget(targets, target));
  return missing === undefined ? null : `the Makefile${inFolder(place.folder)} has no target "${missing}"`;
}

const inFolder = (folder: string): string => (folder === '' ? '' : ` in ${folder}`);

function scriptProblem(runner: string, { words, folder }: Ran, project: ProjectCommands): string | null {
  const place = placeOf(words, folder, project);
  // The name can belong to several parts of the project then, so only the name can be judged.
  if (!place) return nameProblem(namesIn(words.slice(1)));
  const plain = namesIn(place.rest.slice(1));
  const script = calledScript(runner, plain);
  if (script === null) return null;
  const { scripts } = place.part;
  const isTold = plain[0] !== script || script === 'test' || script === 'start';
  if (!isTold && !scripts?.has(script)) return null;
  if (scripts === null) return `there is no package.json${inFolder(place.folder)} that could be read`;
  const text = scripts.get(script);
  if (text === undefined) return `package.json${inFolder(place.folder)} has no script "${script}"`;
  const sounds = nameProblem([script]);
  if (sounds) return sounds;
  if (ENDLESS.test(script)) return `the script "${script}" sounds like a program that never ends`;
  return /no test specified/.test(text) ? `the script "${script}" is only the placeholder of npm` : null;
}

/** Only the project and the home folder can be written there, and only package registries can be reached. */
function needsMore(name: string, args: string[]): string | null {
  if (name === 'rustup') return 'it changes the toolchain, and only the image decides about that';
  if (name === 'pre-commit' || name === 'tox' || name === 'nox')
    return `${name} installs its tools while it runs. Name the commands themselves that it calls`;
  if (name === 'corepack') return 'it installs for the whole system, which is read-only';
  if (['playwright', 'cypress', 'puppeteer'].includes(name) && args[0] === 'install')
    return 'it downloads a browser, which no package registry has';
  const everywhere = args.some((arg) => arg === '-g' || arg === '--global' || arg === '--location=global');
  if (PACKAGE_RUNNERS.has(name) && everywhere && !args.some((arg) => arg.startsWith('--prefix')))
    return 'it installs for the whole system, and only the project and the home folder can be written';
  return null;
}

function nameProblem(names: string[]): string | null {
  const delivery = names.find((name) => DELIVERY.test(name));
  if (delivery) return `"${delivery}" sounds like publishing or deploying`;
  const docker = names.find((name) => /(?:^|[-:_.])docker(?:[-:_.]|$)/i.test(name));
  return docker ? `"${docker}" sounds like it needs Docker` : null;
}

/** These change files only when they are told to. */
const WHEN_TOLD: Readonly<Record<string, RegExp>> = {
  ...{ gofmt: /^-w$/, gofumpt: /^-w$/, goimports: /^-w$/, prettier: /^-w$/, shfmt: /^-w$/ },
  ...{ 'clang-format': /^-i$/, yapf: /^(?:-i|--in-place)$/, autopep8: /^(?:-i|--in-place)$/ },
  rubocop: /^(?:-[axA]|--auto-correct(?:-all)?)$/,
};
/** These change files unless they are told to report. The same letter means something else in each of them. */
const UNLESS_TOLD: Readonly<Record<string, RegExp>> = {
  black: /^--(?:check|diff)$/,
  isort: /^(?:-c|--check(?:-only)?|--diff|--df)$/,
  rustfmt: /^--check$/,
  'cargo fmt': /^--check$/,
  'ruff format': /^--(?:check|diff)$/,
  'mix format': /^--(?:check-formatted|dry-run)$/,
  'dotnet format': /^--verify-no-changes$/,
};

/** Such a command passes whatever it finds, so it would check nothing. */
function changesFiles(name: string, args: string[]): boolean {
  const has = (option: RegExp | undefined): boolean => args.some((arg) => option?.test(arg));
  if (has(/^--(?:write|fix|fix-only|apply|apply-unsafe|in-place|autocorrect(?:-all)?)$/)) return true;
  if (Object.hasOwn(WHEN_TOLD, name)) return has(WHEN_TOLD[name]);
  // `cargo +nightly fmt` and `dotnet format whitespace`
  const action = args.find((arg) => !/^[-+]/.test(arg)) ?? '';
  const reports = [name, `${name} ${action}`].find((key) => Object.hasOwn(UNLESS_TOLD, key));
  return reports !== undefined && !has(UNLESS_TOLD[reports]);
}

function isOnlineAudit(name: string, args: string[]): boolean {
  if (name === 'cargo' && args[0] === 'deny') return args[2] === undefined || args.includes('advisories');
  if (name === 'semgrep') return args.some((arg) => /^(?:ci|(?:--config=)?(?:auto|[pr]\/.+))$/.test(arg));
  return ['npm', 'pnpm', 'yarn', 'bun', 'cargo', 'composer'].includes(name) && args[0] === 'audit';
}

/** Every simple command that a command leads to, as text, with scripts and make targets opened up. */
export const reaches = (command: string, project: ProjectCommands): readonly string[] =>
  project.once(`reaches\n${command}`, () =>
    [...new Walk(project).line(command, START)].flatMap(({ commands }) =>
      commands.map(({ words: [word = '', ...args] }) => [programOf(word), ...args].join(' ')),
    ),
  );

const downloads = ([word = '', ...args]: readonly string[]): boolean => {
  const name = programOf(word);
  const [action = '', what = ''] = args.filter((arg) => !arg.startsWith('-'));
  return (
    listed(INSTALLS, name, action) || DOWNLOAD_AND_RUN.has(name) || (name === 'go' && what.includes('@'))
  );
};
/** They get something ready and say nothing about the project. */
const GETS_READY = setOf('cd echo set export mkdir source . true');

/** Whether a command only fetches packages. With a test next to it, the test would run while they are fetched. */
export function installs(command: string): boolean {
  const programs = simpleCommands(command) ?? [];
  return programs.some(downloads) && programs.every((words) => downloads(words) || GETS_READY.has(words[0]!));
}

const BY_NAME: [CommandKind, RegExp][] = [
  ['test', /^(?:tests?|unit|spec)(?:[-:_.]|$)|[-:_.]tests?$/i],
  ['format', /^(?:fmt|format|prettier)(?:[-:_.]|$)/i],
  ['types', /^(?:types?|typecheck|type-check|check-types|tsc|mypy)(?:[-:_.]|$)/i],
  ['lint', /^(?:lint|eslint|style|vet|clippy)(?:[-:_.]|$)|^check$/i],
  ['security', /^(?:security|audit|sast|bandit|gosec)(?:[-:_.]|$)/i],
  ['build', /^(?:build|compile|bundle|dist)(?:[-:_.]|$)/i],
];
/** For the names that people give to scripts and make targets. */
export const kindByName = (name: string): CommandKind =>
  BY_NAME.find(([, pattern]) => pattern.test(name))?.[0] ?? 'other';
