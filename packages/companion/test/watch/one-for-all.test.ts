import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { test } from 'node:test';
import { Computer, DAY, type Files, HOUR, Internet, manifest, ON, POLICY, START } from './internet.ts';

/** One project must not take the watch from the others, and whoever sees nothing says so. GitHub and npm are made up. */

const TIDY = { owner: 'org', name: 'tidy' };
const JUNK = { owner: 'mallory', name: 'junk' };
const NPM = 'registry.npmjs.org';

function world(files: Files = {}): Internet {
  const internet = new Internet();
  internet.project(TIDY, { [POLICY]: ON, 'package.json': manifest('tidy'), ...files });
  internet.usual('tidy', 'org/tidy');
  return internet;
}
const packages = (count: number): Files =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`p${index}/package.json`, manifest(`odd-${index}`)]),
  );
/** npm answers these names in its own way. It still counts as asked. */
function npmAnswers(internet: Internet, names: RegExp, answer: (name: string) => Response): () => void {
  const usual = internet.fetch;
  internet.fetch = async (input, init) => {
    const { host, pathname } = new URL(String(input));
    const answered = await usual(input, init);
    return host === NPM && names.test(pathname) ? answer(pathname.slice(1)) : answered;
  };
  return () => {
    internet.fetch = usual;
  };
}
const asked = (internet: Internet, name: string): number =>
  internet.asking(NPM).filter((path) => path === `/${name}`).length;

test('names for which npm fails end the questions of one project, and not those of the next', async () => {
  const internet = world();
  internet.project(JUNK, { [POLICY]: ON, ...packages(30) });
  npmAnswers(internet, /^\/odd-/, () => new Response('', { status: 500 }));
  await new Computer(internet, { helps: [JUNK, TIDY] }).look();
  assert.equal(asked(internet, 'tidy'), 1);
  const odd = internet.asking(NPM, '/odd-').length;
  assert.ok(odd >= 4 && odd < 10, `${odd} questions`);
});

test('names that npm refuses are no failure, so the other names of the project are asked for as well', async () => {
  const internet = world(packages(12));
  internet.usual('odd-11', 'org/tidy');
  npmAnswers(internet, /^\/odd-\d$/, () => new Response('{}', { status: 403 }));
  assert.deepEqual((await new Computer(internet, { helps: [TIDY] }).one()).packages, ['odd-11', 'tidy']);
});

test('when npm says "too often", nothing more is asked in this round', async () => {
  for (const [status, headers] of [
    [429, {}],
    [403, { 'retry-after': '60' }],
  ] as const) {
    const internet = world();
    internet.project(JUNK, { [POLICY]: ON, ...packages(1) });
    npmAnswers(internet, /^\/odd-/, () => new Response('', { status, headers }));
    await new Computer(internet, { helps: [JUNK, TIDY] }).look();
    assert.equal(asked(internet, 'tidy'), 0, `${status}`);
  }
});

test('what one project has no time for has its turn in the next rounds, and nobody says "no package" before', async () => {
  for (const status of [404, 403]) {
    const internet = world(packages(30));
    internet.usual('odd-29', 'org/tidy');
    npmAnswers(internet, /^\/odd-\d$|^\/odd-1/, () => {
      internet.now += 20_000;
      return new Response('{}', { status });
    });
    const computer = new Computer(internet, { maintains: [TIDY] });
    let shown = await computer.one();
    assert.ok(internet.now - START < 4 * 60_000, 'two minutes, and what was under way');
    assert.deepEqual(shown.said, []);
    let rounds = 0;
    for (; rounds < 10 && !shown.packages.includes('odd-29'); rounds++) {
      internet.now += HOUR;
      shown = await computer.one();
    }
    assert.ok(rounds > 1 && rounds < 10, `${status}: ${rounds} rounds`);
    assert.deepEqual(shown.packages, ['odd-29', 'tidy']);
    if (status === 404)
      assert.equal(asked(internet, 'odd-3'), 1, 'a name that npm does not know is asked for once a day');
  }
});

test('packages for which there was no time for over a day are named', async () => {
  const internet = world(packages(90));
  for (let index = 0; index < 90; index++) internet.usual(`odd-${index}`, 'org/tidy');
  const computer = new Computer(internet, { maintains: [TIDY] });
  assert.equal((await computer.one()).packages.length, 91);
  const usual = internet.fetch;
  internet.fetch = async (input, init) => {
    if (String(input).startsWith(`https://${NPM}/odd`)) internet.now += 125_000;
    return usual(input, init);
  };
  for (let hour = 0; hour < 24; hour++) {
    internet.now += HOUR;
    await computer.look();
  }
  assert.match(
    (await computer.one()).said.join(),
    /^This computer could not look at `odd-\d+` and \d+ other packages at npm since 3 March\./,
  );
});

