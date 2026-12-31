import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { describeUnusual, readListed, readNpmPackage, toLookUp, unusual } from '../../src/watch/index.ts';

const samples = JSON.parse(readFileSync(new URL('./samples.json', import.meta.url), 'utf8'));
const DAY = 86_400_000;

/** Two of 38 entries that npm gave for axios on 2026-12-28. */
const ANSWER = {
  axios: [
    {
      url: 'https://github.com/advisories/GHSA-777c-7fjr-54vf',
      vulnerable_versions: '>=1.7.0 <1.16.0',
      cwe: ['CWE-770'],
    },
    {
      url: 'https://github.com/advisories/GHSA-fw8c-xr5c-95f9',
      vulnerable_versions: '=1.14.1',
      cwe: ['CWE-506'],
    },
  ],
};
const entry = (vulnerable_versions: string, url = 'https://github.com/advisories/GHSA-fw8c-xr5c-95f9') => ({
  tidy: [{ url, vulnerable_versions, cwe: ['CWE-94', 'CWE-506'] }],
});
const named = (range: string, ...versions: string[]): string[] => [
  ...readListed('tidy', versions, entry(range)).keys(),
];

test('only malicious versions are taken from the list, and ordinary mistakes are not', () => {
  assert.deepEqual(
    [...readListed('axios', ['1.14.0', '1.14.1', '1.15.0'], ANSWER)],
    [['1.14.1', 'https://github.com/advisories/GHSA-fw8c-xr5c-95f9']],
  );
});

test('each form of range that the list uses is read, and one that cannot be read names nothing', () => {
  assert.deepEqual(named('>=0', '1.0.0', '0.0.1-beta'), ['1.0.0', '0.0.1-beta']);
  assert.deepEqual(named('>=4.1.1 <=4.1.2', '4.1.0', '4.1.1', '4.1.2', '4.1.10'), ['4.1.1', '4.1.2']);
  assert.deepEqual(named('>= 10.1.1, < 10.1.3', '10.1.2', '10.1.3', '9.9.9'), ['10.1.2']);
  assert.deepEqual(named('=1.0.0-win32-x64', '1.0.0', '1.0.0-win32-x64'), ['1.0.0-win32-x64']);
  assert.deepEqual(named('=1.0.0 || =2.0.0', '1.0.0', '1.5.0', '2.0.0'), ['1.0.0', '2.0.0']);
  assert.deepEqual(
    named('<2.0.0-beta.10', '2.0.0', '2.0.0-beta.2', '2.0.0-beta.11', '2.0.0-beta', '2.0.0-rc'),
    ['2.0.0-beta.2', '2.0.0-beta'],
  );
  for (const range of ['', '||', '^1.0.0', 'undefined', '>=', '<', '>= 1 || ~2'])
    assert.deepEqual(named(range, '0.1.0', '0.2.0'), [], range);
});

test('with a single version there is nothing to find out, whatever the range says', () => {
  assert.deepEqual(named('^1.0.0', '1.2.0'), ['1.2.0']);
});

test('an answer that is none names nothing, and a strange address is not followed', () => {
  for (const answer of [null, undefined, 'no', [], {}, { tidy: {} }, { tidy: [null, 1, { cwe: 'CWE-506' }] }])
    assert.equal(readListed('tidy', ['1.0.0'], answer).size, 0);
  const [link] = readListed(
    'tidy',
    ['1.0.0'],
    entry('>=0', 'https://evil.example/GHSA-fw8c-xr5c-95f9'),
  ).values();
  assert.equal(link, 'https://github.com/advisories?query=type%3Amalware%20tidy');
});

test('a version on the list is an alarm in plain words, also after npm has removed it', () => {
  const { axios } = samples;
  // The sample is from after the attack. The first one is constructed: as npm answered before it removed the version.
  const before = { ...axios.versions, '1.14.1': axios.versions['1.14.0'] };
  const since = Date.parse(axios.time['1.14.1']) - DAY;
  for (const versions of [before, axios.versions]) {
    const found = readNpmPackage('axios', { ...axios, versions });
    assert.ok(found);
    const asked = toLookUp(found, since);
    assert.ok(asked.includes('1.14.1'));
    const all = unusual(found, new Map(), { since, listed: readListed('axios', asked, ANSWER) });
    const one = all.find(({ version }) => version === '1.14.1');
    assert.ok(one?.alarm);
    assert.equal(one.gone, versions !== before);
    const { title, advice, link } = describeUnusual(one);
    assert.equal(title, "`axios` `1.14.1` is on GitHub's list of malicious versions.");
    assert.match(advice ?? '', versions === before ? /^Do not install it\./ : /^npm has removed it\./);
    assert.equal(link, 'https://github.com/advisories/GHSA-fw8c-xr5c-95f9');
    assert.equal(all.filter(({ version }) => version === '1.14.1').length, 1);
  }
});

