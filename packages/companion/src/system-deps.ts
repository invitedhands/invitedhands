import { execFile, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { OFFERED } from './background/ready.ts';
import { thisSystem } from './background/timer.ts';
import type { Deps } from './context.ts';
import { exitCodeOf } from './errors.ts';
import type { Gh } from './github-login.ts';
import { OWN_ON } from './maintainer/own-switch.ts';
import { TOKEN_VARIABLE } from './maintainer/personal-token.ts';
import {
  browserCommand,
  findProgram,
  HERE,
  neutralFolder,
  onlyInstalled,
  partOfWindows,
  pick,
  searchFolders,
  statePaths,
  trustedHome,
  WINDOWS_VARIABLES,
} from './platform/index.ts';
import { updatesHere } from './program/here.ts';
import { ourRecord } from './record/ours.ts';
import type { RunnerPort } from './runner-port.ts';
import { ensurePrivateDir, removePrivate, writePrivate } from './state/files.ts';
import { StreamPrompter, Terminal } from './terminal.ts';
import { WATCH_ON } from './watch/here.ts';

/** The real world: this terminal, this network, this computer. Loaded in pieces so that `--help` stays instant. */

async function loadRunner(deps: Pick<Deps, 'env' | 'platform' | 'home' | 'cwd'>): Promise<RunnerPort> {
  const { createRunner } = await import('./runner/index.ts');
  const { stateDir } = statePaths(deps.env, deps.platform, deps.home, deps.cwd);
  const runner = createRunner({ state_dir: stateDir });
  return {
    ...runner,
    run: (work, options) => {
      ensurePrivateDir(stateDir);
      return runner.run(work, options);
    },
  };
}

/** For everything that is started from here. The token is for this program alone. Windows ignores upper and lower case. */
const handedOn = (): Record<string, string | undefined> => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== TOKEN_VARIABLE),
  ),
  ...onlyInstalled(),
});

function gitSetting(name: string, cwd: string): Promise<string | null> {
  const git = findProgram('git');
  if (!git) return Promise.resolve(null);
  return new Promise((resolve) => {
    const options = { cwd, env: handedOn(), timeout: 5000 };
    execFile(git, ['config', '--get', name], options, (error, stdout) => {
      resolve(error ? null : stdout.trim() || null);
    });
  });
}

const LEAD_ON_MS = 60 * 1000;

/** For systems on which other users can see the address that a browser is started with. */
function leadOnFile(url: string, home: string, cwd: string): string {
  const paths = statePaths(process.env, process.platform, home, cwd);
  ensurePrivateDir(paths.stateDir);
  writePrivate(
    paths.leadOn,
    `<!doctype html><meta http-equiv="refresh" content="0; url=${url}"><a href="${url}">Continue</a>\n`,
  );
  setTimeout(() => removePrivate(paths.leadOn), LEAD_ON_MS).unref();
  return paths.leadOn;
}

/** Without a screen, Linux could start an editor inside somebody's terminal. Never tried on macOS and Windows. */
function textCommand(file: string): [string, string[]] | null {
  if (process.platform === 'darwin') return ['/usr/bin/open', ['-t', file]];
  if (process.platform === 'win32') return [partOfWindows('notepad.exe', HERE), [file]];
  const opener = process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? findProgram('xdg-open') : null;
  return opener ? [opener, [file]] : null;
}

function openWith(command: [string, string[]] | null): Promise<boolean> {
  if (!command) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(command[0], command[1], {
      // Not where this was started, which can be the project of a stranger.
      cwd: neutralFolder(),
      env: handedOn(),
      stdio: 'ignore',
      detached: true,
    });
    // Some openers stay until the browser is closed, so running for a moment counts as success.
    const patience = setTimeout(() => resolve(true), 3000);
    const done = (opened: boolean): void => {
      clearTimeout(patience);
      resolve(opened);
    };
    child.on('error', () => done(false));
    child.on('exit', (code) => done(code === 0));
    child.unref();
  });
}

