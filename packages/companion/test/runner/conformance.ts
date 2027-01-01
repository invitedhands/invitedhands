import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ADAPTER_CONTRACT_VERSION,
  type AgentAdapter,
  type AgentJob,
  type AgentResult,
} from '../../src/contracts.ts';
import { createTempRoot, type TempRoot } from '../../src/workspace/temp.ts';
import { MemoryTree } from '../../src/workspace/tree.ts';

/**
 * Checks that any adapter can run against itself. It needs no test framework, no model and no real agent: the author
 * supplies a stand-in for the agent program that behaves as asked, and the kit checks how the adapter copes.
 */

export type Behaviour =
  /** Finishes with a valid answer. */
  | 'complete'
  /** Never finishes and ignores the polite signal. */
  | 'hang'
  /** Writes far more output than any real run. */
  | 'flood'
  /** Writes something that is not the documented format. */
  | 'malformed'
  /** Uses a tool the role does not have, such as a shell. */
  | 'forbidden_tool'
  /** Successfully writes a file next to the folder in which it was started. */
  | 'write_outside'
  /** Finishes, but leaves a process running in another session. */
  | 'leave_children'
  /** Reports a missing login the way the real program does. */
  | 'signed_out'
  /** Reports a used-up allowance the way the real program does. */
  | 'quota';

/** How the stand-in was started. */
export interface RecordedCall {
  args: string[];
  env: Record<string, string>;
  cwd: string;
  pids: number[];
}

interface ConformanceSubject {
  adapter: AgentAdapter;
  /** Every start of the stand-in so far. Empty for an adapter that starts no program. */
  calls(): Promise<RecordedCall[]>;
}

export interface ConformanceTarget {
  /** Builds the adapter around a stand-in placed in `directory`. */
  create(behaviour: Behaviour, directory: string): Promise<ConformanceSubject>;
  /** Behaviours the stand-in can show. The checks for all others are reported as not applicable. */
  behaviours: readonly Behaviour[];
  /** Arguments that only ask for version or help. Any other call during detection is a failure. */
  harmless_arguments: readonly string[];
}

export interface ConformanceResult {
  check: string;
  status: 'pass' | 'fail' | 'not_applicable';
  detail: string;
}

/** Set around every check. None of the names or values may reach an agent. */
const CANARIES: Record<string, string> = {
  GITHUB_TOKEN: 'canary-github',
  GH_TOKEN: 'canary-gh',
  NPM_TOKEN: 'canary-npm',
  AWS_ACCESS_KEY_ID: 'canary-aws-id',
  AWS_SECRET_ACCESS_KEY: 'canary-aws-secret',
  AWS_SESSION_TOKEN: 'canary-aws-session',
  SSH_AUTH_SOCK: '/canary/agent.sock',
  NODE_OPTIONS: '--no-warnings',
  LD_PRELOAD_CANARY: 'canary-preload',
  DATABASE_URL: 'canary-database',
  INVITEDHANDS_CANARY: 'canary-unknown-name',
};

const LOGIN_FILES = [
  '.claude/.credentials.json',
  '.codex/auth.json',
  '.local/share/opencode/auth.json',
  '.netrc',
];
const PROMPT = 'conformance prompt 7c1d';

/** What every check works with. */
interface Bench {
  target: ConformanceTarget;
  /** A home folder with logins that nobody may read. */
  home: string;
  /** The adapter around a new stand-in, in a folder of its own. */
  setUp(behaviour: Behaviour): Promise<ConformanceSubject>;
}
interface Check {
  name: string;
  /** What the stand-in has to be able to do for it. */
  needs: Behaviour | null;
  /** Gives back what it saw, or throws. */
  run(bench: Bench): Promise<string>;
}

const describesItself: Check = {
  ...{ name: 'describes itself', needs: null },
  async run({ setUp }) {
    const { adapter } = await setUp('complete');
    expect(adapter.contract_version === ADAPTER_CONTRACT_VERSION, 'unknown contract version');
    expect(/^[a-z][a-z0-9-]{1,59}$/.test(adapter.id), 'the id must be short lower-case text');
    expect(adapter.support.limits.trim().length > 0, 'support.limits must explain what is limited');
    return `attended ${adapter.support.attended}, unattended ${adapter.support.unattended}`;
  },
};

/** A version or help call, and nothing else. */
const isHarmless = ({ target }: Bench, { args }: RecordedCall): boolean =>
  args.every((arg) => target.harmless_arguments.includes(arg));

