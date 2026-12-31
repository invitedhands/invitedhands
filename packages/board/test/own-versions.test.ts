import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readVersionList } from '@invitedhands/github';
import {
  canonicalJson,
  type DeviceKey,
  type Envelope,
  generateKey,
  signEnvelope,
} from '@invitedhands/protocol';
import {
  END_TYPE,
  type EndLine,
  type KnownVersions,
  readLines,
  VERSION_TYPE,
  VERSIONS_FILE,
  type VersionLine,
} from '@invitedhands/protocol/versions';
import { LIMITS } from '../src/limits.ts';
import { NO_VERSIONS, readFromGitHub, withLines } from '../src/own-versions.ts';
import { HOUR, MINUTE, World } from './world.ts';

/** The board gives out the signed lines about our own versions. The keys are made here and thrown away. */

const [daily, paper, thief] = (await Promise.all([1, 2, 3].map(() => generateKey()))).map(
  ({ key }) => key,
) as [DeviceKey, DeviceKey, DeviceKey];
const keys = { daily: daily.publicKey, paper: paper.publicKey };
const sign = (content: unknown, key = daily, type = VERSION_TYPE): Promise<Envelope> =>
  signEnvelope(key, type, canonicalJson(content));
const line = (version: string, key = daily): Promise<Envelope> =>
  sign(
    {
      form: 1,
      version,
      commit: 'c'.repeat(40),
      node: '24.24.0',
      source: `sha256:${'1'.repeat(64)}`,
      package: `sha256:${'2'.repeat(64)}`,
    } satisfies VersionLine,
    key,
  );
const end = (over: Partial<EndLine>, key = daily): Promise<Envelope> =>
  sign({ ended_versions: [], ended_keys: [], ...over }, key, END_TYPE);

/** `list`: what stands at GitHub. A text stays as it is, and null means that GitHub does not answer. */
async function board(): Promise<{
  w: World;
  github: { list: unknown[] | string | null; asked: number };
  given: () => Promise<KnownVersions & { read_at: number | null }>;
}> {
  const github = { list: [] as unknown[] | string | null, asked: 0 };
  const read = async (): Promise<string> => {
    github.asked++;
    const { list } = github;
    if (list === null) throw new Error('GitHub does not answer');
    return typeof list === 'string' ? list : JSON.stringify({ lines: list });
  };
  const w = await World.create({ service: { versions: { keys, read } } });
  const given = async () => {
    const { status, body } = await w.send<{ lines: unknown[]; read_at: number | null }>(
      ...([null, 'GET', '/v1/versions'] as const),
    );
    assert.equal(status, 200);
    return { ...(await readLines(body.lines, keys)), read_at: body.read_at };
  };
  return { w, github, given };
}
const names = ({ versions }: KnownVersions): string[] => [...versions.keys()].sort();

test('without keys for our versions nobody asks GitHub, and there is nothing to give out', async () => {
  const w = await World.create();
  await w.service.lookAround();
  const { status, body } = await w.send(null, 'GET', '/v1/versions');
  assert.deepEqual([status, body], [200, { lines: [], read_at: null }]);
});

test('only lines with one of our signatures are given out, and GitHub is asked once an hour', async () => {
  const { w, github, given } = await board();
  assert.equal((await given()).read_at, null);
  github.list = [await line('1.0.0'), await line('9.0.0', thief), 'nonsense', { payloadType: 'x' }];
  await w.service.lookAround();
  const first = await given();
  assert.deepEqual([names(first), first.valid.length, first.read_at], [['1.0.0'], 1, w.now]);
  for (let quarter = 0; quarter < 3; quarter++) {
    w.now += 15 * MINUTE;
    await w.service.lookAround();
  }
  assert.equal(github.asked, 1);
  w.now += 15 * MINUTE;
  await w.service.lookAround();
  assert.equal(github.asked, 2);
  assert.equal((await given()).read_at, w.now, 'also when nothing is new');
  assert.deepEqual(w.errors, []);
});

test('whoever takes the end of a version away at GitHub does not take it away here', async () => {
  const { w, github, given } = await board();
  const [one, two] = [await line('1.0.0'), await line('1.1.0')];
  github.list = [one, two, await end({ ended_versions: ['1.0.0'] })];
  await w.service.lookAround();
  for (const list of [[one, two], [], 'no JSON', '{"lines": 7}', null, [await line('1.2.0')]]) {
    w.now += HOUR;
    github.list = list;
    await w.service.lookAround();
    const known = await given();
    assert.deepEqual([...known.ended], ['1.0.0'], JSON.stringify(list));
    assert.ok(known.versions.has('1.1.0'));
  }
  assert.deepEqual(names(await given()), ['1.0.0', '1.1.0', '1.2.0'], 'and a new one arrives all the same');
  assert.equal(w.errors.length, 3, 'whoever runs the board sees that the list was damaged or not there');
});

