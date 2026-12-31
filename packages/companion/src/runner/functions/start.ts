import { readFileSync, realpathSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Counted } from '@invitedhands/interop/assistant';
import { bareEnvironment, HERE } from '../../platform/index.ts';
import type { Tree } from '../../workspace/tree.ts';
import { startManaged } from '../process.ts';
import type { Ended, Setup as Sent } from './open.ts';
import type { Line } from './program.ts';
import type { Address } from './serve.ts';

/** Starts the process that answers the functions of an assistant, and learns from it what became of the job. */

export interface Running extends Address {
  /** Settles as soon as nothing more is taken for this job. */
  ended: Promise<Ended>;
  /** Every call that counted, in order. Grows while the assistant works. */
  asked: readonly string[];
  /** Known as soon as it has ended, and null when the process broke. */
  counted: () => Counted | null;
  /** Ends the process. The answer is the last word, also when the assistant never handed anything in. */
  close(): Promise<Ended>;
}

export interface Setup extends Omit<Sent, 'project'> {
  /** The project before the change. */
  project: Tree;
}

// Named in this way, both also hold in the package that npm publishes, see `tools/make-package`.
const PROGRAM = fileURLToPath(import.meta.resolve('./program.ts'));

const nameIn = (manifest: string): string =>
  (JSON.parse(readFileSync(manifest, 'utf8')) as { name: string }).name;

/** All that the process may read of this computer: the program itself and what it is made of. */
function ownFolders(): string[] {
  const own = fileURLToPath(new URL('../../../', import.meta.url));
  const ownReal = realpathSync.native(own);
  const isOwn = (manifest: string): boolean => {
    const dir = realpathSync.native(dirname(manifest));
    return process.platform === 'win32' ? dir.toLowerCase() === ownReal.toLowerCase() : dir === ownReal;
  };
  const parts = [
    import.meta.resolve('@invitedhands/protocol'),
    import.meta.resolve('@invitedhands/interop'),
    import.meta.resolve('zod'),
    import.meta.resolve('yaml'),
  ];
  const others = parts
    .map((file) => findPackageJSON(file)!)
    // In the package that npm publishes, our parts are folders of the program itself.
    .filter((manifest) => !isOwn(manifest))
    .map((manifest) => dirname(findPackageJSON(nameIn(manifest), import.meta.url)!));
  // Node asks for both, the name in `node_modules` and the place that it may point to.
  return [...new Set([own, ...others].flatMap((folder) => [folder, realpathSync(folder)]))];
}

const NO_DATABASES = '--no-experimental-sqlite';

/** Node itself refuses everything else: other files, writing, other programs, and code made from text. */
export const locks = (): string[] => [
  '--permission',
  '--disallow-code-generation-from-strings',
  // The other locks do not hold for databases: that module reads and writes any file. A Node without this switch
  // would not start with it.
  ...(process.allowedNodeEnvironmentFlags.has(NO_DATABASES) ? [NO_DATABASES] : []),
  ...ownFolders().map((folder) => `--allow-fs-read=${folder}`),
];

const MAX_OUTPUT = 32 * 1024 * 1024;

/** The job in one line, and after it the files, so that the process needs none of them on the disk. */
async function* sent({ project, ...job }: Setup, over: Promise<void>): AsyncGenerator<Uint8Array> {
  const { files } = await project.walk();
  const names = [...files].map(([path, { size }]): [string, number] => [path, size]);
  yield Buffer.from(`${JSON.stringify({ ...job, project: names } satisfies Sent)}\n`);
  for (const [path, size] of names) {
    const bytes = await project.read(path);
    // Otherwise the rest of one file would be taken for the next one.
    if (bytes.length !== size) throw new Error(`${path} changed while it was read`);
    yield bytes;
  }
  await over;
}

export async function startFunctions(
  setup: Setup,
  { home, timeout_ms, signal }: { home: string; timeout_ms: number; signal: AbortSignal },
): Promise<Running> {
  const over = Promise.withResolvers<void>();
  const address = Promise.withResolvers<Address>();
  const ended = Promise.withResolvers<Ended>();
  // Nobody may be listening yet when it fails.
  address.promise.catch(() => undefined);
  const asked: string[] = [];
  let counted: Counted | null = null;
  let rest = '';
  // A letter can lie across the border of two pieces.
  const decoder = new TextDecoder();
  const read = (chunk: Buffer): void => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = lines.pop()!;
    // It is the same program as this one, so its words need no second check of their form.
    for (const line of lines.map((text) => JSON.parse(text) as Line))
      if ('asked' in line) asked.push(line.asked);
      else if ('ended' in line) {
        counted = line.counted;
        ended.resolve(line.ended);
      } else address.resolve(line);
  };
  const managed = startManaged({
    file: process.execPath,
    args: [...locks(), PROGRAM],
    cwd: home,
    env: bareEnvironment(home, HERE, [dirname(process.execPath)]),
    stdin: sent(setup, over.promise),
    timeout_ms,
    max_stdout: MAX_OUTPUT,
    signal,
    on_stdout: read,
  });
  const exit = managed.done.then(({ stderr }) => {
    const error = `the functions ended early: ${stderr.trim().split('\n').at(-1) || 'no reason given'}`;
    address.reject(new Error(error));
    ended.resolve({ state: 'stopped', reason: 'broken', error });
  });
  return {
    ...(await address.promise),
    ended: ended.promise,
    asked,
    counted: () => counted,
    async close() {
      over.resolve();
      await exit;
      return ended.promise;
    },
  };
}
