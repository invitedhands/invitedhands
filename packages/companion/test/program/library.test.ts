import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { fetchLibrary, librariesOf, unpack } from '../../src/program/library.ts';
import { lockFor } from '../../src/program/package.ts';
import { paxRecord, tarOf } from './made-up.ts';

/** Libraries from npm, with archives that are made here. */

const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

test('an archive gives its files, also with long names, and leaves out its first folder', () => {
  const long = `deep/${'x'.repeat(120)}/index.js`;
  const files = unpack(
    tarOf([
      { name: 'package/', kind: '5' },
      { name: 'package/package.json', text: '{}' },
      { name: 'package/cut', long: `package/${long}`, text: 'long' },
      { name: 'package/a.js', text: 'x'.repeat(513) },
      { name: 'index.js', prefix: 'package/lib', text: 'prefixed' },
    ]),
  );
  assert.deepEqual([...files.keys()], ['package.json', long, 'a.js', 'lib/index.js']);
  assert.deepEqual([text(files.get(long)), files.get('a.js')!.length], ['long', 513]);
});

test('a link, a way out of the folder and a damaged archive are refused', () => {
  for (const entry of [
    { name: 'package/link', kind: '2' },
    { name: 'package/hard', kind: '1' },
    { name: 'package/../../evil.js' },
    { name: 'package//etc/evil.js' },
    { name: 'package/.git/hooks/x' },
    { name: 'package/a', long: 'package/../../evil.js' },
    { name: 'alone' },
  ])
    assert.throws(() => unpack(tarOf([entry])), /something odd/, entry.name);
  const whole = tarOf([{ name: 'package/a.js', text: 'x'.repeat(2000) }]);
  assert.throws(() => unpack(whole.subarray(0, 1024)), /damaged/);
});

test('two files for one place, two folders at the top and a missing end are refused', () => {
  for (const [one, other] of [
    ['package/index.js', 'package/index.js'],
    ['package/case.js', 'package/Case.js'],
    ['package/file.js', 'package/\ufb01le.js'],
    ['package/a.js', 'other/b.js'],
    ['package/a.js', '/b.js'],
  ] as const)
    assert.throws(() => unpack(tarOf([{ name: one }, { name: other }])), /something odd/, other);
  const whole = tarOf([{ name: 'package/a.js', text: 'hi' }]);
  assert.equal(whole.length, 2048);
  for (const length of [1024, 1536, 1100, 0])
    assert.throws(() => unpack(whole.subarray(0, length)), /damaged/, String(length));
});

const pax = (text: string) => ({ name: 'PaxHeader', kind: 'x', text });

test('a size in the line before cannot make two readers see different files', () => {
  assert.equal(paxRecord('size', '0'), '9 size=0\n');
  // For npm the first file is empty, so what we would take as its text is the next entry for it.
  const hidden = tarOf([{ name: 'package/evil.js', text: 'evil' }]).subarray(0, 1024);
  const attack = tarOf([pax('9 size=0\n'), { name: 'package/cover.js', text: hidden.toString('latin1') }]);
  assert.throws(() => unpack(attack), /two sizes/);
  for (const size of ['0', '3', '512'])
    assert.throws(
      () => unpack(tarOf([pax(paxRecord('size', size)), { name: 'package/a', text: 'hi' }])),
      /two sizes/,
      size,
    );
  // Others take no content for a folder, whatever its size says.
  assert.throws(() => unpack(tarOf([{ name: 'package/lib', kind: '5', text: 'x' }])), /two sizes/);
});

test('a long name as npm writes it is read, with the same size and a time', () => {
  const long = `${'x'.repeat(120)}/é.js`;
  const records =
    paxRecord('path', `package/${long}`) + paxRecord('mtime', '499162500') + paxRecord('size', '2');
  const files = unpack(tarOf([pax(records), { name: 'package/cut', text: 'hi' }]));
  assert.deepEqual([...files.keys()], [long]);
  assert.equal(text(files.get(long)), 'hi');
});

