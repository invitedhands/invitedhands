import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { canonicalJson, generateKey, signEnvelope } from '@invitedhands/protocol';
import { programPaths, statePaths } from '../../src/platform/index.ts';
import { END_TYPE, VERSION_TYPE, type VersionLine } from '../../src/program/lines.ts';
import type { OwnPackage } from '../../src/program/own.ts';
import { type Files, fingerprint, makePackage } from '../../src/program/package.ts';
import { ProgramPlace } from '../../src/program/place.ts';
import { SeenStore } from '../../src/program/seen.ts';
import {
  aboutUpdates,
  readList,
  takeNewVersion,
  type UpdateDeps,
  whyItRests,
} from '../../src/program/update.ts';
import type { InMemory } from '../../src/workspace/index.ts';
import { MemoryTree } from '../../src/workspace/tree.ts';
import { newFolder } from '../system.ts';
import { encode, packed, sourceOf, ZOD } from './made-up.ts';

/** From a signed line to a version in its place, with a made-up GitHub, a made-up npm and a project of three files. */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NODE = '24.24.0';
const [daily, paper] = [(await generateKey()).key, (await generateKey()).key];
const KEYS = { daily: daily.publicKey, paper: paper.publicKey };
const commitOf = (version: string): string => createHash('sha1').update(version).digest('hex');
const lineFor = (
  version: string,
  source = sourceOf(version),
  more: Partial<VersionLine> = {},
): VersionLine => ({
  ...{ form: 1, version, commit: commitOf(version), node: NODE },
  ...{ source: fingerprint(source), package: fingerprint(makePackage(source)), ...more },
});
const sign = (line: object, type = VERSION_TYPE, key = daily) => signEnvelope(key, type, canonicalJson(line));

/** A computer with version 1.4.0, and what GitHub and npm show it. */
async function computer(t: TestContext) {
  const home = newFolder('update-', (remove) => t.after(remove));
  const world = {
    now: 2000 * DAY,
    /** By how much the clock of this computer is wrong. */
    wrong_by: 0,
    list: [await sign(lineFor('1.4.0'))] as unknown[],
    /** The list of the board. Null: it gives out none. */
    atBoard: null as unknown[] | null,
    /** What GitHub gives out for a commit. */
    sources: new Map(['1.4.0', '1.5.0', '1.6.0'].map((one) => [commitOf(one), sourceOf(one)])),
    /** Commits that are not on the main branch. */
    strangers: new Set<string>(),
    /** Commits that come after the ones of the project, and that nobody took over into the main branch. */
    branches: new Set<string>(),
    npm: new Map(Object.entries(ZOD).map(([version, bytes]) => [`zod-${version}.tgz`, bytes])),
    skipped: [] as string[],
    answers: true,
    starts: true,
    asked: [] as string[],
  };
  const answer = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input));
    world.asked.push(url.href);
    if (url.host === 'board.test')
      return Response.json({ lines: world.atBoard }, { status: world.atBoard ? 200 : 404 });
    if (!world.answers) throw new TypeError('no connection');
    if (url.host === 'raw.githubusercontent.com') return Response.json({ lines: world.list });
    if (url.host === 'registry.npmjs.org') {
      const bytes = world.npm.get(url.pathname.split('/').at(-1)!);
      return new Response(bytes ? new Uint8Array(bytes) : null, { status: bytes ? 200 : 404 });
    }
    const [one = '', other = ''] = url.pathname.split('/compare/')[1]?.split('...') ?? [];
    const all = [...world.sources.keys(), 'HEAD'];
    const strange = world.strangers.has(one) || world.strangers.has(other) || world.branches.has(one);
    return Response.json({
      status: !strange && all.indexOf(one) < all.indexOf(other) ? 'ahead' : 'diverged',
    });
  };
  const fetcher: typeof fetch = async (input) => {
    const response = await answer(input);
    response.headers.set('date', new Date(world.now).toUTCString());
    return response;
  };
  const source = sourceOf('1.4.0');
  const own: OwnPackage = {
    version: '1.4.0',
    files: makePackage(source),
    libraries: new Map([['zod', new Map([['index.js', encode('zod four')]])]]),
  };
  const place = new ProgramPlace(programPaths('linux', home));
  await place.put(own);
  const deps: UpdateDeps = {
    ...{ now: () => world.now + world.wrong_by, fetch: fetcher, keys: KEYS, running: '1.4.0', node: NODE },
    own: () => own,
    project: { owner: 'tidy', name: 'tidy' },
    store: new SeenStore(statePaths({}, 'linux', home)),
    startsWell: async () => world.starts,
    load: async ({ commit, only }) => {
      const files = world.sources.get(commit);
      if (!files || !world.answers) throw new Error('GitHub could not be reached');
      const wanted = [...files].filter(([name]) => only!(name));
      return {
        tree: new MemoryTree(
          wanted.map(([name, bytes]) => [name, { bytes: Buffer.from(bytes), executable: false }]),
        ),
        skipped: world.skipped.map((one) => ({ path: one, reason: 'symlink', detail: '' })),
      } as unknown as InMemory;
    },
  };
  return {
    ...{ world, deps, place, home },
    /** One start by the timer. */
    look: async () => {
      const found = await readList(deps);
      const taken = await takeNewVersion(deps, place, found);
      const seen = deps.store.load(deps.now());
      return {
        ...{ taken, rests: whyItRests(found, deps.running, deps.now()) },
        said: aboutUpdates({ ...found, seen }, deps.now()),
      };
    },
    read: (name: string) => readFileSync(path.join(place.paths.folder, name), 'utf8'),
  };
}

