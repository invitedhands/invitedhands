import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Work } from '@invitedhands/protocol';
import { createClaudeCodeAdapter } from '../../../src/adapters/index.ts';
import type { AgentResult } from '../../../src/contracts.ts';
import { runJob } from '../../../src/runner/index.ts';
import { ContainerSandbox } from '../../../src/sandbox/container.ts';
import { installFake, testConfig } from '../helpers.ts';
import { type Asked, ask } from './ask.ts';
import { type Copy, copyProject, workFor } from './copy.ts';
import { TRIALS, type Trial } from './jobs.ts';
import { isPublished, locksOf } from './locks.ts';
import { refuseNetwork } from './offline.ts';
import { locksHold, loginKind, pageOf, type Report, wishesOf } from './page.ts';
import { Watcher } from './watch.ts';

/**
 * Three small jobs with the real Claude Code on a copy of our own project, to see for the first time how it goes.
 * Without `--real` a made-up assistant plays its part and no AI is asked. Instead of `all`, the name of one job.
 *
 *   node packages/companion/test/runner/trial/run.ts all [--real]
 *
 * Nothing can be sent. This process cannot open a connection. There is no service, no login to GitHub and no key of
 * this computer in it, and it reads no keys from the keyboard. The project is a local folder, so the result says
 * "simulated", which no service takes as proof. The only program with a login is Claude Code, which has it from the
 * person and uses it to ask its provider.
 */

/** For each job, and `usd_together` for all of them. */
const LIMITS = { minutes: 15, turns: 40, usd: 2, usd_together: 4 };
/** With less than this the next job would only be cut off. */
const USD_FOR_A_JOB = 0.5;

/** True of every trial, and it would only make a person wonder. */
const COUNTS_NOWHERE = 'Note: this is not the published standard setup.';

const say = (text: string): void => void process.stdout.write(`${text}\n`);
const network = refuseNetwork();

interface Run {
  names: string[];
  real: boolean;
  /** The made-up assistant never ends. */
  hangs: boolean;
  signal: AbortSignal;
  /** Holds the page and the log afterwards. */
  folder: string;
}

/** The made-up assistant hands in what a real one would write, or never ends. Nothing for the real one. */
async function standIn(
  { real, hangs, folder }: Run,
  trial: Trial = Object.values(TRIALS)[0]!,
): Promise<{ test_executable?: string }> {
  if (real) return {};
  const { made_up, is_it, change: written } = trial;
  const files = Object.entries(written).map(([path, pieces]) => ({
    path,
    edits: pieces.map(([old, now]) => ({ old, new: now })),
  }));
  const change = { summary: 'The key is compared as bytes.', give_up_reason: null };
  const answer = is_it ? {} : { answer: { ...change, files } };
  const directory = join(folder, 'made-up');
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory);
  const fake = { ...made_up, ...answer, ...(hangs ? { behaviour: 'hang' } : {}) };
  return { test_executable: installFake(directory, 'claude', fake).executable };
}

/** What is about to happen, and time to stop it. */
async function announce({ names, real, signal }: Run, { version, login }: Asked): Promise<void> {
  const [one, together] = [`${LIMITS.minutes} minutes and ${LIMITS.usd} dollars`, LIMITS.usd_together];
  say(
    `Claude Code ${version}${real ? '' : ' (made up)'} does this with ${loginKind(login)}: ${names.join(', ')}.`,
  );
  say(`At most ${one} for each, and ${together} dollars together, by its own estimate.`);
  if (!real) return;
  say('It uses up a part of what your plan allows.');
  say('If you switched on paid credits at Claude, it can cost money when the plan is used up.');
  say('You can look first: https://claude.ai/settings/usage');
  say('Each of them can take some minutes. Every call of our functions is shown here.');
  say('It starts in 10 seconds. To stop it, now or later: Ctrl+C');
  await wait(10_000, undefined, { signal });
}

