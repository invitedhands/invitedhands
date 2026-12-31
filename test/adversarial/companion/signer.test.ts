import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { canonicalJson, type DeviceKey, type Envelope, signEnvelope, toBase64 } from '@invitedhands/protocol';
import {
  END_TYPE,
  type EndLine,
  type PublisherKeys,
  VERSION_TYPE,
  type VersionLine,
} from '../../../packages/companion/src/program/lines.ts';
import type { Files } from '../../../packages/companion/src/program/package.ts';
import { encode, filledIn, sourceOf } from '../../../packages/companion/test/program/made-up.ts';
import { newFolder } from '../../../packages/companion/test/system.ts';
import { keyFrom, lockKey, toPaper } from '../../../tools/publisher/keys.ts';
import { publisher } from '../../../tools/publisher/main.ts';
import { KEYS_FILE, keysFile } from '../../../tools/publisher/new-keys.ts';
import { makeSigner, putSigner } from '../../../tools/publisher/program.ts';
import type { KeyFile, World } from '../../../tools/publisher/world.ts';

/**
 * Somebody has our account at GitHub, and wants the key or its signature. Every key, every version and GitHub itself are
 * made up here.
 */

const WORDS = 'kettle orbit velvet hammer jigsaw';
const seedOf = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const [daily, paper, oldDaily, oldPaper, other] = (await Promise.all(
  [1, 2, 3, 4, 5].map((n) => keyFrom(seedOf(n))),
)) as [DeviceKey, DeviceKey, DeviceKey, DeviceKey, DeviceKey];
const NOW: PublisherKeys = { daily: daily.publicKey, paper: paper.publicKey };
const BEFORE: PublisherKeys = { daily: oldDaily.publicKey, paper: oldPaper.publicKey };

const digest = (letter: string): string => `sha256:${letter.repeat(64)}`;
const versionLine = (version: string, commit: string, key: DeviceKey): Promise<Envelope> =>
  signEnvelope(
    key,
    VERSION_TYPE,
    canonicalJson({
      ...{ form: 1, version, commit, node: '24.24.0' },
      ...{ source: digest('1'), package: digest('2') },
    } satisfies VersionLine),
  );
const endLine = (over: Partial<EndLine>, key: DeviceKey): Promise<Envelope> =>
  signEnvelope(key, END_TYPE, canonicalJson({ ended_versions: [], ended_keys: [], ...over }));

/** The source of a version, with the keys that it names and what its program for signing says. */
const source = (version: string, keys: PublisherKeys | null = NOW, says = 'ours'): Files =>
  new Map([
    ...sourceOf(version, '4.0.0', {
      [KEYS_FILE]: keysFile(keys),
      'packages/companion/src/cli.ts': `import { PUBLISHER_KEYS } from '../../protocol/src/publisher-keys.ts';\nconsole.log('${version}', PUBLISHER_KEYS);\n`,
    }),
    ...filledIn(),
    ['tools/publisher.mjs', encode("await import('./publisher/main.ts');\n")],
    ['tools/publisher/main.ts', encode(`export const said: string = '${says}';\n`)],
  ]);

interface Setup {
  /** What GitHub has for each commit. The last one is the newest. */
  commits: Record<string, Files>;
  /** The list at GitHub. */
  lines: unknown[];
  before?: PublisherKeys;
  board?: Envelope[];
}

