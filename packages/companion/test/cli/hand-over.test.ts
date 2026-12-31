import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { digestOf, releaseBranch } from '@invitedhands/protocol';
import { nextLine, signLine } from '@invitedhands/protocol/record';
import { RecordStore } from '../../src/record/store.ts';
import { NOBODY_ASKS } from '../../src/strangers.ts';
import { content, Program } from './agent-program.ts';
import { type Answer, fakeGit, POLICY, type Prepared, qualified, REPO, World } from './helpers.ts';
import { lineFor } from './plugin-line.ts';
import { copiesOf, withGitHub } from './public-github.ts';

/** A finished change of somebody without the program `gh`, in a project that wants no signature. */

async function finished(t: TestContext, policy?: string) {
  const world = await World.create();
  if (policy) {
    world.addProject(REPO, policy);
    world.addIssue(1);
  }
  const git = { prepared: [] as Prepared[], pushed: 0, cleaned: 0 };
  const { author, others, task } = await qualified(t, world, {
    ...fakeGit(git),
    fetch: withGitHub(world),
  });
  const makeCopy = () =>
    copiesOf(world).set('widgets', { actions: false, created_at: '', parent: 'acme/widgets' });
  /** What happens when the person presses the button at GitHub. */
  const pressAtGitHub = () => {
    const { candidate, issue } = author.history()[0]!;
    const head_ref = releaseBranch(issue, candidate!);
    world.github.repo(REPO).pulls.set(77, {
      ...{ number: 77, state: 'open', author: 'author', head_ref, head_commit: 'd'.repeat(40) },
      ...{ head_owner: 'author', base_ref: 'main' },
    });
  };
  return { world, git, author, others, task, makeCopy, pressAtGitHub };
}
const SEND: Answer = [
  /goes to your own copy first, author\/widgets, and that is public[\s\S]*Actions are switched on in your copy[\s\S]*Send it to your copy\?/,
  { pick: /Yes, send it/ },
];

test('the commit names the newest line of the public record that this computer has read', async (t) => {
  const { world, git, author, task, makeCopy } = await finished(t);
  makeCopy();
  const { origin: board, key } = world.config;
  const record = { board, repository: 'invitedhands/record', keys: [{ key: key.publicKey }] };
  const line = await signLine(key, nextLine(null, '2026-12-28', await digestOf('that day')));
  const [store, keys] = [new RecordStore(author.paths), await digestOf(record.keys)];
  const newest = { number: 1, digest: line.digest };
  store.saveLines([line], []);
  store.update((state) => Object.assign(state, { keys, newest, next_at: world.now + 60_000 }));
  const { code, text } = await author.run(['submit', task], [SEND], true, { record });
  assert.equal(code, 0, text);
  assert.deepEqual(git.prepared[0]!.record, newest);
});

