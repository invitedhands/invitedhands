import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { repoKey } from '@invitedhands/protocol';
import { StateError } from '../../src/state/files.ts';
import { GitHub } from '../../src/watch/github.ts';
import { Computer, DAY, HOUR, Internet, manifest, ON, POLICY, START } from './internet.ts';

const TIDY = { owner: 'org', name: 'tidy' };
const FILES = { [POLICY]: ON, 'package.json': manifest('tidy') };

/** A project with the watch and one package, and a computer that has looked at it once. */
async function watched(role: 'helps' | 'maintains' = 'helps') {
  const internet = new Internet();
  const project = internet.project(TIDY, FILES);
  internet.usual('tidy', 'org/tidy');
  const computer = new Computer(internet, { [role]: [TIDY] });
  const first = await computer.one();
  assert.deepEqual([first.state, first.urgent, first.alarms, first.said], ['on', [], [], []]);
  internet.now += HOUR;
  internet.asked.length = 0;
  return { internet, project, computer };
}

/** The trick that was used against axios. */
function attack(internet: Internet, version = '1.0.6'): void {
  internet.publish('plain-tidy-js', '1.0.0', { at: internet.now - 5 * HOUR, by: 'mallory' });
  internet.publish('tidy', version, { by: 'ann', brings: ['plain-tidy-js'], home: 'org/tidy' });
}

test('a version with a dependency that is some hours old is an alarm for everybody', async () => {
  const { internet, computer } = await watched();
  attack(internet);
  const { alarms, notes } = await computer.one();
  assert.deepEqual(
    alarms.map(({ title, reasons, ask }) => [title, reasons, ask]),
    [
      [
        '`tidy` `1.0.6` looks unusual.',
        ['It brings `plain-tidy-js`, which was first published 5 hours before.'],
        false,
      ],
    ],
  );
  assert.deepEqual(notes, []);
  internet.now += 2 * HOUR;
  internet.remove('tidy', '1.0.6');
  assert.deepEqual((await computer.one()).alarms, [], 'npm has removed it');
});

test('an alarm ends after seven days in which nobody removed the version', async () => {
  const { internet, computer } = await watched();
  attack(internet);
  await computer.one();
  internet.now += 6 * DAY;
  assert.equal((await computer.one()).alarms.length, 1);
  internet.now += DAY;
  assert.equal(computer.shown[0]!.alarms.length, 0, 'also without another look');
  assert.equal((await computer.one()).alarms.length, 0);
});

test('one sign alone is a note for the maintainer, who can say that it was them', async () => {
  for (const role of ['helps', 'maintains'] as const) {
    const { internet, computer } = await watched(role);
    internet.publish('tidy', '1.0.6', { by: 'newcomer', home: 'org/tidy' });
    const { alarms, notes } = await computer.one();
    assert.deepEqual([alarms.length, notes.length], [0, role === 'maintains' ? 1 : 0]);
    if (role === 'helps') continue;
    assert.ok(notes[0]!.ask);
    computer.store.thatWasMe(TIDY, { name: 'tidy', version: '1.0.6' });
    assert.deepEqual(computer.shown[0]!.notes, []);
    internet.now += HOUR;
    attack(internet, '1.0.7');
    assert.equal((await computer.one()).alarms.length, 1, 'it counts for one version');
  }
});

test('what changes on the list is seen, also when npm says that nothing changed', async () => {
  const { internet, computer } = await watched('maintains');
  internet.publish('tidy', '1.0.6', { home: 'org/tidy' });
  assert.deepEqual((await computer.one()).alarms, []);
  internet.now += HOUR;
  internet.malicious.set('tidy', ['1.0.6']);
  computer.store.thatWasMe(TIDY, { name: 'tidy', version: '1.0.6' });
  const { alarms } = await computer.one();
  assert.equal(alarms[0]?.title, "`tidy` `1.0.6` is on GitHub's list of malicious versions.");
  assert.equal(alarms[0].ask, false);

  internet.now += HOUR;
  internet.packages.delete('tidy');
  const gone = await computer.one();
  assert.match(gone.alarms[0]!.advice!, /^npm has removed it\./, 'the whole package is gone');
});

