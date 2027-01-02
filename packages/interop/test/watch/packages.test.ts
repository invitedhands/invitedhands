import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeLeft,
  filesToRead,
  type NpmPackage,
  noteOwn,
  publishedOf,
  readName,
  readNpmPackage,
  type SourceFile,
  type WatchedPackage,
  watchPackages,
} from '../../src/watch/index.ts';

/** Dates are written by the clock of the computer, and these tests name days. */
process.env.TZ = 'UTC';

const DAY = 86_400_000;
const NOW = Date.parse('2026-03-03T12:00:00Z');
const PROJECT = { owner: 'Org', name: 'tidy.js' };

/** The files of a project: a path, and the name in it or the whole text. */
type Tree = Record<string, string | object>;
const read = (tree: Tree, known: readonly WatchedPackage[] = []): SourceFile[] =>
  filesToRead(Object.keys(tree), known).map((path) => {
    const content = tree[path]!;
    return { path, text: typeof content === 'string' ? content : JSON.stringify(content) };
  });
const named = (name: string): object => ({ name });
/** One look, as the program does it. It keeps the answer in a file. */
function look(
  day: number,
  tree: Tree | null,
  before: WatchedPackage[] | null,
  older: Tree = tree ?? {},
  complete = true,
): WatchedPackage[] {
  const files = tree && { list: read(tree, before ?? []), complete };
  const answer = watchPackages({ now: NOW + day * DAY, files }, before);
  const found =
    answer && 'ask' in answer
      ? watchPackages({ now: NOW + day * DAY, files, older: read(older) }, before)
      : answer;
  assert.ok(found && !('ask' in found));
  return JSON.parse(JSON.stringify(found));
}
const names = (found: readonly WatchedPackage[]): string[] =>
  found.map(({ name, left_on }) => (left_on === null ? name : `${name} left`));

test('the names come from the files of the project that somebody could publish', () => {
  const tree = {
    'packages/b/package.json': named('@tidy/b'),
    'package.json': named('tidy'),
    'packages/again/package.json': named('tidy'),
    'app/package.json': { name: 'inside', private: true },
    ...Object.fromEntries(
      ['test/a', 'examples/b', 'packages/x/fixtures/c', 'docs', 'template/d', 'demo'].map((folder) => [
        `${folder}/package.json`,
        named('free-to-take'),
      ]),
    ),
    'broken/package.json': '{ "name": ',
    'none/package.json': 'null',
    'strange/package.json': named('../../x y'),
    'other.json': named('other'),
  };
  const found = look(0, tree, null);
  assert.deepEqual(names(found), ['tidy', 'inside', '@tidy/b']);
  assert.deepEqual(names(found.filter((one) => one.private)), ['inside'], 'it needs more than a name');
});

test('a package cannot leave the watch unseen, whatever takes it out of the files', () => {
  const usual = { 'packages/a/package.json': named('tidy') };
  const many = Object.fromEntries(
    Array.from({ length: 200 }, (_, index) => [`x${index}/package.json`, named(`x${index}`)]),
  );
  const ways: Record<string, Tree> = {
    private: { 'packages/a/package.json': { name: 'tidy', private: true } },
    'among the examples': { 'examples/a/package.json': named('tidy') },
    'a file that nobody can read': { 'packages/a/package.json': '{' },
    'another name': { 'packages/a/package.json': named('neat') },
    deleted: {},
  };
  for (const [why, tree] of Object.entries(ways)) {
    const known = look(0, usual, null);
    const gone = look(1, tree, known);
    assert.ok(names(gone).includes('tidy left'), why);
    assert.ok(names(look(14.9, tree, gone)).includes('tidy left'), why);
    assert.ok(!names(look(15, tree, gone)).some((name) => name.startsWith('tidy')), why);
    assert.deepEqual(names(look(3, usual, gone)).slice(0, 1), ['tidy'], `${why}, and it came back`);
    const fresh = look(1, tree, null, usual);
    assert.ok(names(fresh).includes('tidy left'), `${why}, for a computer that never looked before`);
  }
  // Two hundred others nearer to the top. Files of known packages are read first.
  const crowd = look(1, { ...many, ...usual }, look(0, usual, null));
  assert.deepEqual([names(crowd)[0], crowd.length], ['tidy', 200]);
  assert.ok(names(look(1, { ...many, ...usual }, null, usual)).includes('tidy left'));
});

test('without an answer of GitHub, or with half of one, nothing has left', () => {
  const known = look(0, { 'package.json': named('tidy') }, null);
  assert.deepEqual(look(1, null, known), known);
  assert.deepEqual(names(look(1, { 'b/package.json': named('b') }, known, {}, false)), ['tidy', 'b']);
  assert.equal(watchPackages({ now: NOW, files: null }, null), null);
  const files = { list: [], complete: true };
  assert.equal(watchPackages({ now: NOW, files, older: null }, null), null, 'the next look asks again');
});