test('many new names in the files do not delay the look at the packages that are known', async () => {
  const internet = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  internet.now += HOUR;
  internet.projects[0]!.change(packages(30) as Record<string, string>, internet.now);
  internet.publish('young', '1.0.0', { at: internet.now - 5 * HOUR, by: 'mallory' });
  internet.publish('tidy', '1.0.6', { brings: ['young'], home: 'org/tidy' });
  npmAnswers(internet, /^\/odd-/, () => {
    internet.now += 20_000;
    return new Response('{}', { status: 404 });
  });
  assert.equal((await computer.one()).alarms.length, 1);
});

test('a project with many files is read over several rounds as well', async () => {
  const internet = world(packages(30));
  const usual = internet.fetch;
  internet.fetch = async (input, init) => {
    if (String(input).endsWith('package.json')) internet.now += 20_000;
    return usual(input, init);
  };
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  assert.ok(internet.now - START < 5 * 60_000);
  for (let hour = 0; hour < 5; hour++) {
    internet.now += HOUR;
    await computer.look();
  }
  const { files } = computer.store.load().projects[0]!;
  assert.deepEqual([files?.complete, files?.list.length], [true, 31]);
});

test('a folder with a name that no address can hold does not end the watch of a project', async () => {
  const internet = world({ '\ud800/package.json': manifest('odd') });
  assert.deepEqual((await new Computer(internet, { helps: [TIDY] }).one()).packages, ['tidy']);
});

test('a version with many slow dependencies is looked up over several rounds', async () => {
  const internet = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  internet.now += HOUR;
  const names = Array.from({ length: 30 }, (_, index) => `slow-${index}`);
  for (const name of names) internet.publish(name, '1.0.0', { at: START - 90 * DAY });
  internet.publish('slow-29', '1.0.0', { at: internet.now - HOUR, by: 'mallory' });
  internet.publish('tidy', '1.0.6', { brings: names, home: 'org/tidy' });
  const usual = internet.fetch;
  internet.fetch = async (input, init) => {
    if (String(input).includes('/slow-')) internet.now += 20_000;
    return usual(input, init);
  };
  const before = internet.now;
  await computer.look();
  assert.ok(internet.now - before < 5 * 60_000);
  assert.deepEqual(computer.store.load().projects[0]!.silent.npm, [], 'not asked yet is not "no answer"');
  let alarms = 0;
  for (let hour = 0; hour < 5 && alarms === 0; hour++) {
    internet.now += HOUR;
    alarms = (await computer.one()).alarms.length;
  }
  assert.equal(alarms, 1);
});

test('very large answers use up the turn as well', async () => {
  const internet = world();
  internet.project(JUNK, { [POLICY]: ON, ...packages(40) });
  npmAnswers(internet, /^\/odd-/, () => new Response('', { headers: { 'content-length': '900000000' } }));
  await new Computer(internet, { helps: [JUNK, TIDY] }).look();
  assert.ok(internet.asking(NPM, '/odd-').length < 8);
  assert.equal(asked(internet, 'tidy'), 1);
});

test('a project that breaks the program is noted, the others go on, and after a day it is said', async () => {
  const internet = world();
  internet.project(JUNK, { [POLICY]: ON, ...packages(40) });
  const breaks = () => ({
    ...{ status: 200, body: new Response('{"name":"odd-0","time":{"1.0.0":"2026-01-01"}}').body },
    headers: {
      get(name: string) {
        if (name === 'etag') throw new Error('nobody expected this');
        return null;
      },
    },
  });
  npmAnswers(internet, /^\/odd-0$/, breaks as unknown as () => Response);
  const computer = new Computer(internet, { helps: [JUNK, TIDY] });
  await computer.look();
  internet.now += DAY;
  const [junk, tidy] = await computer.look();
  assert.match(junk!.said.join(), /no usable answer about `mallory\/junk` since 3 March/);
  assert.ok(internet.asking(NPM, '/odd-').length < 12, 'nobody goes on asking for it');
  assert.deepEqual([tidy!.packages, tidy!.said], [['tidy'], []]);
});

test('a dependency without a usable answer is said after a day, and is a sign while the watch is being switched off', async () => {
  for (const ending of [false, true]) {
    const internet = world();
    const computer = new Computer(internet, { helps: [TIDY] });
    await computer.look();
    internet.now += HOUR;
    internet.publish('young', '1.0.0', { at: internet.now - 5 * HOUR, by: 'mallory' });
    internet.publish('tidy', '1.0.6', { brings: ['young'], home: 'org/tidy' });
    if (ending) internet.projects[0]!.change({ [POLICY]: null }, internet.now);
    const answersAgain = npmAnswers(internet, /^\/young$/, () => new Response('{'));
    const alarms: number[] = [];
    for (let hour = 0; hour < 5; hour++) {
      alarms.push((await computer.one()).alarms.length);
      internet.now += HOUR;
    }
    assert.deepEqual(alarms, ending ? [0, 0, 0, 1, 1] : [0, 0, 0, 0, 0]);
    if (ending)
      assert.match(
        computer.shown[0]!.alarms[0]!.reasons.join(),
        /brings `young`, and npm gives this computer no/,
      );
    internet.now += DAY;
    const { said } = await computer.one();
    assert.match(
      said.join(),
      /A version of `tidy` brings `young`, and npm has given this computer no usable answer about that since 3 March\./,
    );
    answersAgain();
    internet.now += HOUR;
    const shown = await computer.one();
    assert.doesNotMatch(shown.said.join(), /young/);
    assert.match(shown.alarms[0]!.reasons.join(), /brings `young`, which was first published 5 hours before/);
  }
});

