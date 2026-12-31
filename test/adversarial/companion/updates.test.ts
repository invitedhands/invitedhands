import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { canonicalJson, signEnvelope } from '@invitedhands/protocol';
import { programPaths, statePaths } from '../../../packages/companion/src/platform/index.ts';
import {
  END_TYPE,
  VERSION_TYPE,
  VERSIONS_FILE,
  type VersionLine,
} from '../../../packages/companion/src/program/lines.ts';
import type { OwnPackage } from '../../../packages/companion/src/program/own.ts';
import { fingerprint, makePackage } from '../../../packages/companion/src/program/package.ts';
import { ProgramPlace } from '../../../packages/companion/src/program/place.ts';
import { SeenStore } from '../../../packages/companion/src/program/seen.ts';
import {
  readList,
  takeNewVersion,
  type UpdateDeps,
  whyItRests,
} from '../../../packages/companion/src/program/update.ts';
import type { InMemory } from '../../../packages/companion/src/workspace/index.ts';
import { type MemoryFile, MemoryTree } from '../../../packages/companion/src/workspace/tree.ts';
import { encode, sourceOf, ZOD } from '../../../packages/companion/test/program/made-up.ts';
import { newFolder } from '../../../packages/companion/test/system.ts';
import { keyFrom, newSeed, toPaper } from '../../../tools/publisher/keys.ts';
import { publisher } from '../../../tools/publisher/main.ts';

/** New versions, attacked. The keys are made here and thrown away; GitHub and npm are made up. */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NODE = '24.24.0';
const PAPER_SEED = newSeed();
const [daily, paper] = [await keyFrom(newSeed()), await keyFrom(PAPER_SEED)];
const KEYS = { daily: daily.publicKey, paper: paper.publicKey };
const commitOf = (version: string): string => createHash('sha1').update(version).digest('hex');
const packageOf = (version: string): OwnPackage => ({
  ...{ version, files: makePackage(sourceOf(version)) },
  libraries: new Map([['zod', new Map([['index.js', encode('zod four')]])]]),
});
const lineFor = (version: string, more: Partial<VersionLine> = {}): VersionLine => ({
  ...{ form: 1, version, commit: commitOf(version), node: NODE },
  ...{ source: fingerprint(sourceOf(version)), package: fingerprint(makePackage(sourceOf(version))) },
  ...more,
});
const sign = (line: object, type = VERSION_TYPE, key = daily) => signEnvelope(key, type, canonicalJson(line));

/** A computer with version 1.4.0. `right` is the time of the world, `now` what the computer believes. */
async function computer(t: TestContext) {
  const home = newFolder('updates-', (remove) => t.after(remove));
  const versions = ['1.4.0', '1.5.0', '1.6.0'];
  const world = {
    ...{ right: 2000 * DAY, wrong_by: 0, answers: true, on_main: true },
    list: [await sign(lineFor('1.4.0'))] as unknown[],
  };
  const answer = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input));
    if (!world.answers) throw new TypeError('no connection');
    if (url.host === 'raw.githubusercontent.com') return Response.json({ lines: world.list });
    if (url.host === 'registry.npmjs.org') {
      const bytes = new Map(Object.entries(ZOD).map(([one, it]) => [`zod-${one}.tgz`, it]));
      return new Response(new Uint8Array(bytes.get(url.pathname.split('/').at(-1)!)!));
    }
    const [one = '', other = ''] = url.pathname.split('/compare/')[1]?.split('...') ?? [];
    const all = [...versions.map(commitOf), 'HEAD'];
    const ahead = all.includes(one) && all.indexOf(one) < all.indexOf(other);
    return Response.json({ status: ahead && (world.on_main || other !== 'HEAD') ? 'ahead' : 'diverged' });
  };
  const place = new ProgramPlace(programPaths('linux', home));
  await place.put(packageOf('1.4.0'));
  const deps: UpdateDeps = {
    ...{ now: () => world.right + world.wrong_by, keys: KEYS, running: '1.4.0', node: NODE },
    fetch: async (input) => {
      const response = await answer(input);
      response.headers.set('date', new Date(world.right).toUTCString());
      return response;
    },
    own: () => packageOf('1.4.0'),
    project: { owner: 'tidy', name: 'tidy' },
    store: new SeenStore(statePaths({}, 'linux', home)),
    startsWell: async () => true,
    load: async ({ commit, only }) => {
      const version = versions.find((one) => commitOf(one) === commit);
      if (!version || !world.answers) throw new Error('GitHub could not be reached');
      const wanted = [...sourceOf(version)].filter(([name]) => only!(name));
      const files = wanted.map(([name, bytes]): [string, MemoryFile] => [
        name,
        { bytes: Buffer.from(bytes), executable: false },
      ]);
      return { tree: new MemoryTree(files), skipped: [] } as unknown as InMemory;
    },
  };
  return {
    ...{ world, deps, place },
    /** One start by the timer, `days` later. Afterwards: which version is there, and why it rests. */
    look: async (days = 0) => {
      world.right += days * DAY;
      const found = await readList(deps);
      await takeNewVersion(deps, place, found);
      return { version: place.current?.version, rests: whyItRests(found, deps.running, deps.now()) };
    },
  };
}

test('control: a version that everybody could see for a week arrives, and not a day before', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  assert.equal((await look(6)).version, '1.4.0');
  assert.equal((await look(1.1)).version, '1.5.0');
});

