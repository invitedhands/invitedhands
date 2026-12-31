import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { programPaths } from '../../src/platform/index.ts';
import { compareVersions } from '../../src/program/lines.ts';
import { readOwn } from '../../src/program/on-disk.ts';
import { ProgramPlace, settle } from '../../src/program/place.ts';
import { linkFolder, NO_MODES, newFolder } from '../system.ts';
import { madeUp } from './made-up.ts';

/** The folder for versions that the timer starts, with made-up packages. */

function newPlace(t: TestContext) {
  const place = new ProgramPlace(
    programPaths(
      'linux',
      newFolder('place-', (remove) => t.after(remove)),
    ),
  );
  const { folder, start } = place.paths;
  return {
    place,
    names: () => readdirSync(folder).sort(),
    read: (name: string) => readFileSync(path.join(folder, name), 'utf8'),
    startsWith: () => readFileSync(start, 'utf8'),
  };
}

test('a version is written with its libraries and counts from then on', async (t) => {
  const { place, names, read, startsWith } = newPlace(t);
  assert.deepEqual([place.exists, place.current], [false, null]);
  assert.equal(await place.put(madeUp('1.4.0')), true);
  assert.deepEqual(names(), ['1.4.0', 'place.lock', 'start.mjs', 'which.json']);
  assert.equal(read('1.4.0/node_modules/zod/index.js'), '// zod');
  assert.equal(read('1.4.0/node_modules/@some/one/deep/er/index.js'), '// one');
  assert.equal(startsWith(), '// start of 1.4.0');
  assert.deepEqual([place.current?.version, place.current?.before], ['1.4.0', null]);
  assert.match(place.current!.package, /^sha256:[0-9a-f]{64}$/);
  await place.put(madeUp('1.5.0'));
  assert.deepEqual([place.current?.version, place.current?.before], ['1.5.0', '1.4.0']);
  assert.equal(startsWith(), '// start of 1.5.0');
});

test('nobody else can read or change it', { skip: NO_MODES }, async (t) => {
  const { place } = newPlace(t);
  await place.put(madeUp('1.4.0'));
  const { folder, start, which } = place.paths;
  const mode = (file: string): number => statSync(file).mode & 0o077;
  for (const file of [
    folder,
    start,
    which,
    place.folderOf('1.4.0'),
    path.join(folder, '1.4.0/companion/cli.js'),
  ])
    assert.equal(mode(file), 0, file);
});

test('until a version is complete and good, the old one counts, and nothing of the new one stays', async (t) => {
  const { place, names, startsWith } = newPlace(t);
  await place.put(madeUp('1.4.0'));
  const seen: string[] = [];
  const isGood = async (folder: string): Promise<boolean> => {
    seen.push(readFileSync(path.join(folder, 'companion/cli.js'), 'utf8'), place.current!.version);
    return false;
  };
  const refused = await place.put(madeUp('1.5.0'), { isGood });
  assert.deepEqual([refused, ...seen], [false, '// 1.5.0', '1.4.0']);
  await assert.rejects(
    place.put(madeUp('1.5.0'), { isGood: () => Promise.reject(new Error('broken')) }),
    /broken/,
  );
  // A name that is a file and a folder at once cannot be written.
  await assert.rejects(place.put(madeUp('1.5.0', { x: '', 'x/y': '' })));
  assert.deepEqual(names(), ['1.4.0', 'place.lock', 'start.mjs', 'which.json']);
  assert.deepEqual([place.current!.version, startsWith()], ['1.4.0', '// start of 1.4.0']);
});

test('a version without the file that starts it is refused, and the old one stays', async (t) => {
  const { place, names, startsWith } = newPlace(t);
  await place.put(madeUp('1.4.0'));
  const next = madeUp('1.5.0');
  const files = new Map([...next.files].filter(([name]) => name !== 'companion/start.mjs'));
  await assert.rejects(place.put({ ...next, files }), /companion\/start\.mjs is missing/);
  assert.deepEqual(names(), ['1.4.0', 'place.lock', 'start.mjs', 'which.json']);
  assert.deepEqual([place.current!.version, startsWith()], ['1.4.0', '// start of 1.4.0']);
});

test('a newer version that somebody puts here during the trial stays', async (t) => {
  const { place, names, startsWith } = newPlace(t);
  await place.put(madeUp('1.4.0'));
  const isGood = (): Promise<boolean> => place.put(madeUp('1.6.0'));
  assert.equal(await place.put(madeUp('1.5.0'), { isGood }), false);
  assert.deepEqual([place.current!.version, startsWith()], ['1.6.0', '// start of 1.6.0']);
  place.tidy();
  assert.deepEqual(names(), ['1.4.0', '1.6.0', 'place.lock', 'start.mjs', 'which.json']);
});

test('it remembers of which commit it was made, also when only the signed line said so', async (t) => {
  const { place } = newPlace(t);
  place.rememberCommit('a'.repeat(40));
  assert.equal(place.current, null);
  await place.put(madeUp('1.4.0'));
  assert.equal(place.current!.commit, null);
  place.rememberCommit('a'.repeat(40));
  assert.deepEqual([place.current!.commit, place.current!.version], ['a'.repeat(40), '1.4.0']);
  await place.put(madeUp('1.5.0'), { commit: 'b'.repeat(40) });
  assert.equal(place.current!.commit, 'b'.repeat(40));
  // An older program wrote no commit, or something else is odd with it.
  const which = JSON.parse(readFileSync(place.paths.which, 'utf8'));
  writeFileSync(place.paths.which, JSON.stringify({ ...which, commit: '--upload-pack=x' }));
  assert.deepEqual([place.current!.commit, place.current!.version], [null, '1.5.0']);
});

