import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { endStrays, endTree, isFullPath, type Running, running, startOf } from '../platform/index.ts';

/**
 * The only place in this package that starts a program of somebody else. Always an absolute path plus an argument
 * array, never a shell; always an explicit environment, never the inherited one; always a time limit and an output
 * limit.
 */

interface ManagedOptions {
  file: string;
  args: readonly string[];
  cwd: string;
  /** The complete environment. Nothing is inherited. */
  env: Record<string, string>;
  stdin?: string | Uint8Array | AsyncIterable<Uint8Array>;
  timeout_ms: number;
  /** Time between the polite signal and the forced one. */
  grace_ms?: number;
  max_stdout: number;
  max_stderr?: number;
  /** What to do when stdout goes over its limit. Stderr is always cut, never fatal. */
  overflow?: 'stop' | 'cut';
  signal?: AbortSignal | undefined;
  on_stdout?: (chunk: Buffer) => void;
  /** Takes over stdout with back-pressure. `stdout` stays empty and the size limit is the consumer's job. */
  consume?: (stdout: Readable) => Promise<void>;
  /**
   * `NAME=value` that is present only in this program's environment. With it, what the program left running outside
   * its process group is ended as well, see `platform/processes.ts` for what each system can do.
   */
  marker?: string;
}

export type StopReason = 'exited' | 'timeout' | 'cancelled' | 'overflow' | 'stopped' | 'failed_to_start';

export interface ManagedExit {
  reason: StopReason;
  code: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: string;
  /** Bytes the program wrote to stdout, including any that were dropped. */
  stdout_bytes: number;
  duration_ms: number;
  error: string | null;
}

interface Managed {
  done: Promise<ManagedExit>;
  /** Asks the whole process group to end, then forces it. Safe to call more than once. */
  stop(reason?: StopReason): void;
}

interface Live {
  program: Running;
  from: number;
  marker: string | undefined;
}
const live = new Set<Live>();
let exitHook = false;

function trackUntilExit(item: Live): void {
  if (!exitHook) {
    exitHook = true;
    process.on('exit', () => live.forEach(endAll));
  }
  live.add(item);
}

/** The program with its group, and then what left that group. */
function endAll({ program, from, marker }: Live): void {
  endTree(program, 'SIGKILL');
  if (marker !== undefined && program.pid !== undefined)
    endStrays({ pid: program.pid, from: from - 100, until: Date.now() + 100, marker });
}

/** One program that was started: what it says, why it ends, and that nothing of it stays behind. */
class Program implements Managed {
  readonly done: Promise<ManagedExit>;
  readonly #options: ManagedOptions;
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #live: Live;
  readonly #ended = Promise.withResolvers<ManagedExit>();
  readonly #started = performance.now();
  readonly #limit: NodeJS.Timeout;
  #force: NodeJS.Timeout | undefined;
  #reason: StopReason | null = null;
  #gone = false;
  readonly #stdout: Buffer[] = [];
  #kept = 0;
  #total = 0;
  #stderr = '';

  constructor(options: ManagedOptions) {
    this.#options = options;
    this.done = this.#ended.promise;
    const from = Date.now();
    const [file, before] = startOf(options.file);
    this.#child = spawn(file, [...before, ...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    this.#live = { program: running(this.#child), from, marker: options.marker };
    trackUntilExit(this.#live);

    this.#limit = setTimeout(() => this.stop('timeout'), Math.max(1, options.timeout_ms));
    if (options.signal?.aborted) this.#cancel();
    options.signal?.addEventListener('abort', this.#cancel, { once: true });
    this.#readErrors();
    const consumed = this.#readOutput();
    this.#feed();
    this.#child.on('error', (error) => {
      if (this.#child.pid === undefined) void this.#finish(null, null, error, consumed);
    });
    this.#child.on('exit', (code, signal) => void this.#finish(code, signal, null, consumed));
  }

  stop(why: StopReason = 'stopped'): void {
    // Its number can belong to another program by now.
    if (this.#reason !== null || this.#gone) return;
    this.#reason = why;
    const { program } = this.#live;
    endTree(program, 'SIGTERM');
    this.#force = setTimeout(() => endTree(program, 'SIGKILL'), this.#options.grace_ms ?? 3000);
  }

  readonly #cancel = (): void => this.stop('cancelled');

  #readErrors(): void {
    const most = this.#options.max_stderr ?? 64 * 1024;
    const decoder = new TextDecoder();
    this.#child.stderr.on('data', (chunk: Buffer) => {
      if (this.#stderr.length < most)
        this.#stderr += decoder.decode(chunk, { stream: true }).slice(0, most - this.#stderr.length);
    });
  }

