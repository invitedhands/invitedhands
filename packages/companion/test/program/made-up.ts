import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { OwnPackage } from '../../src/program/own.ts';
import type { Files } from '../../src/program/package.ts';

export const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** What is filled in on the day of the release, without which nothing is signed. */
export const filledIn = (): Files =>
  new Map([
    [
      'packages/protocol/src/constants.ts',
      encode("export const PRODUCT = {\n  board: 'https://board.test',\n  board_keys: ['made-up'],\n};\n"),
    ],
    [
      'packages/companion/src/record/ours.ts',
      encode(
        "export const RECORD_ON: boolean = true;\nconst REPOSITORY: string | null = 'made/up';\nexport const KEYS: BoardKeys = [{ key: 'made-up' }];\n",
      ),
    ],
  ]);

/** A package with a few files that say which version they are. None of them does anything. */
export const madeUp = (version: string, more: Record<string, string> = {}): OwnPackage => ({
  version,
  files: new Map(
    Object.entries({
      'package.json': JSON.stringify({ version }),
      'companion/start.mjs': `// start of ${version}`,
      'companion/cli.js': `// ${version}`,
      ...more,
    }).map(([name, text]) => [name, encode(text)]),
  ),
  libraries: new Map([
    ['zod', new Map([['index.js', encode('// zod')]])],
    ['@some/one', new Map([['deep/er/index.js', encode('// one')]])],
  ]),
});

export interface TarEntry {
  name: string;
  text?: string;
  /** `0` is a file, `5` a folder, `2` a link. */
  kind?: string;
  prefix?: string;
  /** The real name, in the line before. */
  long?: string;
  /** The eight bytes that say which kind of header this is. */
  magic?: string;
}

/** One record of an extended header. The number at its start counts itself. */
export function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(rest);
  while (`${length}`.length + Buffer.byteLength(rest) !== length)
    length = `${length}`.length + Buffer.byteLength(rest);
  return `${length}${rest}`;
}

/** Writes the sum of a header into it. */
export function withSum(head: Buffer): Buffer {
  head.fill(' ', 148, 156);
  const sum = head.subarray(0, 512).reduce((all, byte) => all + byte, 0);
  head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return head;
}

/** An archive as npm makes them. */
export function tarOf(entries: readonly TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  const add = ({ name, text = '', kind = '0', prefix = '', magic = 'ustar\x0000' }: TarEntry): void => {
    const head = Buffer.alloc(512);
    head.write(name, 0, 100);
    head.write(Buffer.byteLength(text).toString(8).padStart(11, '0'), 124);
    head.write(kind, 156);
    head.write(magic, 257, 8, 'latin1');
    head.write(prefix, 345, 155);
    withSum(head);
    parts.push(head, Buffer.from(text), Buffer.alloc((512 - (Buffer.byteLength(text) % 512)) % 512));
  };
  for (const entry of entries) {
    if (entry.long) add({ name: 'PaxHeader', kind: 'x', text: paxRecord('path', entry.long) });
    add(entry);
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

export const packed = (text: string): Buffer => gzipSync(tarOf([{ name: 'package/index.js', text }]));
const integrityOf = (bytes: Uint8Array): string =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
export const ZOD = { '4.0.0': packed('zod four'), '4.1.0': packed('zod four one') } as const;

/** A project of a few files in a version. Its program only says a number. */
export function sourceOf(
  version: string,
  zod: keyof typeof ZOD = '4.0.0',
  more: Record<string, string> = {},
): Files {
  const manifest = (name: string, rest: object = {}): string =>
    JSON.stringify({
      name: `@tidy/${name}`,
      version,
      description: 'x',
      exports: {},
      dependencies: {},
      ...rest,
    });
  const files = {
    ...{ LICENSE: 'x\n', NOTICE: 'x\n', 'README.md': 'x\n' },
    'package.json': JSON.stringify({ engines: { node: '>=24.11.0' } }),
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: {
        'node_modules/zod': {
          version: zod,
          resolved: `https://registry.npmjs.org/zod/-/zod-${zod}.tgz`,
          integrity: integrityOf(ZOD[zod]),
        },
      },
    }),
    ...Object.fromEntries(
      ['protocol', 'github', 'interop'].map((name) => [`packages/${name}/package.json`, manifest(name)]),
    ),
    'packages/companion/package.json': manifest('companion', {
      ...{ bin: { tidy: './src/start.mjs' }, dependencies: { zod } },
    }),
    'packages/companion/src/cli.ts': `import 'zod';\nconst said: string = '${version}';\nconsole.log(said);\n`,
    'packages/companion/src/start.mjs': `// ${version}\n`,
    ...more,
  };
  return new Map(
    Object.entries(files)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, text]) => [name, encode(text)]),
  );
}
