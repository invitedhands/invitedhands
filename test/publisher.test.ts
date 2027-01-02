import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, {
  existsSync,
  globSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { canonicalJson, type Envelope, signEnvelope } from '@invitedhands/protocol';
import {
  END_TYPE,
  PUBLISHER_KEYS,
  type PublisherKeys,
  readLines,
  VERSION_TYPE,
} from '../packages/companion/src/program/lines.ts';
import { type Files, fingerprint, makePackage } from '../packages/companion/src/program/package.ts';
import { encode, filledIn, sourceOf, tarOf } from '../packages/companion/test/program/made-up.ts';
import { newFolder } from '../packages/companion/test/system.ts';
import { ROOT, readSource } from '../tools/make-package/read.ts';
import {
  fromPaper,
  keyFrom,
  lineIsRight,
  lockKey,
  newPassphrase,
  openKey,
  toPaper,
} from '../tools/publisher/keys.ts';
import { publisher, whyNotHere } from '../tools/publisher/main.ts';
import { readMemory, remember } from '../tools/publisher/memory.ts';
import { KEYS_FILE, keysFile } from '../tools/publisher/new-keys.ts';
import { type Drive, onStick } from '../tools/publisher/places.ts';
import { firstSigner, makeSigner, putSigner } from '../tools/publisher/program.ts';
import { Stopped, type Talk } from '../tools/publisher/talk.ts';
import { WORDS as WORDS_TO_PICK } from '../tools/publisher/words.ts';
import {
  type KeyFile,
  listed,
  offerVersion,
  PLUGIN_FILE,
  Problem,
  type World,
  writeList,
} from '../tools/publisher/world.ts';

/** A made-up project, a made-up GitHub and somebody who types. No real key is made here, and nothing is published. */

const WORDS = 'kettle orbit velvet hammer nineteen';
const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

test('the file that names the two keys is exactly what the program writes', () => {
  assert.equal(readFileSync(path.join(ROOT, KEYS_FILE), 'utf8'), keysFile(PUBLISHER_KEYS));
});

test('the lines for paper bring the same key back, and a mistake in them is noticed', async () => {
  const seed = Uint8Array.from({ length: 32 }, (_, at) => at * 7 + 1);
  const lines = toPaper(seed);
  assert.equal(lines.length, 4);
  assert.deepEqual(fromPaper(lines), seed);
  assert.deepEqual(fromPaper(lines.map((line) => line.toLowerCase().replaceAll(' ', ''))), seed);
  // Someone who reads a zero as an O and a one as an l is understood.
  assert.deepEqual(fromPaper(lines.map((line) => line.replaceAll('0', 'O').replaceAll('1', 'l'))), seed);

  assert.equal(fromPaper([lines[1]!, lines[0]!, ...lines.slice(2)]), null, 'two lines in the wrong order');
  assert.equal(fromPaper(lines.slice(0, 3)), null);
  const first = lines[0]!;
  const wrong = [...first].flatMap((letter, at) => {
    if (letter === ' ') return [];
    const typed = `${first.slice(0, at)}${letter === '7' ? '8' : '7'}${first.slice(at + 1)}`;
    return lineIsRight(typed, 0) ? [typed] : [];
  });
  assert.deepEqual(wrong, [], 'one wrong letter');
  assert.equal((await keyFrom(seed)).publicKey, (await keyFrom(fromPaper(lines)!)).publicKey);
});

test('the usual key opens with its passphrase only, and not when its file was changed', async () => {
  const seed = new Uint8Array(32).fill(9);
  const locked = await lockKey(seed, WORDS, 10);
  assert.doesNotMatch(JSON.stringify(locked), new RegExp(Buffer.from(seed).toString('base64').slice(0, 20)));
  assert.equal((await openKey(locked, WORDS))?.publicKey, locked.public_key);
  assert.equal(await openKey(locked, `${WORDS}n`), null);
  const { publicKey } = await keyFrom(new Uint8Array(32).fill(8));
  assert.equal(await openKey({ ...locked, public_key: publicKey }, WORDS), null);
});

test('one guess at the passphrase is slow, and the file says how slow', async () => {
  const locked = await lockKey(new Uint8Array(32).fill(9), WORDS);
  assert.ok(locked.work >= 18);
  assert.ok(await openKey(locked, WORDS));
});

test('the program picks the passphrase, and a small slip in typing it does not matter', async () => {
  assert.equal(new Set(WORDS_TO_PICK).size, 1024);
  assert.ok(WORDS_TO_PICK.every((word) => /^[a-z]{4,9}$/.test(word)));
  const some = Array.from({ length: 200 }, () => newPassphrase());
  assert.equal(new Set(some).size, 200);
  assert.ok(some.every((words) => words.split(' ').length === 5));
  const picked = new Set(some.flatMap((words) => words.split(' ')));
  assert.ok(picked.size > 550, `${picked.size} different words of 1000`);
  const locked = await lockKey(new Uint8Array(32).fill(9), WORDS, 10);
  assert.ok(await openKey(locked, ' Kettle orbit  velvet hammer NINETEEN '));
  assert.equal(await openKey(locked, WORDS.replaceAll(' ', '')), null);
});

/** Somebody who answers each question with the first answer that fits it. */
function person(answers: [RegExp, string | (() => string)][]) {
  const said: string[] = [];
  const hidden: string[] = [];
  const answer = (question: string): string => {
    const found = answers.find(([asked]) => asked.test(question));
    if (!found && question.startsWith('Press Enter')) return '';
    assert.ok(found, `nobody answers "${question}"`);
    return typeof found[1] === 'string' ? found[1] : found[1]();
  };
  /** What stood on the second screen. It is not in `said`. */
  const alone: string[][] = [];
  let screen = said;
  const talk: Talk = {
    say: (...lines) => void screen.push(...lines),
    ask: async (question) => answer(question),
    async askHidden(question) {
      hidden.push(question);
      return answer(question);
    },
    async alone(body) {
      const before = screen;
      screen = [];
      alone.push(screen);
      try {
        return await body();
      } finally {
        screen = before;
      }
    },
  };
  return { talk, said, hidden, alone, text: () => said.join('\n') };
}

/** A copy of a made-up project in which no keys are named yet. GitHub has the same file. */
function project(t: TestContext) {
  const root = newFolder('publisher-', (remove) => t.after(remove));
  const home = path.join(root, 'home');
  const key = path.join(home, 'key.json');
  /** The program that signs, as the source of a version has it. */
  const tools = new Map([
    ['tools/publisher.mjs', encode("await import('./publisher/main.ts');\n")],
    ['tools/publisher/main.ts', encode("export const said: string = 'one';\n")],
  ]);
  const put = (version: string, more: Files = new Map()): void => {
    for (const [name, bytes] of [...sourceOf(version), ...more]) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), bytes);
    }
  };
  put('1.0.0', tools);
  put('1.0.0', filledIn());
  mkdirSync(path.dirname(path.join(root, KEYS_FILE)), { recursive: true });
  writeFileSync(path.join(root, KEYS_FILE), keysFile(null));
  const source = (): Files => new Map([...readSource(root), ...tools]);
  const world = {
    commit: 'a'.repeat(40),
    /** What GitHub gives out for a commit. For all others, it is what lies in the folder now. */
    sources: new Map<string, Files>(),
    /** The list there. */
    lines: null as unknown[] | null,
    npm: null as Files | null,
    home: null as string | null,
    /** What is plugged in. With it, `keys` asks where the key should live. */
    drives: null as (() => Drive[]) | null,
    /** The list of the board. Null: there is none yet. */
    board: null as Envelope[] | null,
    /** What the board does with lines that somebody sends. */
    takes: (lines: Envelope[]): number => (lines.length > 6 ? 422 : 200),
    /** Answers instead of the question for the newest commit. */
    newest: null as (() => Promise<string>) | null,
    /** Answers instead of GitHub or npm, when something is wrong there. */
    github: null as (() => Response) | null,
    registry: null as (() => Response) | null,
  };
  const keys = (): PublisherKeys | null => {
    const file = path.join(root, KEYS_FILE);
    const code = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const [daily, paper] = ['daily', 'paper'].map(
      (name) => code.match(new RegExp(`^  ${name}: '(.{44})',$`, 'm'))?.[1],
    );
    return daily && paper ? { daily, paper } : null;
  };
  const run = async (
    command: string,
    who: { talk: Talk },
    rest: string[] = [],
    values: { key?: string; replace?: boolean; paper?: boolean } = {},
  ): Promise<number> => {
    const file = values.key ?? key;
    const { drives } = world;
    const outside: World = {
      ...(drives ? { drives } : {}),
      ...{ talk: who.talk, root, keys: keys(), work: 10, home: world.home },
      board: world.board && 'https://board.test',
      older: existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as KeyFile).before : null,
      newest: () => world.newest?.() ?? Promise.resolve(world.commit),
      sourceAt: async (commit) => world.sources.get(commit) ?? source(),
      fetch: async (input, init) => {
        if (String(input) === 'https://board.test/v1/versions') {
          const sent = init?.body ? (JSON.parse(String(init.body)) as { lines: Envelope[] }).lines : [];
          const status = world.takes(sent);
          if (status === 200) world.board!.push(...sent);
          return Response.json({ lines: world.board }, { status });
        }
        const isList = new URL(String(input)).host === 'raw.githubusercontent.com';
        if (isList && world.github) return world.github();
        if (!isList && world.registry) return world.registry();
        if (isList && world.lines)
          return Response.json({ lines: world.lines }, { headers: { date: new Date().toUTCString() } });
        if (isList || !world.npm) return new Response(null, { status: 404 });
        const entries = [...world.npm].map(([name, bytes]) => ({
          name: `package/${name}`,
          text: text(bytes),
        }));
        return new Response(new Uint8Array(gzipSync(tarOf(entries))));
      },
    };
    const isAsked = command === 'keys' && drives !== null;
    return publisher({ command, rest, values: isAsked ? values : { key, ...values } }, outside);
  };
  const list = (): unknown[] => {
    const file = path.join(root, 'versions.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { lines: unknown[] }).lines : [];
  };
  return { root, home, key, tools, source, world, put, keys, run, list };
}

