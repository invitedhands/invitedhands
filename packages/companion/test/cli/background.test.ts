import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { NetworkInterfaceInfo } from 'node:os';
import { PassThrough } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { signLine } from '@invitedhands/protocol/record';
import { onPhone } from '../../src/background/load.ts';
import { OFFERED } from '../../src/background/ready.ts';
import { watchByItself } from '../../src/background/switch.ts';
import type { Config } from '../../src/config.ts';
import { Context, type Deps } from '../../src/context.ts';
import { RecordStore } from '../../src/record/store.ts';
import type { JobResult } from '../../src/runner-port.ts';
import { acquireLock } from '../../src/state/lock.ts';
import { NoticeStore } from '../../src/state/notices.ts';
import { watchStore } from '../../src/watch/here.ts';
import { WatchStore } from '../../src/watch/store.ts';
import { CLOSED, content, Program, sentencesOf } from './agent-program.ts';
import { ANY, free, type Helper, helper, YES_BY_ITSELF } from './by-itself.ts';
import {
  type Answer,
  DAY,
  finished,
  INIT,
  type Person,
  type PersonOptions,
  POLICY,
  REPO,
  reviewWaiting,
  World,
  withRole,
} from './helpers.ts';
import { withGitHub } from './public-github.ts';

const HOUR = 60 * 60 * 1000;
/** So often the service is asked. */
const LOOK = 4 * HOUR;
const REVIEWS = withRole('review');

/** A change that waits for a review, and somebody who said yes to help by itself. */
async function helping(
  t: TestContext,
  options: PersonOptions = {},
  asked: Answer[] = [[YES_BY_ITSELF[0], { pick: /No, ask me before each job/ }]],
): Promise<Helper & { world: World }> {
  const { world } = await reviewWaiting(t);
  const all = helper(t, world, 'grace', options);
  const { person } = all;
  assert.equal((await person.run([...REVIEWS, '--board', world.config.origin], [], false)).code, 0);
  await person.joinOnly(world, asked);
  world.requests.length = 0;
  return { ...all, world };
}

const switchedOn = async (t: TestContext, options: PersonOptions = {}) => {
  const all = await helping(t, options);
  const { code, text } = await all.person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  assert.equal(code, 0, text);
  all.world.requests.length = 0;
  return { ...all, said: text };
};

const notices = (person: Person) => new NoticeStore(person.paths).load().background;
const change = (person: Person, over: Partial<Config>): void =>
  writeFileSync(person.paths.config, JSON.stringify({ ...person.config(), ...over }));

test('one yes at a terminal, and the timer has tried it before the person is told that it works', async (t) => {
  const { person, timer, world, said } = await switchedOn(t);
  assert.match(said, /a few times a day while you are logged in[\s\S]*at most 3 jobs a week/);
  assert.match(said, /not asked before a job starts, and not before its result is sent/);
  assert.match(said, /No project needs anything from you\. If somebody asks you to run, install or sign/);
  assert.match(
    said,
    /one entry is added to (?:the timer|the Task Scheduler of Windows)[\s\S]*removed again/i,
  );
  assert.match(said, /1\. Yes, help by itself\n +2\. No, ask me before each job/);
  assert.match(said, /It works\. From now on this computer helps by itself/);
  assert.doesNotMatch(said, /pull request under your GitHub name/, 'somebody who only reviews opens none');
  assert.equal(timer.started.length, 1);
  assert.equal(person.runs.length, 0, 'the try takes no job');
  assert.equal(timer.known, true);
  const { schedule, consent, any_project } = person.config();
  assert.deepEqual([schedule.enabled, consent.unattended, any_project], [true, world.now, true]);
  assert.equal(consent.github_login, null);
  const status = await person.run(['status'], [], false);
  assert.match(status.text, /This computer helps by itself, in any project that asks for help/);
});

test('in the form of an assistant, the first page has all that follows, also when all of it applies', async (t) => {
  for (const method of ['plan', 'api_key'] as const) {
    const world = await World.create();
    const adapter = free({ authStatus: async () => ({ state: 'signed_in', method }) });
    const support = { ...adapter.support, unattended_logins: [method] };
    const runner = { adapters: async () => [{ ...adapter, support }] };
    const { person } = helper(t, world, 'ada', { runner });
    await person.join(world, [], [[/Should this computer help by itself/, { pick: /No, ask me/ }]]);
    // Their own project, on top of everything else.
    await person.run(['projects', 'add', 'ada/tools'], [], false);
    const program = await new Program(person).start();
    program.answers.push(CLOSED);
    await program.call('change_settings', { setting: 'by_itself' });
    await program.close();
    const [first] = program.forms.map((form) => sentencesOf(form));
    const cost =
      method === 'plan'
        ? /on your plan and any paid credits.*Anthropic could limit your account/
        : /2 US dollars each/;
    for (const part of [
      /Up to 3 jobs a week/,
      cost,
      /without asking you/,
      /up to 25 checks in your own projects/,
      /Pull requests are under your GitHub name/,
    ])
      assert.match(first!, part, method);
  }
});