/** What `gh` needs to find its own login. A key in a variable is never passed on, so it is not used either. */
const FOR_GH = [
  ...[
    'HOME',
    'XDG_CONFIG_HOME',
    'XDG_STATE_HOME',
    'GH_CONFIG_DIR',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
  ],
  ...['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', ...WINDOWS_VARIABLES],
];

function runGh(file: string): Gh {
  const env = {
    ...onlyInstalled(),
    ...pick(FOR_GH),
    PATH: searchFolders(HERE).join(path.delimiter),
    ...{ GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' },
  };
  return (args, input) =>
    new Promise((resolve) => {
      const options = {
        ...{ cwd: neutralFolder(), env, timeout: 60_000, windowsHide: true },
        maxBuffer: 32 * 1024 * 1024,
      };
      const child = execFile(file, [...args], options, (error, stdout) => {
        resolve({ code: exitCodeOf(error), out: stdout });
      });
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    });
}

export function systemDeps(): Deps {
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const terminal = new Terminal(
    process.stdout,
    process.stderr,
    new StreamPrompter(process.stdin, process.stdout, interactive),
  );
  const cwd = process.cwd();
  const home = trustedHome(homedir(), cwd);
  const base = { env: process.env, platform: process.platform, home, cwd };
  let runner: Promise<RunnerPort> | null = null;
  const gh = findProgram('gh');
  const updates = updatesHere();
  const record = ourRecord();
  return {
    ...base,
    terminal,
    stdin: process.stdin,
    stdout: process.stdout,
    now: Date.now,
    fetch: globalThis.fetch,
    runner: () => {
      runner ??= loadRunner(base);
      return runner;
    },
    // Not from the runner, which would make every command slower.
    tidyUp: async (settings) => (await import('./runner/leftovers.ts')).tidyUp(settings),
    prepareBranch: async () => {
      const { prepareBranch, SubmissionError } = await import('@invitedhands/github/fork');
      const file = findProgram('git');
      if (!file) throw new SubmissionError('Git is not installed');
      const git = { file, path: searchFolders(HERE).join(path.delimiter), ...(gh ? { gh } : {}) };
      return (options) => prepareBranch({ ...options, git });
    },
    prepareOwnBranch: async () => {
      const { prepareOwnBranch } = await import('@invitedhands/github/own-branch');
      const file = findProgram('git');
      if (!file) return null;
      const git = { file, path: searchFolders(HERE).join(path.delimiter), ...(gh ? { gh } : {}) };
      return (options) => prepareOwnBranch({ ...options, git });
    },
    gitIdentity: async () => {
      // From the home folder, so that a repository in the current folder cannot suggest a name.
      const from = path.resolve(home);
      const [name, email] = [await gitSetting('user.name', from), await gitSetting('user.email', from)];
      return name && email ? { name, email } : null;
    },
    ...(OFFERED || WATCH_ON ? { system: { ...thisSystem(onlyInstalled()), jobs: OFFERED } } : {}),
    ...(gh ? { gh: runGh(gh) } : {}),
    ...(updates ? { updates } : {}),
    ...(record ? { record } : {}),
    watch: WATCH_ON,
    own: OWN_ON,
    openBrowser: (url) => openWith(browserCommand(url, (to) => leadOnFile(to, home, cwd))),
    openText: (file) => openWith(textCommand(file)),
    onInterrupt: (handler) => {
      // Ctrl+C, the end of the program, and a closed window. After the last one there is nothing left to write to, and
      // that must not end us before the assistant and its folder are gone.
      const closed = (): void => {
        for (const stream of [process.stdout, process.stderr]) stream.on('error', () => undefined);
        handler();
      };
      const signals = { SIGINT: handler, SIGTERM: handler, SIGHUP: closed } as const;
      const each = Object.entries(signals) as [keyof typeof signals, () => void][];
      for (const [signal, then] of each) process.on(signal, then);
      return () => {
        for (const [signal, then] of each) process.off(signal, then);
      };
    },
  };
}
