import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  describeUnusual,
  explainSign,
  type Known,
  type NpmPackage,
  readNpmPackage,
  SIGNS,
  type Sign,
  toAsk,
  type Unusual,
  unusual,
} from '../../src/watch/index.ts';

type Fields = Record<string, unknown>;
interface Answer {
  name: string;
  time: Record<string, string>;
  versions: Record<string, Fields>;
  maintainers: { name: string }[];
}
const samples = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url), 'utf8')) as Record<
  string,
  Answer
>;

const DAY = 86_400_000;
const START = Date.parse('2026-06-01T00:00:00Z');
const people = (...names: string[]): { name: string }[] => names.map((name) => ({ name }));
const WORKFLOW: Fields = {
  _npmUser: { name: 'GitHub Actions', trustedPublisher: { id: 'github', oidcConfigId: 'oidc:one' } },
  dist: { attestations: {} },
};
const BY_HAND: Fields = { _npmUser: { name: 'ada' } };

/** Made up: ten versions, one a day before the first of June, and then the ones of the test. */
function made(usual: Fields, later: [version: string, day: number, facts: Fields][]): NpmPackage {
  const versions: Record<string, Fields> = {};
  const time: Record<string, string> = {};
  const add = (version: string, day: number, facts: Fields): void => {
    versions[version] = { dependencies: { old: '1' }, maintainers: people('ada', 'bo'), ...facts };
    time[version] = new Date(START + day * DAY).toISOString();
  };
  for (let index = 0; index < 10; index++) add(`1.0.${index}`, index - 40, usual);
  for (const [version, day, facts] of later) add(version, day, facts);
  return read({ name: 'tidy', time, versions, maintainers: people('ada', 'bo') });
}
function read(answer: Answer): NpmPackage {
  const found = readNpmPackage(answer.name, answer);
  assert.ok(found);
  return found;
}
/** A dependency that came out so many days before the first of June. */
const born = (name: string, days: number, ...owners: string[]): [string, NpmPackage] => [
  name,
  read({
    name,
    time: { '1.0.0': new Date(START - days * DAY).toISOString() },
    versions: { '1.0.0': {} },
    maintainers: people(...owners),
  }),
];

const letters = (one: Unusual | undefined): string =>
  one
    ? `${one.alarm ? 'alarm' : 'line'} ${one.signs.map(({ sign }) => SIGNS[sign].letter).join('')}`
    : 'nothing';
const look = (found: NpmPackage, known: Known = new Map(), stricter = false): Unusual[] =>
  unusual(found, known, { since: START, stricter });

test('axios 1.14.1 would have been an alarm, from what was public in the same hour', () => {
  const axios = samples.axios!;
  // Constructed after the report of the project: published by hand from the account, with this dependency.
  const last = axios.versions['1.14.0']!;
  const versions = {
    ...axios.versions,
    '1.14.1': {
      ...last,
      ...{ _npmUser: { name: 'jasonsaayman' }, dist: {} },
      dependencies: { ...(last.dependencies as Fields), 'plain-crypto-js': '^4.2.1' },
    },
  };
  const found = read({ ...axios, versions });
  const since = Date.parse('2026-03-30T12:00:00Z');
  assert.deepEqual(toAsk(found, since), ['plain-crypto-js']);
  const known = new Map([['plain-crypto-js', read(samples['plain-crypto-js']!)]]);
  const [alarm, ...others] = unusual(found, known, { since });
  assert.deepEqual([alarm!.version, letters(alarm), others], ['1.14.1', 'alarm AB', []]);
  assert.deepEqual(describeUnusual(alarm!), {
    title: '`axios` `1.14.1` looks unusual.',
    reasons: [
      'It brings `plain-crypto-js`, which was first published 18 hours before.',
      "It was published by hand. The versions before it came from the project's workflow.",
    ],
    advice: 'Wait a few days with this version. This can be a false alarm.',
    link: 'https://www.npmjs.com/package/axios/v/1.14.1',
  });
  assert.equal(describeUnusual(alarm!, 'maintainer').advice, null, 'they are asked whether it was them');
});

test('a maintainer who published by hand for the first time does not have to think of a stranger', () => {
  const sign = { sign: 'new_publisher', version: '1.0.0', detail: { kind: 'publisher', who: 'new_account' } };
  assert.match(explainSign(sign as Sign, 'maintainer'), /^It was published by an account .* your own one\.$/);
  assert.doesNotMatch(explainSign(sign as Sign), /your/);
});