test('nobody can push out a package with ever new names', () => {
  let known = look(0, { 'package.json': named('tidy') }, null);
  for (let hour = 1; hour <= 5; hour++) {
    const tree = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [`x${index}/package.json`, named(`x${hour}-${index}`)]),
    );
    known = look(hour / 24, tree, known);
  }
  assert.deepEqual([names(known)[0], known.length], ['tidy left', 400]);
});

test('the maintainers hear of it in one sentence, and only for a package of theirs', () => {
  const [gone] = look(0, {}, null, { 'package.json': named('tidy') });
  assert.equal(describeLeft(gone!, PROJECT), null, 'npm does not know such a package');
  assert.deepEqual(describeLeft({ ...gone!, own: true }, PROJECT), {
    text: 'Going by its files, `Org/tidy.js` does not publish the package `tidy` any more. This computer noticed that on 3 March, and watches it until 17 March.',
    ask: true,
  });
  assert.equal(describeLeft({ ...gone!, own: true, left_on: null }, PROJECT), null);
});

/** What npm says about a package: who maintains it, and for each version its home and whether there is a proof. */
const atNpm = (
  name: string,
  maintainers: string[],
  versions: { repository?: unknown; proof?: boolean; by?: string }[],
  month = 1,
) =>
  readNpmPackage(name, {
    name,
    maintainers: maintainers.map((person) => ({ name: person })),
    time: Object.fromEntries(versions.map((_, index) => [`1.0.${index}`, `2026-0${month}-0${index + 1}`])),
    versions: Object.fromEntries(
      versions.map(({ repository, proof, by }, index) => [
        `1.0.${index}`,
        {
          repository,
          ...(by ? { _npmUser: { name: by } } : {}),
          // Whoever publishes a version may have written this.
          maintainers: [{ name: 'ada' }],
          ...(proof ? { dist: { attestations: {} } } : {}),
        },
      ]),
    ),
  })!;
const HOME = { repository: 'org/tidy.js' };
/** Those that belong to the project. `known`: those that did at an earlier look. */
function own(
  found: ReturnType<typeof atNpm>[],
  known: string[] = [],
  known_as = [PROJECT],
  hidden: string[] = [],
  now = NOW,
): string[] {
  const packages = found.map(({ name }) => ({
    ...{ name, path: 'package.json', since: now, left_on: null },
    ...{ private: hidden.includes(name), own: known.includes(name) },
  }));
  return noteOwn(packages, found.map(publishedOf), known_as, now).flatMap(({ name, own }) =>
    own ? [name] : [],
  );
}

test('the package has to name the project as well, in any version and under any name that the project had', () => {
  const home = (...repositories: unknown[]) =>
    atNpm(
      'tidy',
      ['ada'],
      repositories.map((repository) => ({ repository })),
    );
  for (const address of [
    'org/tidy.js',
    'github:Org/tidy.js',
    { url: 'git+https://github.com/org/tidy.js.git' },
    { url: 'https://github.com/org/tidy.js/tree/main/packages/a', directory: 'packages/a' },
    { url: 'git@github.com:org/tidy.js.git' },
    { url: 'ssh://git@github.com/org/tidy.js.git' },
    { url: 'git://github.com/org/tidy.js.git' },
  ])
    assert.deepEqual(own([home(address)]), ['tidy'], JSON.stringify(address));
  for (const address of [
    undefined,
    7,
    'org/other',
    { url: 'https://github.com/org/tidy.js2' },
    { url: 'https://gitlab.com/org/tidy.js' },
    { url: 'https://evil.example/github.com/org/tidy.js' },
  ])
    assert.deepEqual(own([home(address)]), [], JSON.stringify(address));
  // An attacker can leave it out of the version that they publish.
  assert.deepEqual(own([home('org/tidy.js', undefined)]), ['tidy']);
  assert.deepEqual(own([home('old/name')], [], [PROJECT, { owner: 'old', name: 'name' }]), ['tidy']);
});