test('without a yes to every question nothing is switched on', async (t) => {
  const { person, timer } = await helping(t);
  const no: Answer = [/Should this computer/, { pick: /No, ask me/ }];
  const later: Answer = [/Which projects/, { pick: /Only ones that I choose/ }];
  for (const answers of [[no], [YES_BY_ITSELF, later]]) {
    const { code, text } = await person.run(['schedule', 'on'], answers);
    assert.equal(code, 5, text);
    assert.match(text, /You are asked before each job\./);
    assert.deepEqual(
      [person.config().schedule.enabled, timer.known, timer.started.length],
      [false, false, 0],
    );
  }
  // Neither a script nor an assistant can answer.
  assert.equal((await person.run(['schedule', 'on'], [], false)).code, 4);
  person.env = { ...person.env, CLAUDECODE: '1' };
  assert.equal((await person.run(['schedule', 'on'], [])).code, 4);
  assert.equal((await person.run(['background'], [])).code, 4);
  assert.equal(person.config().schedule.enabled, false);
});

test('what only the terminal knows is noticed by the try, and then nothing stays switched on', async (t) => {
  const { person, timer } = await helping(t);
  const signedOut = free({ authStatus: async () => ({ state: 'signed_out', method: 'unknown' }) });
  const runner = await person.deps().runner();
  timer.over = { runner: async () => ({ ...runner, adapters: async () => [signedOut] }) };
  const { code, text } = await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  assert.equal(code, 1);
  assert.match(text, /switched off again\. Started by the timer, it did not work\. You are not signed in/);
  assert.deepEqual([person.config().schedule.enabled, person.config().consent.unattended], [false, null]);
  assert.equal(timer.known, false);
  assert.ok(!existsSync(`${person.home}/config/systemd/user/invitedhands.timer`));

  timer.asleep = true;
  const asleep = await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  assert.match(asleep.text, /did not start this program\. On battery it never does/);
  assert.equal(person.config().schedule.enabled, false);
});

test('where it could not work, nobody is asked, and one sentence says why', async (t) => {
  const plan = free({ authStatus: async () => ({ state: 'signed_in', method: 'plan' }) });
  const { person } = await helping(t, { runner: { adapters: async () => [plan] } }, []);
  const { code, text } = await person.run(['schedule', 'on']);
  assert.equal(code, 5);
  assert.match(text, /This computer cannot help by itself yet\. Claude Code: A stand-in for tests\./);
});

test('somebody with a plan reads the risk above the answer, and somebody with a key does not', async (t) => {
  const adapter = free({ authStatus: async () => ({ state: 'signed_in', method: 'plan' }) });
  const plan = {
    ...adapter,
    support: { ...adapter.support, unattended_logins: ['plan', 'api_key'] as const },
  };
  const { person } = await helping(t, { runner: { adapters: async () => [plan] } });
  const { text } = await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  const risk =
    /do not say clearly whether a plan may work while you are away\. Anthropic could limit your account\. With an API key it is clearly allowed, but costs money for each job\./;
  assert.match(text.split('1. Yes, help by itself')[0]!, risk);
  assert.equal(person.config().schedule.enabled, true);
  assert.doesNotMatch((await person.run(['schedule'], [], false)).text, risk);
  assert.doesNotMatch((await switchedOn(t)).said, /limit your account/);
});

test('as long as this version does not offer it, nobody is asked and nothing promises it', async (t) => {
  assert.equal(OFFERED, false, 'when this changes, the guides have to say it as well');
  const { person } = await helping(t);
  assert.match((await person.run(['help'])).text, /^ {2}schedule /m);
  // The second one is what the real program has: its timer is there, but only for the watch.
  for (const system of [undefined, { jobs: false }]) {
    const without = { system } as unknown as Partial<Deps>;
    const { code, text } = await person.run(['schedule', 'on'], [], true, without);
    assert.equal(code, 5);
    assert.match(text, /This version cannot help by itself yet/);
    assert.doesNotMatch((await person.run(['help'], [], false, without)).text, /schedule|by itself/);
    assert.doesNotMatch((await person.run(['status'], [], false, without)).text, /schedule on/);
    const again = [...REVIEWS, '--board', person.config().board!];
    assert.doesNotMatch((await person.run(again, [], true, without)).text, /by itself/);
  }
});

test('the guides promise a question before each job exactly as long as that is true', () => {
  const guide = (name: string): string =>
    readFileSync(new URL(`../../../../docs/guides/${name}.md`, import.meta.url), 'utf8');
  const promise = 'You approve every job before it starts';
  for (const name of ['supporters', 'privacy'])
    assert.equal(guide(name).includes(promise), !OFFERED, `${name}: ${promise}`);
});

