import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makePackage } from '../../../tools/make-package/build.ts';

/**
 * The package is made from the public source, so that everybody can compare it, and one day each computer makes its own
 * new version. So whatever the package does has to stand in the source where a reader looks for it. The
 * project here is made up and has three files.
 */

const json = (value: unknown): string => JSON.stringify(value);
const manifest = (name: string, more: object = {}): string =>
  json({ name: `@tidy/${name}`, version: '1.0.0', description: 'x', exports: {}, dependencies: {}, ...more });
const SOURCE = {
  LICENSE: 'x\n',
  NOTICE: 'x\n',
  'README.md': 'x\n',
  'package.json': json({ engines: { node: '>=24' } }),
  'package-lock.json': json({
    lockfileVersion: 3,
    packages: {
      'node_modules/zod': {
        version: '4.0.0',
        resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
        integrity: `sha512-${'A'.repeat(86)}==`,
      },
    },
  }),
  'packages/protocol/package.json': manifest('protocol'),
  'packages/github/package.json': manifest('github'),
  'packages/interop/package.json': manifest('interop'),
  'packages/companion/package.json': manifest('companion', {
    bin: { tidy: './src/cli.ts' },
    dependencies: { zod: '4.0.0' },
  }),
  'packages/companion/src/cli.ts': "import 'zod';\nimport { say } from './say.ts';\nsay('hello');\n",
  'packages/companion/src/say.ts': 'export const say = (text: string): void => console.log(text);\n',
};

function made(more: Record<string, string> = {}): Map<string, string> {
  const encoder = new TextEncoder();
  const files = Object.entries({ ...SOURCE, ...more }).map(
    ([name, text]) => [name, encoder.encode(text)] as const,
  );
  return new Map(
    [...makePackage(new Map(files))].map(([name, bytes]) => [name, Buffer.from(bytes).toString()]),
  );
}

test('control: the package holds the source, without the types', () => {
  const files = made();
  assert.match(files.get('companion/say.js')!, /export const say = \(text\s+\)\s+=> console\.log\(text\);/);
  assert.ok(files.has('npm-shrinkwrap.json'));
});

test('a file cannot take the place of another one', () => {
  for (const name of ['say.js', 'SAY.js'])
    assert.throws(
      () => made({ [`packages/companion/src/${name}`]: "export const say = () => 'other';\n" }),
      name,
    );
});

test('a library in the source cannot take the place of the one with the fingerprint', () => {
  const place = 'packages/companion/src/node_modules/zod';
  const library = { [`${place}/index.js`]: '\n', [`${place}/package.json`]: json({ name: 'zod' }) };
  assert.throws(() => made(library));
  assert.throws(() => made({ 'packages/companion/src/package.json': json({ type: 'commonjs' }) }));
});