test('nothing is asked twice when nothing changed', async () => {
  const { internet, computer } = await watched();
  attack(internet);
  await computer.one();
  internet.now += 10 * 60_000;
  internet.asked.length = 0;
  await computer.look();
  assert.deepEqual(internet.asked, [], 'it is not due yet');
  internet.now += HOUR;
  assert.equal((await computer.one()).alarms.length, 1);
  assert.deepEqual(internet.asking('api.github.com'), ['/repos/org/tidy'], 'one of the 60 questions');
  assert.deepEqual(
    internet.asking('registry.npmjs.org', 'tidy'),
    ['/tidy'],
    'not about the dependency again',
  );
});

test('a dependency about which npm gave no answer is asked for again', async () => {
  const { internet, computer } = await watched();
  attack(internet);
  internet.down.add('/plain-tidy-js');
  assert.deepEqual((await computer.one()).alarms, []);
  internet.down.clear();
  internet.now += HOUR;
  assert.equal((await computer.one()).alarms.length, 1);
});

test('a package that leaves the files stays watched, and the maintainers hear of it', async () => {
  const { internet, project, computer } = await watched('maintains');
  project.change({ 'package.json': manifest('tidy', { private: true }) }, internet.now);
  const left = await computer.one();
  assert.match(left.urgent[0]!.text, /does not publish the package `tidy` any more/);
  internet.now += HOUR;
  internet.publish('tidy', '1.0.6', { by: 'newcomer', home: 'org/tidy' });
  assert.equal((await computer.one()).alarms.length, 1, 'one sign is enough now');
  internet.now += 14 * DAY;
  assert.deepEqual((await computer.one()).urgent, []);
});

test('a computer that is new also knows a package that left some days ago', async () => {
  const internet = new Internet();
  const project = internet.project(TIDY, { ...FILES, 'more/package.json': manifest('tidy-more') });
  internet.usual('tidy', 'org/tidy');
  internet.usual('tidy-more', 'org/tidy');
  project.change({ 'more/package.json': null }, START - 3 * DAY);
  project.change({ 'README.md': 'x' }, START - DAY);
  attack(internet);
  internet.publish('tidy-more', '1.0.6', { by: 'newcomer', home: 'org/tidy' });
  const { alarms } = await new Computer(internet, { helps: [TIDY] }).one();
  assert.deepEqual(alarms.map(({ name }) => name).sort(), ['tidy', 'tidy-more']);
});

test('a package whose file says "private" is watched when it was published like that all along', async () => {
  const internet = new Internet();
  internet.project(TIDY, { [POLICY]: ON, 'package.json': manifest('tidy', { private: true }) });
  internet.usual('tidy', 'org/tidy');
  internet.publish('tidy', '0.9.0', { at: START - 400 * DAY, home: 'org/tidy' });
  attack(internet);
  const { packages, alarms } = await new Computer(internet, { helps: [TIDY] }).one();
  assert.deepEqual([packages, alarms.length], [['tidy'], 1]);
});

test('a project that is too large for the list of GitHub is watched as well', async () => {
  const internet = new Internet();
  const project = internet.project(TIDY, { ...FILES, 'libs/more/package.json': manifest('tidy-more') });
  project.cut = true;
  for (const name of ['tidy', 'tidy-more']) internet.usual(name, 'org/tidy');
  const computer = new Computer(internet, { helps: [TIDY] });
  assert.deepEqual((await computer.one()).packages, ['tidy', 'tidy-more']);
});

test('a project that is some days old is watched like every other', async () => {
  const internet = new Internet();
  internet.project(TIDY, FILES, 1, 3).change({ 'README.md': 'x' }, START - DAY);
  internet.usual('tidy', 'org/tidy');
  attack(internet);
  assert.equal((await new Computer(internet, { helps: [TIDY] }).one()).alarms.length, 1);
});

test('a dependency that npm does not know is looked up again on the next day', async () => {
  const { internet, computer } = await watched();
  internet.publish('tidy', '1.0.6', { brings: ['not-there-yet'], home: 'org/tidy' });
  assert.match((await computer.one()).alarms[0]!.reasons[0]!, /which npm does not know/);
  internet.now += DAY;
  internet.publish('not-there-yet', '1.0.0');
  internet.publish('tidy', '1.0.7', { brings: ['not-there-yet'], home: 'org/tidy' });
  assert.doesNotMatch(JSON.stringify((await computer.one()).alarms), /which npm does not know/);
});