test('the key on paper ends the usual one, and what that one signed goes away', async () => {
  const { w, github, given } = await board();
  github.list = [await line('1.0.0'), await line('6.6.6')];
  await w.service.lookAround();
  w.now += HOUR;
  github.list = [...github.list, await end({ ended_keys: [keys.daily] }, paper), await line('1.0.0', paper)];
  await w.service.lookAround();
  assert.deepEqual(names(await given()), ['1.0.0']);
});

test('a stolen usual key cannot fill the list so that nobody hears of its end', async () => {
  const first = await withLines(keys, [], [await line('1.0.0')]);
  const many = await Promise.all(
    Array.from({ length: 130 }, (_, n) => sign({ form: 2, n, fills: 'x'.repeat(8000) })),
  );
  const full = await withLines(keys, first, many);
  assert.ok(full.length > 50 && JSON.stringify(full).length <= 1024 * 1024 + full.length, `${full.length}`);
  assert.equal(full[0]!.id, first[0]!.id, 'what was there before stays');
  const ended = await withLines(keys, full, [
    await end({ ended_versions: ['1.0.0'], ended_keys: [keys.daily] }, paper),
  ]);
  assert.deepEqual([ended.length, ended[0]!.names], [1, null]);
  assert.equal((await withLines(keys, ended, many)).length, 1, 'and nothing of that key comes back');
  // What it had signed honestly, the paper can sign once more, before or at the same time.
  const [again, over] = [await line('1.0.0', paper), await end({ ended_keys: [keys.daily] }, paper)];
  for (const steps of [[[again], [over]], [[again, over]], [[over], [again]]]) {
    let kept = full;
    for (const lines of steps) kept = await withLines(keys, kept, lines);
    assert.deepEqual(
      kept.map(({ names }) => names === null),
      [true, false],
    );
  }
});

test('a long list is checked a few lines at a time, and damaged ones do not keep the others out', async () => {
  const good = await Promise.all(Array.from({ length: 8 }, (_, n) => line(`1.${n}.0`)));
  const broken = good.map((one) => ({ ...one, payloadType: END_TYPE }));
  const old = await Promise.all([line('0.1.0', thief), line('0.2.0', thief)]);
  const read = async () => JSON.stringify({ lines: [...old, ...broken.slice(0, 3), ...good] });
  let list = NO_VERSIONS;
  for (let hour = 1; hour <= 3; hour++) {
    const { kept } = list;
    list = await readFromGitHub({ keys, read }, list, hour);
    assert.ok(list.kept.length - kept.length <= LIMITS.signaturesAtOnce);
  }
  assert.equal(list.kept.length, 8);
  assert.notEqual(list.seen, null, 'all of them were looked at');
});

test('whoever publishes brings a line without GitHub, and nobody else can', async () => {
  const { w, github, given } = await board();
  github.list = [await line('1.0.0')];
  await w.service.lookAround();
  const post = async (...lines: unknown[]) => (await w.send(null, 'POST', '/v1/versions', { lines })).status;
  assert.equal(await post(await end({ ended_versions: ['1.0.0'] }, thief)), 422);
  assert.equal(await post(), 422);
  assert.equal(await post(...Array(LIMITS.signaturesAtOnce + 1).fill(await line('1.1.0'))), 422);
  assert.equal(await post({ kind: 'nonsense' }), 422);
  assert.deepEqual([...(await given()).ended], []);
  const over = await end({ ended_versions: ['1.0.0'] });
  assert.deepEqual([await post(over), await post(await line('1.1.0'))], [200, 200]);
  const known = await given();
  assert.deepEqual([[...known.ended], names(known)], [['1.0.0'], ['1.0.0', '1.1.0']]);
  assert.equal((await World.create()).errors.length, 0);
  const without = await World.create();
  assert.equal((await without.send(null, 'POST', '/v1/versions', { lines: [over] })).status, 422);
});

test('the list is read from our own project, without a login', async () => {
  const seen: { address: string; headers: Headers }[] = [];
  const answer = (status: number) => async (address: unknown, init?: RequestInit) => {
    seen.push({ address: String(address), headers: new Headers(init?.headers) });
    return new Response('{"lines":[]}', { status });
  };
  assert.equal(await readVersionList({ fetch: answer(200) }), '{"lines":[]}');
  assert.equal(
    seen[0]!.address,
    `https://raw.githubusercontent.com/invitedhands/invitedhands/HEAD/${VERSIONS_FILE}`,
  );
  assert.equal(seen[0]!.headers.get('authorization'), null);
  await assert.rejects(readVersionList({ fetch: answer(404) }), /GitHub answered 404/);
  await assert.rejects(readVersionList({ fetch: answer(302) }), /GitHub answered 302/);
});
