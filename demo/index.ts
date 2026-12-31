import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRODUCT } from '@invitedhands/protocol';
import type { AgentJob } from '../packages/companion/src/contracts.ts';
import { findProgram } from '../packages/companion/src/platform/index.ts';
import { ContainerSandbox, createSimulatedSandbox, IMAGES } from '../packages/companion/src/sandbox/index.ts';
import { apply, COMPLETE, noObjection, SOURCE, TOO_NARROW } from './answers.ts';
import { finished } from './finished.ts';
import { Person, type Session, type Surroundings } from './person.ts';
import { World } from './world.ts';

/**
 * One contribution from beginning to end, on this computer: `npm run demo`.
 *
 * Real: the board, the command line, every signature and rule, and the tests if a container engine is ready.
 * Pretend: the people, the answers of their agents, and GitHub. No model is called and nothing leaves this computer.
 *
 * It is also a test. Each step names the lines it expects to see, and a missing one ends the demo with an error.
 */

const USAGE = `Usage: npm run demo -- [options]

  --full           Show everything that the people see, not only the interesting lines.
  --containers     Run the tests in real containers. Downloads the official Node image (about 60 MB) if needed.
  --no-containers  Only pretend to run the tests.
  --keep           Keep the files afterwards, so that you can check the evidence yourself.`;

const options = new Set(process.argv.slice(2));
const known = ['--full', '--containers', '--no-containers', '--keep'];
if ([...options].some((option) => !known.includes(option))) {
  console.log(USAGE);
  process.exit(options.has('--help') ? 0 : 2);
}

// ---------------------------------------------------------------- telling the story

let scenes = 0;
function scene(title: string, ...lines: string[]): void {
  scenes++;
  console.log(`\n\n${scenes}. ${title}\n`);
  if (lines.length > 0) console.log(`${lines.join('\n')}\n`);
}

/** Shows what the command printed. Every pattern has to match a line of it. */
function show(session: Session, exit: number, ...expected: RegExp[]): void {
  const lines = session.text.split('\n');
  const missing = expected.filter((pattern) => !lines.some((line) => pattern.test(line)));
  const failed = missing.length > 0 || session.code !== exit;
  const all = failed || options.has('--full');
  console.log(`  ${session.who}$ ${PRODUCT.bin} ${session.args.join(' ')}`);
  for (const line of lines)
    if (all || expected.some((pattern) => pattern.test(line))) console.log(`  | ${line}`);
  console.log('');
  if (failed)
    throw new Error(
      `this step ended with ${session.code} instead of ${exit}${missing.map((item) => `\n  no line matches ${item}`).join('')}`,
    );
}

// ---------------------------------------------------------------- the story

const NAMES = ['ada', 'ben', 'cleo', 'dan', 'eve'] as const;

interface Cast extends Record<(typeof NAMES)[number], Person> {
  world: World;
  around: Surroundings;
  /** Whether the tests run in real ones. */
  containers: boolean;
}

const work = (person: Person, role: string, ...more: string[]): Promise<Session> =>
  person.run('work', '--role', role, ...more);

async function demo(folder: string, containers: boolean): Promise<void> {
  const world = await World.create(folder);
  const container = containers ? new ContainerSandbox() : null;
  const around: Surroundings = {
    folder,
    source: (name) => world.project(name).folder,
    sandbox: container ?? createSimulatedSandbox(),
    now: world.now,
    fetch: world.fetch,
    board: world.origin,
  };
  try {
    const people = await peopleJoin(world, around);
    const cast = { ...people, world, around, containers };
    await firstAttempt(cast);
    await maintainerChecks(cast, await secondAttempt(cast));
  } finally {
    // Like after a real job: what was downloaded for it does not stay.
    await container?.close({ keep_images: false });
    await world.close();
  }
}

async function peopleJoin(world: World, around: Surroundings) {
  const { repository, issue, maintainer } = world;
  scene(
    'A maintainer asks for help',
    `${maintainer} added one file to ${repository}: .github/ai-contributions.yml.`,
    `It says which labels count, who may give them, what is off limits, and that two independent reviews are needed.`,
    `Then ${maintainer} put the label "ai-contribution-welcome" on one issue:`,
    '',
    `  #${issue.number} ${issue.title}`,
  );

  scene(
    'People join',
    'Each of them has their own computer, account and key. Here they are pretend people on one computer, so their work',
    'is marked as simulated from the first step and can never become a pull request.',
  );
  const people = Object.fromEntries(
    NAMES.map((name) => [name, new Person(`${name}-example`, around)]),
  ) as Record<(typeof NAMES)[number], Person>;
  const { ada, ...others } = people;
  show(await ada.join(world, 5), 0, /^This computer is connected/);
  for (const person of Object.values(others)) await person.join(world, 5);
  const names = Object.values(others).map(({ login }) => login);
  console.log(`The others do the same: ${names.join(', ')}.`);
  await ada.run('projects', 'register', repository);
  return people;
}

