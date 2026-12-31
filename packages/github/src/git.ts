import { spawn } from 'node:child_process';
import { join } from 'node:path';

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
}

/** All that Git gets to see. Only the push may know who this person is. */
export function gitEnvironment(
  { cwd, path, access }: { cwd: string; path: string; access: Access },
  from = process.env,
  platform = process.platform,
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
  if (access === 'person') return env;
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
  const { cwd, program, access = 'none' } = options;
  const asks = access === 'person';
  const env = { ...gitEnvironment({ cwd, path: program.path, access }), ...options.env };
  const guarded = [
    // Our own folder and a name that is never made. Below `/dev/null`, others could leave hooks on Windows.
    ...['-c', `core.hooksPath=${join(cwd, 'no-hooks')}`],
    // Git for Windows keeps the place of its certificates in the settings that are left out. Windows has its own.
    ...(!asks && process.platform === 'win32' ? ['-c', 'http.sslBackend=schannel'] : []),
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
