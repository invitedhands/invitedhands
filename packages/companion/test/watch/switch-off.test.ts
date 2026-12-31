import assert from 'node:assert/strict';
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
} from './internet.ts';

/** Whoever took over a project switches the watch off first. The rules are in `interop`, here they meet GitHub. */

const TIDY = { owner: 'org', name: 'tidy' };
const FILES: Files = { [POLICY]: ON, 'package.json': manifest('tidy') };

function world(): { internet: Internet; project: MadeUpProject } {
  const internet = new Internet();
  const project = internet.project(TIDY, FILES);
  internet.usual('tidy', 'org/tidy');
  return { internet, project };
}
async function watching(role: 'helps' | 'maintains' = 'maintains') {
  const { internet, project } = world();
  const computer = new Computer(internet, { [role]: [TIDY] });
  assert.equal((await computer.one()).state, 'on');
  internet.now += HOUR;
  return { internet, project, computer };
}

test('the maintainer hears of it at once, everybody else after a day, and it goes on for 14 days', async () => {
  const { internet, project } = world();
  const [maintainer, other] = [{ maintains: [TIDY] }, { helps: [TIDY] }].map(
    (role) => new Computer(internet, role),
  );
  await Promise.all([maintainer!.look(), other!.look()]);
  internet.now += HOUR;
  project.change({ [POLICY]: 'watch: false\n' }, internet.now);

  const [critical, quiet] = [await maintainer!.one(), await other!.one()];
  assert.match(
    critical.urgent[0]!.text,
    /^CRITICAL: somebody switched off the watch for `org\/tidy` on 3 March/,
  );
  assert.deepEqual([quiet.state, quiet.urgent, quiet.said], ['ending', [], []]);
  internet.now += DAY;
  assert.match((await other!.one()).said[0]!, /^The watch for `org\/tidy` ends on 17 March\./);

  internet.publish('tidy', '1.0.6', { by: 'newcomer', home: 'org/tidy' });
  assert.equal((await other!.one()).alarms.length, 0, 'not due yet');
  internet.now += HOUR;
  assert.equal((await other!.one()).alarms.length, 1, 'one sign of any kind is enough now');

  internet.now += 13 * DAY;
  const ended = await other!.one();
  assert.deepEqual([ended.state, ended.ask_to_go_on, ended.alarms], ['ended', true, []]);
  assert.deepEqual(other!.store.load().projects[0]!.at_npm, [], 'nothing more is kept');
});

test('putting the line back and taking it out again within an hour begins the 14 days again', async () => {
  const { internet, project, computer } = await watching();
  project.change({ [POLICY]: null }, internet.now);
  assert.match((await computer.one()).urgent[0]!.text, /until 17 March/);
  internet.now += 13 * DAY;
  project.change({ [POLICY]: ON }, internet.now - 20 * 60_000);
  project.change({ [POLICY]: null }, internet.now - 10 * 60_000);
  assert.match(
    (await computer.one()).urgent[0]!.text,
    /stays on until 30 March\. It was switched off 2 times/,
  );
  internet.now += HOUR;
  internet.asked.length = 0;
  await computer.look();
  assert.equal(internet.asking('raw.githubusercontent.com').length, 1, 'what was read is not read again');

  // The same while this computer is switched off.
  project.change({ [POLICY]: ON }, internet.now + 10 * DAY);
  project.change({ [POLICY]: null }, internet.now + 11 * DAY);
  internet.now += 15 * DAY;
  assert.equal((await computer.one()).state, 'ending');
});

test('a person can go on watching alone, and is asked once', async () => {
  for (const yes of [true, false]) {
    const { internet, project, computer } = await watching('helps');
    project.change({ [POLICY]: null }, internet.now);
    await computer.look();
    internet.now += 15 * DAY;
    assert.ok((await computer.one()).ask_to_go_on);
    computer.store.goOn(TIDY, yes);
    internet.now += DAY;
    internet.publish('tidy', '1.0.6', {
      ...{ scripts: { postinstall: 'node x.js' }, home: 'org/tidy' },
    });
    const after = await computer.one();
    assert.deepEqual([after.ask_to_go_on, after.said, after.alarms.length], [false, [], yes ? 1 : 0]);

    project.change({ [POLICY]: ON }, internet.now);
    internet.now += DAY;
    assert.equal((await computer.one()).state, 'on');
    project.change({ [POLICY]: null }, internet.now);
    internet.now += HOUR;
    await computer.look();
    internet.now += 15 * DAY;
    assert.ok((await computer.one()).ask_to_go_on, 'after the next end it is another question');
  }
});