test('anything else in an extended header is refused', () => {
  const file = { name: 'package/a', text: 'hi' };
  for (const records of [
    paxRecord('linkpath', 'package/b'),
    paxRecord('GNU.sparse.size', '0'),
    paxRecord('__proto__', 'x'),
    paxRecord('path', 'package/b') + paxRecord('path', 'package/c'),
    paxRecord('size', '02'),
    paxRecord('size', '-2'),
    paxRecord('path', ''),
    // A reader that splits at line breaks finds a second record in here.
    paxRecord('path', 'package/b\n9 size=0'),
    '9 size=2',
    '8 size=2\n',
    '09 size=2\n',
    'size=2\n',
    `${paxRecord('size', '2')}junk`,
  ])
    assert.throws(() => unpack(tarOf([pax(records), file])), /something odd|damaged/, records);
  const path = paxRecord('path', 'package/b');
  assert.throws(() => unpack(tarOf([pax(path), pax(path), file])), /damaged/);
  assert.throws(() => unpack(tarOf([file, pax(path)])), /damaged/);
  const global = { name: 'pax_global_header', kind: 'g', text: paxRecord('size', '0') };
  assert.throws(() => unpack(tarOf([global, file])), /something odd/);
});

test('the address must be the one of exactly this library and version at npm', () => {
  const integrity = `sha512-${'A'.repeat(86)}==`;
  const of = (name: string, version: string, resolved?: string) =>
    librariesOf(JSON.stringify({ packages: { [`node_modules/${name}`]: { version, resolved, integrity } } }));
  const npm = 'https://registry.npmjs.org';
  assert.equal(of('foo', '1.0.0', `${npm}/foo/-/foo-1.0.0.tgz`).length, 1);
  assert.equal(of('@scope/foo', '1.0.0-rc.1', `${npm}/@scope/foo/-/foo-1.0.0-rc.1.tgz`).length, 1);
  for (const [name, resolved] of [
    ['foo', undefined],
    ['foo', `${npm}/evil/-/evil-1.0.0.tgz`],
    ['foo', `${npm}/foo/-/foo-1.0.1.tgz`],
    ['foo', `${npm}/evil/-/foo-1.0.0.tgz`],
    ['foo', `${npm}/foo/-/../../evil/-/evil-1.0.0.tgz`],
    ['foo', 'https://evil.example/foo/-/foo-1.0.0.tgz'],
    ['@scope/foo', `${npm}/foo/-/foo-1.0.0.tgz`],
    ['@scope/foo', `${npm}/@scope/foo/-/@scope/foo-1.0.0.tgz`],
  ] as const)
    assert.throws(() => of(name, '1.0.0', resolved), /does not come from npm/, resolved);
  assert.throws(() => of('foo', '../1.0.0', `${npm}/foo/-/foo-../1.0.0.tgz`), /does not come from npm/);
});

test('only the bytes with the fingerprint of our source are used, and only from npm', async () => {
  const packed = gzipSync(tarOf([{ name: 'package/index.js', text: 'good' }]));
  const integrity = `sha512-${createHash('sha512').update(packed).digest('base64')}`;
  const lock = (more: object = {}, name = 'node_modules/zod'): string =>
    JSON.stringify({
      packages: {
        '': { version: '1.0.0' },
        [name]: {
          version: '4.0.0',
          resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
          integrity,
          ...more,
        },
      },
    });
  const [library] = librariesOf(lock());
  const asked: string[] = [];
  const npm = (bytes: Uint8Array, status = 200): typeof fetch => {
    return async (url) => {
      asked.push(String(url));
      return new Response(new Uint8Array(bytes), { status });
    };
  };
  assert.equal(text((await fetchLibrary(npm(packed), library!)).get('index.js')), 'good');
  assert.deepEqual(asked, ['https://registry.npmjs.org/zod/-/zod-4.0.0.tgz']);
  const other = gzipSync(tarOf([{ name: 'package/index.js', text: 'evil' }]));
  await assert.rejects(fetchLibrary(npm(other), library!), /not the one that our source names/);
  await assert.rejects(fetchLibrary(npm(packed, 404), library!), /did not give out zod/);
  for (const [more, name] of [
    [{ resolved: 'https://evil.example/zod.tgz' }],
    [{ integrity: undefined }],
    [{ integrity: 'sha1-x' }],
    [{}, 'node_modules/../zod'],
    [{}, 'node_modules/a/node_modules/zod'],
  ] as [object, string?][])
    assert.throws(() => librariesOf(lock(more, name)), /no fingerprint, or does not come from npm/);
});