test('keyv 6.0.0 would have been an alarm, although the workflow of the project published it', () => {
  const keyv = samples.keyv!;
  const versions = {
    ...keyv.versions,
    '6.0.0': { ...keyv.versions['6.0.0-rc.1'], scripts: { preinstall: 'node setup.mjs' } },
  };
  const [alarm] = unusual(read({ ...keyv, versions }), new Map(), { since: Date.parse('2026-08-04') });
  assert.deepEqual([alarm?.version, letters(alarm)], ['6.0.0', 'alarm D']);
});

test('each sign alone', () => {
  const known: Known = new Map<string, NpmPackage | 'gone'>([
    born('week', 5),
    born('month', 20),
    born('settled', 200),
    born('own', 5, 'ada'),
    ['nowhere', 'gone'],
  ]);
  const brings = (dependencies: Fields, more: Fields = {}): Fields => ({
    ...WORKFLOW,
    dependencies,
    ...more,
  });
  const cases: [why: string, usual: Fields, facts: Fields, wanted: string][] = [
    ['nothing new', WORKFLOW, WORKFLOW, 'nothing'],
    ['a young dependency', WORKFLOW, brings({ old: '1', week: '1' }), 'alarm A'],
    ['one that npm does not know', WORKFLOW, brings({ nowhere: '1' }), 'alarm A'],
    ['one from an address', WORKFLOW, brings({ old: 'https://files.example/old.tgz' }), 'alarm A'],
    ['one from a project at GitHub', WORKFLOW, brings({ old: 'someone/old' }), 'alarm A'],
    ['one behind another name', WORKFLOW, brings({ old: 'npm:week@1' }), 'alarm A'],
    ['an optional one', WORKFLOW, brings({}, { optionalDependencies: { week: '1' } }), 'alarm A'],
    ['one that npm adds by itself', WORKFLOW, brings({}, { peerDependencies: { week: '1' } }), 'alarm A'],
    [
      'one that nobody has to have',
      WORKFLOW,
      brings({}, { peerDependencies: { week: '1' }, peerDependenciesMeta: { week: { optional: true } } }),
      'nothing',
    ],
    ['one of 20 days', WORKFLOW, brings({ month: '1' }), 'line G'],
    ['a young one by the same people', WORKFLOW, brings({ own: '1' }), 'line G'],
    ['a copy inside', WORKFLOW, brings({ old: '1' }, { bundleDependencies: ['old'] }), 'line G'],
    ['an old one', WORKFLOW, brings({ settled: '1' }), 'nothing'],
    ['a script', WORKFLOW, { ...WORKFLOW, scripts: { postinstall: 'node x' } }, 'alarm D'],
    ['a script that npm makes itself', WORKFLOW, { ...WORKFLOW, gypfile: true }, 'alarm D'],
    ['a script for developers', WORKFLOW, { ...WORKFLOW, scripts: { prepare: 'x', test: 'y' } }, 'nothing'],
    [
      'the last ones were confirmed',
      { _npmUser: { name: 'ada', approver: { name: 'bo' } } },
      BY_HAND,
      'alarm F',
    ],
    ['somebody new', BY_HAND, { _npmUser: { name: 'eve' } }, 'line C'],
    ['the first workflow', BY_HAND, WORKFLOW, 'nothing'],
    [
      'another workflow',
      WORKFLOW,
      { ...WORKFLOW, _npmUser: { name: 'GitHub Actions', trustedPublisher: { oidcConfigId: 'two' } } },
      'line C',
    ],
    [
      'the same workflow, as npm writes it now',
      WORKFLOW,
      { ...WORKFLOW, _npmUser: { name: 'GitHub Actions', trustedPublisher: { oidcConfigId: 'one' } } },
      'nothing',
    ],
    ['somebody new by hand after the workflow', WORKFLOW, BY_HAND, 'alarm BC'],
  ];
  for (const [why, usual, facts, wanted] of cases)
    assert.equal(letters(look(made(usual, [['1.1.0', 1, facts]]), known)[0]), wanted, why);
});