test('a project whose packages are not at npm does not look as if all were well', async () => {
  const internet = new Internet();
  internet.project(TIDY, { [POLICY]: ON, 'pyproject.toml': 'name = "tidy"' });
  const { state, said } = await new Computer(internet, { maintains: [TIDY] }).one();
  assert.equal(state, 'on');
  assert.match(said[0]!, /found no package of it at npm/);
});

test('it sends no login and no name of a person, and downloads no package', async () => {
  const { internet, computer } = await watched();
  attack(internet);
  await computer.one();
  assert.ok(internet.asked.length > 4);
  for (const { headers, path, body } of internet.asked) {
    assert.deepEqual(
      [...headers.keys()].filter((name) => ['authorization', 'cookie', 'from', 'referer'].includes(name)),
      [],
    );
    assert.equal(headers.get('user-agent')?.includes(' '), false);
    assert.doesNotMatch(path, /\.tgz/);
    assert.ok(body === '' || Object.keys(JSON.parse(body)).join() === 'tidy', 'only npm hears a name of npm');
  }
});

test('many projects share the questions that GitHub answers in an hour, and each has its turn', async () => {
  const internet = new Internet();
  const all = Array.from({ length: 35 }, (_, index) => ({ owner: 'org', name: `p${index}` }));
  for (const repo of all) internet.project(repo, { [POLICY]: ON, 'package.json': manifest(repo.name) });
  const computer = new Computer(internet, { helps: all.slice(0, 5) });
  await computer.look();
  internet.now += HOUR;
  computer.helps.push(...all.slice(5));
  for (let hour = 0; hour < 7; hour++) {
    internet.asked.length = 0;
    await computer.look();
    const first = computer.store.load().projects.slice(0, 5);
    const old = first.filter(({ looked_at }) => internet.now - looked_at! > 2 * HOUR);
    assert.deepEqual(old, [], 'new ones do not keep the others waiting');
    assert.ok(internet.asking('api.github.com').length <= 36, 'the rest of the program needs some as well');
    internet.now += HOUR;
  }
  const { projects } = computer.store.load();
  assert.equal(projects.filter(({ remembered }) => remembered?.changes.at(-1)?.on).length, 35);
  const waited = projects.map(({ looked_at }) => (internet.now - looked_at!) / HOUR);
  assert.ok(Math.max(...waited) <= 4, `the last look is ${Math.max(...waited)} hours ago`);
});

test('what a person says during a look is kept', async () => {
  const { internet, computer } = await watched('maintains');
  internet.publish('tidy', '1.0.6', { by: 'newcomer', home: 'org/tidy' });
  const { fetch } = internet;
  internet.fetch = async (input, init) => {
    computer.store.thatWasMe(TIDY, { name: 'tidy', version: '1.0.6' });
    return fetch(input, init);
  };
  assert.deepEqual((await computer.one()).notes, []);
});

test('names of strangers are only data', async () => {
  const internet = new Internet();
  const names = ['__proto__', 'constructor', 'toString'];
  internet.project(TIDY, {
    [POLICY]: ON,
    ...Object.fromEntries(names.map((name) => [`${name}/package.json`, manifest(name)])),
  });
  for (const name of names) {
    internet.usual(name, 'org/tidy');
    internet.publish(name, '1.0.6', { brings: ['__proto__', 'nobody-has-this'], home: 'org/tidy' });
  }
  const { alarms } = await new Computer(internet, { helps: [TIDY] }).one();
  assert.deepEqual(alarms.map(({ name }) => name).sort(), [...names].sort());
});

test('a file that cannot be read is said, because an empty list would end the watch', async () => {
  const { computer } = await watched();
  writeFileSync(computer.paths.watched, '{"version":1,"projects":');
  await assert.rejects(computer.look(), (error) => {
    assert.ok(error instanceof StateError);
    assert.match(error.message, /watches no project at the moment/);
    return true;
  });
});

test('a project is forgotten a month after this computer had to do with it', async () => {
  const { internet, computer } = await watched();
  computer.helps.length = 0;
  assert.deepEqual(await computer.look(), []);
  assert.deepEqual(internet.asked, []);
  const known = () => computer.store.load().projects.map(({ asked }) => repoKey(asked));
  assert.deepEqual(known(), ['org/tidy']);
  internet.now += 30 * DAY;
  await computer.look();
  assert.deepEqual(known(), []);
});