/** Makes both keys, and gives back the paper and the passphrase. */
async function withKeys(
  made: ReturnType<typeof project>,
  values: Parameters<ReturnType<typeof project>['run']>[3] = {},
  places: string[] = [],
): Promise<{ paper: string[]; words: string; passphrase: [RegExp, string]; said: string }> {
  const paper: string[] = [];
  let words = '';
  let line = 0;
  const typed = ['something else'];
  const readScreen = (): string => {
    const screen = who.alone.at(-1)!;
    paper.push(...screen.flatMap((one) => one.match(/^ {2}\d\. {2}(.+)$/)?.[1] ?? []));
    words ||= screen.find((one) => /^ {2}[a-z ]+$/.test(one))!.trim();
    return '';
  };
  const who = person([
    [/^Which number\?/, () => places.shift()!],
    [/^Start/, 'yes'],
    [/^Type it once/, () => typed.shift() ?? words],
    [/^Press Enter/, readScreen],
    [/^Line \d/, () => paper[line++]!],
  ]);
  assert.equal(await made.run('keys', who, [], values), 0, who.text());
  assert.equal(paper.length, 4);
  assert.match(who.text(), /That was something else/);
  assert.match(who.text(), /Commit packages\/protocol\/src\/publisher-keys\.ts and push it, before you sign/);
  for (const one of [...paper, words])
    assert.ok(!who.text().includes(one), 'what is secret stays on the second screen');
  return { paper, words, passphrase: [/passphrase/i, words], said: who.text() };
}

const typesPaper = (paper: string[]): [RegExp, () => string] => {
  let line = 0;
  return [/^Line \d/, () => paper[line++]!];
};

test('the first version: two keys, one signed line, and a package that anybody can compare', async (t) => {
  const made = project(t);
  const before = person([]);
  assert.equal(await made.run('sign', before), 1);
  assert.match(before.text(), /names no keys yet/);

  const { paper, passphrase } = await withKeys(made);
  const keys = made.keys()!;
  if (process.platform !== 'win32') assert.equal(statSync(made.key).mode & 0o777, 0o600);
  assert.equal((await keyFrom(fromPaper(paper)!)).publicKey, keys.paper);
  const secret = readFileSync(made.key, 'utf8');
  for (const line of paper) assert.ok(!secret.includes(line.replaceAll(' ', '').slice(0, 16)));
  assert.equal(await made.run('keys', before), 1, 'never writes over a key');
  assert.equal(readFileSync(made.key, 'utf8'), secret);

  // Whoever gets a version without our keys never gets another one, so that file has to be at GitHub first.
  const pushed = made.source();
  const good = text(pushed.get(KEYS_FILE));
  const hidden = `/* ${good} */\nexport const PUBLISHER_KEYS = { daily: 'x', paper: 'y' };\n`;
  for (const other of [null, good.replace(keys.paper, keys.daily), hidden, undefined]) {
    const source = new Map(pushed);
    if (other === undefined) source.delete(KEYS_FILE);
    else source.set(KEYS_FILE, other === null ? readFileSync(path.join(ROOT, KEYS_FILE)) : encode(other));
    made.world.sources.set(made.world.commit, source);
    const early = person([passphrase]);
    assert.equal(await made.run('sign', early), 1);
    assert.match(
      early.text(),
      /does not name your two keys.*commit and push that file.*Nothing|Nothing.*push that file/s,
    );
    assert.deepEqual([made.list(), readdirSync(made.home)], [[], ['key.json']]);
  }
  made.world.sources.clear();

  const who = person([passphrase]);
  assert.equal(await made.run('sign', who), 0, who.text());
  assert.match(who.text(), /compared with this folder.*Files that are new, changed or gone: 0/s);
  const { versions, valid } = await readLines(made.list(), keys);
  const line = versions.get('1.0.0')!;
  const files = makePackage(readSource(made.root));
  assert.equal(valid.length, 1);
  assert.equal(line.commit, made.world.commit);
  assert.equal(line.source, fingerprint(readSource(made.root)));
  assert.equal(line.package, fingerprint(files));
  const folder = path.join(made.home, 'invitedhands-1.0.0');
  for (const [name, bytes] of files)
    assert.deepEqual(new Uint8Array(readFileSync(path.join(folder, name))), bytes);
  assert.match(
    who.text(),
    /pushd ".*invitedhands-1\.0\.0"\n {3}npm(?:\.cmd)? publish --access public\n.*with your phone.* popd\n.*check 1\.0\.0\n.*commit and push/s,
  );

  made.world.npm = files;
  const anybody = person([]);
  assert.equal(await made.run('check', anybody), 0, anybody.text());
  made.world.npm = new Map([...files, ['companion/cli.js', encode('// stolen')]]);
  assert.equal(await made.run('check', anybody, ['1.0.0']), 1);
  assert.match(anybody.text(), /NO {3}The package at npm/);
  made.world.npm = files;
  made.world.sources.set(made.world.commit, new Map([...made.source(), ['README.md', encode('other')]]));
  assert.equal(await made.run('check', anybody), 1);
  assert.match(anybody.text(), /NO {3}The source at GitHub/);
  assert.equal(await made.run('check', anybody, ['2.0.0']), 1);
  assert.match(anybody.text(), /Nobody signed version 2\.0\.0/);
});