test('a version that gets on the list days after the last look is still named, with its other signs', () => {
  const { axios } = samples;
  const versions = {
    ...axios.versions,
    '1.14.1': { ...axios.versions['1.14.0'], scripts: { postinstall: 'node x' } },
  };
  const found = readNpmPackage('axios', { ...axios, versions });
  assert.ok(found);
  const cameOut = Date.parse(axios.time['1.14.1']);
  const at = (days: number, listed: boolean): string[] => {
    const since = cameOut + days * DAY;
    const asked = toLookUp(found, since);
    return unusual(found, new Map(), { since, listed: readListed('axios', asked, listed ? ANSWER : {}) })
      .filter(({ version }) => version === '1.14.1')
      .flatMap(({ signs }) => signs.map(({ sign }) => sign));
  };
  assert.deepEqual(at(-1, false), ['new_script'], 'at the first look nobody has reported it');
  assert.deepEqual(at(2, false), [], 'control: it is no news');
  assert.deepEqual(at(2, true), ['listed', 'new_script']);
  assert.deepEqual(at(31, true), []);
});

test('the list also counts for a new package, and says nothing about the versions after', () => {
  const day = (number: number): string => new Date(Date.UTC(2026, 5, number)).toISOString();
  const found = readNpmPackage('tidy', {
    name: 'tidy',
    time: { '1.0.0': day(1), '1.0.1': day(2), '1.0.2': day(3) },
    versions: { '1.0.0': {}, '1.0.1': {}, '1.0.2': {} },
  });
  assert.ok(found);
  const listed = readListed('tidy', ['1.0.0', '1.0.1', '1.0.2'], entry('=1.0.1'));
  const all = unusual(found, new Map(), { since: 0, stricter: true, listed });
  assert.deepEqual(
    all.map(({ version }) => version),
    ['1.0.1'],
  );
});

test('the other ranges of npm are read as npm reads them, also when several versions are asked', () => {
  const all = [
    '0.0.2',
    '0.0.3',
    '0.2.0',
    '0.2.9',
    '0.3.0',
    '1.0.0',
    '1.2.0',
    '1.2.9',
    '1.3.0',
    '1.9.9',
    '2.0.0',
    '2.1.0',
    '3.0.0-beta',
  ];
  const from = (first: string, last: string): string[] =>
    all.slice(all.indexOf(first), all.indexOf(last) + 1);
  const cases: [string, string[]][] = [
    ['^1.2.0', from('1.2.0', '1.9.9')],
    ['^0.2.0', from('0.2.0', '0.2.9')],
    ['^0.0.3', ['0.0.3']],
    ['^0.x', from('0.0.2', '0.3.0')],
    ['^ 1.2', from('1.2.0', '1.9.9')],
    ['~1.2.0', from('1.2.0', '1.2.9')],
    ['~> 1.2', from('1.2.0', '1.2.9')],
    ['~2', from('2.0.0', '2.1.0')],
    ['*', all],
    ['x', all],
    ['1.x', from('1.0.0', '1.9.9')],
    ['1.2.X', from('1.2.0', '1.2.9')],
    ['=1.2', from('1.2.0', '1.2.9')],
    ['>1.2', from('1.3.0', '3.0.0-beta')],
    ['<=1.2', from('0.0.2', '1.2.9')],
    ['<1.2', from('0.0.2', '1.0.0')],
    ['1.0.0 - 2.0.0', from('1.0.0', '2.0.0')],
    ['1.2 - 1', from('1.2.0', '1.9.9')],
    ['~0.2.0 || ^2.0.0', [...from('0.2.0', '0.2.9'), ...from('2.0.0', '2.1.0')]],
    ['>=1.0.0 ^1.2.0 <1.3.0', from('1.2.0', '1.2.9')],
    ['^v1.2.0', from('1.2.0', '1.9.9')],
  ];
  for (const [range, expected] of cases) assert.deepEqual(named(range, ...all), expected, range);
  for (const range of ['^', '~', '1.x.y', '1.2.3.4', '>*', '<x', '- 1.0.0', '1.0.0 -'])
    assert.deepEqual(named(range, '0.1.0', '1.0.0'), [], range);
});
