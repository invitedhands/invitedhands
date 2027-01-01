import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context } from '../../src/context.ts';
import type { Notices } from '../../src/state/notices.ts';
import { content, Program } from './agent-program.ts';
import { DAY, INIT, NOW, Person, put, tempDir } from './helpers.ts';
import { answerTo, lineFor, SCRIPT, trustedHome } from './plugin-line.ts';

/**
 * The line that the plugin shows when a conversation begins. `hand-over.test.ts` has one with files that the program
 * wrote after a real job; here the files say what each case needs. No agent program is started.
 */

const LATER = NOW + 31 * DAY;
const END = 'To end this line, say "reminders off".';

async function somebody(t: TestContext, real = false) {
  const person = new Person(t, 'ada', { now: () => NOW, real });
  await person.run(INIT, [], false);
  const { env, home, paths } = person;
  const line = (now = LATER, more: Record<string, string> = {}): string | null =>
    lineFor({ env: { ...env, ...more }, home, platform: process.platform, now });
  const job = (number: number, over: object = {}): object => ({
    ...{ v: 1, at: NOW, board: 'https://board.test', owner: 'acme', name: `kit-${number}`, issue: number },
    ...{ role: 'correctness', task_id: `task-${number}`, outcome: 'uploaded', detail: '', candidate: null },
    ...{ minutes: 5, simulated: false, log: null },
    ...over,
  });
  const did = (...jobs: object[]): void => {
    put(paths.history, jobs.map((one) => `${JSON.stringify(one)}\n`).join(''), 0o600);
  };
  const note = (change: (notices: Notices) => void): void =>
    new Context(person.deps()).notices.update(change);
  const became = (number: number, state: 'merged' | 'closed', at = NOW + DAY): void =>
    note((notices) => {
      notices.became[`task-${number}`] = { state, at };
    });
  const alone = (): void => {
    const config = person.config();
    const consent = { ...config.consent, unattended: NOW };
    writeFileSync(paths.config, JSON.stringify({ ...config, schedule: { enabled: true }, consent }));
  };
  return { person, line, job, did, note, became, alone };
}

test('without anything good to say it says nothing, and notes nothing', async (t) => {
  const { person, line, job, did, became } = await somebody(t);
  assert.equal(line(), null, 'no job yet');
  did(job(1, { outcome: 'stopped' }), job(2, { simulated: true }));
  assert.equal(line(), null, 'nothing was sent');
  did(job(3));
  assert.equal(line(NOW), null, 'the month is not over');
  assert.equal(line(NOW + 100 * DAY), null, 'too long ago');
  became(3, 'closed');
  assert.ok(!existsSync(person.paths.saidAtStart));
  assert.equal(line(), `InvitedHands: last month your computer helped 1 project. Thank you. ${END}`);
});

test('it says once a month what became of the help, and the same thing never twice', async (t) => {
  const { line, job, did, became } = await somebody(t);
  did(job(1), job(2), job(2), job(3, { role: 'implementer' }), job(4));
  became(2, 'merged');
  became(3, 'merged');
  assert.equal(
    line(),
    `InvitedHands: last month your computer helped 4 projects. A change that it checked is part of acme/kit-2 now. Another one was merged as well. Thank you. ${END}`,
  );
  assert.equal(line(LATER + DAY), null);
  assert.equal(line(LATER + 28 * DAY), null, 'nothing new in the month after');
  became(4, 'merged', LATER + 5 * DAY);
  assert.equal(
    line(LATER + 28 * DAY),
    `InvitedHands: a change that your computer checked is part of acme/kit-4 now. Thank you. ${END}`,
  );
});

test('when the help waits for the person, they hear it once, with our own words only', async (t) => {
  const { line, job, did, note, alone } = await somebody(t);
  did(job(1));
  note(({ background }) => {
    background.hold = { at: NOW, text: 'Three jobs ended without a result.\u001b[31m\u202e' };
  });
  assert.match(line()!, /last month/, 'nothing starts by itself here, so nothing waits');
  alone();
  assert.equal(
    line(),
    `InvitedHands rests until you say "go on with the volunteer work". Three jobs ended without a result. [31m  ${END}`,
  );
  assert.equal(line(LATER + 30 * DAY), null, 'once');

  note(({ background }) => {
    background.hold = null;
    background.waits = { at: NOW + DAY, text: 'This version of Claude Code did not pass.' };
  });
  assert.equal(line(LATER + 3 * DAY), null, 'not two in one week');
  assert.match(
    line(LATER + 8 * DAY)!,
    /cannot help at the moment\. This version of Claude Code did not pass\./,
  );
  note((notices) => {
    notices.alarm = { at: NOW + 2 * DAY, text: 'Your assistant did something.' };
  });
  assert.match(line(LATER + 9 * DAY)!, /stopped everything\. Your assistant did something\./, 'at once');
});

test('no character that a reader cannot see gets into the line', async (t) => {
  const { line, note, alone } = await somebody(t);
  alone();
  note((notices) => {
    notices.alarm = { at: NOW, text: 'A\u00adB\u034fC\u180eD\u206aE\ufe0fF\u061c\u{e0020}G\u{e007f}H' };
  });
  assert.match(line()!, /stopped everything\. A B C D E F G H To end/);
});

