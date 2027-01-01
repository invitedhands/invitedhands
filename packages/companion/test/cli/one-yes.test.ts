import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { AuthStatus } from '../../src/contracts.ts';
import { CLOSED, content, type Form, Program, type Response, sentencesOf, typed } from './agent-program.ts';
import { free, helper } from './by-itself.ts';
import { type Answer, DETAILS, proofOnScreen, World } from './helpers.ts';

/**
 * The first question of the setup covers everything that nearly everybody would answer, also that jobs start without a
 * question. These tests hold what that one yes may cover, and what it may not. No real timer and no real assistant is used.
 */

const GIST = 'e'.repeat(32);
const ALONE = /^Yes, help by itself: start and send unasked$/;
const ASK_ME = /^Yes, but ask me before each job$/;
const LINES = /^Yes, show me the three lines$/;

async function somebodyNew(
  t: TestContext,
  method: AuthStatus['method'] = 'plan',
  state: AuthStatus['state'] = 'signed_in',
) {
  const world = await World.create();
  const login = { state, method, breaks: false };
  const adapter = free({
    authStatus: async () => {
      if (login.breaks) throw new Error('the program did not start');
      return { state: login.state, method: login.method };
    },
  });
  const assistant = {
    ...adapter,
    support: { ...adapter.support, unattended_logins: ['plan', 'api_key'] as const },
  };
  const { person, timer } = helper(t, world, 'ada', {
    ...{ runner: { adapters: async () => [assistant] }, deps: { board: world.config.origin } },
  });
  const made = (text: string): string => {
    world.github.gists.set(GIST, { owner: 'ada', text: proofOnScreen(text) });
    return `https://gist.github.com/ada/${GIST}`;
  };
  const gist = ({ message }: Form) => typed({ gist: made(message) });
  const pasted: Answer = [/Copy the address from your browser and paste it here/, made];
  const chat = async (...answers: Response[]) => {
    const program = await new Program(person).start();
    program.answers.push(...answers);
    const reply = content(await program.call('set_up_helping'));
    await program.close();
    assert.deepEqual(program.answers, [], 'forms that were never shown');
    return { ...{ reply, forms: program.forms }, said: JSON.stringify(reply.said) };
  };
  return { world, person, timer, login, gist, pasted, chat };
}

test('one yes covers exactly what its form says, and each part is kept with its own time', async (t) => {
  const { world, person, timer, gist, chat } = await somebodyNew(t);
  const { reply, forms, said } = await chat(ALONE, LINES, gist);
  assert.equal(reply.ready, true, said);
  assert.equal(forms.length, 3, 'and the gist is a step of its own');
  const [first] = forms;
  assert.match(first!.message, /^Let Claude Code help open source by itself, in the background\?/);
  assert.match(
    sentencesOf(first!),
    /Any project: reviews, pull requests in your name, via our noticeboard\. 1 job a week, 15 min, on your plan or credits \(employer pays\? ask\)\. Public GitHub name, marked AI-assisted\. Anthropic could limit your account\./,
  );
  const { answer } = first!.requestedSchema.properties;
  assert.equal(answer!.default, undefined, 'no answer is chosen beforehand');

  const { roles, wherever, any_project, projects, write_plans, budget, consent, schedule } = person.config();
  assert.deepEqual(
    [roles, wherever, projects, write_plans],
    [['implementer', 'correctness', 'security'], true, [], false],
  );
  assert.deepEqual([budget.max_jobs_per_week, budget.max_minutes_per_job], [1, 15]);
  assert.deepEqual([consent.unattended, any_project, schedule], [world.now, true, { enabled: true }]);
  const { github_login, open_for_others, own_checks } = consent;
  assert.deepEqual([github_login, open_for_others, own_checks], [null, null, null], 'nobody named these');
  assert.equal(timer.known, true);

  assert.match(said, /one entry was added to .*first job can start within the next hour/);
  assert.match(said, /To end all of it, they say \\"Stop the volunteer work\\"/);
});

test('whoever wants to be asked before each job is not asked a second time about it', async (t) => {
  const { person, timer, gist, chat } = await somebodyNew(t);
  const { forms, said } = await chat(ASK_ME, LINES, gist);
  assert.equal(forms.length, 3);
  assert.match(said, /The person is asked before each job/);
  assert.deepEqual([person.config().schedule.enabled, timer.known], [false, false]);
  assert.equal(person.config().consent.unattended, null);
});