test('a job starts and is sent without a question, and the person can read all of it afterwards', async (t) => {
  const { person, timer, world } = await switchedOn(t);
  world.now += LOOK;
  assert.deepEqual(await timer.start(), { code: 0, text: '' });
  assert.equal(person.runs.length, 1);
  const [{ options }] = person.runs as [(typeof person.runs)[number]];
  assert.equal(options.attended, false);
  assert.equal(
    await options.confirm_download?.({ name: 'node:24', bytes: 1e9, disk_bytes: 3e9 }),
    false,
    'a question gets a no',
  );
  const claim = world.requests.find(({ path }) => path === '/v1/claims')!;
  const asked = JSON.parse(claim.body) as { alone: boolean; roles: string[] };
  assert.deepEqual([asked.alone, asked.roles.includes('test_run')], [true, false]);
  assert.equal(world.sent('POST', '/attestation'), 1);

  const [entry] = person.history();
  assert.deepEqual([entry!.outcome, entry!.alone], ['uploaded', true]);
  const list = await person.run(['history'], [], false);
  assert.match(list.text, /started by itself/);
  const sent = await person.run(['history', '--sent', '1'], [], false);
  assert.match(sent.text, /Result, sent[\s\S]*Corrected the second line\./);
  assert.match((await person.run(['schedule'], [], false)).text, /Last look: .* A job was done/);
});

test('it asks for a job only when the public list says that this kind of help is wanted', async (t) => {
  const world = await World.create();
  // The project waits for somebody who writes.
  for (const [login, setup, claims] of [
    ['reviewer', REVIEWS, 0],
    ['writer', INIT, 1],
  ] as const) {
    const { person, timer } = helper(t, world, login);
    assert.equal((await person.run([...setup], [], false)).code, 0);
    await person.joinOnly(world, [YES_BY_ITSELF, ANY]);
    await person.run(['projects', 'register', 'acme/widgets']);
    world.now += LOOK;
    world.requests.length = 0;
    await timer.start();
    assert.deepEqual([world.sent('GET', '/v1/repositories'), world.sent('POST', '/v1/claims')], [1, claims]);
    assert.equal(person.runs.length, claims, notices(person).said ?? '');
  }
});

test('a project that needed nobody once is asked again after a day, because nobody else tells the board', async (t) => {
  const world = await World.create();
  world.github.closeIssue(REPO, 1);
  const { person, timer } = helper(t, world, 'writer');
  assert.equal((await person.run([...INIT], [], false)).code, 0);
  await person.joinOnly(world, [YES_BY_ITSELF, ANY]);
  await person.run(['projects', 'register', 'acme/widgets']);
  const claims = async (after: number): Promise<number> => {
    world.now += after;
    world.requests.length = 0;
    await timer.start();
    return world.sent('POST', '/v1/claims');
  };
  assert.equal(await claims(LOOK), 0, 'the list has just said that nobody is needed');
  world.addIssue(2);
  assert.equal(await claims(LOOK), 0, 'and it still says so');
  assert.equal(await claims(25 * 3_600_000), 1);
  assert.equal(person.runs.length, 1, notices(person).said ?? '');
});

test('the person and their computer come first', async (t) => {
  const { person, timer, world } = await switchedOn(t);
  const nothing = async (why: RegExp | null): Promise<void> => {
    world.now += LOOK;
    world.requests.length = 0;
    await timer.start();
    assert.equal(person.runs.length, 0);
    assert.equal(world.requests.length, 0, String(why));
    if (why) assert.match(notices(person).said ?? '', why);
  };
  timer.busy = true;
  await nothing(/busy/);
  timer.busy = false;
  // Only Linux says it itself. The next test has the rest.
  if (process.platform === 'linux') {
    timer.metered = 'u 3';
    await nothing(/online through a phone/);
    timer.metered = 'u 4';
  }
  await person.run(['stop'], [], false);
  await nothing(null);
  await person.run(['resume']);
  // After a busy hour it does not wait for the next turn. More often than every four hours it asks for nothing.
  world.now += HOUR;
  await timer.start();
  assert.equal(person.runs.length, 1);
  world.requests.length = 0;
  for (let hour = 1; hour < 4; hour++) {
    world.now += HOUR;
    await timer.start();
  }
  assert.equal(world.requests.length, 0);
  // The clock of this computer was wrong once.
  new NoticeStore(person.paths).update((kept) => {
    kept.background.asked_at = world.now + 100 * DAY;
  });
  await timer.start();
  assert.equal(world.sent('GET', '/v1/repositories'), 1);
});

test('update and watch checks do not touch the network on a metered connection', async (t) => {
  if (process.platform !== 'linux') return;
  const { person, timer, world } = await switchedOn(t);
  const fetched: string[] = [];
  new WatchStore(person.paths).choose({ owner: 'org', name: 'tidy' });
  new WatchStore(person.paths).lookByItself(world.now, true);
  timer.over = {
    watch: true,
    updates: async () => {
      throw new Error('updates should not be checked on a metered connection');
    },
    fetch: async (input, init) => {
      fetched.push(String(input));
      return withGitHub(world)(input, init);
    },
  };
  timer.metered = 'u 3';
  world.now += LOOK;
  world.requests.length = 0;
  await timer.start();
  assert.deepEqual(fetched, []);
  assert.equal(world.requests.length, 0);
  assert.match(notices(person).said ?? '', /online through a phone/);
});