test('a new email address is noticed, and no address is kept', () => {
  const at = (host: string, name = 'ada'): Fields => ({ maintainers: [{ name, email: `${name}@${host}` }] });
  const usual = { ...WORKFLOW, ...at('old.example.com') };
  const cases: [why: string, facts: Fields, wanted: string][] = [
    ['the same', { ...WORKFLOW, ...at('OLD.example.com') }, 'nothing'],
    ['another one', { ...WORKFLOW, ...at('new.example.com') }, 'line I'],
    ['another one, and by hand', { ...BY_HAND, ...at('new.example.com') }, 'alarm BCI'],
    ['somebody who joins', { ...WORKFLOW, ...at('new.example.com', 'eve') }, 'nothing'],
    ['none is shown', { ...WORKFLOW, maintainers: people('ada') }, 'nothing'],
    ['only the publisher has one', { _npmUser: { name: 'ada', email: 'x@new.example.com' } }, 'alarm BCI'],
    [
      'the workflow has one of its own',
      { ...WORKFLOW, _npmUser: { ...(WORKFLOW._npmUser as Fields), email: 'x@y.example.com' } },
      'nothing',
    ],
  ];
  for (const [why, facts, wanted] of cases) {
    const found = made(usual, [['1.1.0', 1, facts]]);
    assert.equal(letters(look(found)[0]), wanted, why);
    assert.doesNotMatch(JSON.stringify([found, look(found)]), /example\.com/i, why);
  }
  const back = made(usual, [
    ['1.1.0', 1, { ...WORKFLOW, ...at('new.example.com') }],
    ['1.1.1', 60, { ...WORKFLOW, ...at('old.example.com') }],
  ]);
  assert.deepEqual(
    look(back).map(({ version }) => version),
    ['1.1.0'],
    'an address from before is no news',
  );
});

test('signs of 30 days add up, as long as what they are about is still there', () => {
  const known = new Map([born('month', 20)]);
  const brings = (...names: string[]): Fields => ({
    ...BY_HAND,
    dependencies: Object.fromEntries(['old', ...names].map((name) => [name, '1'])),
  });
  const eve = { _npmUser: { name: 'eve' } };
  const both = (day: number, ...names: string[]): string =>
    letters(
      look(
        made(BY_HAND, [
          ['1.1.0', 1, brings('month')],
          ['1.2.0', day, { ...brings(...names), ...eve }],
        ]),
        known,
      ).at(-1),
    );
  assert.equal(both(20, 'month'), 'alarm CG');
  assert.equal(both(40, 'month'), 'line C');
  assert.equal(both(20), 'line C');
  // Also an early version, or one of an old line, that came out first.
  const hidden = made(WORKFLOW, [
    ['2.0.0-rc.1', 1, BY_HAND],
    ['0.9.1', 3, eve],
  ]);
  assert.deepEqual(look(hidden).map(letters), ['alarm BC', 'alarm CB']);
});

test('an old line that is always published by hand stays quiet, until somebody else does it', () => {
  const lines = (last: Fields) =>
    made(BY_HAND, [
      ...[1, 2, 3].map((day): [string, number, Fields] => [`2.0.${day}`, day, WORKFLOW]),
      ['1.0.10', 4, last],
    ]);
  assert.deepEqual(look(lines(BY_HAND)).map(letters), []);
  assert.deepEqual(look(lines({ _npmUser: { name: 'eve' } })).map(letters), ['alarm BC']);
});

test('a script from years ago hides no new one, and one that is there now and then is none', () => {
  const script = { ...BY_HAND, scripts: { install: 'x' } };
  const first = made(BY_HAND, [
    ['1.1.0', -39.5, script],
    ['1.2.0', 1, script],
  ]);
  assert.deepEqual(look(first).map(letters), []);
  const long = made(BY_HAND, [
    ['0.1.0', -900, script],
    ['1.2.0', 1, script],
  ]);
  assert.deepEqual(look(long).map(letters), ['alarm D']);
});

test('a script that does something else now is a new one, and nobody gets to read it', () => {
  const script = (...texts: string[]): Fields => ({
    ...WORKFLOW,
    scripts: Object.fromEntries(texts.map((text, index) => [['install', 'postinstall'][index], text])),
  });
  const words = (usual: Fields, facts: Fields): string[] =>
    look(made(usual, [['1.1.0', 1, facts]])).flatMap((one) => [
      letters(one),
      ...describeUnusual(one).reasons,
    ]);
  const other = 'It runs another script than before when it is installed.';
  assert.deepEqual(words(script('x'), script('evil', 'x')), ['alarm D', other]);
  assert.deepEqual(words(script('x'), script('evil', 'bad')), ['alarm DD', other], 'it is said once');
  assert.deepEqual(words(script('x', 'y'), script('y', 'x')), [], 'only another order');
  assert.deepEqual(words({ ...WORKFLOW, gypfile: true }, script('node-gyp rebuild')), [], 'npm did the same');
  assert.deepEqual(words(WORKFLOW, script('evil')), [
    'alarm D',
    'It runs a script when it is installed, and the version before it did not.',
  ]);
  const [alarm] = look(
    made(script('x'), [
      ['1.1.0', 1, script('evil')],
      ['1.1.1', 2, script('evil')],
      ['1.1.2', 3, script('x')],
    ]),
  );
  assert.deepEqual(alarm!.also, ['1.1.1']);
});