test('what a stranger wrote is kept only up to a length, and is never cut into something else', () => {
  const long = 'x'.repeat(100);
  const facts = (more: object) =>
    readNpmPackage('tidy', {
      name: 'tidy',
      time: { '1.0.0': '2026-01-01', [`1.0.0-${'1'.repeat(300)}`]: '2026-01-02' },
      versions: { '1.0.0': more, [`1.0.0-${'1'.repeat(300)}`]: {} },
    })!;
  assert.equal(facts({ repository: `org/tidy.js${long}` }).versions[0]!.project, null);
  assert.equal(facts({ repository: `${long}/tidy.js` }).versions[0]!.project, null);
  assert.equal(facts({}).versions.length, 1, 'npm has no version with such a long number');
  const scripts = [`${long}${long}a`, `${long}${long}b`, `${long}${long}a`].map(
    (postinstall) => facts({ scripts: { postinstall } }).versions[0]!.scripts[0]!,
  );
  assert.ok(scripts.every((script) => script.length === 64));
  assert.deepEqual([scripts[0] === scripts[1], scripts[0] === scripts[2]], [false, true]);
  const named = facts({ dependencies: { [long.repeat(5)]: 'https://evil.example/x.tgz' } });
  assert.equal(named.versions[0]!.brings[0]!.name.length, 214);
  assert.deepEqual(filesToRead([`${long.repeat(3)}/package.json`, 'a/package.json']), ['a/package.json']);
});

test('many made-up homes do not push out the real one', () => {
  const homes = Array.from({ length: 80 }, (_, index) => ({ repository: `eve/x${index}` }));
  const versions = [HOME, ...homes].map(({ repository }, index) => ({
    ...{ version: `1.0.${index}`, at: index, project: repository, attested: false },
    by: { kind: 'account', id: 'ada' },
  }));
  const kept = publishedOf({ name: 'tidy', first: 0, maintainers: [], versions } as unknown as NpmPackage);
  assert.equal(kept.homes.length, 50);
  assert.equal(kept.homes[0]!.project, 'org/tidy.js');
});

test('a stranger who takes a name that the project never published does not get into the watch', () => {
  const real = atNpm('tidy', ['ada', 'bo'], [HOME], 2);
  const also = atNpm('tidy-more', ['bo'], [HOME], 3);
  const taken = atNpm('tidy-inside', ['eve'], [HOME], 4);
  assert.deepEqual(own([taken, also, real]), ['tidy-more', 'tidy']);
  // An old name of a stranger is older than the project. A proof of the project's own workflow still counts more.
  const old = atNpm('server', ['eve'], [HOME], 1);
  const proven = atNpm('tidy', ['ada', 'bo'], [{ ...HOME, proof: true }], 2);
  assert.deepEqual(own([old, also, proven]), ['tidy-more', 'tidy']);
  // A proof from another project is none for this one.
  const other = atNpm('server', ['eve'], [{ repository: 'eve/x', proof: true }, HOME], 4);
  assert.deepEqual(own([other, real]), ['tidy']);
});

test('a private name counts with a proof, with a person in common, or after a year', () => {
  const mine = (versions: { repository?: unknown; proof?: boolean }[], now = NOW, others: string[] = []) =>
    own(
      [atNpm('tidy', ['ada'], versions, 2), ...others.map((name) => atNpm(name, ['ada'], [HOME], 3))],
      [],
      [PROJECT],
      ['tidy'],
      now,
    );
  assert.deepEqual(mine([HOME]), [], 'a stranger could have taken the name');
  assert.deepEqual(mine([{ ...HOME, proof: true }]), ['tidy']);
  assert.deepEqual(mine([HOME], NOW, ['tidy-more']), ['tidy', 'tidy-more']);
  assert.deepEqual(mine([HOME], NOW + 365 * DAY), ['tidy'], 'as at lodash, which has no proof');
  // Somebody else's package of that name, which names the project only since today.
  assert.deepEqual(mine([{ repository: 'eve/x' }, HOME], Date.parse('2027-02-01T12:00:00Z')), []);
});

test('a package stays in the watch when an attacker removes the people from it', () => {
  const first = atNpm('tidy', ['ada'], [HOME], 1);
  const robbed = atNpm('tidy-more', ['eve'], [HOME], 2);
  assert.deepEqual(own([first, robbed], ['tidy-more']), ['tidy', 'tidy-more'], 'this computer saw it before');
  const before = atNpm('tidy-more', ['eve'], [{ ...HOME, by: 'ada' }, HOME], 2);
  assert.deepEqual(own([first, before]), ['tidy', 'tidy-more'], 'the person published an older version');
});

test('a path or a name with a part of only dots is not used', () => {
  const paths = [
    'a/../package.json',
    './package.json',
    'a//package.json',
    'a\\b/package.json',
    'a\u0007/package.json',
  ];
  assert.deepEqual(filesToRead([...paths, '.github/package.json']), ['.github/package.json']);
  for (const name of ['.', '..', '@a/..', '@../a'])
    assert.equal(readName(JSON.stringify({ name })), null, name);
  assert.deepEqual(readName('{"name":".config"}'), { name: '.config', private: false });
});
