import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { Timer } from '../../../packages/companion/src/background/timer.ts';
import { Context } from '../../../packages/companion/src/context.ts';
import { content, Program, type Response } from '../../../packages/companion/test/cli/agent-program.ts';
import { FakeTimer } from '../../../packages/companion/test/cli/by-itself.ts';
import { Person, reviewWaiting } from '../../../packages/companion/test/cli/helpers.ts';

/**
 * Volunteers answer in a form that their assistant's program shows. What the real program does with a form
 * was measured on 2026-12-29 with Claude Code 2.1.358, offline and against a made-up AI, see
 * `docs/security/assistant-first-review.md`. Here it is played.
 */

/**
 * What a person can read of a message in a window of 80 columns. Up to four rows are shown whole. Of a longer text there
 * are three rows and "… (+10 more lines)", and no key shows the rest. A row that is too long is cut and not wrapped.
 */
function visible(message: string): string {
  const rows = message.split('\n').map((line) => [...line].slice(0, 74).join(''));
  return rows.slice(0, rows.length <= 4 ? 4 : 3).join('\n');
}

const OFFER = { repository: 'acme/widgets' };
const YES: Response[] = [/^One job now$/, /^Yes, start$/, /^Yes, send it/];

/** What the person sees, from the first question to the last. */
async function screens(t: TestContext): Promise<string[]> {
  const { person } = await reviewWaiting(t);
  const program = await new Program(person, { version: '2025-11-25' }).start();
  program.answers.push(...YES);
  await program.call('offer_contribution', OFFER);
  await program.close();
  assert.equal(program.forms.length, 3, 'control: the offer, the job, the result');
  return program.forms.map(({ message }) => visible(message));
}

test('control: a short form is shown whole, and of a long one only the beginning', () => {
  assert.equal(visible('a\nb\nc\nd'), 'a\nb\nc\nd');
  assert.equal(visible('a\nb\nc\nd\ne'), 'a\nb\nc');
});

test('whoever says yes to a project has seen the question', async (t) => {
  assert.match((await screens(t))[0]!, /Would you like to help\?/);
});

test('whoever starts a job has seen the question, and that it uses their AI plan', async (t) => {
  const seen = (await screens(t))[1]!;
  assert.match(seen, /Do this job now\?/);
  assert.match(seen, /AI plan/);
});

test('whoever sends a result has seen that it is sent', async (t) => {
  assert.match((await screens(t))[2]!, /Send this result/);
});

test('without a person at the program, an answer counts for nothing', async (t) => {
  const { person } = await reviewWaiting(t);
  // Claude Code sets this itself, and a project cannot change it. In a terminal it is `cli`.
  const env = { ...person.env, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
  const program = await new Program(person, { version: '2025-11-25', deps: { env } }).start();
  program.answers.push(...YES);
  const reply = await program.call('offer_contribution', OFFER);
  await program.close();
  assert.equal(program.forms.length, 0);
  assert.match(String(content(reply).error), /Nothing was (started|changed)/);
  assert.equal(person.runs.length, 0);
});

test('the timer looks for programs in no folder of a project', async (t) => {
  const person = new Person(t, 'grace');
  const project = join(person.home, 'work', 'theirs');
  // Common ways: an environment of Python that is switched on, and `direnv` with `PATH_add bin`.
  const theirs = [join(project, '.venv', 'bin'), join(project, 'bin')];
  const own = join(person.home, '.local', 'bin');
  for (const folder of [join(project, '.git'), own, ...theirs]) mkdirSync(folder, { recursive: true });
  person.env.PATH = [...theirs, own].join(delimiter);
  const timer = new Timer(new Context(person.deps(undefined, { system: new FakeTimer(), cwd: project })));
  await timer.add(5);
  const entry = timer.files.map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.notEqual(entry, '', 'control');
  assert.deepEqual(
    theirs.filter((folder) => entry.includes(folder)),
    [],
  );
});
