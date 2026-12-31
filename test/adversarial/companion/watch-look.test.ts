import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { test } from 'node:test';
import {
  Computer,
  DAY,
  type Files,
  HOUR,
  Internet,
  type MadeUpProject,
  manifest,
  ON,
  POLICY,
  START,
} from '../../../packages/companion/test/watch/internet.ts';

/**
 * Attacks on the part of the watch that asks, remembers and shows. GitHub and npm are made up. What an attacker wants
 * here is a watch that sees nothing and does not say so, or one project that takes the watch from all the others.
 */

const TIDY = { owner: 'org', name: 'tidy' };
const JUNK = { owner: 'mallory', name: 'junk' };

function world(): { internet: Internet; tidy: MadeUpProject } {
  const internet = new Internet();
  const tidy = internet.project(TIDY, { [POLICY]: ON, 'package.json': manifest('tidy') });
  internet.usual('tidy', 'org/tidy');
  return { internet, tidy };
}
/** The trick that was used against axios. */
function attack(internet: Internet): void {
  internet.publish('plain-tidy-js', '1.0.0', { at: internet.now - 5 * HOUR, by: 'mallory' });
  internet.publish('tidy', '1.0.6', { brings: ['plain-tidy-js'], home: 'org/tidy' });
}
/** npm answers these names in its own way, and everything else as usual. */
function npmAnswers(internet: Internet, names: RegExp, answer: () => Response): void {
  const usual = internet.fetch;
  internet.fetch = async (input, init) => {
    const { host, pathname } = new URL(String(input));
    return host === 'registry.npmjs.org' && names.test(pathname) ? answer() : usual(input, init);
  };
}
/** What a person reads as the headline of each alarm for this project. */
const titles = ({ shown }: Computer): string =>
  shown
    .flatMap(({ project, alarms, said }) =>
      project.name === TIDY.name ? [...alarms.map(({ title }) => title), ...said] : [],
    )
    .join('\n');
/** Whoever stole the password publishes these first. npm allows 256 letters for the number of a version. */
function flood(internet: Internet): void {
  for (let index = 0; index < 4200; index++)
    internet.publish('tidy', `1.0.5-${index}.${'a'.repeat(240)}`, { home: 'org/tidy' });
}
const junk = (count: number): Files => ({
  [POLICY]: ON,
  ...Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`p${index}/package.json`, manifest(`odd-${index}`)]),
  ),
});
const everything = ({ shown }: Computer): string => JSON.stringify(shown);
const alarmsFor = ({ shown }: Computer): number =>
  shown.find(({ project }) => project.name === TIDY.name)?.alarms.length ?? 0;

test('control: a bad version is an alarm', async () => {
  const { internet } = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  internet.now += HOUR;
  attack(internet);
  await computer.look();
  assert.equal(alarmsFor(computer), 1);
});

test('the watch says when it has not looked for days', async () => {
  // The timer was switched off, or every round ends too early. The list looks like a quiet week.
  const { internet } = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  const before = await computer.one();
  attack(internet);
  internet.now += 5 * DAY;
  const [now] = computer.shown;
  assert.ok(now && (now.said.length > 0 || now.state !== before.state), everything(computer));
});

test('the watch says when it cannot look up what a new version brings', async () => {
  // Its author can make the answer of npm larger than what we read.
  const { internet } = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  internet.now += HOUR;
  attack(internet);
  npmAnswers(internet, /^\/plain-tidy-js$/, () => new Response('{', { status: 200 }));
  for (let day = 0; day < 3; day++) {
    internet.now += DAY;
    await computer.look();
  }
  assert.match(everything(computer), /plain-tidy-js|no answer/);
});

test('five hundred pushes do not hide from a new computer that a package was taken out', async () => {
  for (const pushes of [5, 501]) {
    const { internet, tidy } = world();
    internet.usual('tidy-core', 'org/tidy');
    tidy.change({ 'core/package.json': manifest('tidy-core') }, START - 50 * DAY);
    tidy.change({ 'package.json': manifest('something') }, START - 3 * DAY);
    for (let index = 0; index < pushes; index++)
      tidy.change({ 'notes.md': `${index}` }, START - 2 * DAY + index * 60_000);
    const shown = await new Computer(internet, { maintains: [TIDY] }).one();
    const told = shown.packages.includes('tidy') || shown.urgent.length + shown.said.length > 0;
    assert.ok(told, `${pushes} pushes: ${JSON.stringify(shown)}`);
  }
});