test('nothing is signed before the noticeboard and the public record are filled in', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  for (const [name, bytes] of filledIn()) {
    const source = new Map(made.source());
    source.set(name, encode(text(bytes).replaceAll("'", '').replace('= true', '= false')));
    made.world.sources.set(made.world.commit, source);
    const who = person([passphrase]);
    assert.equal(await made.run('sign', who), 1);
    assert.match(who.text(), /not ready for a release\. Nothing was signed\./);
    assert.deepEqual(made.list(), []);
  }
});

test('the key lives on a USB stick, and every step names that place', async (t) => {
  const made = project(t);
  const stick = path.join(made.root, 'MY STICK');
  const home = onStick(stick);
  const looks = [false, true, true];
  made.world.drives = () => {
    if (!looks.shift()) return [];
    mkdirSync(stick, { recursive: true });
    return [{ folder: stick, gigabytes: 15 }];
  };
  const { said, passphrase } = await withKeys(made, {}, ['', '7', '1']);
  assert.match(
    said,
    /No USB stick is in this computer\. Put one in.*1\. {2}\S.*MY STICK {2}\(15 GB\)\n {2}2\. {2}this/s,
  );
  assert.match(said, /a number from 1 to 2/);
  assert.match(
    said,
    /MY STICK.*onto a second USB stick.*node ".*MY STICK.*publisher\.mjs" sign\n.*take it out/s,
  );
  assert.deepEqual(readdirSync(home), ['key.json']);

  // Whoever looked at the changes for an hour has taken it out.
  const away = path.join(made.root, 'away');
  renameSync(stick, away);
  const putsItIn = (): string => {
    renameSync(away, stick);
    return '';
  };
  const values = { key: path.join(home, 'key.json') };
  const who = person([[/^The USB stick with your key is not in/, putsItIn], passphrase]);
  made.world.home = home;
  assert.equal(await made.run('sign', who, [], values), 0, who.text());
  assert.match(
    who.text(),
    /pushd ".*MY STICK.*node ".*MY STICK.*publisher\.mjs" check 1\.0\.0\n.*Take the USB stick out/s,
  );
  assert.deepEqual(readdirSync(home).sort(), ['invitedhands-1.0.0', 'key.json', 'signed.json']);
  const which = person([]);
  assert.equal(await made.run('end', which, [], values), 1);
  assert.match(which.text(), /for example: node ".*MY STICK.*publisher\.mjs" end 1\.0\.0\n/);
});

test('no key is made when there is one, or when the paper does not fit the screen', async (t) => {
  const made = project(t);
  mkdirSync(made.home);
  writeFileSync(made.key, JSON.stringify({ before: null }));
  const who = person([]);
  assert.equal(await made.run('keys', who), 1);
  assert.match(who.text(), /There are two keys already/);
  assert.equal(readFileSync(made.key, 'utf8'), '{"before":null}');

  const other = { key: path.join(made.root, 'other.json') };
  const hasty = person([
    [/^Start/, 'yes'],
    [/^Type it once/, () => hasty.alone[0]!.find((one) => /^ {2}[a-z ]+$/.test(one))!],
    [/^Press Enter/, ''],
    typesPaper(toPaper(new Uint8Array(32).fill(5))),
  ]);
  assert.equal(await made.run('keys', hasty, [], other), 1);
  assert.match(hasty.text(), /These were other lines\. Nothing was made/);
  assert.equal(existsSync(other.key), false);
  assert.equal(made.keys(), null);

  const elsewhere = person([]);
  rmSync(path.join(made.root, KEYS_FILE));
  assert.equal(await made.run('keys', elsewhere, [], other), 1);
  assert.match(elsewhere.text(), /type this in the folder of the project/);
});

test('nothing in the folder decides what is signed, and an old number is never signed again', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  const refused = async (why: RegExp, who = person([passphrase])): Promise<void> => {
    const lines = made.list().length;
    assert.equal(await made.run('sign', who), 1, who.text());
    assert.match(who.text(), why);
    assert.equal(made.list().length, lines);
  };
  const forgot = person([[/passphrase/i, 'something else entirely here']]);
  await refused(/Nothing was signed/, forgot);
  assert.equal(forgot.hidden.length, 3);
  assert.ok(!existsSync(path.join(made.home, 'invitedhands-1.0.0')), 'no package without a signature');

  // GitHub has another file than this folder, and that one is signed.
  const atGitHub = new Map([...made.source(), ['README.md', encode('other')]]);
  made.world.sources.set(made.world.commit, atGitHub);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  const { versions } = await readLines(made.list(), made.keys()!);
  const signed = new Map([...atGitHub].filter(([name]) => !name.startsWith('tools/')));
  assert.equal(versions.get('1.0.0')!.source, fingerprint(signed));

  await refused(/1\.0\.0 was signed or ended already/);
  made.world.sources.clear();
  made.put('0.9.0');
  await refused(/0\.9\.0 was signed or ended already/);
  made.put('1.1.0');
  assert.equal(await made.run('end', person([passphrase]), ['1.1.0']), 0);
  await refused(/1\.1\.0 was signed or ended already/);
  // A list without the end, as somebody with our GitHub account could leave it in the folder.
  const all = made.list();
  writeFileSync(path.join(made.root, 'versions.json'), JSON.stringify({ lines: all.slice(0, 1) }));
  made.world.lines = all;
  await refused(/1\.1\.0 was signed or ended already/);
  // Nor does it matter what else somebody writes into both lists. What was signed here comes back by itself.
  const junk = Array.from({ length: 500 }, (_, at) => ({ ...(all[0] as Envelope), payload: `${at}` }));
  const wrapped = Array.from({ length: 500 }, (_, at) => ({ ...(all[0] as Envelope), more: at }));
  for (const [at, there] of [null, junk, wrapped].entries()) {
    writeFileSync(path.join(made.root, 'versions.json'), at === 0 ? '<<<<<<< HEAD' : '{"lines":[]}');
    made.world.lines = there;
    made.put(`1.2.${at}`);
    const who = person([passphrase]);
    assert.equal(await made.run('sign', who), 0, who.text());
    assert.match(
      who.text(),
      [/in this folder is damaged/, /500 lines have no signature of yours/, /What is new/][at]!,
    );
    const now = await readLines(made.list(), made.keys()!);
    assert.deepEqual([now.valid.length, made.list().length], [3 + at, 3 + at]);
    assert.deepEqual([[...now.ended], now.versions.has('1.0.0')], [['1.1.0'], true]);
  }
});

