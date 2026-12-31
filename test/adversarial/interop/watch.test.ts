import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  filesToRead,
  type Known,
  type NpmPackage,
  type PolicyFile,
  type Push,
  type Remembered,
  readNpmPackage,
  SIGNS,
  toAsk,
  toLookUp,
  type Unusual,
  unusual,
  type WatchedPackage,
  watchPackages,
  watchState,
} from '../../../packages/interop/src/watch/index.ts';

/**
 * The computers of volunteers look whether a new version of a project is unusual. Whoever stole the maintainer's account
 * wants the watch to end sooner, or wants a version that nobody finds unusual. Everything here is made up, and nothing
 * asks GitHub or npm.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2027-03-01T12:00:00Z');
const ON = 'version: 1\nenabled: true\nwatch: true\n';
const OFF = 'version: 1\nenabled: true\n';

// ---------------------------------------------------------------- the 14 days

/** A project as GitHub knows it: the file on the main branch before each push. */
class Hub {
  readonly #files = [ON];
  readonly #pushes: Push[] = [];

  push(at: number, file: string): void {
    this.#pushes.push({ before: String(this.#files.length - 1), at });
    this.#files.push(file);
  }

  look(now: number, before: Remembered | null) {
    const older = new Map<string, PolicyFile | null>();
    const project = { id: 1, owner: 'ada', name: 'tidy' };
    const seen = { now, project, file: { text: this.#files.at(-1)! } };
    let asked = false;
    for (let step = 0; step < 500; step++) {
      const list = this.#pushes.filter(({ at }) => at > now - 14 * DAY);
      const answer = watchState(asked ? { ...seen, pushes: { list, complete: true }, older } : seen, before);
      if (!('ask' in answer)) return answer;
      if (answer.ask === 'pushes') asked = true;
      else for (const commit of answer.ask) older.set(commit, { text: this.#files[Number(commit)]! });
    }
    throw new Error('it never stops asking');
  }
}

/** How many days the watch goes on, one hour after somebody took the line out. */
function daysLeft(prepare: (hub: Hub) => void): { known: number; fresh: number } {
  const hub = new Hub();
  let known = hub.look(NOW - 30 * DAY, null).remember;
  prepare(hub);
  for (let day = 13; day > 0; day--) {
    const { state, remember } = hub.look(NOW - day * DAY, known);
    assert.equal(state.state, 'on', 'control: until then nobody sees anything');
    known = remember;
  }
  hub.push(NOW, OFF);
  const left = (before: Remembered | null): number => {
    const { state } = hub.look(NOW + HOUR, before);
    assert.equal(state.state, 'ending');
    return 'until' in state ? (state.until - NOW) / DAY : 0;
  };
  return { known: left(known), fresh: left(null) };
}

test('control: after the line was taken out, the watch goes on for 14 days', () => {
  assert.deepEqual(
    daysLeft(() => {}),
    { known: 14, fresh: 14 },
  );
});

test('nobody can prepare the end of the watch, so that it comes sooner', () => {
  // Only every fourth of these pushes is read, and those are the ones without the line. They take less than a minute.
  const { known, fresh } = daysLeft((hub) => {
    for (let index = 1; index <= 90; index++)
      hub.push(NOW - 13.5 * DAY + index * 500, index % 4 === 0 ? OFF : ON);
  });
  assert.ok(known > 13, `a computer that saw the line yesterday stops after ${known.toFixed(1)} days`);
  assert.ok(fresh > 13, `a computer that looks for the first time stops after ${fresh.toFixed(1)} days`);
});

test('taking the line out a second time starts the 14 days again, also when nobody saw it in between', () => {
  const hub = new Hub();
  let known = hub.look(NOW - 14 * DAY, null).remember;
  hub.push(NOW - 13 * DAY, OFF);
  known = hub.look(NOW - 13 * DAY + HOUR, known).remember;
  // The maintainers notice it and put it back. Ten minutes later it is gone again.
  hub.push(NOW, ON);
  hub.push(NOW + HOUR / 6, OFF);
  const { state } = hub.look(NOW + HOUR, known);
  assert.equal(state.state, 'ending', 'control');
  const days = 'until' in state ? (state.until - NOW) / DAY : 0;
  assert.ok(days > 13, `the watch ends after ${days.toFixed(1)} days`);
});

// ---------------------------------------------------------------- which packages

type Tree = Record<string, object | string>;
/** What a computer finds in the project, from the list of its files to the packages that it watches. */
function packagesIn(
  tree: Tree,
  now: number,
  before: WatchedPackage[] | null,
  older?: Tree,
): WatchedPackage[] {
  const read = (from: Tree) =>
    filesToRead(Object.keys(from), before ?? []).map((path) => {
      const file = from[path]!;
      return { path, text: typeof file === 'string' ? file : JSON.stringify(file) };
    });
  const files = { list: read(tree), complete: true };
  const found = watchPackages({ now, files, ...(older ? { older: read(older) } : {}) }, before);
  assert.ok(Array.isArray(found));
  return found;
}

test('whoever has the project cannot take a package out of the watch with its files', () => {
  const usual: Tree = {
    'package.json': { name: 'tidy' },
    'packages/core/package.json': { name: '@tidy/core' },
  };
  const rest = { 'package.json': { name: 'tidy' } };
  const ways: Record<string, Tree> = {
    private: { ...rest, 'packages/core/package.json': { name: '@tidy/core', private: true } },
    moved: { ...rest, 'examples/core/package.json': { name: '@tidy/core' } },
    broken: { ...rest, 'packages/core/package.json': '{"name": "@tidy/core",' },
    renamed: { ...rest, 'packages/core/package.json': { name: '@tidy/other' } },
    'behind 500 others': {
      ...rest,
      ...Object.fromEntries(
        Array.from({ length: 500 }, (_, index) => [`a${index}/package.json`, { name: `a${index}` }]),
      ),
      'one/two/three/package.json': { name: '@tidy/core' },
    },
    deleted: rest,
  };
  const long_ago = packagesIn(usual, NOW - 30 * DAY, null, usual);
  const out: string[] = [];
  for (const [way, tree] of Object.entries(ways)) {
    const computers = {
      'one that knows the project': (day: number) => {
        const first = packagesIn(tree, NOW, long_ago);
        return day === 0 ? first : packagesIn(tree, NOW + day * DAY, first);
      },
      'a new one': (day: number) => {
        const first = packagesIn(tree, NOW, null, usual);
        return day === 0 ? first : packagesIn(tree, NOW + day * DAY, first);
      },
    };
    for (const [who, look] of Object.entries(computers))
      for (const day of [0, 13]) {
        const core = look(day).find(({ name }) => name === '@tidy/core');
        if (!core || (way !== 'behind 500 others' && core.left_on === null))
          out.push(`${way}, ${who}, day ${day}`);
      }
  }
  assert.deepEqual(out, []);
});

// ---------------------------------------------------------------- the signs

type Fields = Record<string, unknown>;
const person = (host = 'old.example.com'): Fields => ({ name: 'ada', email: `ada@${host}` });
const home = (owner: string): Fields => ({ url: `git+https://github.com/${owner}/tidy.git` });
const TRUSTED = { id: 'github', oidcConfigId: 'oidc:one' };
/** Published by the project's workflow, without and with a key of the person. */
const WORKFLOW: Fields = {
  ...{ repository: home('ada'), maintainers: [person()], dist: { attestations: {} } },
  _npmUser: { name: 'GitHub Actions', trustedPublisher: TRUSTED },
};
const WITH_KEY: Fields = { ...WORKFLOW, _npmUser: person() };

/** Ten ordinary versions, and then one of the thief. */
function made(usual: Fields, last: Fields): NpmPackage {
  const versions = Object.fromEntries(
    Array.from({ length: 11 }, (_, index) => [
      `1.0.${index}`,
      { dependencies: { old: '1' }, ...(index < 10 ? usual : last) },
    ]),
  );
  const time = Object.fromEntries(
    Object.keys(versions).map((version, index) => [version, new Date(NOW - (10 - index) * 4 * DAY).toJSON()]),
  );
  const found = readNpmPackage('tidy', { name: 'tidy', versions, time, maintainers: [person()] });
  assert.ok(found);
  return found;
}
const judge = (found: NpmPackage, known: Known = new Map()): Unusual | undefined =>
  unusual(found, known, { since: NOW - DAY })[0];
const letters = (one: Unusual | undefined): string =>
  (one?.signs ?? [])
    .map(({ sign }) => SIGNS[sign].letter)
    .sort()
    .join('');

const born = readNpmPackage('helper', {
  ...{ name: 'helper', versions: { '1.0.0': {} }, maintainers: [{ name: 'eve' }] },
  time: { '1.0.0': new Date(NOW - 12 * DAY).toJSON() },
})!;
const KNOWN: Known = new Map([['helper', born]]);
const HELPER = { dependencies: { old: '1', helper: '1' } };

test('control: a stolen key and a dependency that is 12 days old are an alarm', () => {
  const byHand = { ...WITH_KEY, ...HELPER, dist: {} };
  const found = judge(made(WITH_KEY, byHand), KNOWN);
  assert.deepEqual([letters(found), found?.alarm], ['BG', true]);
});

test('a workflow in a project of the thief does not count as the workflow of this project', () => {
  // npm accepts a proof of origin only when the package names the project in which the workflow ran.
  const elsewhere = { ...WITH_KEY, ...HELPER, repository: home('eve') };
  assert.equal(judge(made(WITH_KEY, elsewhere), KNOWN)?.alarm, true);
});

test('a script that was always there and does something else now is a new script', () => {
  const usual = { ...WORKFLOW, scripts: { postinstall: 'node-gyp rebuild' } };
  assert.equal(judge(made(usual, usual)), undefined, 'control');
  const other = { ...WORKFLOW, scripts: { preinstall: 'node setup.mjs', postinstall: 'node-gyp rebuild' } };
  assert.equal(letters(judge(made(usual, other))), 'D');
});

test('a new email address never makes an alarm, as the plan says', () => {
  const another = {
    ...{ ...WORKFLOW, maintainers: [person('new.example.com')] },
    _npmUser: { name: 'GitHub Actions', trustedPublisher: { ...TRUSTED, oidcConfigId: 'oidc:two' } },
  };
  const found = judge(made(WORKFLOW, another));
  assert.equal(letters(found), 'CI', 'control: both are seen');
  assert.equal(found?.alarm, false);
});

test('a version that gets on the list some hours after the last look is still looked up', () => {
  const found = made(WORKFLOW, WORKFLOW);
  // It came out at NOW, and every computer looks once an hour.
  assert.ok(toLookUp(found, NOW - HOUR).includes('1.0.10'), 'control');
  assert.ok(toLookUp(found, NOW + HOUR).includes('1.0.10'));
});

test('a version with thousands of new dependencies does not make every computer ask npm thousands of times', () => {
  const dependencies = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [`part-${index}`, '1']));
  const asked = toAsk(made(WORKFLOW, { ...WORKFLOW, dependencies }), NOW - DAY);
  assert.ok(asked.length <= 100, `${asked.length} questions for one version`);
});
