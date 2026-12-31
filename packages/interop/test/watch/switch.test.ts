import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Answer,
  describeSwitch,
  type Look,
  type PolicyFile,
  type Remembered,
  watchState,
} from '../../src/watch/index.ts';

/** Dates are written by the clock of the computer, and these tests name days. */
process.env.TZ = 'UTC';

/** GitHub is played by the test: what the file said after each push, with the time that GitHub gives. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.parse('2026-03-03T12:00:00Z');
const day = (count: number): number => START + count * DAY;
const ON = 'watch: true\n';
const OFF = 'schema: x\n';
const PROJECT = { id: 7, owner: 'axios', name: 'axios' };

class Project {
  readonly states: { at: number; text: string | null }[];
  asked = 0;
  answers = true;
  facts: Look['project'] = PROJECT;

  /** `states`: the days and what the file says from then on. The first one is the oldest. */
  constructor(...states: [day: number, text: string | null][]) {
    this.states = states.map(([at, text]) => ({ at: day(at), text }));
  }

  look(now: number, before: Remembered | null): Exclude<Answer, { ask: unknown }> {
    const past = this.states.filter(({ at }) => at <= now);
    const look: Look = {
      now,
      project: this.answers ? this.facts : null,
      file: this.answers ? { text: past.at(-1)!.text } : null,
    };
    const older = new Map<string, PolicyFile | null>();
    for (let round = 0; round < 12; round++) {
      const answer = watchState({ ...look, older }, before);
      if (!('ask' in answer)) return answer;
      if (answer.ask === 'pushes') {
        const list = past.slice(1).map(({ at }, index) => ({ at, before: String(index) }));
        look.pushes = { list: list.filter(({ at }) => at > now - 14 * DAY), complete: true };
        continue;
      }
      this.asked += answer.ask.length;
      for (const commit of answer.ask) older.set(commit, { text: past[Number(commit)]!.text });
    }
    assert.fail('it never stops asking');
  }
}

/** What one computer sees that looks at these days. */
function follow(project: Project, days: number[]): Exclude<Answer, { ask: unknown }>[] {
  let remember: Remembered | null = null;
  return days.map((at) => {
    const answer = project.look(day(at), remember);
    // It is kept in a file between two looks.
    remember = answer.remember && JSON.parse(JSON.stringify(answer.remember));
    return answer;
  });
}
const states = (project: Project, days: number[]): string[] =>
  follow(project, days).map(({ state }) => state.state);

test('switching it off takes 14 days, by the time of GitHub', () => {
  const project = new Project([-100, ON], [0, OFF]);
  assert.deepEqual(states(project, [-1, 0.1, 13.9, 14, 40]), ['on', 'ending', 'ending', 'ended', 'ended']);
  const [answer] = follow(project, [5]);
  assert.deepEqual(answer!.state, {
    state: 'ending',
    until: day(14),
    tell: true,
    unrest: { times: 1, since: day(0) },
  });
});

test('a computer that never looked before sees the same, and one that was off for months shows nothing old', () => {
  for (const text of [OFF, null, 'watch: false\n', 'watch: "true"\n']) {
    const project = new Project([-100, ON], [0, text]);
    assert.deepEqual([states(project, [13]), states(project, [15])], [['ending'], ['off']], String(text));
    assert.deepEqual(states(project, [-50, 60]), ['on', 'ended'], 'it only asks whether to go on');
  }
  assert.deepEqual(states(new Project([-100, OFF], [1, OFF]), [2]), ['off'], 'it was never on');
});

test('what breaks the rest of the file, and a silent GitHub, switch nothing off', () => {
  const broken = new Project([-100, ON], [0, 'watch: true\nschema: [\n']);
  assert.deepEqual(states(broken, [1]), ['on']);
  const silent = new Project([-100, ON], [0, OFF]);
  const [before] = follow(silent, [-1]);
  silent.answers = false;
  assert.equal(silent.look(day(3), before!.remember).state.state, 'on');
  assert.equal(silent.look(day(3), null).state.state, 'unknown');
  const look: Look = { now: day(3), project: PROJECT, file: { text: OFF } };
  for (const unanswered of [
    { pushes: null },
    { pushes: { list: [{ at: day(1), before: 'a' }], complete: true }, older: new Map([['a', null]]) },
  ]) {
    const answer = watchState({ ...look, ...unanswered }, before!.remember);
    assert.ok('state' in answer && answer.state.state === 'on');
  }
});

test('when the list of GitHub knows of nothing, but this computer saw the line, the watch goes on', () => {
  const project = new Project([-100, ON]);
  const [before] = follow(project, [-1]);
  // Such as another main branch, to which nobody has pushed for a year.
  const other = new Project([-400, OFF]);
  const now = other.look(day(0), before!.remember);
  assert.ok(now.state.state === 'ending' && now.state.until === day(14));
  assert.equal(other.look(day(13), now.remember).state.state, 'ending');
});