test('the new number is written where the plugin names it, and never through a link', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  const file = path.join(made.root, '.claude-plugin', 'marketplace.json');
  const real = readFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), 'utf8');
  const about = (version: string): string => real.replace(/"version": "[^"]*"/, `"version": "${version}"`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, about('0.9.0'));
  const who = person([passphrase]);
  assert.equal(await made.run('sign', who), 0, who.text());
  assert.equal(readFileSync(file, 'utf8'), about('1.0.0'));
  assert.match(who.text(), /commit and push versions\.json and \.claude-plugin\/marketplace\.json\./);

  if (process.platform === 'win32') return;
  const secret = path.join(made.home, 'private.json');
  writeFileSync(secret, about('0.9.0'));
  rmSync(file);
  symlinkSync(secret, file);
  made.put('1.1.0');
  const linked = person([passphrase]);
  assert.equal(await made.run('sign', linked), 0, linked.text());
  assert.equal(readFileSync(secret, 'utf8'), about('0.9.0'));
  assert.match(linked.text(), /commit and push versions\.json\./);
});

test('the list is never written through a link', { skip: process.platform === 'win32' }, async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  const mine = path.join(made.root, 'mine.txt');
  writeFileSync(mine, '{"lines":[]}');
  symlinkSync(mine, path.join(made.root, 'versions.json'));
  assert.equal(await made.run('sign', person([passphrase])), 0);
  assert.equal(readFileSync(mine, 'utf8'), '{"lines":[]}');
  assert.equal(made.list().length, 1);
});

test('nothing is signed while the list at GitHub cannot be read, and an end does not shorten it', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  const before = made.list();
  made.put('1.1.0');
  const offline = (): Response => {
    throw new TypeError('offline');
  };
  for (const github of [offline, () => new Response(null, { status: 503 }), () => new Response('{')]) {
    made.world.github = github;
    const who = person([passphrase]);
    assert.equal(await made.run('sign', who), 1, who.text());
    assert.match(who.text(), /Not every list could be read\. Nothing was signed/);
    assert.deepEqual(made.list(), before);
  }

  // An end still reaches the board, and waits next to the key until GitHub answers again.
  made.world.board = [];
  const early = person([passphrase]);
  assert.equal(await made.run('end', early, ['1.0.0']), 0, early.text());
  assert.match(early.text(), /versions\.json was not changed.*\n.*The board has it already/);
  assert.equal(made.world.board.length, 1);
  assert.deepEqual(made.list(), before);
  made.world.github = null;
  assert.equal(await made.run('end', person([passphrase]), ['1.0.0']), 0);
  assert.equal(made.list().length, before.length + 1);
});

test('an end while the board is silent leaves the list here as it is', async (t) => {
  const made = project(t);
  const { paper, passphrase } = await withKeys(made);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  made.world.board = [...(made.list() as Envelope[])];
  made.world.takes = () => 503;
  const before = made.list();
  for (const [command, who, rest] of [
    ['end', person([passphrase]), ['1.0.0']],
    ['end-key', person([typesPaper(paper), [/^Which numbers/, 'none']]), []],
  ] as const) {
    assert.equal(await made.run(command, who, [...rest]), 0, who.text());
    assert.match(
      who.text(),
      /versions\.json was not changed, because the list of the board could not be read/,
    );
    assert.deepEqual(made.list(), before, command);
  }
  // Both wait next to the key, and are in the list as soon as the board answers.
  made.world.takes = () => 200;
  const after = person([typesPaper(paper)]);
  assert.equal(await made.run('end', after, ['1.0.0'], { paper: true }), 0, after.text());
  assert.ok(made.list().length >= before.length + 2);
});

test('the list is replaced in one step, so a full disk leaves the old one', async (t) => {
  const made = project(t);
  const line = (text: string): Envelope => ({
    payload: text,
    payloadType: END_TYPE,
    signatures: [{ keyid: 'k', sig: 's' }],
  });
  writeList(made.root, [line('old')], []);
  const file = path.join(made.root, 'versions.json');
  const old = readFileSync(file, 'utf8');
  const names = readdirSync(made.root);
  for (const step of ['writeFileSync', 'renameSync'] as const) {
    const broken = t.mock.method(fs, step, () => {
      throw new Error('ENOSPC');
    });
    syncBuiltinESMExports();
    try {
      assert.throws(() => writeList(made.root, [line('new')], []), /ENOSPC/);
    } finally {
      broken.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(readFileSync(file, 'utf8'), old, step);
    assert.deepEqual(readdirSync(made.root), names, 'nothing is left over');
  }
  writeList(made.root, [line('new')], []);
  assert.deepEqual(made.list(), [line('new')]);
});

test('a list that is a link is not read', { skip: process.platform === 'win32' }, async (t) => {
  const made = project(t);
  await withKeys(made);
  const other = path.join(made.home, 'other.json');
  writeFileSync(other, '{"lines":[]}');
  symlinkSync(other, path.join(made.root, 'versions.json'));
  const who = person([]);
  assert.equal(await made.run('check', who), 1);
  assert.match(who.text(), /versions\.json is damaged/);
});

test('the plugin file is written anew, and only when it is an ordinary file', (t) => {
  const root = realpathSync(newFolder('publisher-', (remove) => t.after(remove)));
  const file = path.join(root, PLUGIN_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '{"version": "0.9.0"}', { mode: 0o640 });
  const other = path.join(root, 'other.json');
  linkSync(file, other);
  assert.equal(offerVersion(root, '1.0.0'), true);
  assert.equal(readFileSync(file, 'utf8'), '{"version": "1.0.0"}');
  assert.equal(readFileSync(other, 'utf8'), '{"version": "0.9.0"}', 'not written into, but replaced');
  assert.deepEqual(readdirSync(path.dirname(file)), [path.basename(file)]);
  if (process.platform === 'win32') return;
  assert.equal(statSync(file).mode & 0o777, 0o640);
  rmSync(file);
  assert.equal(spawnSync('mkfifo', [file]).status, 0);
  assert.equal(offerVersion(root, '1.1.0'), false, 'and it does not wait for somebody to write');
});

test('a package at npm that is too large is not read to its end', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  const chunk = new Uint8Array(1024 * 1024);
  let given = 0;
  const endless = (headers: Record<string, string>) => (): Response =>
    new Response(
      new ReadableStream({
        pull(stream) {
          if (++given > 101) stream.close();
          else stream.enqueue(chunk);
        },
      }),
      { headers },
    );
  for (const [headers, most] of [
    [{ 'content-length': String(101 * chunk.length) }, 2],
    [{}, 33],
  ] as const) {
    given = 0;
    made.world.registry = endless(headers);
    const who = person([]);
    assert.equal(await made.run('check', who), 1);
    assert.match(who.text(), /NO {3}The package at npm is the signed one/);
    assert.ok(given <= most, `${given} MiB were read`);
  }
});

test('before a version is signed, the names of all new files stand there, first those that lead to the key', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  const first = person([passphrase]);
  assert.equal(await made.run('sign', first), 0);
  assert.doesNotMatch(first.text(), /Look at them first/);

  made.world.sources.set(made.world.commit, made.source());
  made.world.commit = 'b'.repeat(40);
  made.put('1.1.0');
  const more = new Map([
    ...made.source(),
    ['tools/publisher/main.ts', encode("export const said: string = 'two';\n")],
    ['packages/companion/src/more.ts', encode('export {};\n')],
    ...Array.from(
      { length: 40 },
      (_, at) => [`packages/interop/src/a${at}.ts`, encode('export {};')] as const,
    ),
  ]);
  made.world.sources.set(made.world.commit, more);
  const second = person([[/passphrase/i, '']]);
  await made.run('sign', second);
  const shown = second.text();
  assert.match(shown, /compare\/a{40}\.\.\.b{40}/);
  assert.match(shown, /from the next version on\. Look at them first:\n {2}tools\/publisher\/main\.ts\n/);
  // Each manifest names the new number.
  assert.match(
    shown,
    /Other files that are new, changed or gone: 47\n {2}packages\/companion\/package\.json\n/,
  );
  assert.match(shown, /\n {2}and 17 more\n/);
  assert.ok(shown.indexOf('Look at them first') < shown.indexOf('That is not the passphrase'));
});