async function whoPublishes(t: TestContext, { commits, lines, before, board }: Setup) {
  const root = newFolder('signer-', (remove) => t.after(remove));
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  for (const folder of [home, project]) mkdirSync(folder);
  const locked: KeyFile = {
    ...(await lockKey(seedOf(1), WORDS, 10)),
    ...{ paper_key: NOW.paper, before: before ?? null },
  };
  writeFileSync(path.join(home, 'key.json'), JSON.stringify(locked));
  await putSigner(home, { files: makeSigner(source('0.0.1')).files, libraries: new Map() });
  const said: string[] = [];
  const asked: string[] = [];
  const run = (command: string, rest: string[], answer: (question: string) => string): Promise<number> => {
    const world: World = {
      ...{ root: project, keys: NOW, older: before ?? null, home, work: 10 },
      board: board ? 'https://board.test' : null,
      newest: async () => Object.keys(commits).at(-1)!,
      sourceAt: async (commit) => commits[commit]!,
      fetch: async (input, init) => {
        if (new URL(String(input)).host !== 'board.test')
          return Response.json({ lines }, { headers: { date: new Date().toUTCString() } });
        if (init?.body) board!.push(...(JSON.parse(String(init.body)) as { lines: Envelope[] }).lines);
        return Response.json({ lines: board });
      },
      talk: {
        say: (...some) => void said.push(...some),
        ask: async (question) => {
          asked.push(question);
          return answer(question);
        },
        askHidden: async () => WORDS,
        alone: (body) => body(),
      },
    };
    return publisher({ command, rest, values: { key: path.join(home, 'key.json') } }, world);
  };
  const signed = (): number => {
    const file = path.join(project, 'versions.json');
    if (!existsSync(file)) return 0;
    return (JSON.parse(readFileSync(file, 'utf8')) as { lines: unknown[] }).lines.length - lines.length;
  };
  const program = (): string =>
    readFileSync(path.join(home, 'program', 'tools', 'publisher', 'main.js'), 'utf8');
  const list = (): Envelope[] =>
    (JSON.parse(readFileSync(path.join(project, 'versions.json'), 'utf8')) as { lines: Envelope[] }).lines;
  return { run, signed, program, asked, list, text: () => said.join('\n') };
}
const [A, B, C] = ['a', 'b', 'c'].map((letter) => letter.repeat(40)) as [string, string, string];

test('control: a usual version is signed, and names our keys', async (t) => {
  const who = await whoPublishes(t, { commits: { [A]: source('1.0.0') }, lines: [] });
  assert.equal(await who.run('sign', [], () => ''), 0, who.text());
  assert.equal(who.signed(), 1);
});

test('no version is signed that names the keys of somebody else, or none', async (t) => {
  // Everybody who gets this version would trust the thief from then on, and never again us.
  const theirs = { daily: other.publicKey, paper: toBase64(seedOf(9)) };
  for (const [name, keys] of [
    ['both keys', theirs],
    ['only the one on paper', { ...NOW, paper: theirs.paper }],
    // Without any thief: the file with the new keys was not pushed yet. Whoever gets that version never gets another.
    ['none at all', null],
  ] as const) {
    const first = await whoPublishes(t, { commits: { [A]: source('1.0.0', keys) }, lines: [] });
    await first.run('sign', [], () => '');
    assert.equal(first.signed(), 0, `the first version, ${name}`);
    const commits = { [A]: source('1.0.0'), [B]: source('1.1.0', keys) };
    const later = await whoPublishes(t, { commits, lines: [await versionLine('1.0.0', A, daily)] });
    // The first time it only takes over what was new in 1.0.0.
    for (let time = 0; time < 2; time++) await later.run('sign', [], () => 'yes');
    assert.match(later.text(), /does not name your two keys/, `control: it got that far, ${name}`);
    assert.equal(later.signed(), 0, `a later one, ${name}`);
  }
});

test('a key that was ended does not bring a new program for signing when the list loses its end', async (t) => {
  const lines = [
    await versionLine('1.0.0', A, daily),
    // Stolen a year ago, and ended then. The line that ended it is gone from GitHub.
    await versionLine('1.0.1', B, oldDaily),
  ];
  const commits = {
    [A]: source('1.0.0'),
    [B]: source('1.0.1', NOW, 'thief'),
    [C]: source('1.1.0'),
  };
  const who = await whoPublishes(t, { commits, lines, before: BEFORE });
  await who.run('sign', [], () => 'yes');
  assert.doesNotMatch(who.program(), /thief/, who.text());
});