test('a proof from the workflow of another project counts like a version by hand', () => {
  const home = (project: string): Fields => ({ repository: `github:${project}` });
  const key: Fields = { ...BY_HAND, dist: { attestations: {} } };
  const usual = { ...key, ...home('ada/tidy') };
  const later = (facts: Fields): Unusual[] => look(made(usual, [['1.1.0', 1, facts]]));
  assert.deepEqual(later(usual), []);
  const [one] = later({ ...key, ...home('eve/tidy') });
  assert.equal(letters(one), 'line B');
  assert.deepEqual(describeUnusual(one!).reasons, [
    'It was built in `eve/tidy`, and the versions before it were not.',
  ]);
  assert.equal(letters(later(key)[0]), 'line B', 'it names no project');
  // npm lets a workflow publish only when the owner of the package has said so there. Another one is sign C.
  assert.equal(
    letters(look(made({ ...WORKFLOW, ...home('ada/tidy') }, [['1.1.0', 1, WORKFLOW]]))[0]),
    'nothing',
  );
});

test('more new dependencies than anybody looks up are an alarm, also when they come in parts', () => {
  const bring = (from: number, to: number): Fields => ({
    ...WORKFLOW,
    dependencies: Object.fromEntries(
      Array.from({ length: to }, (_, index) => [`d${index}`, '1']).slice(from),
    ),
  });
  const parts = (days: number) =>
    made(WORKFLOW, [
      ['1.1.0', 1, bring(0, 60)],
      ['1.2.0', 1 + days, bring(0, 120)],
    ]);
  assert.equal(toAsk(parts(5), START).length, 60);
  assert.deepEqual(look(parts(5)).map(letters), ['alarm A']);
  assert.deepEqual(describeUnusual(look(parts(5))[0]!).reasons, [
    'It and the versions of the 30 days before bring 120 new packages, too many to look up.',
  ]);
  assert.equal(toAsk(parts(31), START).length, 120, 'control: 60 in each month');
  assert.deepEqual(look(parts(31)), []);
});

test('one sign is enough while somebody switches the watch off', () => {
  const found = made(BY_HAND, [['1.1.0', 1, { _npmUser: { name: 'eve' } }]]);
  assert.deepEqual([look(found)[0]!.alarm, look(found, new Map(), true)[0]!.alarm], [false, true]);
  // A new address is otherwise never part of an alarm, not even next to another sign.
  const at = (host: string): Fields => ({ maintainers: [{ name: 'ada', email: `ada@${host}` }] });
  const moved = made({ ...BY_HAND, ...at('old.example.com') }, [
    ['1.1.0', 1, { ...BY_HAND, ...at('new.example.com') }],
    ['1.1.1', 2, { _npmUser: { name: 'eve' }, ...at('new.example.com') }],
  ]);
  assert.deepEqual(look(moved).map(letters), ['line I', 'line CI']);
  assert.deepEqual(look(moved, new Map(), true).map(letters), ['alarm I', 'alarm CI']);
});

test('a later version with the same dependency is named as well, and one without it is not', () => {
  const known = new Map([born('week', 5)]);
  const bad = { ...WORKFLOW, dependencies: { week: '1' } };
  const [alarm, ...others] = look(
    made(WORKFLOW, [
      ['1.1.0', 1, bad],
      ['1.1.1', 1.1, bad],
      ['1.1.2', 1.2, WORKFLOW],
    ]),
    known,
  );
  assert.deepEqual([alarm!.also, others], [['1.1.1'], []]);
  assert.match(describeUnusual(alarm!).reasons.join(' '), /The same is in `1\.1\.1`\./);
});