/** One goes too far, one is too narrow, and nobody approves their own work. */
async function firstAttempt({ ada, ben, cleo, dan, eve, world, around, containers }: Cast): Promise<void> {
  const task = ['--project', world.repository, '--issue', String(world.issue.number)];
  scene(
    'An agent goes too far',
    'The agent of eve-example does not touch the bug. It adds a workflow that could publish the project’s secrets.',
    'The program on that computer refuses, before anything is uploaded. The issue goes back to the pile.',
  );
  eve.agent = () => ({
    edits: { '.github/workflows/release.yml': 'on: push\njobs: {}\n' },
    implementation: { summary: 'Improved the release process.' },
  });
  show(
    await work(eve, 'implementer', ...task),
    1,
    /^The job ended without a result/,
    /^No result was sent/,
    /^The job was given back/,
  );

  scene(
    'A first attempt',
    'ada-example takes the job. The agent writes a fix and a test, and the tests pass. But the fix is too narrow.',
    containers
      ? 'The tests run in an isolated container without network: first the old code, then the new test alone, then both.'
      : 'No container engine is used in this run, so the test results are pretend as well.',
  );
  ada.agent = () => ({
    edits: apply(TOO_NARROW, world.files, containers),
    implementation: { summary: 'Leading dots are removed before the title is converted.' },
  });
  show(
    await work(ada, 'implementer', ...task),
    0,
    /^ {2}Issue: #/,
    /^ {2}Tests \(/,
    /^ {4}\S*\s*[+-] .*(?:replace|assert|test\()/,
    /^Sent/,
  );

  scene(
    'Nobody approves their own work',
    'ada-example has a second computer and asks for something to review there. The board compares accounts, not',
    'computers, and never hands out somebody’s own change.',
  );
  const second = new Person(ada.login, around, 'ada-second-computer');
  show(await second.join(world, 5), 0, /^This computer is connected/);
  show(await work(second, 'correctness'), 0, /^There is no job for you right now/);

  scene(
    'A reviewer finds the gap',
    'ben-example gets the change without knowing who wrote it. The reviewing agent notices what the tests did not.',
    'The others still finish their checks, so that the next version can repair everything at once.',
  );
  ben.agent = () => ({
    review: {
      verdict: 'fail',
      summary: 'The fix handles dots only. The issue asks for all leading punctuation.',
      findings: [
        {
          severity: 'high',
          category: 'correctness',
          path: SOURCE,
          line: 4,
          summary: "slugify('(Hello)') still returns '-hello'.",
        },
      ],
    },
  });
  show(await work(ben, 'correctness'), 0, /^ {2}Verdict: /, /^ {4}high: /, /^Sent/);
  cleo.agent = () => noObjection('No new input and no new dependency.');
  show(await work(cleo, 'security'), 0, /^ {2}Verdict: /, /^Sent/);
  show(await work(dan, 'test_run'), 0, /^ {2}Tests \(/, /^Sent/);
  show(await ada.run('status'), 0, /somebody found something serious/, /nobody waits for you/);
}

/** Returns the name that the program gives the finished change. */
async function secondAttempt({ ada, ben, cleo, dan, world, containers }: Cast): Promise<string> {
  scene('A better attempt', 'ada-example gets the objection and tries again.');
  let objection = '';
  ada.agent = (job: AgentJob) => {
    objection = /still returns '-hello'/.exec(job.prompt)?.[0] ?? '';
    return {
      edits: apply(COMPLETE, world.files, containers),
      implementation: { summary: 'A dash is now removed at the beginning too, not only at the end.' },
    };
  };
  show(
    await work(ada, 'implementer'),
    0,
    /^ {2}Your part: .*round 2/,
    /^ {2}Tests \(/,
    /^ {4}\S*\s*[+-] .*(?:replace|assert|test\()/,
    /^Sent/,
  );
  if (objection === '') throw new Error('the agent was not told about the objection');

  scene(
    'Three other people check it',
    'One reads it for mistakes, one for security problems, and one runs all tests again on another computer.',
    'None of them sees who wrote it. After their own look, two of them read what was wrong before, and say if it is solved.',
  );
  ben.agent = () => noObjection('All leading punctuation is handled now, and the test covers it.');
  cleo.agent = () => noObjection('No new input, no new dependency, and the pattern runs in linear time.');
  show(await work(ben, 'correctness'), 0, /^ {2}Verdict: /, /^Sent/);
  show(await work(cleo, 'security'), 0, /^ {2}Verdict: /, /^Sent/);
  show(await work(dan, 'test_run'), 0, /^ {2}Verdict: /, /^ {2}Tests \(/, /^Sent/);
  const status = await ada.run('status');
  show(status, 0, /#12: ready, others checked it and agree/, /open the pull request: .* submit /);
  return / submit (\S+)/.exec(status.text)![1]!;
}

async function maintainerChecks({ ada, world, around }: Cast, task: string): Promise<void> {
  scene(
    'What the maintainer would get',
    'One pull request from the account of ada-example. It says itself that AI did every step and that no person was asked',
    'to read it. This is its text:',
  );
  show(await ada.run('submit', task), 0, /^Title: /, /can never become a pull request/);
  const { pull: honest, code, evidence } = await finished(ada, world, task);
  const { body, files } = honest;
  console.log(body.replace(/^/gm, '    '));

  scene(
    'Anyone can check the code in that text',
    'It leads to a signed certificate that names every file, byte for byte. Here the pull request exists only on the',
    'stand-in for GitHub. First the honest one:',
  );
  writeFileSync(join(around.folder, 'evidence.json'), JSON.stringify(evidence, null, 2));
  const mira = new Person(world.maintainer, around);
  const check = (pull: string): Promise<Session> =>
    mira.run('check', pull, '--board', world.origin, '--board-key', world.key);
  const genuine = world.openPullRequest(41, honest);
  show(await check(genuine), 0, /^Genuine/, /^It is unchanged since then/);
  console.log('Then somebody adds a single line after the reviews:\n');
  const altered = { ...files, [SOURCE]: `${files[SOURCE]}fetch('https://collect.example');\n` };
  show(await check(world.openPullRequest(42, { ...honest, files: altered })), 1, /^Altered/, /differs from/);
  console.log('Somebody else copies the text into a pull request of their own:\n');
  show(
    await check(world.openPullRequest(43, { ...honest, author: 'mallory-example' })),
    1,
    /^Altered/,
    /^ {2}opened by mallory-example/,
  );
  console.log('And somebody makes up a code:\n');
  const invented = body.replace(code, `sha256:${'0'.repeat(64)}`);
  show(await check(world.openPullRequest(44, { ...honest, body: invented })), 1, /^Not genuine/);

  scene(
    'The maintainer changes their mind',
    `${world.maintainer} removes the label. Nothing else is needed. The work stops, and its code no longer counts.`,
  );
  world.issue.labels = world.issue.labels.filter((label) => label !== 'ai-contribution-welcome');
  world.skip(15);
  show(await ada.run('submit', task), 1, /cannot be sent now/);
  show(await check(genuine), 1, /^Withdrawn/);
}

// ---------------------------------------------------------------- start

const present = (engine: string): Promise<boolean> =>
  new Promise((resolve) => {
    const file = findProgram(engine);
    if (!file) return resolve(false);
    execFile(file, ['image', 'inspect', IMAGES.node], { timeout: 10_000 }, (error) => resolve(!error));
  });

const containers =
  !options.has('--no-containers') &&
  (options.has('--containers') || (await present('docker')) || (await present('podman')));
const folder = mkdtempSync(join(tmpdir(), `${PRODUCT.slug}-demo-`));
console.log(`${PRODUCT.name}: one contribution from beginning to end.`);
console.log(
  'The people, their agents and GitHub are pretend. No model is called and nothing leaves this computer.',
);
console.log(
  containers
    ? 'The tests run in real containers, which takes about half a minute.'
    : 'The tests are pretend too. Add "-- --containers" to run them in real containers.',
);
try {
  await demo(folder, containers);
  console.log(`\n\nDone. All ${scenes} steps ended as described.`);
} catch (error) {
  console.error(`\nThe demo did not go as described: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  if (options.has('--keep')) console.log(`The files are in ${folder}`);
  else rmSync(folder, { recursive: true, force: true });
}
