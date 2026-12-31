import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  asCode,
  describeGaps,
  describeMore,
  describeMove,
  describeNothing,
  describeNotYet,
  describeOff,
  emergency,
  type Gaps,
  howToAvoid,
} from '../../src/watch/index.ts';

/** Dates are written by the clock of the computer, and these tests name days. */
process.env.TZ = 'UTC';

test('the emergency page keeps its order, and each address leads to GitHub or npm', () => {
  const steps = emergency({ owner: 'axios', name: 'axios' }, ['axios', '@axios/more']);
  assert.deepEqual(
    steps.map(({ title }) => title),
    [
      'Use another device',
      'Your email account',
      'Stop the bad version',
      'Tell people now, in one sentence',
      'Lock them out',
      'Change the secrets',
      'Look at what changed',
      'If somebody pays for the software',
    ],
  );
  const addresses = steps.flatMap(({ links }) => links.map(({ address }) => address));
  for (const address of addresses) {
    assert.match(address, /^https:\/\/(?:github\.com|www\.npmjs\.com)\/[\w./@-]+$/);
    assert.ok(address.length <= 70, `${address} is too long to be typed`);
  }
  assert.ok(steps[2]!.commands.includes('npm dist-tag add axios@GOOD latest'));
  assert.match(steps[2]!.lines.join(' '), /your other packages: @axios\/more\./);
  assert.match(JSON.stringify(emergency()), /github\.com\/OWNER\/PROJECT\/activity.*/);
});

test('whoever published it themselves learns how to avoid the warning, where that is possible', () => {
  assert.deepEqual(howToAvoid(['new_publisher', 'other_dependency']), []);
  const [others, how] = howToAvoid(['by_hand', 'new_publisher', 'young_dependency']);
  assert.match(others!, /on this computer only/);
  assert.match(how!, /the next time: Publish every version through .* Wait 7 days before/);
});

test('a name is code, and cannot leave it', () => {
  assert.equal(asCode('a`b\n](https://x)\u202e'), '`abhttps//x`');
});

const PROJECT = { owner: 'acme', name: 'queue' };
const day = (number: number): number => Date.UTC(2026, 2, number, 12);

test('whoever watches a project hears where it went, and why nothing is said about it', () => {
  assert.equal(
    describeMove(PROJECT, { owner: 'acme', name: 'line' }),
    'The project `acme/queue` is at `acme/line` now. The watch goes on there.',
  );
  assert.match(
    describeOff(PROJECT, 'maintainer'),
    /^The watch for `acme\/queue` is off.*You switch it on in your/,
  );
  assert.match(
    describeOff(PROJECT, 'other'),
    /^The maintainers of `acme\/queue` have not switched the watch on/,
  );
  assert.match(
    describeNothing(PROJECT),
    /`acme\/queue` is on, but this computer found no package of it at npm/,
  );
  assert.match(describeNotYet(PROJECT), /has not looked at `acme\/queue` yet, so nothing is known/);
});

test('many alarms are one sentence', () => {
  assert.match(
    describeMore('queue', 1),
    /^1 more version of `queue` looks unusual\. Wait with every version/,
  );
  assert.match(describeMore('queue', 7), /^7 more versions of `queue` look unusual\./);
});

test('what this computer could not see is named, each with its day', () => {
  const gaps = (some: Partial<Gaps>): string[] =>
    describeGaps(PROJECT, { looked: null, github: null, npm: [], packages: null, ...some });
  assert.deepEqual(gaps({}), []);
  assert.match(gaps({ looked: day(3) }).join(), /not looked at `acme\/queue` since 3 March\./);
  assert.match(gaps({ github: day(4) }).join(), /^GitHub has given .* about `acme\/queue` since 4 March\./);
  assert.match(gaps({ packages: day(5) }).join(), /knows its packages only since 5 March\./);

  const own = (name: string, since: number) => ({ name, brought_by: null, since });
  const alone = gaps({ npm: [own('queue', day(6))] });
  assert.match(alone.join(), /^This computer could not look at `queue` at npm since 6 March\./);
  // The oldest one is named, and the others are counted.
  const [mine, brought, ...rest] = gaps({
    npm: [
      own('queue', day(8)),
      own('line', day(7)),
      own('row', day(9)),
      { name: 'left', brought_by: 'queue', since: day(10) },
      { name: 'pad', brought_by: 'line', since: day(2) },
    ],
  });
  assert.match(mine!, /look at `line` and 2 other packages at npm since 7 March\./);
  assert.match(
    brought!,
    /^A version of `line` brings `pad` and 1 other package, and .* since 2 March\. Wait with/,
  );
  assert.deepEqual(rest, []);
});