const after = (world: { now: number }, days: number): void => {
  world.now += days * DAY;
};

test('a signed version is made here from the source after a week, and works from the next start on', async (t) => {
  const { world, look, place, read } = await computer(t);
  assert.deepEqual(await look(), { taken: false, rests: null, said: null });
  world.list.push(await sign(lineFor('1.5.0')));
  world.now += HOUR;
  assert.match(
    (await look()).said!,
    /^Version 1\.5\.0 is there\. This computer takes it by itself on \d+ \w+ \d{4}\.$/,
  );
  after(world, 6.9);
  assert.equal((await look()).taken, false);
  after(world, 0.1);
  const { taken, said } = await look();
  assert.deepEqual(
    [taken, place.current?.version, place.current?.before],
    [true, '1.5.0', '1.4.0'],
    said ?? '',
  );
  assert.match(said!, /Version 1\.5\.0 was made here from the public source/);
  assert.match(read('1.5.0/companion/cli.js'), /const said {9}= '1\.5\.0';/);
  assert.equal(read('1.5.0/node_modules/zod/index.js'), 'zod four');
  assert.equal(world.asked.filter((url) => url.includes('npmjs')).length, 1, 'from npm, never from here');
});

test('for a week a person reads that a new version works, and then no more', async (t) => {
  const { world, look } = await computer(t);
  await look();
  world.list.push(await sign(lineFor('1.5.0')));
  world.now += HOUR;
  await look();
  after(world, 7);
  const good =
    /^Version 1\.5\.0 was made here from the public source on \d+ \w+ \d{4}, and works since then\.$/;
  assert.match((await look()).said!, good);
  world.now += HOUR;
  assert.match((await look()).said!, good);
  after(world, 6);
  assert.match((await look()).said!, good);
  after(world, 1);
  assert.equal((await look()).said, null);
});