test('at the terminal: one question, one click at GitHub, and nothing to come back for', async (t) => {
  const { world, git, author, task, makeCopy, pressAtGitHub } = await finished(t);
  const { code, text } = await author.run(
    ['submit', task],
    [
      [
        /TWO[\s\S]*Make a copy at GitHub: https:\/\/github\.com\/acme\/widgets\/fork\s[\s\S]*Have you made your copy at GitHub\?/,
        () => {
          makeCopy();
          return '1';
        },
      ],
      SEND,
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /One click is left[\s\S]*Allow edits by maintainers[\s\S]*compare\/main\.\.\.author:/);
  assert.ok(text.includes(NOBODY_ASKS));
  assert.doesNotMatch(text, /of 3\./, 'nobody has to say that they read it');
  assert.doesNotMatch(text, /answer the comments/, 'the pull request says that nobody reads them');
  assert.deepEqual([git.pushed, git.cleaned, git.prepared[0]!.sign_off], [1, 1, false]);
  assert.equal('ask' in git.prepared[0]!, false, 'Git may ask the person for their login');
  assert.deepEqual(git.prepared[0]!.author, {
    name: 'author',
    email: '4711+author@users.noreply.github.com',
  });
  const [release] = world.requests.filter(({ path }) => path === `/v1/tasks/${task}/release`);
  assert.deepEqual(JSON.parse(release!.body), { sponsor: null, confirmed: [] });

  const list = await author.run(['history'], [], false);
  assert.match(list.text, /in your copy\. One click at GitHub is left[\s\S]*invitedhands submit/);
  // Again gives the same page, and sends nothing a second time.
  assert.match((await author.run(['submit', task])).text, /compare\/main\.\.\.author:/);
  assert.equal(git.pushed, 1);
  await author.run(['status'], [], false);
  assert.equal(world.sent('POST', '/submitted'), 0, 'it is not open yet');

  pressAtGitHub();
  assert.match(
    (await author.run(['status'], [], false)).text,
    /the maintainers have it as a pull request[\s\S]*its own tests pass: https:\/\/github\.com\/acme\/widgets\/pull\/77\/checks/,
  );
  assert.match((await author.run(['history'], [], false)).text, /Pull request #77 is open/);
  await author.run(['status'], [], false);
  assert.equal(world.sent('POST', '/submitted'), 1);
});

test('its writer can say that nobody else should open it either', async (t) => {
  const { world, git, author, task, makeCopy } = await finished(t);
  makeCopy();
  const { text } = await author.run(
    ['submit', task],
    [
      [
        /somebody else may open it after a day\. Then it says that author wrote it[\s\S]*Send it to your copy\?/,
        { pick: /nobody else should/ },
      ],
    ],
  );
  assert.match(text, /Nobody else will open it\. You still can/);
  assert.deepEqual([world.sent('POST', '/not-sent'), git.pushed], [1, 0]);
  assert.equal((await author.run(['submit', task], [SEND])).code, 0, 'the writer still can');
});

test('a no, a stop and GitHub without an answer send nothing', async (t) => {
  const { world, git, author, task, makeCopy } = await finished(t);
  makeCopy();
  const no = await author.run(['submit', task], [[SEND[0], { pick: /Not now/ }]]);
  assert.match(no.text, /Your change was not sent to the project\./);

  const stopped = await author.run(
    ['submit', task],
    [
      [
        SEND[0],
        () => {
          author.pauseElsewhere();
          return '1';
        },
      ],
    ],
  );
  assert.match(stopped.text, /It ended, because /);
  assert.equal(world.requests.filter(({ path }) => path === `/v1/tasks/${task}/release`).length, 0);
  await author.run(['resume'], [], false);

  world.github.outage = 'down';
  const outage = await author.run(['submit', task]);
  assert.match(outage.text, /GitHub does not answer now\. Please try again later/);
  assert.equal(git.pushed, 0);
});

test('a project that wants a signature is left to the terminal, and no form signs for the person', async (t) => {
  const { git, author, task } = await finished(
    t,
    POLICY.replace('verified_only', 'verified_only, sign_off: dco'),
  );
  const program = await new Program(author).start();
  const reply = JSON.stringify(content(await program.call('open_finished_change')));
  await program.close();
  assert.match(reply, new RegExp(`wants a person who signs.*invitedhands submit ${task}`));
  assert.deepEqual([program.forms.length, git.pushed], [0, 0]);
});

test('whoever checked a change hears what became of it, and only when it is over', async (t) => {
  const { world, author, others, task, makeCopy, pressAtGitHub } = await finished(t);
  const [, reader] = others;
  const asked = async (): Promise<string[]> => {
    const program = await new Program(reader!).start();
    const said = content(await program.call('how_is_it_going')).you_checked as string[];
    await program.close();
    return said;
  };
  assert.deepEqual(await asked(), [], 'it would tell what the others think');
  assert.doesNotMatch((await reader!.run(['status'], [], false)).text, /What you checked/);

  makeCopy();
  assert.equal((await author.run(['submit', task], [SEND])).code, 0);
  pressAtGitHub();
  await author.run(['status'], [], false);
  const link = 'https://github.com/acme/widgets/pull/77';
  assert.deepEqual(await asked(), [
    `The maintainers now have a change that you checked, as a pull request: acme/widgets #77. ${link}`,
  ]);

  world.github.repo(REPO).pulls.get(77)!.state = 'merged';
  world.now += 2 * 24 * 60 * 60 * 1000;
  await author.run(['status'], [], false);
  assert.deepEqual(await asked(), [`A change that you checked was merged: acme/widgets #77. ${link}`]);
  const { text } = await reader!.run(['status'], [], false);
  assert.match(text, /\nWhat you checked:\n {2}A change that you checked was merged: acme\/widgets #77\. /);

  // The thanks for the month before counts it as well, first in the line of the plugin.
  world.now += 5 * 24 * 60 * 60 * 1000;
  const { env, home } = reader!;
  const start = () => lineFor({ env, home, platform: process.platform, now: world.now });
  assert.equal(
    start(),
    'InvitedHands: last month your computer helped 1 project. A change that it checked is part of acme/widgets now. Thank you. To end this line, say "reminders off".',
  );
  assert.equal(start(), null, 'once a month');
  assert.match(
    (await reader!.run(['status'], [], false)).text,
    /In December your computer helped 1 project\. 1 change from then is merged\. Thank you\./,
  );
});