test('nothing is loaded over the phone of the person, as far as their computer knows it', async () => {
  const at = (cidr: string) => () => ({ wifi: [{ cidr } as NetworkInterfaceInfo] });
  const says = (code: number | null, out: string) => async () => ({ code, out });
  const home = at('192.168.1.20/24');
  for (const platform of ['linux', 'darwin', 'win32'] as const) {
    assert.equal(await onPhone(platform, says(1, ''), at('172.20.10.5/28')), true, `an iPhone, ${platform}`);
    assert.equal(await onPhone(platform, says(1, ''), at('172.20.10.5/16')), false, 'a network of Docker');
  }
  for (const [out, costs] of [
    ...[['u 1\n', true] as const, ['u 3\n', true] as const],
    ...[['u 0\n', false] as const, ['u 2\n', false] as const, ['u 4\n', false] as const],
  ])
    assert.equal(await onPhone('linux', says(0, out), home), costs, out);
  // Many computers have another program for their connections, or none.
  assert.equal(await onPhone('linux', says(1, 'u 1'), home), false);
  assert.equal(await onPhone('linux', says(null, ''), home), false);
  for (const [out, costs] of [
    ['Fixed False False\r\n', true] as const,
    ['Variable False False\r\n', true] as const,
    ['Unrestricted True False\r\n', true] as const,
    ['Unrestricted False True\r\n', true] as const,
    ['Unrestricted False False\r\n', false] as const,
    ['Unknown False False\r\n', false] as const,
    ['\r\n', false] as const,
  ])
    assert.equal(await onPhone('win32', says(0, out), home), costs, out);
  assert.equal(await onPhone('win32', says(1, 'Fixed False False'), home), false);
  assert.equal(await onPhone('win32', says(null, ''), home), false);
  let ranFile = '';
  let ranArgs: readonly string[] = [];
  await onPhone(
    'win32',
    async ({ file, args }) => {
      ranFile = file;
      ranArgs = args;
      return { code: 0, out: 'Unrestricted False False\r\n' };
    },
    home,
  );
  assert.match(ranFile, /powershell\.exe$/i);
  assert.ok(ranArgs.some((arg) => arg.includes('GetConnectionCost')));
});

test('a board that changed the past gets no job from a computer that helps by itself', async (t) => {
  const { person, timer, world } = await switchedOn(t);
  const { key } = world.config;
  const lineWith = async (digit: string) =>
    (
      await signLine(key, {
        ...{ form: 1, number: 1, day: '2026-12-27', before: null },
        everything: `sha256:${digit.repeat(64)}`,
      })
    ).envelope;
  const [one, other] = [await lineWith('1'), await lineWith('2')];
  let file = one;
  timer.over = {
    record: {
      ...{ board: world.config.origin, repository: 'invitedhands/record' },
      keys: [{ key: key.publicKey }],
    },
    fetch: async (input, init) =>
      String(input).startsWith('https://raw.githubusercontent.com/')
        ? new Response(`${JSON.stringify(file)}\n`)
        : withGitHub(world)(input, init),
  };
  // The person has reached the limit of the week, so nothing but the look happens.
  const { budget } = person.config();
  change(person, { budget: { ...budget, max_jobs_per_week: 0 } });
  world.now += LOOK;
  await timer.start();
  assert.equal(notices(person).said, 'Your limit is no job at all.');
  assert.equal(new RecordStore(person.paths).lines().length, 1);
  // Now a job could come, and only the alarm is in its way.
  change(person, { budget });
  file = other;
  world.now += 2 * DAY;
  await timer.start();
  assert.equal(person.config().paused, true);
  assert.equal(world.sent('GET', '/v1/repositories'), 0, 'it does not even look for one');
  const { text } = await person.run(['status'], [], false, timer.over);
  assert.match(text, /Alarm, .*two different versions/);
  assert.deepEqual([person.runs.length, world.sent('POST', '/v1/claims')], [0, 0]);
});

test('a yes counts for the way in which the jobs were paid then, and another way is asked anew', async (t) => {
  let method: 'plan' | 'api_key' = 'plan';
  const adapter = free({ authStatus: async () => ({ state: 'signed_in', method }) });
  const support = { ...adapter.support, unattended_logins: ['plan', 'api_key'] as const };
  const runner = { adapters: async () => [{ ...adapter, support }] };
  const { person, timer, world } = await switchedOn(t, { runner });
  const claims = async (): Promise<number> => {
    world.requests.length = 0;
    world.now += LOOK;
    await timer.start();
    return world.sent('POST', '/v1/claims');
  };
  method = 'api_key';
  assert.equal(await claims(), 0, 'each job would cost money now, and nobody said so');
  assert.match(
    notices(person).waits?.text ?? '',
    /on your plan\. With the login of now, each job costs money/,
  );
  method = 'plan';
  assert.equal(await claims(), 1, 'the yes itself is still there');
  assert.equal(notices(person).waits, null);

  method = 'api_key';
  const again = await person.run(['schedule', 'on'], [YES_BY_ITSELF, ANY]);
  assert.match(again.text, /2 US dollars[\s\S]*It works\./);
  method = 'plan';
  assert.equal(await claims(), 0, 'the other way round as well');
  assert.match(
    notices(person).waits?.text ?? '',
    /without a plan\. With the login of now, they would use your/,
  );
});