test('others hear of it after a day, the maintainers at once', () => {
  const [early, late] = follow(new Project([-100, ON], [0, OFF]), [0.9, 1.1]);
  const say = (answer: typeof early, reader: 'maintainer' | 'other'): string | null =>
    describeSwitch(answer!.state, PROJECT, reader)?.text ?? null;
  const asks = (answer: typeof early, reader: 'maintainer' | 'other'): boolean | undefined =>
    describeSwitch(answer!.state, PROJECT, reader)?.ask;
  assert.equal(
    say(early, 'maintainer'),
    'CRITICAL: somebody switched off the watch for `axios/axios` on 3 March. It stays on until 17 March. If that was not you, your account may have been taken over.',
  );
  assert.equal(say(early, 'other'), null);
  assert.equal(
    say(late, 'other'),
    'The watch for `axios/axios` ends on 17 March. Until then one unusual sign is enough for an alarm.',
  );
  const corrected = follow(new Project([-100, ON], [0, OFF], [0.5, ON]), [0.4, 2]).at(-1)!;
  assert.ok(corrected.state.state === 'on' && corrected.state.stricter);
  assert.equal(say(corrected, 'other'), null, 'a mistake frightens nobody');
  assert.match(say(corrected, 'maintainer')!, /is on again\. It was switched off 1 time since 3 March/);
  // Only a maintainer can say whether it was them.
  assert.deepEqual([asks(early, 'maintainer'), asks(corrected, 'maintainer')], [true, true]);
  assert.equal(asks(late, 'other'), false);
});

test('switching off and on again and again gives one notice, and the 14 days begin with the last time', () => {
  const flips = Array.from({ length: 8 }, (_, index): [number, string] => [index, index % 2 ? ON : OFF]);
  const project = new Project([-100, ON], ...flips, [8, OFF]);
  for (const days of [[9], [-1, 0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 9]]) {
    const { state } = follow(project, days).at(-1)!;
    assert.ok(state.state === 'ending');
    assert.equal(state.unrest.times, 5);
    assert.ok(state.until >= day(22) && state.until <= day(23), String(state.until));
    assert.match(
      describeSwitch(state, PROJECT, 'other')!.text,
      /It was switched off 5 times since 3 March\./,
    );
  }
  const back = follow(new Project([-100, ON], [0, OFF], [1, ON]), [0.5, 1.1, 14.9, 15.6]);
  assert.deepEqual(
    back.map(({ state }) => state.state === 'on' && state.stricter),
    [false, true, true, false],
  );
});

/** 70 pushes on each day, and with one of them the line goes. */
const busy = (removed: number): Project =>
  new Project(
    [-100, ON],
    ...Array.from({ length: 900 }, (_, index): [number, string] => [index / 70, index < removed ? ON : OFF]),
  );

test('a project with very many pushes ends its watch too late, and never too soon', () => {
  for (const [removed, asked, ends] of [
    [890, 30, 890],
    [700, 240, 700],
    // Nobody reads more than 300. It went before that, so the first one that nobody read counts.
    [500, 301, 599],
  ] as const) {
    const project = busy(removed);
    const { state } = follow(project, [13]).at(-1)!;
    assert.ok(state.state === 'ending');
    assert.equal(state.until, day(ends / 70 + 14), String(removed));
    assert.equal(project.asked, asked, String(removed));
  }
  const never = busy(0);
  never.states[0]!.text = OFF;
  assert.deepEqual([states(never, [13]), never.asked], [['off'], 301], 'nobody ever watched it');
});

test('a computer that looks every day reads only the pushes since the last look', () => {
  const project = busy(890);
  const { state } = follow(project, [12.6, 12.8]).at(-1)!;
  assert.ok(state.state === 'ending' && state.until === day(890 / 70 + 14));
  assert.ok(project.asked < 15, String(project.asked));
});

test('nobody can give the end an earlier day than the last look', () => {
  // The main branch is now another one, on which somebody took the line out 13 days before.
  const project = new Project([-100, ON]);
  const [before] = follow(project, [0]);
  const other = new Project([-100, ON], [-13, OFF]);
  const { state } = other.look(day(0.1), before!.remember);
  assert.ok(state.state === 'ending' && state.until === day(14.1));
});

test('a project that moved is no reason to worry, and one with its old name is', () => {
  const project = new Project([-100, ON]);
  const [before] = follow(project, [0]);
  project.facts = { ...PROJECT, owner: 'new-home' };
  const moved = project.look(day(1), before!.remember);
  assert.deepEqual([moved.state.state, moved.moved], ['on', { new_owner: true }]);
  assert.equal(project.look(day(2), moved.remember).moved, null, 'it is said once');
  project.facts = { ...PROJECT, id: 8 };
  const another = project.look(day(1), before!.remember);
  assert.ok(another.state.state === 'lost' && another.state.until === day(15));
  assert.match(
    describeSwitch(another.state, PROJECT, 'other')!.text,
    /^CRITICAL: .* is not the project that you watched/,
  );
});

test('a project that disappears is not called switched off, and stays watched for 14 days', () => {
  const project = new Project([-100, ON]);
  const [before] = follow(project, [-1]);
  project.facts = 'gone';
  let remember = before!.remember;
  const seen = [0, 0.5, 1.5, 13, 14.5].map((at) => {
    const answer = project.look(day(at), remember);
    remember = answer.remember;
    return answer.state.state;
  });
  assert.deepEqual(seen, ['on', 'on', 'lost', 'lost', 'ended']);
  assert.equal(project.look(day(0), null).state.state, 'unknown');
  const again = project.look(day(3), before!.remember);
  project.facts = PROJECT;
  assert.equal(project.look(day(4), again.remember).state.state, 'on');
});