test('every way of changing the main branch counts, with the time that GitHub gives it', async () => {
  const kinds = ['push', 'force_push', 'pr_merge', 'merge_queue_merge', 'something_new'];
  for (const kind of kinds) {
    const { internet, project } = world();
    project.change({ [POLICY]: 'watch: false\n' }, START - 3 * DAY, kind);
    project.change({ 'README.md': 'x' }, START - 2 * DAY);
    // This computer sees the project for the first time.
    const { state, urgent } = await new Computer(internet, { maintains: [TIDY] }).one();
    assert.equal(state, 'ending', kind);
    assert.match(urgent[0]!.text, /on 28 February\. It stays on until 14 March\./, kind);
  }
});

test('taking the branch away and making a new one is no way around it', async () => {
  const { internet, project } = world();
  project.push({ 'package.json': manifest('tidy') }, START - 3 * DAY, 'branch_deletion');
  const { state, urgent } = await new Computer(internet, { maintains: [TIDY] }).one();
  assert.equal(state, 'ending');
  assert.match(urgent[0]!.text, /on 28 February/);
});

test('a policy that is no text, or far too large, is not the same as no answer', async () => {
  for (const strange of [new Uint8Array([0xff, 0xfe, 0x00]), 'x'.repeat(2 * 1024 * 1024)]) {
    const { internet, project, computer } = await watching();
    project.change({ [POLICY]: strange }, internet.now);
    internet.now += HOUR;
    project.change({ [POLICY]: null }, internet.now);
    const { state, urgent } = await computer.one();
    assert.equal(state, 'ending');
    assert.match(urgent[0]!.text, /^CRITICAL/);
  }
});

test('no answer never counts as switched off, and is said after a day', async () => {
  const { internet, project, computer } = await watching();
  project.change({ [POLICY]: null }, internet.now);
  for (const down of [
    ['api.github.com'],
    ['raw.githubusercontent.com'],
    ['/repos/org/tidy/activity'],
    ['/repos/org/tidy/commits/HEAD'],
  ]) {
    internet.down.clear();
    for (const host of down) internet.down.add(host);
    const { state, urgent, said } = await computer.one();
    assert.deepEqual([state, urgent], ['on', []], down[0]);
    assert.equal(said.length, internet.now - START > 25 * HOUR ? 1 : 0);
    internet.now += 9 * HOUR;
  }
  const { said } = await computer.one();
  assert.match(
    said[0]!,
    /^GitHub has given this computer no usable answer about `org\/tidy` since 3 March\./,
  );
  internet.down.clear();
  internet.now += HOUR;
  const { state, said: after } = await computer.one();
  assert.deepEqual([state, after], ['ending', []]);
});

test('a first look that GitHub answers only in part is said after a day', async () => {
  const { internet } = world();
  const computer = new Computer(internet, { helps: [TIDY] });
  internet.down.add('/repos/org/tidy/activity');
  assert.deepEqual((await computer.one()).said, []);
  internet.now += DAY;
  assert.match((await computer.one()).said[0]!, /^GitHub has given this computer no usable answer/);
});

test('npm that gives no answer is said after a day as well', async () => {
  for (const role of ['maintains', 'helps'] as const) {
    const { internet } = world();
    internet.down.add('registry.npmjs.org');
    const computer = new Computer(internet, { [role]: [TIDY] });
    assert.deepEqual((await computer.one()).said, []);
    internet.now += DAY;
    assert.match(
      (await computer.one()).said[0]!,
      /^This computer could not look at `tidy` at npm since 3 March\. Until it can/,
    );
    internet.down.clear();
    internet.now += HOUR;
    assert.deepEqual((await computer.one()).said, []);
  }
});