/** Mallory's project comes first. What does this computer still see of the other one? */
async function afterJunk(prepare: (internet: Internet) => void): Promise<Computer> {
  const { internet } = world();
  prepare(internet);
  const computer = new Computer(internet, { helps: [JUNK, TIDY] });
  const look = () => computer.look().catch(() => {});
  await look();
  internet.now += HOUR;
  attack(internet);
  for (let hour = 0; hour < 3; hour++) {
    internet.now += HOUR;
    await look();
  }
  return computer;
}

test('a project with names that npm refuses does not end the watch of the others', async () => {
  const computer = await afterJunk((internet) => {
    internet.project(JUNK, junk(12));
    npmAnswers(internet, /^\/odd-/, () => new Response('{}', { status: 403 }));
  });
  assert.equal(alarmsFor(computer), 1);
});

test('a project that breaks our program does not end the watch of the others', async () => {
  const computer = await afterJunk((internet) => {
    internet.project(JUNK, { ...junk(1), '\ud800/package.json': manifest('odd') });
  });
  assert.equal(alarmsFor(computer), 1);
});

test('a project with many slow packages does not use up the time of the others', async () => {
  const { internet } = world();
  internet.project(JUNK, junk(200));
  npmAnswers(internet, /^\/odd-/, () => {
    internet.now += 20_000;
    return new Response('{}', { status: 404 });
  });
  await new Computer(internet, { helps: [JUNK, TIDY] }).look();
  const minutes = Math.round((internet.now - START) / 60_000);
  assert.ok(minutes < 20, `a round has 10 minutes at most, and this one took ${minutes}`);
});

test('a project with much text does not make the memory of the watch unreadable', async () => {
  // At 64 MB our program cannot open the file any more, and then this computer watches nothing at all.
  const computer = await afterJunk((internet) => {
    internet.project(JUNK, junk(1));
    for (let index = 0; index < 6; index++) {
      const home = `mallory/${index}${'x'.repeat(500_000)}`;
      internet.publish('odd-0', `1.0.${index}`, { at: START - (20 - index) * DAY, home });
    }
  });
  const { size } = statSync(computer.paths.watched);
  assert.ok(size < 1_000_000, `it keeps ${Math.round(size / 1e6)} MB of what a stranger wrote`);
});

test('a computer that knew the project before its watch hears that it was switched off', async () => {
  const internet = new Internet();
  const tidy = internet.project(TIDY, { 'package.json': manifest('tidy') });
  internet.usual('tidy', 'org/tidy');
  const old = new Computer(internet, { helps: [TIDY] });
  assert.equal((await old.one()).state, 'off');
  // The computer is away for two weeks. The watch goes on in the first one, and somebody ends it in the second one.
  tidy.change({ [POLICY]: ON }, START + 2 * DAY);
  tidy.change({ [POLICY]: null }, START + 12 * DAY);
  internet.now += 14 * DAY;
  assert.equal((await new Computer(internet, { helps: [TIDY] }).one()).state, 'ending', 'control: a new one');
  assert.equal((await old.one()).state, 'ending');
});

test('some thousand other versions do not hide a bad one', async () => {
  const { internet } = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  flood(internet);
  internet.now += HOUR;
  attack(internet);
  await computer.look();
  assert.match(titles(computer), /`1\.0\.6` looks unusual/);
});

test('when only some of the bad versions are shown, the person reads that there are more', async () => {
  const { internet } = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  flood(internet);
  attack(internet);
  // Later ones that look just as bad push the one out that people install.
  for (let index = 0; index < 10; index++) {
    internet.now += 60_000;
    internet.publish(`decoy-${index}`, '1.0.0', { by: 'mallory' });
    internet.publish('tidy', `1.0.5-b${index}`, { brings: [`decoy-${index}`], home: 'org/tidy' });
  }
  internet.now += HOUR;
  await computer.look();
  assert.ok(alarmsFor(computer) > 0, 'control');
  assert.match(titles(computer), /1\.0\.6|\bmore\b|\bothers?\b/);
});