test('when the week is full, the service is asked only by those who also check their own projects', async (t) => {
  for (const own_checks of [null, 1]) {
    const all = await switchedOn(t);
    const { person, world } = all;
    const config = person.config();
    change(person, { consent: { ...config.consent, own_checks } });
    world.now += LOOK;
    const starts = Array.from({ length: config.budget.max_jobs_per_week }, () => world.now);
    writeFileSync(person.paths.ledger, JSON.stringify({ version: 1, starts, own: [] }));
    assert.equal(await asks(all), own_checks === null ? 0 : 1);
    assert.equal(notices(person).said, 'The jobs for this week are done.');
  }
});

test('taking the yes back removes the entry, ends the running job, and a left entry removes itself', async (t) => {
  const holder: { helper?: Helper } = {};
  const all = await switchedOn(t, {
    runner: {
      run: async (_work, { signal }): Promise<JobResult> => {
        await holder.helper!.person.run(['schedule', 'off'], [], false);
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        return { outcome: 'abandoned', code: 'cancelled', reason: 'stopped', local_log_path: null };
      },
    },
  });
  holder.helper = all;
  const { person, timer, world } = all;
  world.now += LOOK;
  await timer.start();
  assert.equal(world.sent('POST', '/release'), 1, 'the job is given back');
  assert.deepEqual([person.config().schedule.enabled, timer.known], [false, false]);
  assert.equal(notices(person).hold, null, 'the person did this, so nothing waits for them');

  timer.known = true;
  world.requests.length = 0;
  world.now += LOOK;
  await timer.start();
  assert.equal(world.requests.length, 0);
  assert.equal(person.runs.length, 1);
});

/** Ends every job in the same way. */
const ending = (code: string): PersonOptions => ({
  runner: {
    run: async () =>
      ({ outcome: 'abandoned', code, reason: `because of ${code}`, local_log_path: null }) as JobResult,
  },
});

test('after an end that a person has to see nothing more starts, until they said "resume"', async (t) => {
  const { person, timer, world } = await switchedOn(t, ending('signed_out'));
  world.now += LOOK;
  await timer.start();
  assert.match(notices(person).hold?.text ?? '', /because of signed_out/);
  world.now += 48 * HOUR;
  world.requests.length = 0;
  await timer.start();
  assert.equal(world.requests.length, 0);
  assert.match(
    (await person.run(['schedule'], [], false)).text,
    /It waits for you\. .*signed_out[\s\S]*resume/,
  );
  await person.run(['resume']);
  assert.equal(notices(person).hold, null);
});

/** Sixty days and the rest of the day on which they were here. */
const LONG = 61 * DAY + LOOK;
/** How often the timer asks for a job at this moment. */
async function asks({ timer, world }: Helper & { world: World }): Promise<number> {
  world.requests.length = 0;
  await timer.start();
  return world.sent('GET', '/v1/repositories');
}
/** An assistant starts our server, whether or not anything of it is used. */
const conversation = (person: Person) =>
  person.run(['mcp'], [], false, { stdin: new PassThrough().end(), stdout: new PassThrough() });

test('after 60 days without a conversation it rests, says so, and goes on with the next one', async (t) => {
  const all = await switchedOn(t);
  const { person, world } = all;
  await conversation(person);
  world.now += 60 * DAY;
  assert.equal(await asks(all), 1, 'not a day too early');
  world.now += LONG - 60 * DAY;
  // What somebody types says nothing about their conversations.
  const { text } = await person.run(['status', '--offline']);
  assert.match(
    text,
    /It rests, because you have not opened your assistant for 60 days\. .*next conversation.*invitedhands resume/,
  );
  assert.equal(await asks(all), 0);
  assert.equal(world.requests.length, 0, 'the board hears nothing at all');
  await conversation(person);
  assert.equal(await asks(all), 1);
  assert.doesNotMatch((await person.run(['schedule'], [], false)).text, /It rests/);
});

test('a single open conversation stays active when tools or prompts are used', async (t) => {
  const all = await switchedOn(t);
  const { person, world } = all;
  const program = await new Program(person).start();
  try {
    // Advance 30 days and call a tool in the same open conversation.
    world.now += 30 * DAY;
    await program.call('how_is_it_going', {});
    // Advance another 35 days (65 days after session start, 35 after the tool call).
    world.now += 35 * DAY;
    assert.equal(await asks(all), 1, 'tool call kept the conversation active');
    assert.doesNotMatch((await person.run(['schedule'], [], false)).text, /It rests/);

    // Advance 30 more days (65 after the tool call) and pick a prompt in the same conversation.
    world.now += 30 * DAY;
    await program.request('prompts/get', { name: 'status' }).reply;
    // Advance another 35 days (35 after the prompt pick).
    world.now += 35 * DAY;
    assert.equal(await asks(all), 1, 'prompt pick kept the conversation active');
    assert.doesNotMatch((await person.run(['schedule'], [], false)).text, /It rests/);

    // Ping alone does not keep an idle open conversation from resting.
    world.now += 30 * DAY;
    await program.request('ping').reply;
    assert.equal(await asks(all), 0, 'idle ping does not count as activity');
    assert.match(
      (await person.run(['status', '--offline'])).text,
      /It rests, because you have not opened your assistant for 60 days/,
    );
  } finally {
    await program.close();
  }
});