test('the watch follows a project to its new name', async () => {
  const { internet, project, computer } = await watching();
  internet.moved.set('org/tidy', project.id);
  Object.assign(project, { owner: 'neworg', name: 'tidier' });
  const moved = await computer.one();
  assert.deepEqual([moved.state, moved.urgent], ['on', []]);
  assert.deepEqual(moved.said, [
    'The project `org/tidy` is at `neworg/tidier` now. The watch goes on there.',
  ]);
  assert.ok(moved.maintainer, 'the person still knows it by the old name');

  internet.now += HOUR;
  internet.asked.length = 0;
  internet.publish('plain', '1.0.0', { by: 'mallory' });
  internet.publish('tidy', '1.0.6', { brings: ['plain'], home: 'neworg/tidier' });
  assert.equal((await computer.one()).alarms.length, 1);
  assert.equal(internet.asking('api.github.com', '/repositories/').length, 0, 'the new name is known now');

  project.change({ 'more/package.json': manifest('tidy-more') }, internet.now);
  internet.usual('tidy-more', 'neworg/tidier');
  internet.publish('tidy-more', '1.0.6', { brings: ['plain'], home: 'neworg/tidier' });
  computer.maintains[0] = { owner: 'neworg', name: 'tidier' };
  internet.now += HOUR;
  const both = await computer.look();
  assert.equal(both.length, 1, 'both names are the same project');
  assert.equal(both[0]!.alarms.length, 2, 'a package that names only the new place belongs to it');
  internet.now += 14 * DAY;
  assert.deepEqual((await computer.one()).said, []);
});

test('another project under the old name is critical for everybody, and npm is still watched', async () => {
  const { internet, project, computer } = await watching('helps');
  project.visible = false;
  internet.projects.splice(0, 1);
  internet.project(TIDY, { [POLICY]: ON, 'package.json': manifest('something-else') }, 99);
  internet.publish('tidy', '1.0.6', { by: 'newcomer', home: 'org/tidy' });
  const { state, urgent, alarms } = await computer.one();
  assert.equal(state, 'lost');
  assert.match(urgent[0]!.text, /^CRITICAL: `org\/tidy` is not the project that you watched\./);
  assert.equal(alarms.length, 1);
  assert.deepEqual(
    computer.store.load().projects[0]!.packages!.map(({ name }) => name),
    ['tidy'],
  );
});

test('a project that can no longer be seen stays watched for 14 days', async () => {
  const { internet, project, computer } = await watching('helps');
  project.visible = false;
  assert.equal((await computer.one()).state, 'on', 'it can be a mistake of GitHub');
  internet.now += DAY;
  internet.publish('tidy', '1.0.6', { by: 'newcomer', home: 'org/tidy' });
  const gone = await computer.one();
  assert.match(gone.said[0]!, /can no longer be seen/);
  assert.equal(gone.alarms.length, 1);
  internet.now += 14 * DAY;
  assert.equal((await computer.one()).state, 'ended');
});

test('a project without the watch costs few questions, and is seen when it switches it on', async () => {
  const internet = new Internet();
  const project = internet.project(TIDY, { [POLICY]: 'enabled: true\n', 'package.json': manifest('tidy') });
  internet.usual('tidy', 'org/tidy');
  const computer = new Computer(internet, { helps: [TIDY] });
  assert.equal((await computer.one()).state, 'off');
  assert.equal(internet.asking('registry.npmjs.org').length, 0);
  internet.now += HOUR;
  internet.asked.length = 0;
  await computer.look();
  assert.deepEqual(internet.asked, [], 'once a day is enough');
  project.change({ [POLICY]: ON }, internet.now);
  internet.now += DAY;
  assert.equal((await computer.one()).state, 'on');
});

test('a watch that came and went between two looks is seen, also when the branch is back at the same commit', async () => {
  const internet = new Internet();
  const project = internet.project(TIDY, { 'package.json': manifest('tidy') });
  internet.usual('tidy', 'org/tidy');
  const computer = new Computer(internet, { helps: [TIDY] });
  assert.equal((await computer.one()).state, 'off');
  internet.now += DAY;
  await computer.look();
  assert.equal(internet.asking('api.github.com', 'activity').length, 1, 'a quiet day costs no question more');
  const [first] = project.states;
  project.change({ [POLICY]: ON }, START + 2 * DAY);
  project.states.push({ ...first!, at: START + 3 * DAY, kind: 'force_push' });
  internet.now += 3 * DAY;
  assert.equal((await computer.one()).state, 'ending');
});

test('more pushes than fit on a page do not hide when it was switched off', async () => {
  const { internet, project } = world();
  project.change({ [POLICY]: null }, START - 9 * DAY);
  for (let index = 0; index < 130; index++)
    project.change({ 'README.md': `${index}` }, START - 8 * DAY + index * HOUR);
  const { state, urgent } = await new Computer(internet, { maintains: [TIDY] }).one();
  assert.equal(state, 'ending');
  assert.match(urgent[0]!.text, /on 22 February/);
  assert.equal(internet.asking('api.github.com', 'activity').length, 2);
});
