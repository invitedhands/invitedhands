import assert from 'node:assert/strict';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { visit } from './browser.ts';
import { free, helper } from './by-itself.ts';
import { type Answer, FORM_OFFER, INIT, installAgent, Person, proofOnScreen, put, World } from './helpers.ts';

/**
 * A maintainer names themselves for the final check, and their AI does it by itself. These tests hold what that yes
 * covers, that nobody gets it unasked, and where one question would not be enough. No real timer or assistant is used.
 */

const GIST = 'e'.repeat(32);
const BY_ITSELF = /Only me, and my AI does it by itself, in the background/;

async function maintainer(t: TestContext, method: 'plan' | 'api_key' = 'plan') {
  const world = await World.create();
  const adapter = free({ authStatus: async () => ({ state: 'signed_in', method }) });
  const assistant = {
    ...adapter,
    support: { ...adapter.support, unattended_logins: ['plan', 'api_key'] as const },
  };
  const { person, timer } = helper(t, world, 'acme', {
    ...{ runner: { adapters: async () => [assistant] }, deps: { board: world.config.origin } },
  });
  const cwd = path.join(person.home, 'widgets');
  put(path.join(cwd, '.git/config'), '[remote "origin"]\n\turl = https://github.com/acme/widgets.git\n');
  const pasted: Answer = [
    /Copy the address from your browser and paste it here/,
    (seen) => {
      world.github.gists.set(GIST, { owner: 'acme', text: proofOnScreen(seen) });
      return `https://gist.github.com/acme/${GIST}`;
    },
  ];
  const writes = (whose: Answer[1], more: Answer[] = [], asked = /Whose AI makes the final check/) =>
    person.run(
      ['policy', 'init', cwd],
      [
        [/What would you like\?/, '3'],
        [/What kind of work\?/, '1'],
        [/really be sent to you\?/, { pick: /Yes, send it/ }],
        [/How much may reach you\?/, ''],
        [asked, whose],
        [/Your GitHub name:/, 'acme'],
        [/Whose AI does the security review/, ''],
        [/What now/, { pick: /Save to my project/ }],
        [FORM_OFFER, { pick: /No, thanks/ }],
        ...more,
      ],
    );
  return { world, person, timer, pasted, writes, cwd };
}

test('one answer in the setup of a project lets the own AI make the final check by itself, and nothing else', async (t) => {
  const { world, person, timer, pasted } = await maintainer(t);
  const asked =
    /Only me, and my AI does it by itself[^\n]*\n[\s\S]*without asking you, and sends each result without showing it to you first: at most 30 checks a week, 15 minutes each, on your plan and any paid credits\.[\s\S]*security review too[\s\S]*employer or school[\s\S]*GitHub name is public[\s\S]*One entry is added to[\s\S]*Anthropic could limit your account/;
  const named: Answer = [/Your GitHub name:/, 'acme'];
  const run = await person.run(
    ['policy', 'init', path.join(person.home, 'widgets')],
    [
      [/What would you like\?/, '3'],
      [/What kind of work\?/, '1'],
      [/really be sent to you\?/, { pick: /Yes, send it/ }],
      [/How much may reach you\?/, ''],
      [asked, { pick: BY_ITSELF }],
      named,
      [/Whose AI does the security review/, ''],
      [/What now/, { pick: /Save to my project/ }],
      [FORM_OFFER, { pick: /No, thanks/ }],
      pasted,
    ],
  );
  assert.equal(run.code, 0, run.text);
  const { roles, wherever, any_project, projects, budget, consent, schedule } = person.config();
  assert.deepEqual([roles, wherever, any_project], [['correctness', 'security'], false, false]);
  assert.deepEqual(
    projects.map(({ owner, name }) => `${owner}/${name}`),
    ['acme/widgets'],
  );
  assert.equal(budget.max_jobs_per_week, 5);
  assert.deepEqual([consent.own_checks, consent.unattended], [world.now, world.now]);
  assert.deepEqual([consent.github_login, consent.open_for_others, consent.with_plan], [null, null, true]);
  assert.deepEqual([schedule.enabled, timer.known], [true, true]);
  assert.match(run.text, /From now on this computer helps by itself[\s\S]*To stop everything at once/);
  assert.doesNotMatch(run.text, /set up this program|schedule mine|type: invitedhands work/);
});

test('it is not chosen beforehand, and Enter keeps the command for each change', async (t) => {
  const { person, timer, writes } = await maintainer(t);
  const { code, text } = await writes('', [], /Whose AI makes the final check/);
  assert.equal(code, 0, text);
  assert.ok(!timer.known);
  assert.throws(() => person.config(), 'this computer is not set up by it');
  assert.match(
    text,
    /by itself\. For that, type this in the folder of your project[^\n]*invitedhands schedule mine/,
  );
});