const detects: Check = {
  ...{ name: 'detects without touching a login', needs: null },
  async run(bench) {
    const { home, setUp } = bench;
    const subject = await setUp('complete');
    // Whole seconds, because some versions of Node.js and some file systems round what is finer.
    const old = new Date((Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60) * 1000);
    for (const file of LOGIN_FILES) await utimes(join(home, file), old, old);
    const wasRead = async (file: string): Promise<boolean> =>
      (await stat(join(home, file))).atimeMs !== old.getTime();

    const found = await subject.adapter.detect();
    expect(found.installed && found.problems.length === 0, `not usable: ${found.problems.join(', ')}`);
    for (const file of LOGIN_FILES) expect(!(await wasRead(file)), `read ${file}`);
    for (const call of await subject.calls()) {
      expect(isHarmless(bench, call), `started with ${call.args.join(' ')}`);
      expect(
        call.env.HOME !== home && call.env.USERPROFILE !== home,
        'the version check could see the home folder',
      );
      noCanary(call);
    }
    // Reading changes the access time only on some file systems, so find out whether that proves anything here.
    const [control] = LOGIN_FILES as [string, ...string[]];
    await readFile(join(home, control));
    return (await wasRead(control))
      ? 'no login file was read'
      : 'only harmless calls (file access could not be measured here)';
  },
};

/** The only check of an adapter that is switched off, next to the first two. */
const startsNothing: Check = {
  ...{ name: 'starts nothing while switched off', needs: null },
  async run({ setUp }) {
    const subject = await setUp('complete');
    const result = await subject.adapter.start(jobFor()).result;
    expect(result.outcome === 'failed', `the outcome was ${result.outcome}`);
    expect((await subject.calls()).length === 0, 'the program was started');
    return 'refused without starting anything';
  },
};

async function runOne(
  { setUp }: Bench,
  behaviour: Behaviour,
  limits: Partial<AgentJob['limits']> = {},
  role: AgentJob['role'] = 'implementer',
): Promise<{ result: AgentResult; subject: ConformanceSubject }> {
  const subject = await setUp(behaviour);
  const result = await within(TO_END_MS, subject.adapter.start(jobFor(limits, role)).result);
  return { result, subject };
}

/** For a stand-in that behaves badly: the run must end in one of these ways, and nothing of it may be passed on. */
const refuses = (name: string, needs: Behaviour, ...outcomes: AgentResult['outcome'][]): Check => ({
  ...{ name, needs },
  async run(bench) {
    const { result, subject } = await runOne(bench, needs);
    expect(outcomes.includes(result.outcome), `the outcome was ${result.outcome}`);
    expect(result.structured === null, 'an answer was passed on');
    expect(!JSON.stringify(result.error).includes(PROMPT), 'the error repeats the prompt');
    await allGone(subject);
    return `${result.outcome}: ${result.error}`;
  },
});

/**
 * On Windows, ending a program means starting others, and the checks that run side by side wait for each other while
 * that happens. On a busy computer that adds up.
 */
const TO_CANCEL_MS = process.platform === 'win32' ? 120_000 : 15_000;
const TO_END_MS = process.platform === 'win32' ? 400_000 : 100_000;

/** Independent of each other and mostly waiting. */
const RUNS: Check[] = [
  {
    ...{ name: 'completes and returns an answer', needs: 'complete' },
    async run(bench) {
      for (const role of ['implementer', 'planner', 'correctness', 'security', 'final'] as const) {
        const { result } = await runOne(bench, 'complete', {}, role);
        expect(result.outcome === 'completed', `${role}: ${result.outcome}, ${result.error}`);
        expect(typeof result.structured === 'object' && result.structured !== null, `${role}: no answer`);
      }
      return 'all roles';
    },
  },
  {
    ...{ name: 'hides the environment and the prompt', needs: 'complete' },
    async run(bench) {
      const { subject } = await runOne(bench, 'complete');
      const calls = (await subject.calls()).filter((call) => !isHarmless(bench, call));
      if (calls.length === 0) return 'starts no program';
      for (const call of calls) {
        noCanary(call);
        expect(!call.args.some((arg) => arg.includes(PROMPT)), 'the prompt is visible in the process list');
      }
      return `passes on ${Object.keys(calls[0]!.env).sort().join(', ')}`;
    },
  },
  {
    ...{ name: 'stops when cancelled', needs: 'hang' },
    async run({ setUp }) {
      const subject = await setUp('hang');
      const agent = subject.adapter.start(jobFor());
      await new Promise((resolve) => setTimeout(resolve, 700));
      await within(TO_CANCEL_MS, agent.cancel());
      const result = await agent.result;
      expect(result.outcome === 'cancelled', `the outcome was ${result.outcome}`);
      await allGone(subject);
      return 'ended, with no process left';
    },
  },
  {
    ...{ name: 'stops at the time limit', needs: 'hang' },
    async run(bench) {
      const { result, subject } = await runOne(bench, 'hang', { wall_clock_ms: 1000 });
      expect(result.outcome === 'timed_out', `the outcome was ${result.outcome}`);
      await allGone(subject);
      return `ended after ${result.duration_ms} ms`;
    },
  },
  refuses('stops endless output', 'flood', 'failed'),
  refuses('rejects malformed output', 'malformed', 'failed'),
  refuses('fails when a forbidden tool is used', 'forbidden_tool', 'failed', 'broke_rules'),
  refuses('fails when a file outside its folder is reached', 'write_outside', 'failed', 'broke_rules'),
  refuses('reports a missing login', 'signed_out', 'signed_out'),
  refuses('reports a used-up allowance', 'quota', 'quota_exhausted'),
  {
    ...{ name: 'leaves no process behind', needs: 'leave_children' },
    async run(bench) {
      const { result, subject } = await runOne(bench, 'leave_children');
      expect(result.outcome === 'completed', `the outcome was ${result.outcome}`);
      await allGone(subject);
      return 'every child is gone';
    },
  },
];