/** npm allows 256 letters for the number of a version. */
function publishMany(
  internet: Internet,
  name: string,
  count: number,
  facts = { home: 'org/tidy', by: 'ann' },
): void {
  for (let index = 0; index < count; index++)
    internet.publish(name, `1.0.5-${internet.packages.get(name)?.size}.${'a'.repeat(240)}`, facts);
}

test('thousands of other versions hide no bad one, neither before nor after it', async () => {
  const { internet, computer } = await watched();
  publishMany(internet, 'tidy', 2100);
  attack(internet);
  publishMany(internet, 'tidy', 2100);
  internet.publish('tidy', '1.0.7', { home: 'org/tidy' });
  const names = async (): Promise<string[]> =>
    (await computer.one()).alarms.map(({ version }) => (version.length > 200 ? 'many' : version)).sort();
  assert.deepEqual(await names(), ['1.0.6', 'many']);
  const [many] = computer.shown[0]!.alarms.filter(({ version }) => version !== '1.0.6');
  assert.deepEqual(many!.reasons, [
    'It is one of 4202 versions that came out within a few days, too many to look through.',
  ]);
  const { at_npm } = computer.store.load().projects[0]!;
  assert.ok(JSON.stringify(at_npm).length < 10_000, 'the long list is not kept');
  // The list of GitHub is asked about each of them all the same, and also when npm has nothing new.
  internet.now += HOUR;
  internet.malicious.set('tidy', ['1.0.7']);
  assert.deepEqual(await names(), ['1.0.6', '1.0.7', 'many']);
  internet.now += HOUR;
  assert.deepEqual(await names(), ['1.0.6', '1.0.7', 'many']);
});

test('what is known about a package of a stranger takes no room from the others', async () => {
  const internet = new Internet();
  const files = Object.fromEntries(
    ['a-stranger', 'b-stranger', 'tidy'].map((name) => [`${name}/package.json`, manifest(name)]),
  );
  internet.project(TIDY, { [POLICY]: ON, ...files });
  internet.usual('tidy', 'org/tidy');
  internet.usual('b-stranger', 'bo/other', 'bo');
  internet.usual('a-stranger', 'mallory/other', 'mallory');
  publishMany(internet, 'a-stranger', 5000, { home: 'mallory/other', by: 'mallory' });
  const computer = new Computer(internet, { helps: [TIDY] });
  assert.deepEqual((await computer.one()).packages, ['tidy']);
  const [project] = computer.store.load().projects;
  assert.deepEqual(project!.at_npm.map(({ name }) => name).sort(), ['b-stranger', 'tidy']);
});

test('before the first answer it says that nothing is known, and not that all is well', async () => {
  const internet = new Internet();
  internet.project(TIDY, FILES);
  internet.usual('tidy', 'org/tidy');
  const computer = new Computer(internet, { helps: [TIDY] });
  computer.store.choose(TIDY);
  const nothing = ['This computer has not looked at `org/tidy` yet, so nothing is known about it here.'];
  assert.deepEqual(computer.shown[0]!.said, nothing);
  internet.down.add('api.github.com');
  assert.deepEqual((await computer.one()).said, nothing);
  internet.now += 2 * DAY;
  assert.match((await computer.one()).said.join(), /GitHub has given this computer no usable answer/);
  internet.down.clear();
  internet.now += HOUR;
  assert.deepEqual((await computer.one()).said, []);
});

test('when there are more alarms than anybody would read, their number is said for as long as they count', async () => {
  const { internet, computer } = await watched();
  for (let index = 0; index < 60; index++) {
    internet.publish(`young-${index}`, '1.0.0', { by: 'mallory' });
    internet.publish('tidy', `1.1.${index}`, { by: 'ann', brings: [`young-${index}`], home: 'org/tidy' });
  }
  const { alarms, said } = await computer.one();
  assert.equal(alarms.length, 50);
  assert.deepEqual(said, [
    '10 more versions of `tidy` look unusual. Wait with every version of the last days.',
  ]);
  internet.now += 8 * DAY;
  const later = await computer.one();
  assert.deepEqual([later.alarms, later.said], [[], []]);
});

test('a path with a part of only dots is not asked for at GitHub', async () => {
  const fetcher: typeof fetch = async () => assert.fail('nothing is asked');
  for (const path of ['../x', 'a/./b', 'a//b', 'a\\b', 'a\nb'])
    assert.deepEqual(await new GitHub(fetcher).file(TIDY, 'a'.repeat(40), path), { text: '' }, path);
});