test('"resume" ends the rest without a conversation', async (t) => {
  const all = await switchedOn(t);
  await conversation(all.person);
  assert.equal(notices(all.person).seen?.by, 'conversation');
  all.world.now += LONG;
  assert.equal(await asks(all), 0);
  await all.person.run(['resume']);
  assert.equal(await asks(all), 1);
});

test('somebody who uses only a terminal is asked by their own commands, and by no script', async (t) => {
  const all = await switchedOn(t);
  const { person, world } = all;
  world.now += LONG;
  const script = await person.run(['schedule'], [], false);
  assert.match(script.text, /It rests, because you have not used InvitedHands for 60 days/);
  assert.equal(await asks(all), 0, 'a script is not the person');
  assert.match((await person.run(['schedule'])).text, /It rests.* also after this one/);
  assert.equal(await asks(all), 1);
});

test('the days count from the first look when nothing is known, and a clock that was ahead does not matter', async (t) => {
  const all = await switchedOn(t);
  const { person, world } = all;
  const seen = (day: string | null): void =>
    new NoticeStore(person.paths).update(({ background }) => {
      background.seen = day === null ? null : { day, by: 'conversation' };
    });
  for (const day of [null, '2999-01-01']) {
    seen(day);
    world.now += LOOK;
    assert.equal(await asks(all), 1, String(day));
    assert.equal(notices(person).seen?.day, new Date(world.now).toISOString().slice(0, 10));
  }
  world.now += LONG;
  assert.equal(await asks(all), 0);
});

test('without a yes to the help nobody notes when the person was here', async (t) => {
  const { person } = await helping(t);
  await conversation(person);
  await person.run(['status', '--offline']);
  assert.equal(notices(person).seen, null);
  // Nothing comes back after everything was removed.
  await person.run(['uninstall', '--yes']);
  assert.ok(!existsSync(person.paths.stateDir));
});

test('the assistant says what holds it back, a form lets it go on, and removing takes the entry away', async (t) => {
  const { person, timer, world } = await switchedOn(t, ending('signed_out'));
  world.now += LOOK;
  await timer.start();
  const program = await new Program(person).start();
  const going = async () => JSON.stringify(content(await program.call('how_is_it_going')));
  assert.match(await going(), /It waits for you\. .*because of signed_out/);
  program.answers.push(/^Yes, go on$/);
  await program.call('go_on');
  assert.equal(notices(person).hold, null);
  assert.doesNotMatch(await going(), /It waits for you/);

  program.answers.push(/^Yes, remove all of it$/);
  await program.call('remove_everything');
  await program.close();
  assert.match(sentencesOf(...program.forms), /timer/);
  assert.equal(timer.known, false);
  assert.ok(!existsSync(person.paths.config));
});

/**
 * Somebody whose jobs all fail, and two projects of two maintainers. After two jobs from one maintainer that came to
 * nothing, the board gives out no more from there that day.
 */
async function failsInTwo(t: TestContext, world: World) {
  const second = { owner: 'beta', name: 'tools' };
  world.addProject(second, POLICY);
  world.addIssue(1, second);
  const { person, timer } = helper(t, world, 'grace', ending('timed_out'));
  assert.equal((await person.run(MANY, [], false)).code, 0);
  await person.joinOnly(world, [YES_BY_ITSELF, ANY]);
  for (const name of ['acme/widgets', 'beta/tools']) await person.run(['projects', 'register', name]);
  return { person, timer };
}

test('something that is the same all day waits a day, and three bad ends in a row wait for the person', async (t) => {
  const first = await switchedOn(t, ending('quota_exhausted'));
  first.world.now += LOOK;
  await first.timer.start();
  assert.equal(notices(first.person).not_before, first.world.now + 7 * 24 * HOUR);
  assert.match(
    notices(first.person).said ?? '',
    /the rest of it is yours, nothing more starts by itself for a week/,
  );
  first.world.requests.length = 0;
  first.world.now += 24 * HOUR;
  await first.timer.start();
  assert.equal(first.world.sent('POST', '/v1/claims'), 0);

  // The clock was ahead by a year, and somebody put it right.
  new NoticeStore(first.person.paths).update(({ background }) => {
    background.not_before! += 365 * DAY;
  });
  first.world.now += LOOK;
  await first.timer.start();
  assert.equal(first.world.sent('POST', '/v1/claims'), 1);

  const day = await switchedOn(t, ending('sandbox_unavailable'));
  day.world.now += LOOK;
  await day.timer.start();
  assert.equal(notices(day.person).not_before, day.world.now + 24 * HOUR);

  const later = await switchedOn(t);
  later.timer.over = {
    fetch: async (input, init) =>
      String(input).endsWith('/v1/claims')
        ? Response.json({ work: null, reasons: [], retry_after_s: 30 * 24 * 3600 })
        : withGitHub(later.world)(input, init),
  };
  later.world.now += LOOK;
  await later.timer.start();
  assert.equal(
    notices(later.person).not_before,
    later.world.now + DAY,
    'no board can put it off for a month',
  );

  const world = await World.create();
  for (const number of [2, 3, 4, 5]) world.addIssue(number);
  const { person, timer } = await failsInTwo(t, world);
  for (const failed of [1, 2, 3, 3, 3]) {
    world.now += LOOK;
    await timer.start();
    assert.deepEqual([notices(person).failed, person.runs.length], [failed, failed]);
  }
  assert.match(notices(person).hold?.text ?? '', /^3 jobs one after the other ended without a result/);
});