test('the program that signs is replaced only by one out of a signed version, and only after a yes', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  made.world.home = made.home;
  await putSigner(made.home, { files: makeSigner(made.source()).files, libraries: new Map() });
  const program = (): string =>
    readFileSync(path.join(made.home, 'program', 'tools', 'publisher', 'main.js'), 'utf8');
  const sign = async (version: string, answers: Parameters<typeof person>[0]) => {
    made.put(version);
    const who = person(answers);
    return { code: await made.run('sign', who), said: who.text() };
  };
  assert.equal((await sign('1.0.0', [passphrase])).code, 0);

  // Whoever has the GitHub account changes it there. That is no reason to use it.
  made.world.sources.set(made.world.commit, made.source());
  made.world.commit = 'b'.repeat(40);
  made.tools.set('tools/publisher/main.ts', encode("export const said: string = 'two';\n"));
  assert.equal((await sign('1.1.0', [[/passphrase/i, 'no']])).code, 1);
  assert.match(program(), /'one'/);
  assert.equal((await sign('1.1.0', [passphrase])).code, 0);
  assert.match(program(), /'one'/);

  made.world.sources.set(made.world.commit, made.source());
  made.world.commit = 'c'.repeat(40);
  const question = /^Use the new ones/;
  const no = await sign('1.2.0', [[question, 'no']]);
  assert.match(no.said, /1\.1\.0, which you signed.*New in it:\n {2}tools\/publisher\/main\.ts\n/);
  assert.deepEqual([no.code, /'one'/.test(program())], [1, true]);
  const yes = await sign('1.2.0', [[question, 'yes']]);
  assert.match(yes.said, /Nothing was signed yet: please type the same command again/);
  assert.deepEqual([yes.code, /'two'/.test(program()), made.list().length], [0, true, 2]);
  assert.equal((await sign('1.2.0', [passphrase])).code, 0);
  assert.equal(made.list().length, 3);

  // A version that a thief signed, and that was ended afterwards, brings nothing.
  made.world.sources.set(made.world.commit, made.source());
  made.world.commit = 'd'.repeat(40);
  made.tools.set('tools/publisher/main.ts', encode("export const said: string = 'thief';\n"));
  assert.equal((await sign('1.3.0', [passphrase])).code, 0);
  made.world.sources.set(made.world.commit, made.source());
  made.world.commit = 'f'.repeat(40);
  assert.equal(await made.run('end', person([passphrase]), ['1.3.0']), 0);
  made.tools.set('tools/publisher/main.ts', encode("export const said: string = 'two';\n"));
  const after = await sign('1.4.0', [passphrase]);
  assert.match(after.said, /the last one was 1\.2\.0/);
  assert.deepEqual([after.code, /'two'/.test(program())], [0, true]);

  // Nobody is told "you signed this" about a version to which they only said yes.
  made.world.sources.set(made.world.commit, made.source());
  made.world.commit = 'e'.repeat(40);
  made.tools.set('tools/publisher/main.ts', encode("export const said: string = 'elsewhere';\n"));
  assert.equal((await sign('1.5.0', [passphrase])).code, 0);
  made.world.sources.set(made.world.commit, made.source());
  made.world.commit = '9'.repeat(40);
  rmSync(path.join(made.home, 'signed.json'));
  const mine: [RegExp, string] = [/^Did you sign all of this/, 'yes'];
  const unsure = await sign('1.6.0', [mine, [question, 'no']]);
  assert.match(
    unsure.said,
    /1\.5\.0, which was not signed on this computer \(you said yes to it on \d{1,2} \S+ 20\d\d\),.*New in it:/,
  );
  assert.match(unsure.said, /only when you remember where you signed.*\n.*publisher\.mjs end-key\n/);
  assert.deepEqual([unsure.code, /'two'/.test(program())], [1, true]);
  assert.equal((await sign('1.6.0', [[question, 'yes']])).code, 0);
  assert.match(program(), /'elsewhere'/);

  // What cannot be put together ends in a sentence.
  made.tools.delete('tools/publisher.mjs');
  const broken = await sign('1.7.0', []);
  assert.match(
    broken.said,
    /The source at GitHub cannot be used: tools\/publisher\.mjs is missing\. Nothing was signed/,
  );
});

test('what was signed somewhere else counts only after a yes, and then it is remembered', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  const memory = path.join(made.home, 'signed.json');
  if (process.platform !== 'win32') assert.equal(statSync(memory).mode & 0o777, 0o600);
  // As on a new computer, with the folder from the USB stick.
  rmSync(memory);
  made.put('1.1.0');
  const mine: [RegExp, string] = [/^Did you sign all of this/, 'yes'];
  const who = person([mine, passphrase]);
  assert.equal(await made.run('sign', who), 0, who.text());
  assert.match(who.text(), /not on this computer:\n {2}version 1\.0\.0 .*\(the last one was 1\.0\.0\)/s);
  assert.doesNotMatch(who.text(), /The board did not answer/, 'there is none yet');
  made.put('1.2.0');
  assert.equal(await made.run('sign', person([passphrase])), 0);

  // On the day when something has to be ended, nothing is asked.
  rmSync(memory);
  const end = person([passphrase]);
  assert.equal(await made.run('end', end, ['1.2.0']), 0);
  assert.doesNotMatch(end.text(), /Careful/);
  // What was ended here does not have to be ours.
  made.put('1.3.0');
  const last = person([mine, passphrase]);
  assert.equal(await made.run('sign', last), 0, last.text());
  assert.doesNotMatch(last.text(), /version 1\.2\.0 /);
  assert.match(last.text(), /the last one was 1\.1\.0/);

  const [one] = JSON.parse(readFileSync(memory, 'utf8')) as object[];
  // A line without its mark must not pass for one that was signed here.
  for (const broken of ['{', JSON.stringify([{ ...one, said_yes: undefined }])]) {
    writeFileSync(memory, broken);
    const damaged = person([]);
    assert.equal(await made.run('sign', damaged), 1);
    assert.match(damaged.text(), /signed\.json is damaged\. Please delete it/);
  }
});