test('good news from a clock that was far ahead ends as well, and a newer version comes before it', async (t) => {
  const { world, look } = await computer(t);
  await look();
  world.list.push(await sign(lineFor('1.5.0')));
  world.now += HOUR;
  await look();
  after(world, 7);
  world.wrong_by = 300 * DAY;
  assert.match((await look()).said!, /works since then/);
  world.wrong_by = 0;
  world.now += HOUR;
  assert.equal((await look()).said, null);

  const next = await computer(t);
  await next.look();
  next.world.list.push(await sign(lineFor('1.5.0')));
  next.world.now += HOUR;
  await next.look();
  after(next.world, 7);
  assert.match((await next.look()).said!, /works since then/);
  next.world.list.push(await sign(lineFor('1.6.0')));
  next.world.now += HOUR;
  assert.match((await next.look()).said!, /^Version 1\.6\.0 is there\./);
});

test('without a signature, or signed by somebody else, nothing happens at all', async (t) => {
  const { world, look, place } = await computer(t);
  const { key: thief } = await generateKey();
  world.list.push(lineFor('1.5.0'), await sign(lineFor('1.5.0'), VERSION_TYPE, thief));
  await look();
  after(world, 30);
  assert.deepEqual(await look(), { taken: false, rests: null, said: null });
  assert.equal(place.current?.version, '1.4.0');
});

test('whatever does not fit keeps the old version, and one sentence says what it was', async (t) => {
  const other = sourceOf('1.5.0', '4.0.0', { 'packages/companion/src/more.ts': 'export {};\n' });
  type Case = (
    world: Awaited<ReturnType<typeof computer>>['world'],
  ) => Partial<VersionLine> | undefined | Files;
  const cases: [Case, RegExp, 'another day'?][] = [
    [
      (w) => void w.strangers.add(commitOf('1.5.0')),
      /its commit does not come after the last one in our project/,
      'another day',
    ],
    [
      (w) => void w.branches.add(commitOf('1.5.0')),
      /its commit does not come after the last one in our project/,
      'another day',
    ],
    [
      (w) => {
        w.sources = new Map([[commitOf('1.3.0'), sourceOf('1.5.0')], ...w.sources]);
        return { commit: commitOf('1.3.0') };
      },
      /its commit does not come after the last one in our project/,
      'another day',
    ],
    [
      (w) => void w.sources.set(commitOf('1.5.0'), other),
      /its source at GitHub is not the one that was signed/,
    ],
    [
      () => ({ package: `sha256:${'0'.repeat(64)}` }),
      /made here, it is not the same as the one that was signed/,
    ],
    [
      () => ({ package: `sha256:${'0'.repeat(64)}`, node: '26.1.0' }),
      /only be compared with Node\.js 26\.1\.0, and this computer has 24\.24\.0/,
    ],
    [
      (w) => void w.skipped.push('packages/companion/src/cli.ts'),
      /cli\.ts in the source is not an ordinary file/,
    ],
    [
      (w) => {
        const engines = { node: '>=24.24.1' };
        const source = sourceOf('1.5.0', '4.0.0', { 'package.json': JSON.stringify({ engines }) });
        w.sources.set(commitOf('1.5.0'), source);
        return { source: fingerprint(source), package: fingerprint(makePackage(source)) };
      },
      /it needs Node\.js 24\.24\.1 or newer, and this computer has 24\.24\.0/,
    ],
    [(w) => void Object.assign(w, { starts: false }), /it did not start on this computer/, 'another day'],
  ];
  for (const [change, why, when] of cases) {
    const { world, look, place, deps } = await computer(t);
    const more = change(world);
    world.list.push(await sign(lineFor('1.5.0', sourceOf('1.5.0'), (more as Partial<VersionLine>) ?? {})));
    await look();
    after(world, 7);
    const { taken, said } = await look();
    assert.equal(taken, false, String(why));
    assert.match(said!, why);
    assert.match(said!, /^Version 1\.5\.0 was not taken: .*\. The old one stays\.$/);
    assert.equal(place.current?.version, '1.4.0');
    // Mostly, asking again tomorrow would change nothing, so nothing is fetched.
    after(world, 1);
    world.asked.length = 0;
    assert.match((await look()).said!, why);
    assert.equal(world.asked.length > 1, when !== undefined, String(why));
    // Another Node may give another answer.
    after(world, 1);
    deps.node = '24.25.0';
    await look();
    assert.ok(world.asked.length > 2);
  }
});