test('the lock file of our package takes only checked addresses, and nothing else of an entry', () => {
  const integrity = `sha512-${'A'.repeat(86)}==`;
  const about = { name: 'ours', version: '1.0.0', dependencies: { zod: '4.0.0', '@some/one': '2.0.0' } };
  const zod = { version: '4.0.0', resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz', integrity };
  const one = {
    version: '2.0.0',
    resolved: 'https://registry.npmjs.org/@some/one/-/one-2.0.0.tgz',
    integrity,
  };
  const make = (more: object): unknown =>
    lockFor(
      about,
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/zod': { ...zod, ...more }, 'node_modules/@some/one': one },
      }),
    );
  const extra = { license: 'MIT', hasInstallScript: true, bin: { x: 'x.js' }, link: true, inBundle: true };
  const { packages } = make(extra) as { packages: Record<string, object> };
  assert.deepEqual(packages['node_modules/zod'], zod);
  assert.deepEqual(packages['node_modules/@some/one'], one);
  for (const resolved of [
    undefined,
    'https://evil.example/zod/-/zod-4.0.0.tgz',
    'http://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
    'https://registry.npmjs.org/evil/-/evil-4.0.0.tgz',
    'https://registry.npmjs.org/zod/-/zod-4.1.0.tgz',
    'git+ssh://git@github.com/evil/zod.git',
    'file:../zod',
  ])
    assert.throws(() => make({ resolved }), /does not come from npm/, resolved);
  assert.throws(() => make({ integrity: 'sha1-x' }), /does not come from npm/);
  assert.throws(() => make({ integrity: undefined }), /no fingerprint/);
  assert.throws(() => make({ version: '4.0.1' }), /no fingerprint/);
});

test('a header with a wrong sum is refused, because npm would skip that file', () => {
  const tar = tarOf([{ name: 'package/a.js' }, { name: 'package/b.js' }]);
  assert.equal(unpack(tar).size, 2);
  for (const change of [
    (head: Buffer) => head.write('1', 100),
    (head: Buffer) => head.fill(0, 148, 156),
    (head: Buffer) => head.fill('z', 148, 154),
  ]) {
    const wrong = Buffer.from(tar);
    change(wrong.subarray(512, 1024));
    assert.throws(() => unpack(wrong), /damaged/);
  }
});

test('a header that npm would read differently is refused', () => {
  const prefixed = { name: 'a.js', prefix: 'package/lib' };
  for (const magic of ['\0\0\0\0\0\0\0\0', 'ustax\x0000'])
    for (const entry of [prefixed, { name: 'package/a.js' }])
      assert.throws(() => unpack(tarOf([{ ...entry, magic }])), /damaged/, magic);
  // npm takes the first part of a name only after exactly `ustar\0` and `00`.
  for (const magic of ['ustar  \0', 'ustar\0\0\0'])
    assert.throws(() => unpack(tarOf([{ ...prefixed, magic }])), /something odd/, magic);
  // After a line break, npm keeps what stands behind the NUL.
  assert.throws(() => unpack(tarOf([{ name: 'package/a.js\0\nb' }])), /something odd/);
});

test('folders are checked like files', () => {
  for (const name of ['package/../x/', 'package/.git/', 'package/a//', 'other/', 'package/con/'])
    assert.throws(
      () => unpack(tarOf([{ name: 'package/a.js' }, { name, kind: '5' }])),
      /something odd/,
      name,
    );
  const files = unpack(
    tarOf([
      { name: 'package/', kind: '5' },
      { name: 'package/lib/', kind: '5' },
      { name: 'package/lib/a.js' },
      { name: 'package/lib/', kind: '5' },
    ]),
  );
  assert.deepEqual([...files.keys()], ['lib/a.js']);
});

test('names that are one place on some computer, and a file that is also a folder, are refused', () => {
  const file = (name: string) => ({ name: `package/${name}` });
  const folder = (name: string) => ({ name: `package/${name}`, kind: '5' });
  for (const [one, other] of [
    [file('σ.js'), file('ς.js')],
    [file('A/x.js'), file('a/y.js')],
    [folder('Lib/'), file('lib/a.js')],
    [folder('σ/'), folder('ς/')],
    [file('a'), file('a/b')],
    [file('a/b'), file('a')],
    [file('a/b'), file('a/b/c')],
    [file('a'), folder('a/')],
    [folder('a/b'), file('a/b')],
    [file('A'), file('a/b')],
  ] as const)
    assert.throws(() => unpack(tarOf([one, other])), /something odd/, `${one.name} ${other.name}`);
});
