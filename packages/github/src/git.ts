import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { join, posix, win32 } from 'node:path';

/** Git, started so that nothing of a project and nothing of this computer decides what it does. */

export interface GitProgram {
  file: string;
  path: string;
  /** The full path of the program `gh`, if it is on this computer. */
  gh?: string;
}

export class SubmissionError extends Error {}

export class GitFailed extends SubmissionError {
  readonly problem: string;
  constructor(message: string, problem: string) {
    super(message);
    this.problem = problem;
  }
}

const SAFE_ENV = [
  ...['LANG', 'TMPDIR'],
  // Programs on Windows need these. They name folders of the system.
  ...[
    'SystemRoot',
    'SystemDrive',
    'windir',
    'ComSpec',
    'PATHEXT',
    'ProgramFiles',
    'ProgramData',
    'TEMP',
    'TMP',
  ],
];
/** Where a person's Git settings and logins live. Only the push may see them. */
const PERSONAL_ENV = [
  ...['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'SSH_AUTH_SOCK'],
  // On Linux, the way to the place where the system keeps logins.
  ...['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_STATE_HOME', 'GH_CONFIG_DIR'],
];

/** Whose settings and logins Git sees: nobody's, those of the person, or only what `gh` needs to find its login. */
export type Access = 'none' | 'person' | 'gh';

export interface GitOptions {
  program: GitProgram;
  cwd: string;
  input?: string;
  /** Only for the push. */
  access?: Access;
  env?: Record<string, string>;
  /** The folder of the project that the person works in. Nothing in it is taken for a folder of theirs. */
  project?: string | undefined;
}

/** Where the folders of a person lie below their home folder. */
const PERSONAL_FOLDERS = {
  HOME: [],
  USERPROFILE: [],
  APPDATA: ['AppData', 'Roaming'],
  LOCALAPPDATA: ['AppData', 'Local'],
  XDG_CONFIG_HOME: ['.config'],
  XDG_STATE_HOME: ['.local', 'state'],
} as const;

/** The home folder as the account of this computer has it, or null where the account stands in no list. */
function accountHome(): string | null {
  try {
    return userInfo().homedir || null;
  } catch {
    return null;
  }
}

/** Paths that the variables name besides the folders above. A usual one lies outside of the home folder. */
const OTHER_PLACES = ['SSH_AUTH_SOCK', 'XDG_RUNTIME_DIR'] as const;

interface Bounds {
  /** Null where the account of this computer stands in no list. */
  account: string | null;
  /** Null to leave folders outside of the account as they are. */
  home: string | null;
  project: string | undefined;
  /** The folder of the job, which is ours. */
  cwd: string;
}

/** Replaces every folder that the variables name outside of the home folder of the account, or in the project. */
function keepToAccount(
  env: Record<string, string>,
  { account, home, project, cwd }: Bounds,
  platform: NodeJS.Platform,
): void {
  const rules = platform === 'win32' ? win32 : posix;
  const within = (folder: string, place: string): boolean => {
    const way = rules.relative(folder, place);
    return way !== '..' && !way.startsWith(`..${rules.sep}`) && !rules.isAbsolute(way);
  };
  // Somebody who works in their home folder, or above it, has no project that could be told apart from it.
  const apart =
    project !== undefined && (account === null || !within(project, account)) ? project : undefined;
  const inProject = (place: string): boolean =>
    apart !== undefined && (!rules.isAbsolute(place) || within(apart, place));
  const untrusted = (place: string): boolean =>
    inProject(place) || (home !== null && (!rules.isAbsolute(place) || !within(home, place)));
  for (const [name, below] of Object.entries(PERSONAL_FOLDERS)) {
    if (!env[name] || !untrusted(env[name])) continue;
    if (account !== null) env[name] = rules.join(account, ...below);
    // Node would add the real one on Windows if it were missing.
    else if (platform === 'win32' && name === 'USERPROFILE') env[name] = cwd;
    else delete env[name];
  }
  // `gh` then looks in its usual place, below the folders above.
  if (env.GH_CONFIG_DIR && untrusted(env.GH_CONFIG_DIR)) delete env.GH_CONFIG_DIR;
  for (const name of OTHER_PLACES) if (env[name] && inProject(env[name])) delete env[name];
}

/** All that Git gets to see. Only the push may know who this person is. */
export function gitEnvironment(
  { cwd, path, access, project }: { cwd: string; path: string; access: Access; project?: string | undefined },
  from = process.env,
  platform = process.platform,
  account = accountHome(),
): Record<string, string> {
  const env: Record<string, string> = {
    PATH: path,
    // Then Windows starts nothing from the current folder, which it otherwise tries first.
    ...(platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1' } : {}),
    GIT_TERMINAL_PROMPT: access === 'person' ? '1' : '0',
    LC_ALL: 'C',
  };
  const names = [...SAFE_ENV, ...(access === 'none' ? [] : PERSONAL_ENV)];
  for (const name of names) if (from[name]) env[name] = from[name];
  const bounds = { account, home: account, project, cwd };
  // With `gh` alone, only what lies in the project is replaced.
  if (access === 'gh') keepToAccount(env, { ...bounds, home: null }, platform);
  if (access === 'person') {
    keepToAccount(env, bounds, platform);
    // On Windows, Node adds these two from our own environment when they are missing, and Git can take its home from them.
    const { HOMEDRIVE = '', HOMEPATH } = from;
    if (platform === 'win32' && HOMEPATH) {
      const own: Record<string, string> = { HOME: `${HOMEDRIVE}${HOMEPATH}` };
      keepToAccount(own, bounds, platform);
      const home = own.HOME ?? cwd;
      const drive = win32.parse(home).root.replace(/\\$/, '');
      env.HOMEDRIVE = drive;
      env.HOMEPATH = home.slice(drive.length);
    }
    return { ...env, GIT_CONFIG_NOSYSTEM: '1' };
  }
  return {
    ...env,
    ...(access === 'gh'
      ? { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
      : // Node would add the real USERPROFILE on Windows if it were missing here.
        { HOME: cwd, USERPROFILE: cwd }),
    GIT_CONFIG_NOSYSTEM: '1',
    // Git for Windows translates exactly this name.
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
}

/**
 * Where a usual installation keeps the login. It names that in the settings of the whole computer, which are left out.
 * Added after the person's own settings, so whatever they chose is asked first.
 */
const LOGIN_STORES: Partial<Record<NodeJS.Platform, string>> = { win32: 'manager', darwin: 'osxkeychain' };
const usualLogin = (platform: NodeJS.Platform): string[] => {
  const store = LOGIN_STORES[platform];
  return store ? ['-c', `credential.helper=${store}`] : [];
};

/** Git hands this to a shell, also on Windows. The empty one first removes every other helper that Git knows. */
const onlyLoginOf = (gh: string): string[] => [
  ...['-c', 'credential.helper='],
  ...['-c', `credential.helper=!'${gh.replaceAll("'", "'\\''")}' auth git-credential`],
];

/**
 * The address with the account that was announced to the person. Git then takes no other login that it finds, such as one
 * in `~/.netrc`, and `gh` gives nothing for an account that it is not signed in with any more.
 */
export function asAccount(address: string, login: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(login))
    throw new SubmissionError('the name of the GitHub account is not usable');
  return address.replace(/^(https?:\/\/)(?=[^/@]+\/)/, `$1${login}@`);
}

export function git(args: string[], options: GitOptions): Promise<string> {
  const { cwd, program, access = 'none', project } = options;
  const asks = access === 'person';
  const env = { ...gitEnvironment({ cwd, path: program.path, access, project }), ...options.env };
  const guarded = [
    // Our own folder and a name that is never made. Below `/dev/null`, others could leave hooks on Windows.
    ...['-c', `core.hooksPath=${join(cwd, 'no-hooks')}`],
    // Git for Windows keeps the place of its certificates in the settings that are left out. Windows has its own.
    ...(process.platform === 'win32' ? ['-c', 'http.sslBackend=schannel'] : []),
    ...(asks ? usualLogin(process.platform) : []),
    ...(access === 'gh' && program.gh ? onlyLoginOf(program.gh) : []),
    ...['-c', 'protocol.ext.allow=never'],
    // GitHub redirects from a renamed or transferred repository, and a push must not follow it to a new owner.
    ...['-c', 'http.followRedirects=false'],
    ...args,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(program.file, guarded, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', asks ? 'inherit' : 'pipe'],
      windowsHide: !asks,
      // A push may wait for the person to log in, so it gets longer.
      timeout: (asks ? 10 : 3) * 60_000,
    });
    const out: Buffer[] = [];
    let problem = '';
    const words = new TextDecoder();
    child.stdout!.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      problem = (problem + words.decode(chunk, { stream: true })).slice(-2000);
    });
    child.on('error', () => reject(new SubmissionError('Git is not installed or could not be started')));
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else
        reject(
          new GitFailed(
            `git ${args[0]} failed: ${problem.trim().split('\n').at(-1) || `exit ${code}`}`,
            problem,
          ),
        );
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(options.input ?? '');
  });
}

/** `place`: whose branch it is, for the sentence. Nobody saw what Git said, so this has to tell what the person can do. */
export function whyNotPushed(problem: string, place: string): string {
  if (/could not read|authentication failed|terminal prompts disabled|error: 40[13]/i.test(problem))
    return 'GitHub did not accept the login of the program "gh". To sign in again: gh auth login';
  if (problem.includes('[rejected]'))
    return `${place} already has a branch with this name and other work in it`;
  if (/could not resolve|unable to access|timed out|connection/i.test(problem))
    return 'GitHub could not be reached';
  return 'GitHub did not take the branch';
}