test('nobody is told "you signed this" about a version that was signed somewhere else', async (t) => {
  // The usual key was stolen, and nobody knows it yet. The program of the thief would get the paper as well.
  const lines = [await versionLine('1.0.0', A, daily)];
  const commits = { [A]: source('1.0.0'), [B]: source('1.0.1', NOW, 'thief') };
  const who = await whoPublishes(t, { commits, lines });
  lines.push(await versionLine('1.0.1', B, daily));
  await who.run('sign', [], () => 'no');
  assert.doesNotMatch(who.text(), /1\.0\.1, which you signed/);
});

test('whoever fills the list at GitHub cannot keep us from ending a version', async (t) => {
  const real = await versionLine('1.0.0', A, daily);
  const board: Envelope[] = [];
  const lines = [real, ...Array.from({ length: 499 }, (_, n) => ({ n }))];
  const who = await whoPublishes(t, { commits: { [A]: source('1.0.0') }, lines, board });
  assert.equal(await who.run('end', ['1.0.0'], () => ''), 0, who.text());
  assert.equal(board.length, 1);
});

test('control: the end of an old key counts as long as the list has it', async (t) => {
  const lines = [
    await versionLine('1.0.0', A, daily),
    await versionLine('1.0.1', B, oldDaily),
    await endLine({ ended_keys: [BEFORE.daily] }, oldPaper),
  ];
  const commits = { [A]: source('1.0.0'), [B]: source('1.0.1', NOW, 'thief'), [C]: source('1.1.0') };
  const who = await whoPublishes(t, { commits, lines, before: BEFORE });
  await who.run('sign', [], () => 'yes');
  assert.doesNotMatch(who.program(), /thief/, who.text());
});

test('nothing hides in the file that names the keys', async (t) => {
  const good = keysFile(NOW);
  const ways = {
    'a comment behind it': `${good}// x`,
    'other ends of lines': good.replaceAll('\n', '\r\n'),
    'an invisible sign before it': `\uFEFF${good}`,
    'a letter that only looks the same': good.replace('daily:', 'd\u0430ily:'),
    'the two keys swapped': keysFile({ daily: NOW.paper, paper: NOW.daily }),
  };
  for (const [name, text] of Object.entries(ways)) {
    const files = new Map([...source('1.0.0'), [KEYS_FILE, encode(text)]]);
    const who = await whoPublishes(t, { commits: { [A]: files }, lines: [] });
    await who.run('sign', [], () => 'yes');
    assert.equal(who.signed(), 0, name);
  }
});

/** With the four lines from the paper. No line is signed again. */
const endTheKey = (who: Awaited<ReturnType<typeof whoPublishes>>): Promise<number> => {
  const four = toPaper(seedOf(2));
  return who.run('end-key', [], (question) => {
    if (question.startsWith('Line')) return four[Number(question.match(/\d/)![0]) - 1]!;
    return question.startsWith('Which numbers') ? 'none' : '';
  });
};

test('a yes that was wrong does not turn the version of a thief into one that was signed here', async (t) => {
  const lines: Envelope[] = [];
  const commits = { [A]: source('1.0.0'), [B]: source('6.6.6', NOW, 'thief') };
  const who = await whoPublishes(t, { commits: { [B]: commits[B]!, [A]: commits[A]! }, lines });
  await who.run('sign', [], () => 'yes');
  lines.push(await versionLine('6.6.6', B, daily));
  await who.run('sign', [], (question) => (question.includes('yourself') ? 'yes' : 'no'));
  assert.equal(await endTheKey(who), 0, who.text());
  // Whoever ends a stolen key picks from this list what the paper signs again, for everybody.
  assert.match(who.text(), /version 1\.0\.0 .*\(signed here\)/, 'control');
  assert.doesNotMatch(who.text(), /version 6\.6\.6 .*\(signed here\)/);
});