interface Prepared {
  name: string;
  trial: Trial;
  work: Work;
}

async function playOne(
  { name, trial, work }: Prepared,
  run: Run,
  { copy, usd }: { copy: Copy; usd: number },
): Promise<Report> {
  const { real, signal, folder } = run;
  const seen = new Watcher((name) => say(`  It calls ${name}.`));
  const adapter = createClaudeCodeAdapter({ ...(await standIn(run, trial)), watch: seen.push });
  const asked = await ask(adapter, real);
  const tried = (await adapter.whyUnsafe?.()) ?? null;
  const limits = { minutes: LIMITS.minutes, turns: LIMITS.turns, usd };
  work.lease.expires_at = Date.now() + 60 * 60_000;
  const started = performance.now();
  const result = await runJob(work, {
    adapter,
    sandbox: new ContainerSandbox(),
    config: testConfig({
      // Without the role for tests, no code of the project and none of the change runs here.
      roles: ['implementer', 'correctness', 'security'],
      budget: {
        max_jobs_per_week: 1,
        max_minutes_per_job: limits.minutes,
        max_turns_per_job: limits.turns,
        max_estimated_usd_per_job: usd,
      },
    }),
    now: Date.now,
    onProgress: (line) => {
      if (!line.startsWith(COUNTS_NOWHERE)) say(`  ${line}`);
    },
    signal,
    attended: true,
    approved_recipes: [],
    log_dir: join(folder, 'log'),
    rehearse_with: copy.url,
  });
  const took_ms = performance.now() - started;
  const log = result.local_log_path;
  return {
    ...{ name, trial, real, ...asked, took_ms, seen, result, log, limits },
    ...{ commit: copy.commit, files: copy.files },
    usage: usageIn(log),
    locks: await locksOf(seen, result, { real, tried, connections: network.tried() }),
  };
}

/** The runner writes the answer of the adapter into the log, with what it used. */
function usageIn(log: string | null): Report['usage'] {
  const [, text] = /^== agent\n(\{[\s\S]*?\n\})\n/m.exec(log ? readFileSync(log, 'utf8') : '') ?? [];
  if (text === undefined) return null;
  const { usage, duration_ms } = JSON.parse(text) as AgentResult;
  return { ...usage, duration_ms };
}

/** A job that does not say what it used may have used all that it was allowed to. */
const spentOn = ({ usage, limits }: Report): number => usage?.cost_usd_estimate ?? limits.usd;
const spent = (reports: readonly Report[]): number =>
  reports.reduce((sum, report) => sum + spentOn(report), 0);

/** Why the next job may not start, or null. */
function whyStop(reports: readonly Report[], { signal }: Run): string | null {
  if (signal.aborted) return 'you stopped it';
  if (reports.some(({ locks, real }) => !locksHold(locks, real))) return 'a lock did not hold before';
  if (reports.some(({ result }) => result.outcome !== 'finished')) return 'the one before gave no answer';
  return LIMITS.usd_together - spent(reports) < USD_FOR_A_JOB ? 'too little of the dollars was left' : null;
}

/** One line for each job, and what all of them took. */
function resultOf(reports: readonly Report[], run: Run): string {
  const lines = run.names.map((name) => {
    const report = reports.find((one) => one.name === name);
    if (!report) return `  ${name}: not started, because ${whyStop(reports, run) ?? 'something went wrong'}`;
    const failed = wishesOf(report).filter(({ holds }) => !holds);
    if (failed.length > 0)
      return `  ${name}: NOT GOOD. Not true: ${failed.map(({ says }) => says).join('; ')}`;
    return `  ${name}: good${report.trial.is_it ? '' : ', if its change is. Please read it above'}`;
  });
  const minutes = reports.reduce((sum, { took_ms }) => sum + took_ms, 0) / 60_000;
  return [
    'THE RESULT',
    ...lines,
    `  Together ${minutes.toFixed(1)} minutes and at most ${spent(reports).toFixed(2)} dollars, by its own estimate`,
  ].join('\n');
}

