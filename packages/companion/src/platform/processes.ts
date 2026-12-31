import { type Lifetime, type Running, SYSTEM } from './system-programs.ts';

/**
 * Decides which programs to end, in which order, and how often to look again. Volunteers may change this file. It can
 * reach only `SYSTEM`, which ends nothing but programs of ours, and `tools/check-open-file.ts` watches over that.
 */

/**
 * Ends a program together with everything it started. The program must have been started as the head of its own group,
 * except on Windows, which has no such groups. Windows also has no polite signal for programs without a window, so there
 * both signals end them at once.
 */
export function endTree(program: Running, signal: 'SIGTERM' | 'SIGKILL', system = SYSTEM): void {
  if (program.pid === undefined) return;
  if (system.platform === 'win32') {
    // Afterwards Windows may already have given this number to another program.
    if (!program.over && !system.endTreeOnWindows(program.pid)) program.kill(signal);
    return;
  }
  system.endGroup(program.pid, signal);
}

/** A program that has ended, and what is known about it. */
export interface Ended extends Lifetime {
  /** `NAME=value`, present in the variables of this program and of everything it started, and nowhere else. */
  marker: string;
}

/**
 * Ends what a program left running outside its group. On Windows this finds direct children only: when one of those
 * has ended as well, nothing leads to its own children. On macOS it finds nothing yet.
 */
export function endStrays(ended: Ended, system = SYSTEM): void {
  if (system.platform === 'win32') {
    for (const pid of system.childrenOnWindows(ended)) system.endTreeOnWindows(pid);
    return;
  }
  if (system.platform !== 'linux') return;
  // Repeated, because a child can start another one between the listing and the signal.
  for (let round = 0; round < 5; round++) {
    const left = system.markedOnLinux(ended.marker);
    if (left.length === 0) return;
    for (const pid of left) system.endOne(pid);
  }
}