test('an offer from a project that the person ignores is no failed job', async (t) => {
  const world = await World.create();
  const { person, timer } = await failsInTwo(t, world);
  change(person, { ignored_projects: ['acme/widgets', 'beta/tools'] });
  world.now += LOOK;
  world.requests.length = 0;
  await timer.start();
  const asked = [world.sent('GET', '/v1/repositories'), world.sent('POST', '/v1/claims')];
  assert.deepEqual(asked, [1, 0], 'when all of them are ignored, no job is asked for');
  change(person, { ignored_projects: ['acme/widgets'] });
  const said = new Set<string | null>();
  for (let look = 0; look < 8; look++) {
    world.now += LOOK;
    await timer.start();
    said.add(notices(person).said);
    assert.equal(notices(person).failed, person.runs.length, 'only what was started counts');
  }
  assert.ok(person.runs.length > 0, 'control: jobs that really failed are counted');
  assert.ok(said.has('The offer was given back. Nothing was started.'), [...said].join('\n'));
});
/** Somebody who writes, with a limit that does not end the test. */
const MANY = INIT.map((arg) => (arg === '3' ? '9' : arg));

test('a result with the home folder of the person never leaves the computer', async (t) => {
  const holder: { home?: string } = {};
  const { person, timer, world } = await switchedOn(t, {
    runner: {
      run: async (work) => finished(work, world_now(work), { summary: `See ${holder.home}/notes.txt.` }),
    },
  });
  holder.home = person.home;
  world.now += LOOK;
  await timer.start();
  assert.equal(world.sent('POST', '/attestation'), 0);
  assert.deepEqual(person.history()[0]!.detail, 'it named a folder of this computer');
});
test('a "no" arrives without its words when something private stands in them, also in the remarks', async (t) => {
  const holder: { home?: string; now?: number } = {};
  const at = (path: string | null) =>
    ({ severity: 'high', category: 'other', path, line: 2, summary: `Reads ${holder.home}/keys.` }) as const;
  const { person, timer, world } = await switchedOn(t, {
    runner: {
      run: async (work) => {
        const result = await finished(work, holder.now!, {
          ...{ verdict: 'fail', summary: 'It takes keys.', findings: [at('docs/guide.md')] },
        });
        assert.equal(result.outcome, 'finished');
        return { ...result, for_maintainer: [at('src/old.ts'), at(null)] };
      },
    },
  });
  holder.home = person.home;
  world.now += LOOK;
  holder.now = world.now;
  await timer.start();
  const body = JSON.parse(world.requests.find(({ path }) => path.endsWith('/attestation'))!.body!);
  const { predicate } = JSON.parse(Buffer.from(body.attestation.payload, 'base64').toString());
  const summary = 'The words of the reviewer stay on their computer.';
  assert.deepEqual(
    [predicate.verdict, predicate.summary, predicate.findings, body.for_maintainer],
    [
      'fail',
      `The reviewer objects to this change. ${summary}`,
      [{ ...at('docs/guide.md'), summary }],
      [{ ...at('src/old.ts'), summary }],
    ],
  );
  const [entry] = person.history();
  assert.deepEqual([entry!.outcome, entry!.objected], ['uploaded', true]);
  assert.match(entry!.detail, /left out, because it named a folder of this computer/);
  assert.match((await person.run(['history', '--sent', '1'], [], false)).text, /words were left out/);
});
const world_now = ({ lease }: { lease: { expires_at: number } }): number => lease.expires_at - HOUR;

test('an order that does not stand in the project is given back, and the third one stops everything', async (t) => {
  const world = await World.create();
  for (const number of [2, 3, 4]) world.addIssue(number);
  // After two jobs from one maintainer that came to nothing, the board gives out no more from there that day.
  const second = { owner: 'beta', name: 'tools' };
  world.addProject(second, POLICY);
  world.addIssue(1, second);
  // The service sees something else than everybody at GitHub.
  const real = withGitHub(world);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const answer = await real(input, init);
    const { host, pathname } = new URL(String(input));
    if (host !== 'api.github.com' || !/issues\/\d+$/.test(pathname)) return answer;
    return Response.json({ ...((await answer.json()) as object), body: 'Something harmless.' });
  };
  const { person, timer } = helper(t, world, 'grace', { fetch });
  assert.equal((await person.run(MANY, [], false)).code, 0);
  await person.joinOnly(world, [YES_BY_ITSELF, ANY]);
  for (const name of ['acme/widgets', 'beta/tools']) await person.run(['projects', 'register', name]);
  for (let count = 1; count <= 4; count++) {
    world.now += LOOK;
    await timer.start();
  }
  assert.equal(person.runs.length, 0, 'no assistant read it');
  assert.equal(world.sent('POST', '/release'), 3);
  assert.match(notices(person).hold?.text ?? '', /its text is not the one that stands in the project/);
});