test('a closed form and a no save nothing, and nothing starts without the gist', async (t) => {
  const { person, timer, gist, chat } = await somebodyNew(t);
  for (const no of [CLOSED, /^No$/]) {
    assert.match((await chat(no)).said, /Nothing was saved/);
    assert.ok(!existsSync(person.paths.config));
  }
  const { reply } = await chat(ALONE, CLOSED);
  assert.equal(reply.ready, false);
  assert.deepEqual([person.config().schedule.enabled, timer.known], [false, false]);
  assert.equal(person.config().consent.unattended, null, 'that yes was not kept for later');

  const again = await chat(LINES, gist, CLOSED);
  assert.match(again.forms.at(-1)!.message, /Should this computer help by itself\?/);
  assert.equal(timer.known, false);
});

test('at a terminal the same question comes with everything that follows from it', async (t) => {
  const { person, timer, pasted } = await somebodyNew(t);
  const { code, text } = await person.run(
    ['setup'],
    [
      [
        /What the AI sees[\s\S]*Any project: reviews, pull requests[\s\S]*rests when you have not opened your assistant for 60 days[\s\S]*one entry is added to[\s\S]*by itself, in the background\?/,
        { pick: /Yes, help by itself/ },
      ],
      pasted,
    ],
  );
  assert.equal(code, 0, text);
  assert.doesNotMatch(text, /checks in your own projects/, 'they are not part of this yes');
  assert.match(text, /one entry was added to[\s\S]*To stop everything at once: invitedhands stop/);
  assert.deepEqual([person.config().consent.own_checks, timer.known], [null, true]);
});

test('when the timer does not work, it stays off with the reason, and the setup is kept', async (t) => {
  const { person, timer, gist, chat } = await somebodyNew(t);
  timer.asleep = true;
  const { reply, said } = await chat(ALONE, LINES, gist);
  assert.equal(reply.ready, true, said);
  assert.match(said, /It was switched off again/);
  assert.doesNotMatch(said, /helps by itself\./);
  assert.deepEqual([person.config().schedule.enabled, timer.known], [false, false]);
  assert.equal(person.config().consent.unattended, null);
});

test('where jobs cannot start by themselves, the form does not offer it', async (t) => {
  const { timer, gist, chat } = await somebodyNew(t, 'plan', 'signed_out');
  const { forms, said } = await chat(/^Yes$/, LINES, gist);
  assert.match(
    sentencesOf(forms[0]!),
    /^Let Claude Code help open source\? .*pull requests in your name.*noticeboard.*marked AI-assisted\. You are asked before each job\./,
  );
  assert.doesNotMatch(JSON.stringify(forms[0]), /by itself|background/);
  assert.match(said, /The person is asked before each job/);
  assert.equal(timer.known, false);
});

test('with a login that costs money for each job there is no short way', async (t) => {
  const { person, chat } = await somebodyNew(t, 'api_key');
  const { forms } = await chat(CLOSED);
  assert.match(forms[0]!.message, /^Question 1 of 4\. Whom would you like to help\?/);
  assert.ok(!existsSync(person.paths.config));
});

test('when nobody knows how the jobs are paid, the form does not speak of a plan', async (t) => {
  // A company that pays a cloud for each job, for example, or a program that gives no answer.
  for (const breaks of [false, true]) {
    const { login, chat } = await somebodyNew(t, 'unknown');
    login.breaks = breaks;
    const { forms } = await chat(CLOSED);
    const text = sentencesOf(forms[0]!);
    assert.match(text, /15 min, may cost money \(employer.* You are asked before each job\./);
    assert.doesNotMatch(text, /your plan|by itself/);
  }
});

test('a yes about a plan switches nothing on when an API key pays by then', async (t) => {
  const { person, timer, login, gist, chat } = await somebodyNew(t);
  const { reply, said } = await chat(ALONE, LINES, (form: Form) => {
    login.method = 'api_key';
    return gist(form);
  });
  assert.equal(reply.ready, true, said);
  assert.match(
    said,
    /switched off again.*You said yes to jobs on your plan\. With the login of now, each job costs/,
  );
  assert.deepEqual([person.config().consent.unattended, timer.known], [null, false]);
});

test('whoever wants the details is asked later whether it may help by itself', async (t) => {
  const { person, timer, pasted } = await somebodyNew(t);
  const { code, text } = await person.run(
    ['setup'],
    [
      DETAILS,
      [/Whom would you like to help/, { pick: /Wherever help is needed/ }],
      [/How would you like to help/, ''],
      [/How many jobs a week/, { pick: /One, at most/ }],
      [/Is this right\?/, { pick: /Yes, start/ }],
      pasted,
      [/Should this computer help by itself\?/, { pick: /No, ask me/ }],
    ],
  );
  assert.equal(code, 0, text);
  assert.equal(text.split('What the AI sees').length, 2, 'said once');
  assert.equal(timer.known, false);
});