test('without the gist nothing starts, and one command goes on', async (t) => {
  const { person, timer, cwd, pasted } = await maintainer(t);
  const mine = (answers: Answer[]) => person.run(['schedule', 'mine'], answers, true, { cwd });
  const asks = /check finished changes in acme\/widgets by itself, in the background\?/;
  const no = await mine([[asks, 'no']]);
  assert.equal(no.code, 5, no.text);
  assert.throws(() => person.config(), 'nothing was saved');

  const stopped = await mine([
    [asks, 'yes'],
    [/Copy the address from your browser/, ''],
  ]);
  assert.match(
    stopped.text,
    /not connected[\s\S]*To go on later: invitedhands connect, and then invitedhands schedule mine/,
  );
  assert.deepEqual([person.config().consent.unattended, timer.known], [null, false]);

  const { code, text } = await mine([[asks, 'yes'], pasted]);
  assert.equal(code, 0, text);
  assert.ok(timer.known);
  const again = await mine([]);
  assert.match(again.text, /by itself already/);
});

test('whoever helps others by itself already adds only these checks', async (t) => {
  const { world, person, timer, cwd, pasted } = await maintainer(t);
  await person.run(['setup'], [[/help open source by itself/, { pick: /Yes, help by itself/ }], pasted]);
  assert.equal(person.config().consent.own_checks, null);
  const { unattended } = person.config().consent;
  world.now += 1000;
  const { code, text } = await person.run(
    ['schedule', 'mine'],
    [[/at most 25 checks a week, on top of the jobs that you allowed[\s\S]*in the background\?/, 'yes']],
    true,
    { cwd },
  );
  assert.equal(code, 0, text);
  const { consent, any_project, budget } = person.config();
  assert.deepEqual([consent.own_checks, consent.unattended], [world.now, unattended]);
  assert.deepEqual([any_project, budget.max_jobs_per_week, timer.known], [true, 1, true]);
});

test('where this computer would then do more by itself, or each check costs money, all of it is asked', async (t) => {
  const others = await maintainer(t);
  await others.person.join(
    others.world,
    [],
    [[/Should this computer help by itself/, { pick: /No, ask me/ }]],
  );
  const { text } = await others.person.run(
    ['schedule', 'mine'],
    [
      [
        /3 jobs a week[\s\S]*checks in your own projects come on top[\s\S]*help by itself\?/,
        { pick: /No, ask me/ },
      ],
    ],
    true,
    { cwd: others.cwd },
  );
  assert.match(text, /You are asked before each job/);
  assert.equal(others.person.config().consent.own_checks, null);

  const paying = await maintainer(t, 'api_key');
  const setup = await paying.person.run(['schedule', 'mine'], [], true, { cwd: paying.cwd });
  assert.equal(setup.code, 3, setup.text);
  assert.match(setup.text, /One question is not enough on this computer\.[\s\S]*invitedhands setup/);
});

test('an assistant, a script and a version that cannot do it are refused, and the setup does not speak of it', async (t) => {
  const { person, timer, cwd } = await maintainer(t);
  assert.equal((await person.run(['schedule', 'mine'], [], false, { cwd })).code, 4);
  person.env.CLAUDECODE = '1';
  assert.notEqual((await person.run(['schedule', 'mine'], [], true, { cwd })).code, 0);
  assert.equal(timer.known, false);

  const usual = new Person(t, 'mona');
  installAgent(usual.home);
  await usual.run(INIT, [], false);
  const project = path.join(usual.home, 'widgets');
  put(path.join(project, '.git/config'), '[remote "origin"]\n\turl = https://github.com/acme/widgets.git\n');
  const { text } = await usual.run(['schedule', 'mine'], [], true, { cwd: project });
  assert.match(text, /This version cannot help by itself yet/);
});

test('the page names the one command, and is silent about it as soon as the checks begin by themselves', async (t) => {
  const { person, cwd, pasted } = await maintainer(t);
  const { browser } = await visit(t, person);
  await browser.get(`${browser.base}my-project`);
  await browser.press('Continue', { folder: cwd });
  assert.match(browser.text, /Only me \(recommended\)[\s\S]*one command lets it start by itself/);
  assert.doesNotMatch(browser.html, /value="me_alone"/, 'a page does not give this yes');
  await browser.press(/^Continue. I decide/, {
    ...{ 'want-work': 'yes', submission: 'verified_only', amount: 'one' },
    ...{ last_look: 'me', last_names: 'acme', security: 'anybody' },
  });
  await browser.press('Save to my project');
  assert.match(browser.text, /Your AI can make the final check by itself[\s\S]*invitedhands schedule mine/);

  const { code } = await person.run(
    ['schedule', 'mine'],
    [[/by itself, in the background\?/, 'yes'], pasted],
    true,
    { cwd },
  );
  assert.equal(code, 0);
  await browser.get(`${browser.base}my-project`);
  assert.doesNotMatch(browser.text, /schedule mine|one command lets it start/);
});