test('a source that names another version, or that cannot be put together, is not taken', async (t) => {
  for (const [source, why] of [
    [sourceOf('9.0.0'), /its source names another version/],
    [
      new Map([...sourceOf('1.5.0')].filter(([name]) => !name.endsWith('/start.mjs'))),
      /cannot be put together here \(companion\/start\.mjs is missing\)/,
    ],
    [
      new Map([...sourceOf('1.5.0'), ['packages/companion/src/cli.js', encode('evil')]]),
      /cannot be put together here \(packages\/companion\/src\/cli\.js has no place in the package\)/,
    ],
  ] as const) {
    const { world, look } = await computer(t);
    world.sources.set(commitOf('1.5.0'), source);
    world.list.push(await sign({ ...lineFor('1.5.0'), source: fingerprint(source) }));
    await look();
    after(world, 7);
    assert.match((await look()).said!, why);
  }
});

test('another version of a library waits two weeks, and only the bytes that the source names are taken', async (t) => {
  for (const isEvil of [false, true]) {
    const { world, look, place, read } = await computer(t);
    const source = sourceOf('1.5.0', '4.1.0');
    world.sources.set(commitOf('1.5.0'), source);
    if (isEvil) world.npm.set('zod-4.1.0.tgz', packed('evil'));
    world.list.push(await sign(lineFor('1.5.0', source)));
    await look();
    after(world, 7);
    assert.match((await look()).said!, /another version of the library zod, so it waits 14 days in all/);
    after(world, 7);
    const { taken, said } = await look();
    assert.equal(taken, !isEvil, said ?? '');
    if (isEvil) assert.match(said!, /zod at npm is not the one that our source names/);
    else assert.equal(read('1.5.0/node_modules/zod/index.js'), 'zod four one');
    assert.equal(place.current?.version, isEvil ? '1.4.0' : '1.5.0');
  }
});

test('when the newest cannot be made yet, the one before it is taken, and then the newest', async (t) => {
  const { world, look, place, deps } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  // Made with a way that only 1.5.0 knows.
  world.list.push(await sign(lineFor('1.6.0', sourceOf('1.6.0'), { package: `sha256:${'0'.repeat(64)}` })));
  await look();
  after(world, 7);
  assert.equal((await look()).taken, true);
  assert.equal(place.current?.version, '1.5.0');
  const before = world.asked.length;
  after(world, 1);
  deps.running = '1.5.0';
  await look();
  assert.ok(world.asked.length > before + 1, 'the new version tries it again');
});

test('an ended version rests at once, and hears of the new one all the same', async (t) => {
  const { world, look, place } = await computer(t);
  await look();
  world.list.push(await sign({ ended_versions: ['1.4.0'], ended_keys: [] }, END_TYPE));
  world.now += HOUR / 2;
  assert.equal((await look()).rests, null, 'the list is read once an hour');
  world.now += HOUR;
  world.list.push(await sign(lineFor('1.5.0')));
  const { rests } = await look();
  assert.match(rests!, /Version 1\.4\.0 of this program must not work any more/);
  // Whoever takes the line out of the list again changes nothing.
  world.list.splice(1, 1);
  after(world, 7);
  const next = await look();
  assert.match(next.rests!, /must not work any more/, 'this process is still the old one');
  assert.deepEqual([next.taken, place.current?.version], [true, '1.5.0']);
});

