import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { CliError, EXIT, exitCodeOf, messageOf } from '../errors.ts';
import { isInProject } from '../platform/computer.ts';
import { isFullPath, pick, searchFolders, trustedHome, WINDOWS_VARIABLES } from '../platform/index.ts';
import { hasItsNode, installedAt, rememberNode, rememberWhereFrom } from '../program/came-from.ts';
import { ownFolder, readOwn } from '../program/own.ts';
import { type ProgramPlace, placeHere, settle } from '../program/place.ts';
import { lstatOrNull } from '../state/files.ts';
import { type Entry, entryFor, oddName, type Start, type Step } from './entry.ts';
import { isBusy } from './load.ts';
import { isOfAProject } from './of-a-project.ts';

/** Puts the entry into the timer of this computer, and takes it away again. Only after a yes of the person. */

/** Runs a program of the system. Null means that it could not be started. */
export type RunSystem = (step: Step) => Promise<{ code: number | null; out: string }>;

export interface System {
  run: RunSystem;
  node: string;
  /** The timer finds it there after every update. */
  script: string;
  /** The folder of our own for that, and what puts this version there. Neither when it runs from the source. */
  place?: ProgramPlace;
  settle?(): Promise<void>;
  /** The folder from which the person started this program. Null when it was the timer, or the source. */
  from?: string | null;
  uid: number | null;
  /** False: it is only there for the watch, and no job may start by itself in this version. */
  jobs?: boolean;
  /** Whether the computer has something better to do. Takes a while to find out. */
  isBusy(): Promise<boolean>;
}

/** What these programs need to find the person's session and settings. Nothing else of the environment is passed. */
const SESSION = [
  ...['HOME', 'PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME'],
  ...['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', ...WINDOWS_VARIABLES],
];

function whereItStarts(): Pick<System, 'script' | 'place' | 'settle' | 'from'> {
  const own = ownFolder();
  const place = own === null ? null : placeHere();
  if (own !== null && place !== null)
    return {
      ...{ script: place.paths.start, place, from: installedAt(place) },
      settle: () => settle(place, readOwn(own)),
    };
  // In the same form as this file, whether it was compiled or not.
  return { script: fileURLToPath(new URL(`../cli${path.extname(import.meta.url)}`, import.meta.url)) };
}

/** What leads a program of the system to the person's session and settings. */
const LEADING = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'LOCALAPPDATA'];

/** Variables that name the home folder. */
const HOMES = ['HOME', 'USERPROFILE'];

/** Without what a project set to lead into itself. */
function session(env: Record<string, string>): Record<string, string> {
  const here = { platform: process.platform };
  const cwd = process.cwd();
  const home = trustedHome(homedir(), cwd);
  return Object.fromEntries(
    Object.entries(env)
      .filter(([name, value]) => !LEADING.includes(name) || !isInProject(value, cwd, home, here))
      .map(([name, value]) => [name, HOMES.includes(name) ? trustedHome(value, cwd) : value]),
  );
}

export const thisSystem = (env: Record<string, string>): System => ({
  run: ({ file, args, minutes }) =>
    new Promise((resolve) => {
      const options = {
        env: { ...env, ...session(pick(SESSION)), LC_ALL: 'C' },
        cwd: path.dirname(file),
        timeout: minutes === undefined ? 20_000 : minutes * 60_000,
        windowsHide: true,
      };
      execFile(file, args, options, (error, stdout) => {
        resolve({ code: exitCodeOf(error), out: stdout });
      });
    }),
  node: process.execPath,
  ...whereItStarts(),
  uid: process.getuid?.() ?? null,
  isBusy: () => isBusy(),
});

/** Folders of our own files that a variable can move. A project can set them for whatever runs inside it. */
const MOVABLE = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME'] as const;

export class Timer {
  readonly #ctx: Context;
  readonly #system: System | null;

  constructor(ctx: Context) {
    this.#ctx = ctx;
    this.#system = ctx.deps.system ?? null;
  }