test('a project that wants a signature is never done without a person', async (t) => {
  const world = await World.create();
  world.addProject(REPO, POLICY.replace('verified_only', 'verified_only, sign_off: dco'));
  const { person, timer } = helper(t, world, 'grace');
  await person.join(world, withRole('review,write'), [YES_BY_ITSELF, ANY]);
  assert.match((await person.run(['status'], [], false)).text, /helps by itself/);
  await person.run(['projects', 'register', 'acme/widgets']);
  world.now += LOOK;
  await timer.start();
  assert.equal(person.runs.length, 0);
});

test('other answers in the setup need another yes, and a smaller limit does not', async (t) => {
  const { person, timer, world } = await switchedOn(t);
  const setup = (from: string, to: string) =>
    person.run(
      [...REVIEWS, '--board', world.config.origin].map((arg) => (arg === from ? to : arg)),
      [],
      false,
    );
  assert.equal((await setup('3', '1')).code, 0);
  assert.equal(person.config().schedule.enabled, true);
  const { text } = await setup('review', 'write');
  assert.match(text, /does not help by itself any more until you say yes to it again/);
  assert.deepEqual([person.config().schedule.enabled, timer.known], [false, false]);
});

test('uninstalling takes the entry away first and leaves nothing behind', async (t) => {
  const { person, timer } = await switchedOn(t);
  const { code, text } = await person.run(['uninstall', '--yes'], [], false);
  assert.equal(code, 0, text);
  assert.match(text, /The entry in .* would be removed[\s\S]*The entry in the timer is removed/);
  assert.equal(timer.known, false);
  assert.ok(!existsSync(person.paths.config));
  assert.ok(!existsSync(person.paths.stateDir), 'the folder is empty and gone');
});

test('a yes to the watch changes nothing about the jobs that wait for the person', async (t) => {
  const { person, timer, world } = await switchedOn(t, ending('signed_out'));
  world.now += LOOK;
  await timer.start();
  const { hold } = notices(person);
  assert.match(hold?.text ?? '', /because of signed_out/);
  assert.equal(await watchByItself(new Context(person.deps()), 'watch'), null);
  assert.deepEqual(notices(person).hold, hold);
});

test('the watch goes on when only the jobs cannot start', async (t) => {
  const { person } = await switchedOn(t);
  change(person, { board: 'https://another.example' });
  const ctx = new Context(person.deps());
  assert.equal(await watchByItself(ctx, 'watch'), null);
  assert.equal(watchStore(ctx).load().by_itself?.yes, true);
  assert.match(notices(person).said ?? '', /not connected to the noticeboard/);
});

test('a computer that helps by itself never says that nothing starts by itself', async (t) => {
  const { person } = await switchedOn(t);
  const { text } = await person.run(['projects', 'add', 'acme/widgets'], [], false);
  assert.doesNotMatch(text, /Nothing starts by itself/);
  assert.match(text, /a job there can start without asking you/);
});

test('whoever takes the last project off the list hears what that means', async (t) => {
  const { person } = await switchedOn(t);
  const add = () => person.run(['projects', 'add', 'acme/widgets'], [], false);
  const said = async (action: string): Promise<string> => {
    await add();
    return (await person.run(['projects', action, 'acme/widgets'], [], false)).text;
  };
  const LAST = /last project that you chose/;
  assert.doesNotMatch(await said('remove'), LAST, 'they said yes to any project');
  change(person, { any_project: false });
  assert.match(await said('remove'), /can come from any project[\s\S]*finds no job by itself until/);
  await person.run(['schedule', 'off'], [], false);
  assert.match(await said('ignore'), /can come from any project that asks for help\.$/m);
  change(person, { wherever: false });
  assert.match(await said('ignore'), /No job can start until you choose another one/);
  await person.run(['projects', 'add', 'acme/other'], [], false);
  assert.doesNotMatch(await said('remove'), LAST);
});

test('settings from before a "stop" start nothing before the person knows it', async (t) => {
  const { person, timer, world } = await switchedOn(t);
  await person.run(['stop'], [], false);
  writeFileSync(person.paths.config, '{ damaged');
  const { text } = await person.run(['doctor'], [[/Bring those back\?/, 'yes']]);
  world.now += LOOK;
  await timer.start();
  assert.ok(person.runs.length === 0 || /by itself|resume/.test(text), text);
});

test('uninstalling takes nothing away from a job that is running', async (t) => {
  const { person } = await switchedOn(t);
  const lock = acquireLock(person.paths.workLock, 0);
  t.after(() => lock.release());
  await person.run(['uninstall', '--yes'], [], false);
  assert.ok(existsSync(person.paths.config), 'what the job uses is still there');
});

test('damaged settings do not keep the program from being removed', async (t) => {
  const { person, timer } = await switchedOn(t);
  writeFileSync(person.paths.config, '{ damaged');
  const { code, text } = await person.run(['uninstall', '--yes'], [], false);
  assert.equal(code, 0, text);
  assert.equal(timer.known, false);
  assert.ok(!existsSync(person.paths.config));
});