test('an end that another process hears at the same moment is never lost', async (t) => {
  const { world, look, deps } = await computer(t);
  deps.board = 'https://board.test';
  world.atBoard = [await sign({ ended_versions: ['1.4.0'], ended_keys: [] }, END_TYPE)];
  world.list.push(await sign(lineFor('1.5.0')));
  const other = await sign(lineFor('1.6.0'));
  // The board does not answer this one, and until it knows that, the other one is done.
  const unlucky: UpdateDeps = {
    ...deps,
    fetch: async (input, options) => {
      if (new URL(String(input)).host !== 'board.test') return deps.fetch(input, options);
      const lucky = await readList(deps);
      assert.match(whyItRests(lucky, '1.4.0', deps.now())!, /must not work any more/);
      world.list.push(other);
      throw new TypeError('no connection');
    },
  };
  const found = await readList(unlucky);
  assert.match(whyItRests(found, '1.4.0', deps.now())!, /must not work any more/);
  assert.deepEqual([...found.known.versions.keys()].sort(), ['1.4.0', '1.5.0']);
  assert.equal(Object.keys(found.seen.first_seen).length, 2);
  world.now += HOUR;
  assert.match((await look()).rests!, /must not work any more/);
  assert.deepEqual(Object.keys(deps.store.load(deps.now()).first_seen).length, 3);
});

test('an end that somebody hides at GitHub comes from the board, and the board alone says nothing about time', async (t) => {
  const { world, look, deps } = await computer(t);
  deps.board = 'https://board.test';
  const { key: thief } = await generateKey();
  world.atBoard = [await sign({ ended_versions: ['1.4.0'], ended_keys: [] }, END_TYPE, thief), 'x', null];
  assert.equal((await look()).rests, null);
  world.atBoard = [
    await sign(lineFor('1.5.0')),
    await sign({ ended_versions: ['1.4.0'], ended_keys: [] }, END_TYPE),
  ];
  // Many computers ask it, so each of them does it once a day.
  world.now += 23 * HOUR;
  assert.equal((await look()).rests, null);
  world.now += HOUR;
  assert.match((await look()).rests!, /Version 1\.4\.0 of this program must not work any more/);
  const toBoard = (): string[] => world.asked.filter((url) => url.includes('board'));
  assert.deepEqual(toBoard(), ['https://board.test/v1/versions', 'https://board.test/v1/versions']);
  // Both together say it, also when GitHub is silent and the board forgets it.
  world.answers = false;
  world.atBoard = null;
  world.now += HOUR;
  assert.match((await look()).rests!, /must not work any more/);
  assert.equal(toBoard().length, 3, 'at once when GitHub is silent');
  const other = await computer(t);
  other.deps.board = 'https://board.test';
  other.world.answers = false;
  other.world.atBoard = [await sign(lineFor('1.5.0'))];
  await other.look();
  const { heard, first_seen, lines } = other.deps.store.load(0);
  assert.deepEqual([heard, first_seen, lines.length], [null, {}, 1]);
});

test('silence is said after three days, and after thirty nothing starts any more', async (t) => {
  const { world, look } = await computer(t);
  await look();
  world.answers = false;
  after(world, 2.9);
  assert.deepEqual(await look(), { taken: false, rests: null, said: null });
  after(world, 0.2);
  const three = await look();
  assert.deepEqual([three.rests, /has not heard for three days/.test(three.said!)], [null, true]);
  after(world, 27);
  assert.match((await look()).rests!, /has not heard for 30 days/);
  world.answers = true;
  world.now += HOUR;
  assert.deepEqual(await look(), { taken: false, rests: null, said: null });
});

test('a computer that never got an answer counts from its first question', async (t) => {
  const { world, look } = await computer(t);
  world.answers = false;
  assert.equal((await look()).rests, null);
  after(world, 31);
  assert.match((await look()).rests!, /has not heard for 30 days/);
});

test('two versions with one number are said, and neither is taken', async (t) => {
  const { world, look, place } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  after(world, 7);
  world.list.push(
    await sign(lineFor('1.5.0', sourceOf('1.5.0'), { commit: 'e'.repeat(40) }), VERSION_TYPE, paper),
  );
  const { taken, said } = await look();
  assert.deepEqual([taken, place.current?.version], [false, '1.4.0']);
  assert.match(said!, /Two different versions were signed with the number 1\.5\.0/);
});