test('a line that was only answered with yes stays marked, until it is signed here', async (t) => {
  const made = project(t);
  const { paper, passphrase } = await withKeys(made);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  const old = made.keys()!;
  const stolen = (await openKey(JSON.parse(readFileSync(made.key, 'utf8')), passphrase[1]))!;
  const first = (await readLines(made.list(), old)).versions.get('1.0.0')!;
  const theirs = (version: string): Promise<Envelope> =>
    signEnvelope(stolen, VERSION_TYPE, canonicalJson({ ...first, version }));
  made.world.lines = [await theirs('1.0.9')];
  made.put('1.1.0');
  const yes: [RegExp, string] = [/^Did you sign all of this/, 'yes'];
  assert.equal(await made.run('sign', person([yes, passphrase])), 0);
  made.world.lines.push(await theirs('1.1.9'));

  const answers = ['3', 'none'];
  const ends = async (): Promise<string> => {
    const which: [RegExp, () => string] = [/^Which numbers/, () => answers.shift()!];
    const who = person([typesPaper(paper), which]);
    assert.equal(await made.run('end-key', who), 0, who.text());
    return who.text();
  };
  const row = (at: number, version: string, about: string): string =>
    `  ${at}\\.  version ${version.replaceAll('.', '\\.')} +\\S+${about}\\n`;
  const day = '\\d{1,2} [A-Z][a-z]+ 20\\d\\d';
  assert.match(
    await ends(),
    new RegExp(
      [
        row(1, '1.0.0', '  \\(signed here\\)'),
        row(2, '1.1.0', '  \\(signed here\\)'),
        row(3, '1.0.9', `  \\(not signed here, you said yes to it on ${day}\\)`),
        row(4, '1.1.9', ''),
      ].join(''),
    ),
  );
  assert.deepEqual([...(await readLines(made.list(), old)).versions.keys()], ['1.0.9']);

  // Signed here is more than a yes, whichever comes first.
  const memory = () => readMemory({ keys: old } as World, made.key);
  assert.equal((await memory()).since.get((made.world.lines[0] as Envelope).payload), null, 'by the paper');
  const line = await theirs('1.1.9');
  for (const [said_yes, kept] of [
    [1, 1],
    [2, 1],
    [null, null],
    [3, null],
  ] as const) {
    remember(made.key, [line], said_yes);
    assert.equal((await memory()).since.get(line.payload), kept);
  }
});

test('whoever publishes sees the list of the board as well, and hears when it is silent', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  made.world.board = [];
  assert.equal(await made.run('sign', person([passphrase])), 0);
  assert.equal(await made.run('end', person([passphrase]), ['0.9.0']), 0);
  const [version, ended] = made.list();
  // Somebody took the end out at GitHub, and the folder of the key came back from an old USB stick.
  made.world.lines = [version];
  writeFileSync(path.join(made.root, 'versions.json'), JSON.stringify({ lines: [version] }));
  rmSync(path.join(made.home, 'signed.json'));
  made.put('1.1.0');
  const who = person([[/^Did you sign all of this/, 'yes'], passphrase]);
  assert.equal(await made.run('sign', who), 0, who.text());
  assert.match(who.text(), /\n {2}the end of 0\.9\.0\n/);
  assert.doesNotMatch(who.text(), /did not answer|have no signature/);
  assert.ok(made.list().some((line) => (line as Envelope).payload === (ended as Envelope).payload));

  made.world.takes = () => 503;
  made.put('1.2.0');
  const before = made.list();
  const silent = person([passphrase]);
  assert.equal(await made.run('sign', silent), 1, silent.text());
  assert.match(
    silent.text(),
    /^The board did not answer, so lines that stand only there are missing here\./m,
  );
  assert.match(silent.text(), /Not every list could be read\. Nothing was signed/);
  assert.doesNotMatch(silent.text(), /GitHub gave out no/);
  assert.deepEqual(made.list(), before);
});

test('an error text cannot give orders to the terminal, and no passphrase is asked after it', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  const odd = '\u001b[2J\r\u009b\u202e\u200b\u2028';
  const refused = async (why: RegExp): Promise<void> => {
    const who = person([passphrase]);
    assert.equal(await made.run('sign', who), 1, who.text());
    assert.match(who.text(), why);
    assert.doesNotMatch(who.text(), /(?!\n)[\p{Cc}\u2028\u2029\p{Default_Ignorable_Code_Point}]/u);
    assert.equal(who.hidden.length, 0);
    assert.deepEqual(made.list(), []);
  };
  const cli = 'packages/companion/src/cli.ts';
  for (const [name, code, why] of [
    [cli, `import './a\u202e\u200b\u009b.ts';\n`, /cannot be used: .*a\?\?\?/],
    [`packages/companion/src/a${odd}.js`, '', /cannot be used: .*has no place in the package/],
  ] as const) {
    made.world.sources.set(made.world.commit, new Map([...made.source(), [name, encode(code)]]));
    await refused(why);
  }
  made.world.sources.set(made.world.commit, made.source());
  made.world.newest = () => Promise.reject(new Problem(`no answer${odd}\nPlease try again later.`));
  await refused(/no answer\?[\s\S]*\nPlease try again later\./);
});

test('the names of files cannot give orders to the terminal, and nothing strange gets next to the key', () => {
  assert.deepEqual(listed(['tools/\u001b[2Ja\r\u202e.ts', 'b.ts']), ['  tools/??2Ja??.ts', '  b.ts']);
  assert.deepEqual(listed(['a', 'b', 'c'], 1), ['  a', '  and 2 more']);
  const source = new Map([
    ...sourceOf('1.0.0'),
    ['tools/publisher.mjs', encode("await import('./publisher/main.ts');\n")] as const,
    ['tools/publisher/main.ts', encode("import '../other.ts';\n")] as const,
    ['tools/other.ts', encode('export {};\n')] as const,
  ]);
  assert.throws(() => makeSigner(source), /tools\/other\.ts has no place/);
});

test('a version ends with either key, and nobody types twice what stands in the command', async (t) => {
  const made = project(t);
  const { paper, passphrase } = await withKeys(made);
  const none = person([]);
  assert.equal(await made.run('end', none, []), 1);
  assert.match(none.text(), /no version that could be ended/);
  const stops = (): never => {
    throw new Stopped();
  };
  for (const [asked, values] of [[/passphrase/i], [/^Press Enter/, { paper: true }]] as const) {
    const who = person([[asked, stops]]);
    assert.equal(await made.run('end', who, ['1.0.0'], values), 1);
    assert.match(who.text(), /no signed version 1\.0\.0.*This ends 1\.0\.0\..*Ctrl\+C.*Nothing was changed/s);
  }
  assert.deepEqual(made.list(), []);

  assert.equal(await made.run('end', person([passphrase]), ['1.0.0']), 0);
  const both = person([typesPaper(paper)]);
  assert.equal(await made.run('end', both, ['1.0.1', '1.0.2'], { paper: true }), 0, both.text());
  assert.equal(await made.run('sign', person([])), 1);
  made.put('1.2.0');
  assert.equal(await made.run('sign', person([passphrase])), 0);
  made.world.npm = makePackage(readSource(made.root));
  const anybody = person([]);
  assert.equal(await made.run('check', anybody, ['v1.2.0']), 0);
  for (const rest of [[], ['the last one']]) {
    const which = person([]);
    assert.equal(await made.run('end', which, rest), 1);
    assert.match(which.text(), /for example: node \S+ end 1\.2\.0\nNot ended yet: 1\.2\.0$/);
  }
  assert.equal(await made.run('end', person([passphrase]), ['v1.2.0']), 0);
  assert.equal(await made.run('check', anybody), 1);
  assert.match(anybody.text(), /NO {3}This version was not ended/);
  const { ended } = await readLines(made.list(), made.keys()!);
  assert.deepEqual([...ended].sort(), ['1.0.0', '1.0.1', '1.0.2', '1.2.0']);

  const nothing = person([typesPaper(paper), [/^Which numbers/, 'none']]);
  assert.equal(await made.run('end-key', nothing), 0);
  const left = await readLines(made.list(), made.keys()!);
  assert.deepEqual([left.versions.size, [...left.ended].sort()], [0, ['1.0.1', '1.0.2']]);
});