test('after the usual key was stolen and ended, repairs still arrive', async (t) => {
  const { world, look } = await computer(t);
  await look();
  // What whoever publishes does then, with the real command.
  const root = newFolder('publisher-', (remove) => t.after(remove));
  const file = path.join(root, VERSIONS_FILE);
  writeFileSync(file, JSON.stringify({ lines: world.list }));
  const lines = toPaper(PAPER_SEED);
  const said: string[] = [];
  const typed = async (question: string): Promise<string> =>
    question.startsWith('Press Enter') ? '' : question.startsWith('Which') ? 'all' : lines.shift()!;
  const never = async (): Promise<never> => assert.fail('not needed for this');
  const ended = await publisher(
    { command: 'end-key', rest: [], values: { key: path.join(root, 'key.json') } },
    {
      ...{ root, keys: KEYS, newest: never, sourceAt: never, fetch: never },
      talk: {
        say: (...all) => void said.push(...all),
        ...{ ask: typed, askHidden: typed, alone: (body) => body() },
      },
    },
  );
  assert.equal(ended, 0, said.join('\n'));
  world.list = [
    ...(JSON.parse(readFileSync(file, 'utf8')) as { lines: unknown[] }).lines,
    await sign(lineFor('1.5.0'), VERSION_TYPE, paper),
  ];
  await look(1);
  assert.equal((await look(8)).version, '1.5.0');
});

test('a week for one content is not a week for another with the same number', async (t) => {
  const { world, look } = await computer(t);
  // Whoever stole the usual key and the account shows a line that leads nowhere, and so nobody can look at it.
  world.list.push(await sign(lineFor('1.6.0', { commit: 'e'.repeat(40) })));
  await look();
  // Then a list so long that every computer forgets that line, but not since when it knows the number.
  const other = Array.from({ length: 500 }, (_, at) => sign(lineFor('1.4.0', { version: `0.${at}.1` })));
  world.list = await Promise.all(other);
  await look(1);
  // A week after the first line, the real one is there for the first time.
  world.list = [await sign(lineFor('1.4.0')), await sign(lineFor('1.6.0'))];
  assert.equal((await look(6.1)).version, '1.4.0');
});

test('a clock that was behind for one hour does not make a week shorter', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  world.wrong_by = -30 * DAY;
  await look();
  world.wrong_by = 0;
  assert.equal((await look(1 / 12)).version, '1.4.0');
});

test('a clock that was ahead once does not hide that nobody answers any more', async (t) => {
  const { world, look } = await computer(t);
  await look();
  world.wrong_by = 3000 * DAY;
  await look(1);
  world.wrong_by = 0;
  world.answers = false;
  assert.ok((await look(40)).rests, 'after 40 days without the list, no work starts');
});

test('a main branch that was wrong for one day does not stop a repair for good', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  world.on_main = false;
  assert.equal((await look(7.1)).version, '1.4.0');
  world.on_main = true;
  assert.equal((await look(2)).version, '1.5.0');
});

test('a newer version that somebody installs during the trial stays', async (t) => {
  const { world, look, deps, place } = await computer(t);
  world.list.push(await sign(lineFor('1.5.0')));
  await look();
  deps.startsWell = async () => {
    await place.put(packageOf('1.6.0'));
    return true;
  };
  assert.equal((await look(7.1)).version, '1.6.0');
});

test('an end that was seen once still counts when the list loses it', async (t) => {
  const { world, look } = await computer(t);
  world.list.push(await sign({ ended_versions: ['1.4.0'], ended_keys: [] }, END_TYPE));
  assert.ok((await look()).rests);
  world.list = [await sign(lineFor('1.4.0'))];
  assert.ok((await look(1)).rests);
});

test('processes that hear different lines at the same moment lose none, and each of them comes to an end', async (t) => {
  const { world, deps } = await computer(t);
  const [first, ...others] = [
    await sign(lineFor('1.5.0')),
    await sign(lineFor('1.6.0')),
    await sign({ ended_versions: ['1.4.0'], ended_keys: [] }, END_TYPE),
    await sign({ ended_versions: ['1.5.0'], ended_keys: [] }, END_TYPE, paper),
    await sign(lineFor('1.7.0')),
    await sign({ ended_versions: ['1.2.0'], ended_keys: [] }, END_TYPE),
  ];
  world.list.push(first);
  const { seen, known } = await readList(deps);
  const id = known.ids.get('1.5.0')!;
  const since = seen.first_seen[id]!.at;
  const why = { by: '1.4.0', node: NODE, why: 'it was not the same' };
  deps.store.update(deps.now(), (kept) => {
    kept.not_taken[id] = why;
  });
  world.right += 2 * HOUR;
  const date = new Date(world.right).toUTCString();
  // Each hears one line, and none of them hears the first one again.
  const all = await Promise.all(
    others.map((line, index) =>
      readList({
        ...deps,
        running: index % 2 === 0 ? '1.4.0' : '1.5.0',
        fetch: async () => Response.json({ lines: [line] }, { headers: { date } }),
      }),
    ),
  );
  assert.equal(all.length, others.length);
  const after = await readList(deps);
  assert.equal(after.seen.lines.length, 2 + others.length);
  assert.deepEqual([...after.known.ended].sort(), ['1.2.0', '1.4.0', '1.5.0']);
  assert.deepEqual([...after.known.versions.keys()].sort(), ['1.4.0', '1.5.0', '1.6.0', '1.7.0']);
  assert.equal(after.seen.first_seen[id]!.at, since, 'the week does not begin again');
  assert.equal(Object.keys(after.seen.first_seen).length, 4);
  assert.deepEqual(after.seen.not_taken, { [id]: why });
});