  /** Settles when whoever takes over the output is done with it, with what went wrong there. */
  async #readOutput(): Promise<Error | null> {
    const { stdout } = this.#child;
    if (!this.#options.consume) {
      stdout.on('data', (chunk: Buffer) => this.#keep(chunk));
      return null;
    }
    try {
      await this.#options.consume(stdout);
      return null;
    } catch (error) {
      this.stop();
      stdout.resume();
      return error as Error;
    }
  }

  #keep(chunk: Buffer): void {
    const { max_stdout, overflow, on_stdout } = this.#options;
    this.#total += chunk.length;
    if (this.#total > max_stdout && overflow !== 'cut') {
      this.stop('overflow');
      return;
    }
    const part = chunk.subarray(0, Math.max(0, max_stdout - this.#kept));
    if (part.length === 0) return;
    this.#kept += part.length;
    if (on_stdout) on_stdout(part);
    else this.#stdout.push(part);
  }

  #feed(): void {
    const { stdin } = this.#options;
    // A program may exit without reading its input; that is its business, not an error of ours.
    this.#child.stdin.on('error', () => undefined);
    if (stdin === undefined) this.#child.stdin.end();
    else if (typeof stdin === 'string' || stdin instanceof Uint8Array) this.#child.stdin.end(stdin);
    else void feed(this.#child, stdin, () => this.stop());
  }

  async #finish(
    code: number | null,
    signal: string | null,
    error: Error | null,
    consumed: Promise<Error | null>,
  ): Promise<void> {
    if (this.#gone) return;
    this.#gone = true;
    clearTimeout(this.#limit);
    clearTimeout(this.#force);
    const { consume, timeout_ms, signal: cancel } = this.#options;
    cancel?.removeEventListener('abort', this.#cancel);
    // The leader is gone. Anything it left behind must not outlive the job or hold the pipes open.
    endAll(this.#live);
    // Whoever takes over the output can still be busy with it, for example while a slow disk saves many files.
    const left = consume && !this.#reason ? timeout_ms - (performance.now() - this.#started) : 0;
    const ended = await settle(this.#child, Math.max(TO_READ_THE_REST, left), cancel);
    const unread = await consumed;
    if (consume && !ended) this.#reason ??= cancel?.aborted ? 'cancelled' : 'timeout';
    live.delete(this.#live);
    this.#ended.resolve({
      reason: error ? 'failed_to_start' : (this.#reason ?? 'exited'),
      code,
      signal,
      stdout: Buffer.concat(this.#stdout),
      stderr: this.#stderr,
      stdout_bytes: this.#total,
      duration_ms: Math.round(performance.now() - this.#started),
      error: (error ?? unread)?.message ?? null,
    });
  }
}

export function startManaged(options: ManagedOptions): Managed {
  // A bare name is looked for in the current folder first on Windows, and that can be the project of a stranger.
  if (!isFullPath(options.file)) throw new Error(`not the full path of a program: ${options.file}`);
  return new Program(options);
}

export const runManaged = (options: ManagedOptions): Promise<ManagedExit> => startManaged(options).done;

async function feed(child: ChildProcess, source: AsyncIterable<Uint8Array>, stop: () => void): Promise<void> {
  const { stdin } = child;
  if (!stdin) return;
  try {
    for await (const chunk of source) {
      if (stdin.destroyed || child.exitCode !== null) return;
      if (!stdin.write(chunk)) await drained(stdin);
    }
    stdin.end();
  } catch {
    stop();
  }
}

/** Also returns when the other side is gone. Removes both listeners, because a large input waits many times. */
const drained = (stream: Writable): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      stream.off('drain', done);
      stream.off('close', done);
      resolve();
    };
    stream.on('drain', done);
    stream.on('close', done);
  });

const TO_READ_THE_REST = 2000;

/**
 * Waits for buffered output, then closes the pipes even if a stray process still holds the other end. False when
 * they had to be closed before everything was read.
 */
async function settle(child: ChildProcess, patience: number, signal?: AbortSignal): Promise<boolean> {
  const streams = [child.stdout, child.stderr].filter((stream) => stream !== null);
  const closed = Promise.all(
    streams.map((stream) =>
      stream.closed ? null : new Promise<void>((resolve) => stream.once('close', () => resolve())),
    ),
  );
  const waiting = new AbortController();
  const enough = new Promise<false>((resolve) => {
    const give = (): void => resolve(false);
    const timer = setTimeout(give, patience);
    // Who stopped the program before it ended still gets the last words that it wrote.
    const early = patience > TO_READ_THE_REST ? signal : undefined;
    if (early?.aborted) give();
    early?.addEventListener('abort', give, { signal: waiting.signal });
    waiting.signal.addEventListener('abort', () => clearTimeout(timer));
  });
  const ended = await Promise.race([closed.then(() => true), enough]);
  waiting.abort();
  for (const stream of streams) stream.destroy();
  child.stdin?.destroy();
  return ended;
}