test('a round without time for a dependency does not begin its silence again', async () => {
  const internet = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  internet.now += HOUR;
  internet.publish('young', '1.0.0', { at: internet.now - 5 * HOUR, by: 'mallory' });
  internet.publish('tidy', '1.0.6', { brings: ['young'], home: 'org/tidy' });
  npmAnswers(internet, /^\/young$/, () => new Response('{'));
  await computer.look();
  internet.now += 12 * HOUR;
  const usual = internet.fetch;
  internet.fetch = async (input, init) => {
    if (String(input) === `https://${NPM}/tidy`) internet.now += 180_000;
    return usual(input, init);
  };
  const asks = asked(internet, 'young');
  await computer.look();
  assert.equal(asked(internet, 'young'), asks);
  internet.fetch = usual;
  internet.now += 12 * HOUR;
  assert.match((await computer.one()).said.join(), /brings `young`/);
});

test('a computer that was off says so, and only about projects that are watched', async () => {
  const internet = world();
  internet.project(JUNK, { 'package.json': manifest('junk') });
  const computer = new Computer(internet, { helps: [TIDY, JUNK] });
  await computer.look();
  internet.now += 5 * DAY;
  const [tidy, other] = computer.shown;
  assert.match(tidy!.said.join(), /^This computer has not looked at `org\/tidy` since 3 March\./);
  assert.deepEqual(other!.said, []);
  assert.deepEqual((await computer.look())[0]!.said, []);
});

test('that the packages are known only since a few days is said until it does not matter any more', async () => {
  const internet = world();
  for (let index = 0; index < 501; index++)
    internet.projects[0]!.change({ 'notes.md': `${index}` }, START - 2 * DAY + index * 60_000);
  const computer = new Computer(internet, { helps: [TIDY] });
  assert.match((await computer.one()).said.join(), /knows its packages only since 1 March\./);
  internet.now += 13 * DAY;
  assert.deepEqual((await computer.one()).said, []);
});

test('a thousand odd versions do not hide the worst one, and use little room', async () => {
  const internet = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  internet.now += 2 * HOUR;
  internet.publish('young', '1.0.0', { at: internet.now - 5 * HOUR, by: 'mallory' });
  internet.publish('tidy', '1.0.6', { at: internet.now - 900_000, brings: ['young'], home: 'org/tidy' });
  for (let index = 0; index < 800; index++)
    internet.publish('tidy', `1.1.${index}`, { at: internet.now - 800_000 + index, by: `m${index}` });
  const { alarms } = await computer.one();
  assert.ok(alarms.some(({ version }) => version === '1.0.6'));
  assert.equal(computer.store.load().projects[0]!.at_npm[0]!.unusual.length, 50);
});

test('what is kept has a limit for each project, and what has no room is said', async () => {
  const internet = world(packages(15));
  const people = Array.from({ length: 700 }, (_, index) => ({ name: `${index}`.padStart(200, 'x') }));
  npmAnswers(
    internet,
    /^\/odd-/,
    (name) =>
      new Response(
        JSON.stringify({
          name,
          maintainers: people,
          time: { '1.0.0': '2026-01-01' },
          versions: { '1.0.0': { repository: 'org/tidy' } },
        }),
      ),
  );
  const computer = new Computer(internet, { maintains: [TIDY] });
  await computer.look();
  internet.now += DAY;
  const { packages: own, said } = await computer.one();
  assert.ok(own.includes('tidy'));
  assert.ok(statSync(computer.paths.watched).size < 1_500_000);
  assert.match(said.join(), /^This computer could not look at `odd-\d+` and \d+ other packages at npm since/);
});

test('the file never becomes larger than what can be read again', async () => {
  const internet = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  await computer.look();
  const before = statSync(computer.paths.watched).size;
  assert.throws(
    () =>
      computer.store.update((file) => {
        file.projects[0]!.was_me.push({ name: 'x'.repeat(65 * 1024 * 1024), version: '1.0.0' });
      }),
    /would become too large, so nothing was written/,
  );
  assert.equal(statSync(computer.paths.watched).size, before);
});
