import { type ChildProcess, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path/win32';
import { HERE, partOfWindows, windowsFolder } from './computer.ts';
import { bareEnvironment } from './environment.ts';

/**
 * Everything that `processes.ts` can reach. Volunteers may change that file but not this one, so whatever starts or ends
 * a program or reads the disk is here. It takes nothing but a number that it knows or the marker of a job, and gives
 * back no more than is needed.
 */

type Signal = 'SIGTERM' | 'SIGKILL';

/** The programs that we started, and what the two searches below found of them. Nothing else can be ended from there. */
const ours = new Set<number>();
/** Without functions that somebody could replace. On Linux and macOS, -1 means every program of this person. */
const isOurs = (pid: number): boolean => typeof pid === 'number' && pid > 1 && ours.has(pid);
function known(found: string[]): number[] {
  const others = found.map(Number).filter((pid) => pid > 1 && pid !== process.pid);
  for (const pid of others) ours.add(pid);
  return others;
}

/** What our own code needs to know about a program that it started. Nothing else of it is passed on. */
export interface Running {
  /** Undefined when it could not be started. */
  readonly pid: number | undefined;
  readonly over: boolean;
  kill(signal: Signal): void;
}

export function running(child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>): Running {
  if (child.pid !== undefined) ours.add(child.pid);
  return Object.freeze({
    pid: child.pid,
    get over() {
      return child.exitCode !== null || child.signalCode !== null;
    },
    kill: (signal: Signal) => void (isSignal(signal) && child.kill(signal)),
  });
}

const isSignal = (signal: Signal): boolean => signal === 'SIGTERM' || signal === 'SIGKILL';

/** Null when the program could not be started or reported a problem. */
export type Start = (file: string, args: readonly string[]) => string | null;

const start: Start = (file, args) => {
  const windows = HERE.platform === 'win32';
  const cwd = windows ? windowsFolder(HERE) : '/';
  const env = windows ? bareEnvironment(join(cwd, 'nonexistent'), HERE) : {};
  const { status, stdout } = spawnSync(file, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    // A busy Windows can take more than half a minute to start PowerShell.
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return status === 0 ? stdout.toString('utf8') : null;
};

/** Random enough that no other program has it. An empty one would fit all of them. */
const isMarker = (marker: string): boolean =>
  typeof marker === 'string' && /^INVITEDHANDS_RUN=[\w-]{12,64}$/.test(marker);

function send(pid: number, signal: Signal): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

/** When a program ran, in milliseconds. */
export interface Lifetime {
  readonly pid: number;
  readonly from: number;
  readonly until: number;
}

export interface SystemPrograms {
  readonly platform: NodeJS.Platform;
  /** Linux and macOS: ends one program. */
  endOne(pid: number): void;
  /** Linux and macOS: signals the group that this program leads. */
  endGroup(pid: number, signal: Signal): void;
  /** Windows: ends a program and everything that hangs on it. Says whether that worked. */
  endTreeOnWindows(pid: number): boolean;
  /** Windows: the numbers of the programs that this one started. */
  childrenOnWindows(program: Lifetime): number[];
  /** Linux: the numbers of all other programs that carry this marker in their environment. */
  markedOnLinux(marker: string): number[];
  /**
   * macOS: the same. Programs of Apple hide their environment, so those are missed. Never tried on a Mac: it follows the
   * description of `ps` by Apple.
   */
  markedOnMac(marker: string): number[];
}

/** `run` is replaced in tests, because the programs of one system do not exist on another. */
export const systemPrograms = (here = HERE, run = start): SystemPrograms =>
  Object.freeze({
    platform: here.platform,
    endOne: (pid: number) => void (isOurs(pid) && send(pid, 'SIGKILL')),
    endGroup: (pid: number, signal: Signal) => void (isOurs(pid) && isSignal(signal) && send(-pid, signal)),
    endTreeOnWindows: (pid: number) =>
      isOurs(pid) && run(partOfWindows('taskkill.exe', here), ['/PID', `${pid}`, '/T', '/F']) !== null,
    childrenOnWindows({ pid, from, until }: Lifetime) {
      if (!isOurs(pid)) return [];
      // Plain .NET: a cmdlet would first have to find and load its module, which takes long where there are many.
      const list = run(partOfWindows('WindowsPowerShell\\v1.0\\powershell.exe', here), [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `foreach ($p in ([wmisearcher]'SELECT ProcessId, CreationDate FROM Win32_Process WHERE ParentProcessId=${pid}').Get()) { '{0} {1}' -f $p['ProcessId'], ([DateTimeOffset][System.Management.ManagementDateTimeConverter]::ToDateTime($p['CreationDate'])).ToUnixTimeMilliseconds() }`,
      ]);
      // A child keeps the number of its parent, but that number can be given away again. The times tell.
      return known(
        [...(list ?? '').matchAll(/^(\d{1,10}) (\d{1,15})\s*$/gm)]
          .filter(([, , created]) => Number(created) >= from && Number(created) <= until)
          .map(([, child = '']) => child),
      );
    },
    markedOnLinux(marker: string) {
      if (!isMarker(marker)) return [];
      const found = readdirSync('/proc').filter((entry) => {
        try {
          return (
            /^\d+$/.test(entry) &&
            readFileSync(`/proc/${entry}/environ`, 'latin1').split('\0').includes(marker)
          );
        } catch {
          return false; // Not ours, or already gone.
        }
      });
      return known(found);
    },
    markedOnMac(marker: string) {
      if (!isMarker(marker)) return [];
      // Each line is `<number> <command> <arguments> <environment>`, all separated by spaces.
      const list = run('/bin/ps', ['-E', '-x', '-ww', '-o', 'pid=', '-o', 'command=']) ?? '';
      const lines = list.split('\n').map((line) => line.trim().split(' '));
      return known(lines.filter((words) => words.includes(marker)).map(([number = '']) => number));
    },
  });

export const SYSTEM = systemPrograms();