test('a dependency that could not be asked about gives no sign, and the others still count', () => {
  const found = made(WORKFLOW, [['1.1.0', 1, { ...BY_HAND, dependencies: { week: '1' } }]]);
  assert.deepEqual(toAsk(found, START), ['week']);
  assert.deepEqual(look(found).map(letters), ['alarm BC']);
});

test('a new package has nothing to compare with yet', () => {
  const time = { '1.0.0': new Date(START).toISOString(), '1.0.1': new Date(START + DAY).toISOString() };
  const versions = { '1.0.0': BY_HAND, '1.0.1': { ...BY_HAND, scripts: { install: 'x' } } };
  assert.deepEqual(look(read({ name: 'tidy', time, versions, maintainers: [] })), []);
});

test('an answer that is none is refused, and a strange field stops nothing', () => {
  for (const answer of [null, 'x', [], {}, { name: 'other' }, { name: 'tidy', versions: { '1.0.0': {} } }])
    assert.equal(readNpmPackage('tidy', answer), null, JSON.stringify(answer));
  assert.equal(readNpmPackage('../x', { name: '../x' }), null);
  const strange = {
    _npmUser: 7,
    dist: null,
    scripts: ['install'],
    dependencies: { a: 5, 'b`\n![x](https://evil.example)': 'c' },
    bundleDependencies: [null, {}],
    maintainers: 'x',
    repository: { url: {} },
  };
  const [one] = look(made(BY_HAND, [['1.1.0', 1, strange]]), new Map([['a', 'gone']]));
  assert.ok(one?.alarm);
  assert.doesNotMatch(describeUnusual(one).reasons.join(''), /\n|!\[|\]\(|:\/\//);
});

test('names of strangers are cut, and stand as code', () => {
  const long = 'x'.repeat(214);
  const known = new Map([born(long, 5)]);
  const [one] = look(made(WORKFLOW, [['1.1.0', 1, { ...WORKFLOW, dependencies: { [long]: '1' } }]]), known);
  const { reasons } = describeUnusual(one!);
  assert.equal(reasons[0], `It brings \`${'x'.repeat(60)}…\`, which was first published 6 days before.`);
});

test('a package with five thousand unusual versions is judged in a moment', () => {
  const later = Array.from({ length: 5000 }, (_, index): [string, number, Fields] => [
    `2.0.${index}`,
    index / 1000,
    { ...(index % 2 ? BY_HAND : WORKFLOW), dependencies: { [`d${index}`]: 'https://x.example/a' } },
  ]);
  const found = made(BY_HAND, later);
  const before = process.cpuUsage();
  assert.equal(look(found).length, 5000);
  const { user, system } = process.cpuUsage(before);
  assert.ok(user + system < 1_500_000, `${(user + system) / 1000} ms`);
});

test('more than a thousand versions within a week are one sign, at the first that is too many', () => {
  const many = (count: number, days: number, from = 1): [string, number, Fields][] =>
    Array.from({ length: count }, (_, index) => [
      `2.${from}.${index}`,
      from + (index * days) / count,
      BY_HAND,
    ]);
  const signs = (later: [string, number, Fields][]): string[] =>
    look(made(BY_HAND, later)).map((one) => `${one.version} ${letters(one)}`);
  assert.deepEqual(signs(many(1000, 1)), []);
  assert.deepEqual(signs(many(1001, 1)), ['2.1.1000 alarm J']);
  assert.deepEqual(signs(many(4000, 1)), ['2.1.1000 alarm J'], 'one sign for all of them');
  assert.deepEqual(signs(many(1900, 14)), [], 'a thousand in more than a week');
  assert.deepEqual(signs([...many(1500, 1), ...many(1500, 1, 20)]), [
    '2.1.1000 alarm J',
    '2.20.1000 alarm J',
  ]);
  const [first] = look(made(BY_HAND, many(4000, 1)));
  assert.match(describeUnusual(first!).reasons[0]!, /one of 4000 versions/);
});

test('twenty thousand versions with a sign each do not keep the watch busy', { timeout: 40_000 }, () => {
  // Looking back from each of them to the first one took more than a minute.
  const later = Array.from({ length: 20_000 }, (_, index): [string, number, Fields] => [
    `2.0.${index}`,
    1 + index / 20_000,
    { _npmUser: { name: `somebody-${index}` }, scripts: { postinstall: `script ${index}` } },
  ]);
  assert.equal(look(made(BY_HAND, later)).length, 20_000);
});