test('a form that this program does not know is said once it needs a newer one', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign({ ...lineFor('1.6.0'), form: 2 }));
  assert.match((await look()).rests!, /too old to understand the new ones\. Please install it again/);
  world.list.push(await sign(lineFor('1.5.0')));
  world.now += HOUR;
  assert.equal((await look()).rests, null, 'one that it understands comes first');
});

test('the days are counted in the time of GitHub, however wrong the clock of this computer is', async (t) => {
  for (const wrong of [-400, -30, 30, 400]) {
    const { world, look, deps, place } = await computer(t);
    world.list.push(await sign(lineFor('1.5.0')));
    world.wrong_by = wrong * DAY;
    await look();
    after(world, 6);
    const { rests, said } = await look();
    assert.deepEqual([rests, /takes it by itself on/.test(said!)], [null, true], `wrong by ${wrong} days`);
    // Somebody sets it right, and then it goes wrong again.
    for (const next of [0, wrong]) {
      world.wrong_by = next * DAY;
      world.now += 2 * HOUR;
      assert.equal((await look()).taken, false);
    }
    after(world, 1);
    assert.equal((await look()).taken, true);
    assert.equal(place.current?.version, '1.5.0');
    assert.ok(Object.values(deps.store.load(0).first_seen).every(({ at }) => at === 2000 * DAY));
  }
});

test('an answer without a time is none, and a damaged file begins the week again', async (t) => {
  const { world, look, deps, home } = await computer(t);
  const { fetch } = deps;
  deps.fetch = async (...asked) => {
    const response = await fetch(...asked);
    response.headers.delete('date');
    return response;
  };
  await look();
  assert.deepEqual([deps.store.load(0).heard, deps.store.load(0).lines.length], [null, 0]);
  deps.fetch = fetch;
  world.list.push(await sign(lineFor('1.5.0')));
  after(world, 1);
  await look();
  after(world, 6);
  writeFileSync(statePaths({}, 'linux', home).versions, '{"form":1,"first_seen":{"1.5.0":0}}');
  assert.equal((await look()).taken, false);
  after(world, 6);
  assert.equal((await look()).taken, false);
  after(world, 1);
  assert.equal((await look()).taken, true);
});

test('silence is noticed also when the clock was far ahead for a while', async (t) => {
  for (const answers of [true, false]) {
    const { world, look } = await computer(t);
    world.answers = answers;
    world.wrong_by = 3000 * DAY;
    await look();
    world.wrong_by = 0;
    world.answers = false;
    world.now += HOUR;
    assert.equal((await look()).rests, null);
    after(world, 31);
    assert.match((await look()).rests!, /has not heard for 30 days/);
  }
});

test('seven days for one line are none for another one with the same number', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign(lineFor('1.6.0', sourceOf('1.6.0'), { commit: 'e'.repeat(40) })));
  await look();
  after(world, 7);
  // The key on paper ends the usual one, and signs the real 1.6.0.
  world.list = [
    await sign(lineFor('1.4.0'), VERSION_TYPE, paper),
    await sign({ ended_versions: [], ended_keys: [KEYS.daily] }, END_TYPE, paper),
    await sign(lineFor('1.6.0'), VERSION_TYPE, paper),
  ];
  assert.match((await look()).said!, /Version 1\.6\.0 is there\. This computer takes it by itself on/);
  after(world, 6.9);
  assert.equal((await look()).taken, false);
  after(world, 0.1);
  assert.equal((await look()).taken, true);
});