test('whoever ends a version brings the line to the board, and anybody sees when a list lacks it', async (t) => {
  const made = project(t);
  const { passphrase } = await withKeys(made);
  made.world.board = [];
  assert.equal(await made.run('sign', person([passphrase])), 0);
  assert.deepEqual(made.world.board, [], 'a version gets there from GitHub');
  made.world.npm = makePackage(readSource(made.root));
  const check = async (): Promise<[number, string]> => {
    const who = person([]);
    return [await made.run('check', who), who.text()];
  };
  const [code, text] = await check();
  assert.equal(code, 0, text);
  assert.match(text, /yes {2}The list here has every signed line that the board knows/);

  const end = async (version: string): Promise<string> => {
    const who = person([passphrase]);
    assert.equal(await made.run('end', who, [version]), 0);
    return who.text();
  };
  assert.match(await end('0.9.0'), /The board has it already\. Computers that use no board see it only then/);
  assert.deepEqual(made.world.board, made.list().slice(-1));
  // Whoever has the GitHub account takes the line out.
  writeFileSync(path.join(made.root, 'versions.json'), JSON.stringify({ lines: made.list().slice(0, -1) }));
  assert.match((await check()).join(), /^1,.*NO {3}The list here has every signed line/s);
  made.world.takes = () => 503;
  assert.match(await end('0.8.0'), /The board did not take it\. Until then, nobody sees it/);
  assert.match((await check()).join(), /^0,.*The board did not answer, so its list was not compared/s);

  // It also has the line when this computer cannot write its own files any more.
  made.world.takes = () => 200;
  rmSync(path.join(made.root, 'versions.json'));
  mkdirSync(path.join(made.root, 'versions.json'));
  await assert.rejects(made.run('end', person([passphrase]), ['0.7.0']));
  assert.match(atob((made.world.board as Envelope[]).at(-1)!.payload), /"0\.7\.0"/);
});

test('after the usual key was stolen, the one on paper ends it and brings the next keys to everybody', async (t) => {
  const made = project(t);
  const { paper, passphrase } = await withKeys(made);
  const old = made.keys()!;
  assert.equal(await made.run('sign', person([passphrase])), 0);
  assert.equal(await made.run('end', person([passphrase]), ['0.9.0']), 0);
  assert.equal(await made.run('end', person([typesPaper(paper)]), ['0.8.0'], { paper: true }), 0);
  // What the thief signs with it. Such a key can end no other one, also when the owner overlooks this line.
  const stolen = (await openKey(JSON.parse(readFileSync(made.key, 'utf8')), passphrase[1]))!;
  const trap = canonicalJson({ ended_versions: ['0.9.1'], ended_keys: [old.paper] });
  const lines = [...made.list(), await signEnvelope(stolen, END_TYPE, trap)];
  const theirs = { ...(await readLines(made.list(), old)).versions.get('1.0.0')!, version: '1.0.9' };
  lines.push(await signEnvelope(stolen, VERSION_TYPE, canonicalJson(theirs)));
  writeFileSync(path.join(made.root, 'versions.json'), JSON.stringify({ lines }));
  made.put('1.1.0');
  made.world.commit = 'e'.repeat(40);
  for (const answer of ['no', '']) {
    const who = person([passphrase, [/^Did you sign all of this/, answer]]);
    assert.equal(await made.run('sign', who), 1);
    assert.match(
      who.text(),
      /not on this computer:\n {2}the end of 0\.9\.1 and a key\n {2}version 1\.0\.9 .*\n\n.*somebody else has your key\.\nEnd it now.* end-key$/s,
    );
    assert.equal(made.list().length, 5);
  }

  const stranger = person([typesPaper(toPaper(new Uint8Array(32).fill(5)))]);
  assert.equal(await made.run('end-key', stranger), 1);
  assert.match(stranger.text(), /not the paper of this program/);
  const answers = ['5', '', 'the first', '1 9', '1, 2 3'];
  const owner = person([typesPaper(paper), [/^Which numbers/, () => answers.shift()!]]);
  made.world.board = [];
  assert.equal(await made.run('end-key', owner), 0, owner.text());
  assert.match(owner.text(), /The board has it already\./);
  assert.deepEqual(made.world.board, made.list().slice(-4), 'the end of the key first');
  made.world.board = null;
  assert.match(
    owner.text(),
    / 1\. {2}the end of 0\.9\.0 {2}\(signed here\)\n {2}2\. {2}version 1\.0\.0 .* {2}\(signed here\)\n {2}3\. {2}the end of 0\.9\.1 and a key\n {2}4\. {2}version 1\.0\.9 .*a\n\n/,
  );
  assert.doesNotMatch(owner.text(), /0\.8\.0/, 'what the paper signed counts as before');
  assert.equal(answers.length, 0);
  const after = await readLines(made.list(), old);
  assert.deepEqual([...after.versions.keys()], ['1.0.0'], 'what the thief signed counts no more');
  assert.deepEqual([...after.ended].sort(), ['0.8.0', '0.9.0', '0.9.1'], 'a hole does not come back');
  const late = person([passphrase]);
  assert.equal(await made.run('sign', late), 1);
  assert.match(late.text(), /do not trust this key/);

  assert.equal(await made.run('keys', person([])), 1);
  const next = await withKeys(made, { replace: true });
  const keys = made.keys()!;
  assert.notEqual(keys.daily, old.daily);
  assert.notDeepEqual(next.paper, paper);
  assert.equal(readdirSync(made.home).filter((name) => /^key-until-\d+\.json$/.test(name)).length, 1);
  // The last version is still known, although the new keys did not sign it.
  made.world.sources.set('a'.repeat(40), made.source());
  const who = person([next.passphrase, typesPaper(paper)]);
  assert.equal(await made.run('sign', who, [], { paper: true }), 0, who.text());
  assert.match(who.text(), /1\.1\.0 \(the last one was 1\.0\.0\)/);
  assert.deepEqual([...(await readLines(made.list(), keys)).versions.keys()], ['1.1.0']);
  assert.deepEqual([...(await readLines(made.list(), old)).versions.keys()].sort(), ['1.0.0', '1.1.0']);

  // The thief takes the end of the key out of the list. It comes back with the next version, and nothing of theirs does.
  made.world.lines = [
    ...lines,
    await signEnvelope(stolen, VERSION_TYPE, canonicalJson({ ...theirs, version: '9.0.0' })),
  ];
  rmSync(path.join(made.root, 'versions.json'));
  made.put('1.2.0');
  const later = person([next.passphrase]);
  assert.equal(await made.run('sign', later), 0, later.text());
  assert.match(later.text(), /1\.2\.0 \(the last one was 1\.1\.0\)/);
  const toOld = await readLines(made.list(), old);
  assert.deepEqual([...toOld.versions.keys()].sort(), ['1.0.0', '1.1.0']);
  assert.deepEqual([...toOld.ended].sort(), ['0.8.0', '0.9.0', '0.9.1']);

  // Once more, because somebody is not sure whether it worked.
  const late2 = person([typesPaper(paper), [/^Which numbers/, 'none']]);
  const count = made.list().length;
  assert.equal(await made.run('end-key', late2), 0, late2.text());
  assert.equal(made.list().length, count, 'nothing stands there twice');
  assert.doesNotMatch(late2.text(), /make two new keys/);
});

