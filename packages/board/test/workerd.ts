import { type ChildProcess, spawn } from 'node:child_process';
import { globSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { type DeviceKey, generateKey, signRequest } from '@invitedhands/protocol';
import type { InWorkerd } from './in-workerd.ts';
import { fixtureLogin } from './login.ts';
import { RECIPE } from './world.ts';

/**
 * Starts the Worker in workerd: local only, no account, no telemetry, nothing left behind, and no way out to GitHub or
 * anywhere else. This is the only place of ours that starts workerd, so nobody who uses it has to remember that.
 */

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const PROGRAM = fileURLToPath(new URL('in-workerd.ts', import.meta.url));
/** What our Worker gets as an answer from everywhere outside. */
export const CLOSED = 'The way out of workerd is closed here.';

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

export class Workerd {
  readonly directory = mkdtempSync(join(tmpdir(), 'board-workerd-'));
  readonly operator: DeviceKey;
  readonly origin: string;
  #child: ChildProcess | null = null;
  #output = '';
  #vars: Record<string, string>;

  /** `vars`: settings that are different. `until`: what it answers when it is up. */
  static async start(vars: Record<string, string> = {}, until = 200): Promise<Workerd> {
    const board = (await generateKey()).exported;
    const operator = (await generateKey()).key;
    const worker = new Workerd(await freePort(), operator, board);
    Object.assign(worker.#vars, vars);
    await worker.start(until);
    return worker;
  }

  constructor(port: number, operator: DeviceKey, key: { publicKey: string; privateKey: string }) {
    this.operator = operator;
    this.origin = `http://127.0.0.1:${port}`;
    this.#vars = {
      BOARD_ORIGIN: this.origin,
      BOARD_SIMULATED: 'false',
      BOARD_PUBLIC_KEY: key.publicKey,
      BOARD_PRIVATE_KEY: key.privateKey,
      BOARD_OPERATOR_KEY: operator.publicKey,
      BOARD_RECIPES: RECIPE,
      GITHUB_TOKEN: 'unused-in-tests',
    };
  }

  async start(until = 200): Promise<void> {
    const { port } = new URL(this.origin);
    this.#output = '';
    this.#child = spawn(process.execPath, [PROGRAM], {
      cwd: PACKAGE,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        HOME: this.directory,
        XDG_CONFIG_HOME: join(this.directory, 'config'),
        WRANGLER_LOG_PATH: join(this.directory, 'logs'),
        WRANGLER_SEND_METRICS: 'false',
        // Otherwise the runtime asks Cloudflare for a sample of what it says about a visitor.
        CLOUDFLARE_CF_FETCH_ENABLED: 'false',
        WRANGLER_HIDE_BANNER: 'true',
        CI: '1',
        IN_WORKERD: JSON.stringify({
          port: Number(port),
          state: join(this.directory, 'state'),
          vars: this.#vars,
          closed: CLOSED,
        } satisfies InWorkerd),
      },
    });
    for (const stream of [this.#child.stdout, this.#child.stderr])
      stream?.on('data', (chunk) => (this.#output += chunk));
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline && this.#child.exitCode === null) {
      const response = await fetch(`${this.origin}/v1/info`).catch(() => null);
      await response?.text();
      if (response?.status === until) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`the Worker did not start:\n${this.#output}`);
  }

  async stop(): Promise<void> {
    const child = this.#child;
    this.#child = null;
    if (!child || child.exitCode !== null) return;
    const closed = new Promise((resolve) => child.once('exit', resolve));
    process.kill(-child.pid!, 'SIGTERM');
    const timer = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), 5000);
    await closed;
    clearTimeout(timer);
  }

  async dispose(): Promise<void> {
    await this.stop();
    rmSync(this.directory, { recursive: true, force: true });
  }

  /** Runs SQL on the stopped Durable Object, for example to let time pass. */
  edit(sql: string): void {
    const db = new DatabaseSync(this.database());
    db.exec(sql);
    db.close();
  }

  /** The file behind the Durable Object. Only while it is stopped. */
  database(): string {
    const files = globSync(join(this.directory, 'state/v3/do/*BoardObject*/*.sqlite')).filter(
      (file) => !file.endsWith('metadata.sqlite'),
    );
    if (files.length !== 1) throw new Error(`expected one database, found ${files.length}`);
    return files[0]!;
  }

  /**
   * CPU milliseconds used so far by the main threads of workerd, which run the Worker and the Durable Object. The
   * compiler and garbage collector threads next to them are left out. Linux only.
   */
  cpu(): number {
    const own = readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .flatMap((pid) => {
        try {
          const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
          const group = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]);
          if (group !== this.#child?.pid || !stat.includes('(workerd)')) return [];
          return [Number(readFileSync(`/proc/${pid}/task/${pid}/schedstat`, 'utf8').split(' ')[0]) / 1e6];
        } catch {
          return [];
        }
      });
    if (own.length === 0) throw new Error('no workerd process found');
    return own.reduce((sum, value) => sum + value, 0);
  }

  /** Rows of the database that were read and written since the Worker started. */
  async rows(): Promise<{ read: number; written: number }> {
    const answer = await fetch(`${this.origin}/v1/test-rows`);
    return ((await answer.json()) as { value: { read: number; written: number } }).value;
  }

  async prepare(
    key: DeviceKey | null,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<() => Promise<Response>> {
    const url = new URL(path, this.origin);
    const text = body === undefined ? '' : JSON.stringify(body);
    const headers = {
      'content-type': 'application/json',
      // Otherwise the development proxy compresses every answer, which would be measured as our work.
      'accept-encoding': 'identity',
      ...(key ? await signRequest(key, method, url, text, Date.now()) : {}),
    };
    return () => fetch(url, { method, headers, ...(method === 'GET' ? {} : { body: text }) });
  }

  async send<T = Record<string, never>>(
    key: DeviceKey | null,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const response = await (await this.prepare(key, method, path, body))();
    return { status: response.status, body: (await response.json()) as T };
  }

  async enroll(): Promise<DeviceKey> {
    const { key } = await generateKey();
    const login = fixtureLogin(key.deviceId);
    const answer = await this.send(key, 'POST', '/v1/devices', {
      public_key: key.publicKey,
      login,
      proof: { kind: 'gist', gist_id: key.deviceId.slice(4) },
    });
    if (answer.status !== 200) throw new Error(`enrolment failed: ${JSON.stringify(answer.body)}`);
    return key;
  }
}