test('two at the same time leave one complete version', async (t) => {
  const { place, names, read } = newPlace(t);
  await Promise.allSettled(['1.5.0', '1.6.0', '1.5.0'].map((version) => place.put(madeUp(version))));
  const { version } = place.current!;
  assert.equal(read(`${version}/companion/cli.js`), `// ${version}`);
  place.tidy();
  assert.ok(!names().some((name) => /^(?:new|old)-/.test(name)));
});

test('what a crash left is replaced or goes, and the version before stays for open conversations', async (t) => {
  const { place, names, read } = newPlace(t);
  const { folder } = place.paths;
  await place.put(madeUp('1.4.0'));
  // The names were given, and then the power failed before anything pointed to it.
  mkdirSync(path.join(folder, '1.5.0'));
  mkdirSync(path.join(folder, `new-${'a'.repeat(12)}`));
  assert.equal(place.current?.version, '1.4.0');
  await place.put(madeUp('1.5.0'));
  assert.equal(read('1.5.0/companion/cli.js'), '// 1.5.0');
  await place.put(madeUp('1.6.0'));
  mkdirSync(path.join(folder, 'notes of somebody'));
  place.tidy();
  assert.deepEqual(names(), ['1.5.0', '1.6.0', 'notes of somebody', 'place.lock', 'start.mjs', 'which.json']);
});

test('a file that says something odd names no version', async (t) => {
  const { place } = newPlace(t);
  await place.put(madeUp('1.4.0'));
  const good = JSON.parse(readFileSync(place.paths.which, 'utf8'));
  for (const which of ['', 'null', '[]', { ...good, version: '../1.4.0' }, { ...good, version: '1.5.0' }]) {
    writeFileSync(place.paths.which, typeof which === 'string' ? which : JSON.stringify(which));
    assert.equal(place.current, null, JSON.stringify(which));
  }
  assert.throws(() => place.folderOf('../../x'));
});

test('a yes of the person never replaces a version by the same or an older one', async (t) => {
  const { place, read } = newPlace(t);
  await settle(place, madeUp('1.4.0'));
  await settle(place, madeUp('1.4.0', { 'companion/cli.js': '// from somewhere else' }));
  assert.equal(read('1.4.0/companion/cli.js'), '// 1.4.0');
  await settle(place, madeUp('1.3.9'));
  assert.equal(place.current?.version, '1.4.0');
  await settle(place, madeUp('1.10.0'));
  assert.equal(place.current?.version, '1.10.0');
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0 && compareVersions('2.0.0', '10.0.0') < 0);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
});

test('removing takes everything of ours and nothing else', async (t) => {
  const { place, names } = newPlace(t);
  place.remove();
  await place.put(madeUp('1.4.0'));
  await place.put(madeUp('1.5.0'));
  writeFileSync(`${place.paths.which}.123-${'a'.repeat(12)}.tmp`, '');
  writeFileSync(path.join(place.paths.folder, 'mine.txt'), 'x');
  place.remove();
  assert.deepEqual(names(), ['mine.txt']);
  assert.equal(place.current, null);
  const other = newPlace(t).place;
  await other.put(madeUp('1.4.0'));
  other.remove();
  assert.equal(existsSync(other.paths.folder), false);
});

test('a link in place of the folder is refused, and what it points to stays', async (t) => {
  const { place } = newPlace(t);
  const elsewhere = newFolder('elsewhere-', (remove) => t.after(remove));
  mkdirSync(path.join(elsewhere, '1.0.0'));
  mkdirSync(path.dirname(place.paths.folder), { recursive: true });
  linkFolder(elsewhere, place.paths.folder);
  await assert.rejects(place.put(madeUp('1.4.0')), /symbolic link/);
  assert.throws(() => place.remove(), /symbolic link/);
  assert.deepEqual(readdirSync(elsewhere), ['1.0.0']);
});

test('tidying during a trial leaves the version that is being tried', async (t) => {
  const { place, names } = newPlace(t);
  await place.put(madeUp('1.4.0'));
  const isGood = async (): Promise<boolean> => {
    place.tidy();
    return true;
  };
  assert.equal(await place.put(madeUp('1.5.0'), { isGood }), true);
  assert.deepEqual([place.current!.version, names().includes('1.5.0')], ['1.5.0', true]);
});

test('a folder or a link in place of the file that names the version counts as none', async (t) => {
  const { place } = newPlace(t);
  await place.put(madeUp('1.4.0'));
  rmSync(place.paths.which);
  mkdirSync(place.paths.which);
  assert.equal(place.current, null);
});

test('a library is read from the package or the folder of packages that it lies in, never from higher up', (t) => {
  const above = newFolder('above-', (remove) => t.after(remove));
  const write = (file: string, text: string): void => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const manifest = JSON.stringify({ version: '1.0.0', dependencies: { zod: '4' } });
  const files = (own: string): string[] => [...readOwn(own).libraries.get('zod')!.keys()];
  const project = path.join(above, 'project');
  write(path.join(project, 'package.json'), manifest);
  write(path.join(above, 'node_modules/zod/package.json'), '{}');
  assert.throws(() => readOwn(project), /zod is missing/);
  // As npm installs it: the libraries next to the package.
  for (const name of ['ours', '@some/ours']) {
    const tree = path.join(above, 'installed', name.replace('/', '-'), 'node_modules');
    write(path.join(tree, name, 'package.json'), manifest);
    assert.throws(() => readOwn(path.join(tree, name)), /zod is missing/);
    write(path.join(tree, 'zod/package.json'), '{}');
    assert.deepEqual(files(path.join(tree, name)), ['package.json']);
  }
});