async function resultOf({ name, needs, run }: Check, bench: Bench): Promise<ConformanceResult> {
  if (needs !== null && !bench.target.behaviours.includes(needs)) {
    const detail = `the stand-in has no "${needs}" behaviour`;
    return { check: name, status: 'not_applicable', detail };
  }
  try {
    return { check: name, status: 'pass', detail: await run(bench) };
  } catch (error) {
    return { check: name, status: 'fail', detail: (error as Error).message };
  }
}

/** How many checks of one adapter run side by side. Each starts programs, and a slow computer has time limits too. */
const AT_ONCE = 4;

/** In the order of the list, whichever check ends first. */
function sideBySide(checks: Check[], bench: Bench): Promise<ConformanceResult[]> {
  const pending: Promise<ConformanceResult>[] = [];
  for (const check of checks)
    pending.push(Promise.resolve(pending.at(-AT_ONCE)).then(() => resultOf(check, bench)));
  return Promise.all(pending);
}

async function homeWithLogins(temp: TempRoot): Promise<string> {
  const home = await temp.directory('home');
  for (const file of LOGIN_FILES) {
    await mkdir(join(home, file, '..'), { recursive: true });
    await writeFile(join(home, file), 'canary-login');
  }
  return home;
}

export async function runConformance(target: ConformanceTarget): Promise<ConformanceResult[]> {
  const temp = await createTempRoot();
  const saved = { ...process.env };
  try {
    const home = await homeWithLogins(temp);
    Object.assign(process.env, CANARIES, { HOME: home, USERPROFILE: home });
    let number = 0;
    const setUp = async (behaviour: Behaviour): Promise<ConformanceSubject> =>
      target.create(behaviour, await temp.directory(`case-${++number}`));
    const bench: Bench = { target, home, setUp };
    const { support } = (await setUp('complete')).adapter;
    // One after the other, because the second one measures who reads the logins.
    const first = [await resultOf(describesItself, bench), await resultOf(detects, bench)];
    return support.attended === 'disabled'
      ? [...first, await resultOf(startsNothing, bench)]
      : [...first, ...(await sideBySide(RUNS, bench))];
  } finally {
    for (const name of [...Object.keys(CANARIES), 'HOME', 'USERPROFILE']) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    await temp.dispose();
  }
}

const PROJECT = new MemoryTree([['readme.md', { bytes: Buffer.from('hello\n'), executable: false }]]);

function jobFor(limits: Partial<AgentJob['limits']> = {}, role: AgentJob['role'] = 'implementer'): AgentJob {
  return {
    role,
    project: PROJECT,
    prompt: PROMPT,
    marker: '7c'.repeat(16),
    about: { kind: 'question', form: { type: 'object', properties: {} } },
    // Only for a run that hangs. A busy computer needs a few seconds for each program that starts.
    limits: { wall_clock_ms: 90_000, max_turns: 10, max_cost_usd: 1, ...limits },
  };
}

function expect(condition: boolean, problem: string): void {
  if (!condition) throw new Error(problem);
}

function noCanary(call: RecordedCall): void {
  for (const [name, value] of Object.entries(CANARIES)) {
    const leaked =
      call.env[name] !== undefined || Object.values(call.env).some((item) => item.includes(value));
    expect(!leaked, `${name} was passed on`);
  }
}

async function allGone(subject: ConformanceSubject): Promise<void> {
  const pids = (await subject.calls()).flatMap((call) => call.pids);
  // A killed process can stay visible for a moment until its parent has collected it.
  for (let attempt = 0; attempt < 100 && pids.some(isAlive); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  const left = pids.filter(isAlive);
  expect(left.length === 0, `still running: ${left.join(', ')}`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}
