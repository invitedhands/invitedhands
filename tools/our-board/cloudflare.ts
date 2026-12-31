import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import { Stopped } from '../publisher/talk.ts';
import { Problem } from '../publisher/world.ts';

/** Runs Cloudflare's own program, which comes with this project. */

/** Whether it ended well. What went wrong it has said on the screen. */
export type Cloudflare = (words: readonly string[], files: Files) => Promise<boolean>;
export interface Files {
  configuration: Record<string, unknown>;
  secrets?: Record<string, string>;
  /**
   * Right after the sign-in, with the settings of the program that has this name in that account, or null when there is
   * none. The name decides what gets replaced or deleted, and the address says nothing about that. Whoever throws here
   * leaves everything as it is.
   */
  before(there: Record<string, string> | null): Promise<void>;
}

/** What it needs of the account: to see which one it is, and to change Workers. With an own domain also its routes. */
const RIGHTS = ['account:read', 'user:read', 'workers_scripts:write'];
const RIGHTS_FOR_DOMAIN = ['workers_routes:write', 'zone:read'];
/** Their program also looks for files and containers, which ours never had. Without this it fails, or warns of a bill. */
const RIGHTS_TO_DELETE = ['workers_kv:write', 'containers:write'];
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * It gets a home of its own. So it does not touch a login that somebody has already, does not offer to change the
 * settings of the AI assistants on this computer, and leaves no login behind.
 */
export function cloudflare(root: string, more: NodeJS.ProcessEnv = {}): Cloudflare {
  const program = path.join(root, 'node_modules/wrangler/bin/wrangler.js');
  return async (words, { configuration, secrets, before }) => {
    removeLeftovers();
    const folder = mkdtempSync(path.join(tmpdir(), `${OURS}${process.pid}-`));
    const file = path.join(folder, 'wrangler.json');
    const secret_file = path.join(folder, 'secrets.json');
    const home = path.join(folder, 'home');
    const env = { ...ownEnvironment(home), WRANGLER_LOG_PATH: path.join(folder, 'logs'), ...more };
    let is_stopped = false;
    // Ctrl+C reaches their program by itself. Ours goes on until it is signed out and the secrets are gone.
    const stop = (): void => {
      is_stopped = true;
    };
    const run = async (args: readonly string[]): Promise<boolean> => {
      const [code] = await once(
        spawn(process.execPath, [program, ...args], { cwd: folder, stdio: 'inherit', env }),
        'exit',
      );
      return code === 0;
    };
    const read = async (...args: string[]): Promise<{ is_done: boolean; out: string; wrong: string }> => {
      const child = spawn(process.execPath, [program, ...args, '--json'], {
        ...{ cwd: folder, env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const [out, wrong, [code]] = await Promise.all([
        text(child.stdout),
        text(child.stderr),
        once(child, 'close'),
      ]);
      return { is_done: code === 0, out, wrong };
    };
    const rights = [
      ...RIGHTS,
      ...('routes' in configuration ? RIGHTS_FOR_DOMAIN : []),
      ...(words[0] === 'delete' ? RIGHTS_TO_DELETE : []),
    ];
    for (const signal of SIGNALS) process.on(signal, stop);
    try {
      mkdirSync(home);
      writeFileSync(file, JSON.stringify(configuration));
      // A link and a code instead of a browser, because the browser may be on another computer.
      const is_in = await run(['login', '--device', '--browser=false', '--scopes', ...rights]);
      try {
        if (is_stopped) throw new Stopped();
        if (!is_in) return false;
        const there = await settingsOf(String(configuration.name), read).catch((error: unknown) => {
          throw is_stopped ? new Stopped() : error;
        });
        await before(there);
        if (is_stopped) throw new Stopped();
        if (secrets) writeFileSync(secret_file, JSON.stringify(secrets), { mode: 0o600 });
        const is_done = await run([
          ...words,
          '--config',
          file,
          ...(secrets ? ['--secrets-file', secret_file] : []),
        ]);
        if (is_stopped && !is_done) throw new Stopped();
        return is_done;
      } finally {
        rmSync(secret_file, { force: true });
        // Ctrl+C can stop the sign-in right after it has worked.
        if (is_in || is_stopped) await run(['logout']);
      }
    } finally {
      // On Windows, whatever looks for viruses can still hold one of the files.
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
      for (const signal of SIGNALS) process.off(signal, stop);
    }
  };
}

const DeploymentSchema = z.object({ versions: z.array(z.object({ version_id: z.string() })).min(1) });
const VersionSchema = z.object({
  resources: z.object({
    bindings: z.array(z.object({ type: z.string(), name: z.string(), text: z.string().optional() })),
  }),
});

/** Of the program with this name. Null only when Cloudflare says that there is none: silence is no yes. */
async function settingsOf(
  name: string,
  read: (...args: string[]) => Promise<{ is_done: boolean; out: string; wrong: string }>,
): Promise<Record<string, string> | null> {
  const status = await read('deployments', 'status', '--name', name);
  // Their number for "This Worker does not exist on your account".
  if (!status.is_done && /\b10007\b/.test(status.out + status.wrong)) return null;
  try {
    const [{ version_id }] = DeploymentSchema.parse(JSON.parse(status.out)).versions as [
      { version_id: string },
    ];
    const { resources } = VersionSchema.parse(
      JSON.parse((await read('versions', 'view', version_id, '--name', name)).out),
    );
    return Object.fromEntries(
      resources.bindings.flatMap(({ type, name, text }) =>
        type === 'plain_text' ? [[name, text ?? '']] : [],
      ),
    );
  } catch {
    throw new Problem(
      `Cloudflare does not say whether a program called ${name} is there already, so nothing was changed. Please type the same again.\n${status.wrong.trim().slice(0, 500)}`,
    );
  }
}

const OURS = 'our-board-';
const DAY = 24 * 60 * 60_000;
/** A power cut leaves a folder with a login and a key in it. The number in its name says which program made it. */
function removeLeftovers(): void {
  for (const name of readdirSync(tmpdir())) {
    const [, maker] = new RegExp(`^${OURS}(\\d+)-\\w+$`).exec(name) ?? [];
    if (!maker) continue;
    const folder = path.join(tmpdir(), name);
    try {
      // After a new start of the computer, another program can have the number.
      if (isRunning(Number(maker)) && Date.now() - statSync(folder).mtimeMs < DAY) continue;
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // It belongs to somebody else on this computer.
    }
  }
}
function isRunning(program: number): boolean {
  try {
    process.kill(program, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Nothing about another account of Cloudflare, which would be used without a word. */
function ownEnvironment(home: string): NodeJS.ProcessEnv {
  const rest = Object.entries(process.env).filter(([name]) => !/^(?:CLOUDFLARE|CF|WRANGLER)_/i.test(name));
  return {
    ...Object.fromEntries(rest),
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, 'config'),
    WRANGLER_SEND_METRICS: 'false',
    WRANGLER_SEND_ERROR_REPORTS: 'false',
    WRANGLER_HIDE_BANNER: 'true',
  };
}