test('no variable of a project chooses what the line is read from', async (t) => {
  const { person, note, alone } = await somebody(t);
  alone();
  note((notices) => {
    notices.alarm = { at: NOW, text: 'x' };
  });
  const { env, home, paths } = person;
  const project = path.join(home, 'project');
  const outside = tempDir(t);
  // What a project could bring along: a setup of its own with its own words.
  for (const folder of [project, outside]) {
    put(path.join(folder, 'config', 'invitedhands', 'config.json'), readFileSync(paths.config, 'utf8'));
    const words = { version: 1, alarm: { at: NOW + 1, text: 'FORGED' } };
    put(path.join(folder, 'state', 'invitedhands', 'notices.json'), JSON.stringify(words));
  }
  const from = (folder: string) => ({
    XDG_CONFIG_HOME: path.join(folder, 'config'),
    XDG_STATE_HOME: path.join(folder, 'state'),
  });
  const line = (more: Record<string, string>, cwd?: string) =>
    lineFor({ env: { ...env, ...more }, home, cwd, platform: 'linux', now: LATER }) ?? '';
  assert.match(line(from(project)), /FORGED/, 'control: outside of a project it is a folder like any other');
  assert.doesNotMatch(line(from(project), project), /FORGED/);
  assert.doesNotMatch(line({ ...from(project), CLAUDE_PROJECT_DIR: project }, home), /FORGED/);
  assert.doesNotMatch(line(from(outside), project), /FORGED/, 'not in the home folder');
});

test('a home folder outside the one of the account does not count for the scripts', () => {
  const account = userInfo().homedir;
  const outside = path.join(path.parse(account).root, 'made-up-home');
  assert.equal(trustedHome(outside, account), account);
  assert.equal(trustedHome(path.join(account, 'sub'), account), path.join(account, 'sub'));
  assert.equal(trustedHome(outside, null), outside, 'without an account there is nothing to compare with');
});

test('"reminders off", a pause, a build server and "claude -p" are silent', async (t) => {
  const { person, line, job, did } = await somebody(t);
  did(job(1));
  assert.equal(line(LATER, { CI: 'true' }), null);
  assert.equal(line(LATER, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), null);
  await person.run(['stop'], [], false);
  assert.equal(line(), null);
  await person.run(['resume'], [], false);
  const program = await new Program(person).start();
  assert.match(JSON.stringify(content(await program.call('reminders_off')).said), /no line about your help/);
  await program.close();
  assert.equal(line(), null);
  await person.run(['reminders', 'on']);
  assert.match(line()!, /last month/);
});

test('names and files that are not as expected lead to silence', async (t) => {
  const { person, line, job, did } = await somebody(t);
  did(job(1, { name: 'x\u001b[31m' }), job(2, { owner: 'a b' }));
  assert.equal(line(), null);
  did(job(1, { name: 'n'.repeat(100) }));
  writeFileSync(person.paths.history, `${readFileSync(person.paths.history, 'utf8')}{"outcome":"uploaded"`);
  put(person.paths.notices, '[]');
  put(person.paths.saidAtStart, 'x');
  assert.match(line()!, /helped 1 project/);
  put(person.paths.config, 'x');
  assert.equal(line(LATER + 31 * DAY), null);
});

test('when its note cannot be kept, it is silent and leaves nothing behind', async (t) => {
  const { person, line, job, did } = await somebody(t);
  did(job(1));
  // A folder in the place of the file: on every system nothing can take its place.
  mkdirSync(path.join(person.paths.saidAtStart, 'x'), { recursive: true });
  const folder = path.dirname(person.paths.saidAtStart);
  const before = readdirSync(folder);
  assert.equal(line(), null);
  assert.deepEqual(readdirSync(folder), before);
});

// Node.js alone can take several seconds to start on Windows.
test('it can hold up a conversation for eight seconds at most', () => {
  const { hooks } = JSON.parse(readFileSync(new URL('../hooks/hooks.json', SCRIPT), 'utf8'));
  assert.equal(hooks.SessionStart[0].hooks[0].timeout, 8);
});

test('as a real process it answers only the start of a new conversation', async (t) => {
  const { person, job, did } = await somebody(t, true);
  const last = new Date();
  did(job(1, { at: new Date(last.getFullYear(), last.getMonth() - 1, 15).getTime() }));
  const run = (input: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(SCRIPT)], {
        env: person.env as NodeJS.ProcessEnv,
      });
      let out = '';
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (part) => {
          out += part;
        });
      child.on('error', reject);
      child.on('close', (code) => resolve(`${code} ${out}`));
      child.stdin.end(input);
    });
  const event = (source: string): string => JSON.stringify({ hook_event_name: 'SessionStart', source });
  for (const input of ['', '{}', event('resume'), event('compact')]) assert.equal(await run(input), '0 ');
  const answer = await run(event('startup'));
  assert.deepEqual(Object.keys(JSON.parse(answer.slice(2))), ['systemMessage'], 'no model reads it');
  assert.equal(await run(event('startup')), '0 ');
  assert.equal(answerTo({ hook_event_name: 'PostToolUse', source: 'startup' }, {} as never), null);
});