test('nobody is asked to say yes to lines that are not shown', async (t) => {
  // A new computer, or a damaged file. Whoever has our GitHub account chooses the order of the list.
  const ours = await Promise.all(Array.from({ length: 30 }, (_, n) => versionLine(`1.0.${n}`, A, daily)));
  const lines = [...ours, await versionLine('6.6.6', B, daily)];
  const commits = { [B]: source('6.6.6', NOW, 'thief'), [A]: source('1.1.0') };
  const who = await whoPublishes(t, { commits, lines });
  await who.run('sign', [], () => 'no');
  assert.ok(
    who.asked.some((question) => question.includes('yourself')),
    'control',
  );
  assert.match(who.text(), /version 6\.6\.6/);
});

test('whoever publishes hears of a version that only the board has', async (t) => {
  // Every computer takes versions from both lists. Without our GitHub account, a thief can use only the board.
  const board = [await versionLine('6.6.6', B, daily)];
  const commits = { [B]: source('6.6.6', NOW, 'thief'), [A]: source('1.0.0') };
  const who = await whoPublishes(t, { commits, lines: [], board });
  await who.run('sign', [], () => 'no');
  assert.match(who.text(), /6\.6\.6/);
});

test('an end that somebody took out of the list at GitHub comes back from the board', async (t) => {
  // The folder came from an old stick, so this computer does not remember the end either.
  const bad = await versionLine('6.6.6', B, daily);
  const end = await endLine({ ended_versions: ['6.6.6'] }, daily);
  const commits = { [B]: source('6.6.6', NOW, 'thief'), [A]: source('7.0.0') };
  const who = await whoPublishes(t, { commits, lines: [bad], board: [bad, end] });
  assert.equal(await who.run('sign', [], () => 'yes'), 0, who.text());
  assert.ok(who.list().some(({ payload }) => payload === end.payload));
});

test('a yes stays a yes, also when it is given again, and signing here is the only way out of it', async (t) => {
  const lines: Envelope[] = [await versionLine('6.6.6', B, daily)];
  const commits = { [B]: source('6.6.6', NOW, 'thief'), [A]: source('7.0.0') };
  const who = await whoPublishes(t, { commits, lines });
  await who.run('sign', [], () => 'yes');
  // The same line once more, written in another way, and as one of the board.
  lines.push({ ...lines[0]!, extra: 1 } as Envelope, structuredClone(lines[0]!));
  await who.run('sign', [], () => 'yes');
  assert.equal(await endTheKey(who), 0, who.text());
  const about = who
    .text()
    .split('\n')
    .filter((line) => /^ +\d+\. .*version 6\.6\.6/.test(line));
  assert.equal(about.length, 1, who.text());
  assert.match(about[0]!, /not signed here, you said yes to it on/);
  assert.match(who.text(), /version 7\.0\.0 .*\(signed here\)/, 'control');
});

test('nobody is told "you signed this" about a version to which they only said yes', async (t) => {
  // The program of the thief comes next to the key with this question, and it would get the paper as well.
  const lines: Envelope[] = [];
  const commits: Record<string, Files> = { [A]: source('1.0.0') };
  const who = await whoPublishes(t, { commits, lines });
  await who.run('sign', [], () => 'yes');
  lines.push(await versionLine('6.6.6', B, daily));
  delete commits[A];
  Object.assign(commits, { [B]: source('6.6.6', NOW, 'thief'), [A]: source('1.0.0') });
  await who.run('sign', [], () => 'yes');
  assert.match(who.text(), /not on this computer:\n +version 6\.6\.6/, 'control: they were asked');
  assert.doesNotMatch(who.text(), /6\.6\.6, which you signed/);
  // What helps is not a second yes, but the key on paper.
  assert.match(
    who.text(),
    /6\.6\.6, which was not signed on this computer[\s\S]*Say no, and end it with the one on paper/,
  );
});