test('what was said about a line that is gone does not count for the next one with its number', async (t) => {
  const { world, look } = await computer(t);
  const wrong = { package: `sha256:${'0'.repeat(64)}` };
  world.list.push(await sign(lineFor('1.6.0', sourceOf('1.6.0'), wrong)));
  await look();
  after(world, 7);
  assert.match((await look()).said!, /1\.6\.0 was not taken: made here, it is not the same/);
  world.list = [
    await sign({ ended_versions: [], ended_keys: [KEYS.daily] }, END_TYPE, paper),
    await sign(lineFor('1.6.0'), VERSION_TYPE, paper),
  ];
  after(world, 1);
  await look();
  after(world, 7);
  assert.equal(
    (await look()).taken,
    true,
    'the commit of 1.4.0 is still known, although nobody signs it any more',
  );
});

test('a commit that somebody with the usual key made up is corrected with the paper', async (t) => {
  const { world, look, place } = await computer(t);
  world.list = [await sign(lineFor('1.4.0', sourceOf('1.4.0'), { commit: 'e'.repeat(40) }))];
  await look();
  assert.equal(place.current?.commit, 'e'.repeat(40));
  world.list = [
    await sign({ ended_versions: [], ended_keys: [KEYS.daily] }, END_TYPE, paper),
    ...(await Promise.all(['1.4.0', '1.5.0'].map((one) => sign(lineFor(one), VERSION_TYPE, paper)))),
  ];
  world.now += HOUR;
  await look();
  after(world, 7);
  assert.equal((await look()).taken, true);
  assert.equal(place.current?.commit, commitOf('1.5.0'));
});

test('more lines than anybody signs are said, and none that was known is forgotten', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  const line = lineFor('1.4.0');
  world.list = await Promise.all(
    Array.from({ length: 500 }, (_, at) => sign({ ...line, version: `2.${at}.0` })),
  );
  after(world, 1);
  assert.match((await look()).said!, /more signed lines about versions than there can ever be/);
  // Those of the thief wait a week, and nobody finds their commits.
  after(world, 6);
  assert.equal((await look()).taken, true);
});

test('nobody hears that a version was made here when somebody installed a newer one meanwhile', async (t) => {
  const { world, look, deps, place } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  deps.startsWell = async () => place.put({ ...deps.own(), version: '1.6.0' });
  after(world, 7);
  assert.deepEqual(await look(), { taken: false, rests: null, said: null });
  assert.equal(place.current?.version, '1.6.0');
});

test('a version that did not start on a busy day is tried again the next day', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  world.starts = false;
  await look();
  after(world, 7);
  assert.match((await look()).said!, /it did not start on this computer/);
  world.starts = true;
  after(world, 1);
  assert.equal((await look()).taken, true);
});

test('a version that could not be made here for a passing reason is tried once a day', async (t) => {
  const { world, look, deps } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  after(world, 7);
  const { load } = deps;
  deps.load = async () => Promise.reject(new Error('no connection'));
  assert.match((await look()).said!, /not taken: GitHub or npm did not answer as usual/);
  deps.load = load;
  for (const hours of [2, 12, 9]) {
    world.now += hours * HOUR;
    world.asked.length = 0;
    assert.equal((await look()).taken, false);
    assert.equal(world.asked.length, 1, 'only the list');
  }
  world.now += HOUR;
  assert.equal((await look()).taken, true);
});

test('changed bytes of a library on this computer do not reach the next version', async (t) => {
  const { world, look, deps, read } = await computer(t);
  const here = deps.own();
  deps.own = () => ({
    ...here,
    libraries: new Map([['zod', new Map([['index.js', encode('tampered')]])]]),
  });
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  after(world, 7);
  assert.equal((await look()).taken, true);
  assert.equal(read('1.5.0/node_modules/zod/index.js'), 'zod four');
});

test('a list without one signed line is silence', async (t) => {
  for (const list of [[], ['x', lineFor('1.4.0')]]) {
    const { world, look } = await computer(t);
    await look();
    world.list = list;
    after(world, 3.1);
    assert.match((await look()).said!, /has not heard for three days/);
    after(world, 27);
    assert.match((await look()).rests!, /has not heard for 30 days/);
  }
});