test('whoever has a stolen key can fill the list, and what was signed here stays in it', async (t) => {
  const made = project(t);
  const { paper, passphrase } = await withKeys(made);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  const stolen = (await openKey(JSON.parse(readFileSync(made.key, 'utf8')), passphrase[1]))!;
  const end = (minor: number): string => canonicalJson({ ended_versions: [`7.${minor}.0`], ended_keys: [] });
  made.world.lines = await Promise.all(
    Array.from({ length: 500 }, (_, minor) => signEnvelope(stolen, END_TYPE, end(minor))),
  );
  const who = person([passphrase]);
  assert.equal(await made.run('end', who, ['1.0.0']), 0, who.text());
  const { versions, ended } = await readLines(made.list(), made.keys()!);
  assert.deepEqual([made.list().length, versions.has('1.0.0'), ended.has('1.0.0')], [500, true, true]);

  // Whoever has the account at GitHub chooses their order, so none of them may be missing.
  made.world.lines = made.world.lines.slice(0, 110);
  rmSync(path.join(made.root, 'versions.json'));
  const early = person([[/^Did you sign all of this/, 'no']]);
  assert.equal(await made.run('sign', early), 1);
  assert.match(early.text(), /not on this computer:(?:\n {2}the end of 7\.\d+\.0){110}\n\nSay yes only/);
  const all = person([typesPaper(paper), [/^Which numbers/, '1 2']]);
  assert.equal(await made.run('end-key', all), 0, all.text());
  assert.match(all.text(), / 1\. {2}the end of 1\.0\.0 {2}\(signed here\)\n {2}2\. {2}version 1\.0\.0 /);
  assert.match(all.text(), /\n {2}112\. {2}the end of 7\.109\.0\n\n/);
  const left = await readLines(made.list(), made.keys()!);
  assert.deepEqual([[...left.ended], left.versions.has('1.0.0')], [['1.0.0'], true]);
});

test('whoever made new keys first ends the old one with the old paper, and leaves out what they doubt', async (t) => {
  const made = project(t);
  const { paper, passphrase } = await withKeys(made);
  assert.equal(await made.run('sign', person([passphrase])), 0);
  const old = made.keys()!;
  const stolen = (await openKey(JSON.parse(readFileSync(made.key, 'utf8')), passphrase[1]))!;
  // Only the paper can end a key, also when somebody says by mistake that this line is theirs.
  const trap = canonicalJson({ ended_versions: ['0.9.1'], ended_keys: [old.paper] });
  made.world.lines = [await signEnvelope(stolen, END_TYPE, trap)];
  made.put('1.1.0');
  assert.equal(await made.run('sign', person([[/^Did you sign all of this/, 'yes'], passphrase])), 0);

  const next = await withKeys(made, { replace: true });
  const who = person([typesPaper(paper), [/^Which numbers/, '1 3']]);
  assert.equal(await made.run('end-key', who), 0, who.text());
  assert.match(
    who.text(),
    / 1\. {2}version 1\.0\.0 .* {2}\(signed here\)\n {2}2\. {2}version 1\.1\.0 .* {2}\(signed here\)\n {2}3\. {2}the end of 0\.9\.1 and a key {2}\(not signed here, you said yes to it on [^)]+\)\n\n/,
  );
  assert.doesNotMatch(who.text(), /make two new keys/);
  const again = person([]);
  assert.equal(await made.run('sign', again), 1);
  assert.match(again.text(), /1\.1\.0 was signed or ended already/, 'its number is used up all the same');
  made.put('1.2.0');
  const sign = person([typesPaper(paper), next.passphrase]);
  assert.equal(await made.run('sign', sign, [], { paper: true }), 0, sign.text());
  assert.match(sign.text(), /the last one was 1\.0\.0/);
  assert.deepEqual([...(await readLines(made.list(), old)).versions.keys()].sort(), ['1.0.0', '1.2.0']);

  // A computer that knows nothing of that, and a list without the end of the old key. Only its paper counts then.
  rmSync(path.join(made.home, 'signed.json'));
  const isEnd = ({ payload }: Envelope): boolean => /ended_keys":\["/.test(atob(payload));
  const line = { ...(await readLines(made.list(), old)).versions.get('1.0.0')!, version: '8.0.0' };
  made.world.lines = [
    ...(made.list() as Envelope[]).filter((one) => !isEnd(one)),
    await signEnvelope(stolen, VERSION_TYPE, canonicalJson(line)),
  ];
  rmSync(path.join(made.root, 'versions.json'));
  made.put('1.3.0');
  const later = person([[/^Did you sign all of this/, 'yes'], next.passphrase]);
  assert.equal(await made.run('sign', later), 0, later.text());
  assert.match(later.text(), /\n {2}version 1\.0\.0 .*the last one was 1\.2\.0/s);
  assert.doesNotMatch(later.text(), /8\.0\.0/);
});

test('nobody signs with the program in the project, with an assistant, or where the screen is kept', (t) => {
  const home = newFolder('publisher-', (remove) => t.after(remove));
  const here = { is_terminal: true, is_copy: false, env: {} };
  const why = (command: string, more: Partial<typeof here> & { env?: NodeJS.ProcessEnv } = {}) =>
    whyNotHere(command, { ...here, ...more }, () => [path.join(home, 'no stick'), home]);
  assert.equal(why('keys'), null);
  assert.equal(why('check', { is_terminal: false }), null);
  for (const command of ['sign', 'end', 'end-key']) {
    assert.match(why(command)!, /no program to sign with here.*put the stick in/);
    assert.equal(why(command, { is_copy: true }), null);
  }
  writeFileSync(path.join(home, 'publisher.mjs'), '');
  for (const command of ['sign', 'end', 'end-key', 'keys'])
    assert.match(why(command)!, new RegExp(`next to your key: node .*publisher\\.mjs ${command}\\n`));
  for (const is_copy of [true, false]) {
    assert.match(why('sign', { is_copy, is_terminal: false })!, /open a terminal yourself/);
    assert.match(why('sign', { is_copy, env: { CLAUDECODE: '1' } })!, /open a terminal yourself/);
    for (const name of ['STY', 'TMUX'])
      assert.match(why('keys', { is_copy, env: { [name]: 'x' } })!, /without screen or tmux/);
  }
});

test('the copy next to the key starts without the project', async (t) => {
  const home = newFolder('publisher-', (remove) => t.after(remove));
  await firstSigner(home, ROOT);
  const start = path.join(home, 'publisher.mjs');
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [start, ...args], { cwd: home, encoding: 'utf8', timeout: 60_000 });
  const lost = run();
  assert.deepEqual([lost.status, lost.stderr], [2, '']);
  assert.ok(lost.stdout.includes(`node ${start} end-key`), lost.stdout);
  const sign = run('sign');
  assert.deepEqual([sign.status, sign.stderr], [2, '']);
  assert.match(sign.stdout, /open a terminal yourself/);
  const names = readdirSync(path.join(home, 'program'));
  assert.ok(!names.includes('packages'), 'nothing of it is TypeScript');
  // Otherwise nearly every change would be one of the program that signs, and nobody would look at any.
  const { names: parts } = makeSigner(
    new Map(
      globSync(['package-lock.json', 'packages/*/package.json', '{packages/*/src,tools}/**/*.{ts,mjs}'], {
        cwd: ROOT,
      })
        .map((name) => name.replaceAll('\\', '/'))
        .map((name) => [name, new Uint8Array(readFileSync(path.join(ROOT, name)))]),
    ),
  );
  assert.ok(parts.length < 60, `${parts.length} files`);
});