  #start({ node, script }: System): Start {
    const { env, platform, home } = this.#ctx.deps;
    const here = { platform, env };
    const all = searchFolders(here).filter((folder) => !isOfAProject(folder, home));
    const folders = [...new Set([path.dirname(node), ...all])];
    return {
      node,
      script,
      // Where the assistant and Git are found, and where this program keeps its own files.
      env: { PATH: folders.join(path.delimiter), ...pick(MOVABLE, { platform, env: this.#env() }) },
    };
  }

  /** The environment without moved folders that the timer must not keep: relative ones, and those inside a project. */
  #env(): Context['deps']['env'] {
    const { env, platform, home, cwd } = this.#ctx.deps;
    const clean = { ...env };
    const inProject = (folder: string): boolean =>
      isInProject(folder, cwd, home, { platform }) ||
      // The marks of a project can only be seen on the system itself.
      ((platform !== 'win32' || process.platform === 'win32') && isOfAProject(folder, home));
    for (const name of [...MOVABLE, ...(platform === 'win32' ? (['LOCALAPPDATA'] as const) : [])]) {
      const folder = clean[name];
      if (folder && (!isFullPath(folder, { platform }) || inProject(folder))) delete clean[name];
    }
    return clean;
  }

  #entry(system: System, minute = 0): Entry {
    const { platform, home, cwd } = this.#ctx.deps;
    return entryFor({ env: this.#env(), platform, home, cwd, uid: system.uid }, this.#start(system), minute);
  }

  /** Where the person finds it. */
  get where(): string {
    return this.#system ? this.#entry(this.#system).where : 'the timer of your computer';
  }

  /** Files of ours outside of our own folders. */
  get files(): string[] {
    if (!this.#system) return [];
    return this.#entry(this.#system)
      .files.map((file) => file.path)
      .filter((file) => lstatOrNull(file) !== null);
  }

  get on(): boolean {
    return this.files.length > 0;
  }

  /** Why it cannot be done on this computer, or null. Changes nothing. */
  async whyNot(): Promise<string | null> {
    const system = this.#system;
    if (!system) return 'This computer has no timer that this program knows.';
    // `script` is our own copy at a fixed place, so only `from` shows where the running program came from.
    if ([system.script, system.from].some((place) => place && /[\\/]_npx(?:[\\/]|$)/.test(place)))
      return 'This program was started with npx and is not installed, so the timer would not find it later.';
    if (isOfAProject(path.dirname(system.node), this.#ctx.deps.home))
      return 'This program was started with a Node.js that came with a project. Start it again outside of that project.';
    const clean = this.#env();
    const moved = [...MOVABLE, 'LOCALAPPDATA'].find((name) => this.#ctx.deps.env[name] && !clean[name]);
    if (moved && isFullPath(this.#ctx.deps.env[moved] ?? '', this.#ctx.deps))
      return `${moved} points into a project. Start this again outside of that project.`;
    if (oddName(this.#start(system)) !== null)
      return 'A folder on this computer has a sign in its name that a timer would misunderstand.';
    for (const step of this.#entry(system).check)
      if ((await system.run(step)).code !== 0)
        return this.#ctx.deps.platform === 'linux'
          ? 'This Linux has no timer for its users (systemd), or it does not answer.'
          : 'The timer of this computer does not answer.';
    return null;
  }

  async add(minute: number): Promise<void> {
    const system = this.#system;
    if (!system) throw new CliError(EXIT.problem, 'This computer has no timer that this program knows.');
    await this.remove();
    try {
      await system.settle?.();
      rememberWhereFrom(system);
      rememberNode(system, system.node);
    } catch (error) {
      throw new CliError(
        EXIT.problem,
        `This program could not be put where the timer finds it: ${messageOf(error)}`,
        'Nothing starts by itself.',
      );
    }
    const { files, on } = this.#entry(system, minute);
    try {
      for (const file of files) write(file.path, file.text, file.encoding);
      for (const step of on) if ((await system.run(step)).code !== 0) throw new Error('refused');
    } catch (error) {
      await this.remove();
      if (error instanceof CliError) throw error;
      throw new CliError(
        EXIT.problem,
        'The timer of this computer did not take the entry, so nothing starts by itself. Nothing of it was left behind.',
        `This shows what is missing: ${PRODUCT.bin} doctor`,
      );
    }
  }

  /** The entry stands there, and the Node.js that it starts is gone, so nothing happens any more and nobody is told. */
  get isDead(): boolean {
    return this.#system !== null && this.on && !hasItsNode(this.#system);
  }

  /** Starts it now, so that the person learns at once whether it works from there. */
  async once(): Promise<boolean> {
    const system = this.#system;
    return system !== null && (await system.run(this.#entry(system).once)).code === 0;
  }

  /**
   * Says whether something was there. Throws when it could not be taken away completely. The system is told also when no
   * file of ours is found: somebody can have deleted it, and the timer still knows the entry.
   */
  async remove(): Promise<boolean> {
    const system = this.#system;
    if (!system) return false;
    const { files, off, after, known, where } = this.#entry(system);
    const was = this.on || (await system.run(known)).code === 0;
    const { platform } = this.#ctx.deps;
    const unlink = (): void => {
      for (const file of files) if (lstatOrNull(file.path)) unlinkSync(file.path);
    };
    // A Mac ends this very program when the timer had started it. A file that is left would come back at the next login.
    if (platform === 'darwin') unlink();
    // When a part was missing before, this fails, and what counts is that nothing is left below.
    for (const step of off) await system.run(step);
    unlink();
    if (after) await system.run(after);
    if ((await system.run(known)).code === 0)
      throw new CliError(
        EXIT.problem,
        `The timer of this computer did not let go of the entry. Please remove it yourself: ${where}.`,
        'Nothing starts all the same, because you did not allow it.',
      );
    return was;
  }
}

/** Never through a link, because the folders of a system are not ours. */
function write(file: string, text: string, encoding: 'utf8' | 'utf16le' = 'utf8'): void {
  mkdirSync(path.dirname(file), { recursive: true });
  if (lstatOrNull(file) && !lstatSync(file).isFile())
    throw new CliError(EXIT.problem, `${file} is not an ordinary file. Nothing was changed.`);
  writeFileSync(file, text, { encoding, mode: 0o600 });
}