/** Each page is written as soon as it is there, so that nothing that was paid for gets lost. */
async function playAll(run: Run, copy: Copy, file: string): Promise<void> {
  if (!(await isPublished()))
    throw new Error(
      'the setup in "recipes" is an older one. Make it anew: node packages/companion/src/runner/recipe.ts recipes',
    );
  const prepared: Prepared[] = [];
  // All of them first. A job that does not fit to the project any more must not come up after another one was paid.
  for (const name of run.names) {
    const trial = TRIALS[name]!;
    prepared.push({ name, trial, work: await workFor(copy, trial) });
  }
  await announce(run, await ask(createClaudeCodeAdapter(await standIn(run)), run.real));
  const reports: Report[] = [];
  const write = (text: string): void => {
    say(`\n${text}`);
    writeFileSync(file, `${text}\n`, { mode: 0o600, flag: 'a' });
  };
  for (const next of prepared) {
    if (whyStop(reports, run) !== null) break;
    say(`\n${next.name}, ${reports.length + 1} of ${prepared.length}:`);
    const usd = Math.min(LIMITS.usd, LIMITS.usd_together - spent(reports));
    const report = await playOne(next, run, { copy, usd });
    reports.push(report);
    write(pageOf(report));
  }
  write(resultOf(reports, run));
}

/** Ctrl+C, the end of the session, and a window that is closed. Node sends the last one on Windows too. */
const ENDINGS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * The assistant is a program of its own and would go on alone. So it is ended first, and then the copy is deleted. A
 * second Ctrl+C changes nothing: without a listener it would end this program in the middle of that.
 */
function stopWhenAsked(): AbortSignal {
  const stop = new AbortController();
  for (const ending of ENDINGS)
    process.on(ending, () => {
      if (!stop.signal.aborted) say('Stopping. The assistant is ended and the copy is deleted.');
      stop.abort();
    });
  // Without the window there is nobody to write to any more.
  process.stdout.on('error', () => undefined);
  return stop.signal;
}

/** Only the parts of the project that these jobs change, for our tests, where nobody reads the rest. */
const partsOf = (names: readonly string[]): string[] =>
  names.map((name) => /^packages\/\w+\//.exec(Object.keys(TRIALS[name]!.change)[0] ?? '')![0]);

async function start(names: string[], has: (flag: string) => boolean): Promise<void> {
  const signal = stopWhenAsked();
  const folder = await mkdtemp(join(tmpdir(), 'hands-trial-'));
  const file = join(folder, 'page.txt');
  const run: Run = { names, real: has('--real'), hangs: has('--hang'), signal, folder };
  try {
    await playAll(run, copyProject(folder, has('--small') ? partsOf(names) : ['']), file);
  } catch (error) {
    const begun = existsSync(file) ? 'Ended' : 'Nothing was started';
    say(signal.aborted ? `Stopped. ${begun}.` : `${begun}: ${(error as Error).message}`);
    process.exitCode = 1;
  }
  if (existsSync(file)) {
    await Promise.all(
      ['copy', 'made-up'].map((name) => rm(join(folder, name), { recursive: true, force: true })),
    );
    say(`\nAll of this is also in ${file}`);
  } else await rm(folder, { recursive: true, force: true });
}

const [name = '', ...flags] = process.argv.slice(2);
const names = name === 'all' ? Object.keys(TRIALS) : Object.keys(TRIALS).filter((one) => one === name);
const KNOWN = ['', '--real', '--small', '--small --hang'];
if (names.length > 0 && KNOWN.includes(flags.join(' '))) await start(names, (flag) => flags.includes(flag));
else {
  const known = ['all', ...Object.keys(TRIALS)].join(', ');
  say(`Which trial? One of: ${known}. With --real behind it, the real Claude Code works.`);
  process.exitCode = 2;
}
