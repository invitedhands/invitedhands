import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, parse } from 'node:path';
import { z } from 'zod';
import {
  ADAPTER_CONTRACT_VERSION,
  type AgentAdapter,
  type AgentJob,
  type AgentResult,
  type AgentRun,
  type AuthStatus,
  type Detection,
} from '../contracts.ts';
import { accountHome, HERE, isInProject, isOwnPlace } from '../platform/index.ts';
import { type Ended, handedIn, whyNoAnswer } from '../runner/functions/open.ts';
import { type Running, startFunctions } from '../runner/functions/start.ts';
import { runManaged, type StopReason, startManaged } from '../runner/process.ts';
import { createStartFolder, createTempRoot, type TempRoot, whyNoStart } from '../workspace/temp.ts';
import {
  CLAUDE_FIXED_ENV,
  CLAUDE_OWN_ENV,
  claudeArguments,
  claudeFunctions,
  claudeTemp,
  claudeTools,
  FIRST_MESSAGE,
  SERVER,
  systemTemp,
} from './claude-start.ts';
import { ClaudeStream, type Ending } from './claude-stream.ts';
import { whyUnsafe } from './claude-try.ts';
import { agentEnvironment } from './environment.ts';
import { detectExecutable } from './executable.ts';

/** Runs the person's own, unmodified `claude` program with its own login. */

const RULE = {
  name: 'claude',
  // First version that can leave files out of messages.
  minimum: [2, 1, 299],
  help: ['--help'],
  // --max-turns is documented online but absent from the help text, so it cannot be checked here. Turns are
  // counted from the event stream as well.
  required_flags: [
    '--print',
    '--restricted',
    '--strict-mcp-config',
    '--mcp-config',
    '--disable-slash-commands',
    '--no-chrome',
    '--tools',
    '--allowedTools',
    '--permission-mode',
    '--permission-prompts',
    '--max-budget-usd',
    '--no-session-persistence',
    '--output-format',
    '--verbose',
  ],
} as const;

interface ClaudeCodeOptions {
  /** Carry on when the provider warns that the plan allowance is running low. Off by default, and only while the person is there. */
  ignore_allowance_warning?: boolean;
  /** A stand-in for the real program. Everything produced with one is reported as simulated. */
  test_executable?: string;
  /** Sees what the program says about itself, as it comes. Only for our own trial, and it changes nothing. */
  watch?: (chunk: Buffer) => void;
}

const MAX_OUTPUT = 64 * 1024 * 1024;

export function createClaudeCodeAdapter(options: ClaudeCodeOptions = {}): AgentAdapter {
  const fake = options.test_executable !== undefined;
  let detected: Promise<Detection> | null = null;
  let account: Promise<Account> | null = null;
  const detect = (): Promise<Detection> => {
    detected = detectExecutable(RULE, options.test_executable);
    return detected;
  };
  const known: Known = {
    detection: () => detected ?? detect(),
    account: (executable) => {
      account ??= askAccount(executable);
      return account;
    },
  };
  return {
    contract_version: ADAPTER_CONTRACT_VERSION,
    id: 'claude-code',
    display_name: fake ? 'Claude Code (stand-in for tests)' : 'Claude Code',
    provider: fake ? 'simulated' : 'anthropic',
    support: {
      attended: 'untested_live',
      unattended: 'untested_live',
      // Whether a plan may work without the person is not clear. The person decides about it, and is told so in `limits`.
      unattended_logins: ['plan', 'api_key'],
      limits:
        "It can also work while you are away. With a plan such as Pro or Max, Anthropic's rules do not say clearly whether that is allowed, and Anthropic could limit your account. With an API key it is clearly allowed, and each job costs money. The amount that you set for a job is an estimate and no limit on your bill. It uses the login that Claude Code has stored, and never an ANTHROPIC_API_KEY from your environment.",
      metering: 'reported_after_run',
      spend_stop: 'client_estimate',
      allowance_readable: false,
      terms_url: 'https://code.claude.com/docs/en/legal-and-compliance',
      terms_checked: '2026-12-28',
    },
    detect,
    async authStatus(): Promise<AuthStatus> {
      const { executable, problems } = await known.detection();
      if (!executable || problems.length > 0) return { state: 'unknown', method: 'unknown' };
      // Asked again each time, because somebody can sign in with another account in the meantime.
      account = null;
      const { state, method } = await known.account(executable);
      return { state, method };
    },
    async whyUnsafe() {
      const { executable } = await known.detection();
      return fake || !executable ? null : whyUnsafe(executable);
    },
    start: (job) => startClaude(job, options, known),
  };
}

/** What is asked once and used by several jobs. */
interface Known {
  detection(): Promise<Detection>;
  account(executable: string): Promise<Account>;
}

interface Account extends AuthStatus {
  /** Claude Code tells it to its AI. Kept in memory only, to notice it in an answer. */
  email: string | null;
}

const Auth = z.object({
  loggedIn: z.boolean().optional(),
  authMethod: z.string().optional(),
  email: z.string().min(1).nullish(),
});

/** Where the folders of a person lie below their home folder. */
const PROFILE_FOLDERS = {
  HOME: [],
  USERPROFILE: [],
  APPDATA: ['AppData', 'Roaming'],
  LOCALAPPDATA: ['AppData', 'Local'],
} as const;

/**
 * The usual environment. A folder in the project or outside of the home folder of the account is not one of the person,
 * so it is not handed on.
 */
function claudeEnvironment(executable: string, fixed: Record<string, string>) {
  const made = agentEnvironment(executable, CLAUDE_OWN_ENV, fixed);
  const account = accountHome();
  const folder = made.env.CLAUDE_CONFIG_DIR;
  if (account === null) {
    if (folder && isInProject(folder, process.cwd(), homedir(), HERE)) delete made.env.CLAUDE_CONFIG_DIR;
    return made;
  }
  const isOwn = (place: string): boolean => isOwnPlace(place, process.cwd(), account, HERE);
  if (folder && !isOwn(folder)) delete made.env.CLAUDE_CONFIG_DIR;
  for (const [name, below] of Object.entries(PROFILE_FOLDERS)) {
    const value = made.env[name];
    if (value && !isOwn(value)) made.env[name] = join(account, ...below);
  }
  // Windows names the home folder a second way, in two parts.
  const { HOMEDRIVE = '', HOMEPATH } = made.env;
  if (process.platform === 'win32' && HOMEPATH && !isOwn(`${HOMEDRIVE}${HOMEPATH}`)) {
    const drive = parse(account).root.replace(/\\$/, '');
    made.env.HOMEDRIVE = drive;
    made.env.HOMEPATH = account.slice(drive.length);
  }
  return made;
}

async function askAccount(executable: string): Promise<Account> {
  // This command obeys settings in the folder that it starts in, so nobody else on this computer may be able to write
  // there. It shows no AI anything, so the name of the person in the path does no harm.
  const temp = await createTempRoot();
  // Whatever it writes on the way goes to a place that does not depend on the variables for temporary files.
  const other = await createStartFolder().catch(async (error: unknown) => {
    await temp.dispose();
    throw error;
  });
  try {
    const { env, marker } = claudeEnvironment(executable, {
      ...CLAUDE_FIXED_ENV,
      ...systemTemp(await other.directory('temp')),
    });
    const answer = await runManaged({
      file: executable,
      args: ['auth', 'status', '--json'],
      cwd: temp.path,
      env,
      marker,
      timeout_ms: 20_000,
      max_stdout: 64 * 1024,
    });
    return readAccount(answer.code, answer.stdout.toString('utf8'));
  } finally {
    await Promise.all([temp.dispose(), other.dispose()]);
  }
}

export function readAccount(code: number | null, text: string): Account {
  let status: z.infer<typeof Auth> = {};
  try {
    status = Auth.safeParse(JSON.parse(text)).data ?? {};
  } catch {
    // The exit code still tells.
  }
  const email = status.email ?? null;
  if (code === 1 || status.loggedIn === false || status.authMethod === 'none')
    return { state: 'signed_out', method: 'unknown', email };
  if (code !== 0) return { state: 'unknown', method: 'unknown', email };
  const plan = ['claude.ai', 'oauth_token'].includes(status.authMethod ?? '');
  const key = ['api_key', 'api_key_helper'].includes(status.authMethod ?? '');
  return { state: 'signed_in', method: plan ? 'plan' : key ? 'api_key' : 'unknown', email };
}

type Finished = Omit<AgentResult, 'duration_ms'>;

const NOTHING: Finished = {
  outcome: 'failed',
  structured: null,
  usage: { input_tokens: null, output_tokens: null, cost_usd_estimate: null, source: 'none' },
  model: null,
  error: null,
};
const failed = (error: string): Finished => ({ ...NOTHING, error });

function startClaude(job: AgentJob, options: ClaudeCodeOptions, known: Known): AgentRun {
  const started = performance.now();
  const controller = new AbortController();
  const run = async (): Promise<AgentResult> => {
    const temp = await createTempRoot();
    const start = await createStartFolder().catch(() => null);
    try {
      const deadline = started + job.limits.wall_clock_ms;
      const finished = start
        ? await runClaude(job, options, known, {
            temp,
            start: start.path,
            signal: controller.signal,
            deadline,
          })
        : failed('there is no place for an empty folder in which it could start');
      return { ...finished, duration_ms: Math.round(performance.now() - started) };
    } finally {
      await Promise.all([temp.dispose(), start?.dispose()]);
    }
  };
  const result = run();
  return {
    result,
    cancel: async () => {
      controller.abort();
      await result.catch(() => undefined);
    },
  };
}

interface Place {
  temp: TempRoot;
  /** The empty folder in which it starts. */
  start: string;
  signal: AbortSignal;
  deadline: number;
}

async function runClaude(
  job: AgentJob,
  options: ClaudeCodeOptions,
  known: Known,
  { temp, start, signal, deadline }: Place,
): Promise<Finished> {
  const { executable, problems } = await known.detection();
  if (!executable || problems.length > 0) return failed(problems[0] ?? 'Claude Code is not installed');
  const { method, email } = await known.account(executable);
  if (email === null && method !== 'api_key')
    return failed('it does not say with which address you are signed in, so nobody could keep that private');
  const unsafe = options.test_executable === undefined ? await whyUnsafe(executable) : null;
  if (unsafe !== null) return failed(unsafe);

  const own = await temp.directory('temp');
  const { env, marker } = claudeEnvironment(executable, {
    ...CLAUDE_FIXED_ENV,
    ...claudeTemp(own),
    ...systemTemp(own),
  });
  const home = [env.HOME, env.USERPROFILE, homedir()].filter((folder) => folder !== undefined);
  let functions: Running;
  try {
    functions = await startFunctions(
      {
        project: job.project,
        text: job.prompt,
        marker: job.marker,
        private_words: { email, folders: [...new Set(home)] },
        about: job.about,
      },
      // It ends when it is told to. The time is only for the case that this program is stuck.
      { home: await temp.directory('home'), timeout_ms: job.limits.wall_clock_ms + 60_000, signal },
    );
  } catch {
    if (signal.aborted) return { ...NOTHING, ...STOPPED.cancelled };
    return failed('the project could not be shown to the assistant');
  }
  const address = join(temp.path, 'functions.json');
  await writeFile(address, claudeFunctions(functions), { mode: 0o600, flag: 'wx' });
  // Again right before it starts, because what is in that folder by then is shown to it and may be obeyed.
  const unfit = await whyNoStart(start).catch(() => 'the folder in which it starts cannot be checked');
  if (unfit !== null) {
    await functions.close();
    return failed(unfit);
  }

  const stream = new ClaudeStream(
    {
      server: SERVER,
      tools: claudeTools,
      max_turns: job.limits.max_turns,
      stop_on_warning: job.alone === true || options.ignore_allowance_warning !== true,
    },
    () => managed.stop(),
  );
  const managed = startManaged({
    file: executable,
    args: claudeArguments({
      max_turns: String(job.limits.max_turns),
      max_budget_usd: job.limits.max_cost_usd === null ? null : String(job.limits.max_cost_usd),
      functions: address,
    }),
    // Its AI is told this path. It is empty, because Claude Code may show its AI whatever is in there.
    cwd: start,
    env,
    marker,
    stdin: FIRST_MESSAGE,
    timeout_ms: deadline - performance.now(),
    signal,
    max_stdout: MAX_OUTPUT,
    on_stdout: (chunk) => {
      stream.push(chunk);
      options.watch?.(chunk);
    },
  });
  let farewell: NodeJS.Timeout | undefined;
  void functions.ended.then((ended) => {
    const isAnswered = ended.state !== 'open' && ended.state !== 'stopped';
    farewell = setTimeout(() => managed.stop(), isAnswered ? LAST_WORDS_MS : 0);
  });
  const { reason, code } = await managed.done;
  const ended = await functions.close();
  clearTimeout(farewell);
  const { usage, model } = stream;
  const outcome = outcomeOf(ended, stream.violation, STOPPED[reason] ?? stream.finish(code));
  const counted = functions.counted();
  return { ...NOTHING, usage, model, ...outcome, asked: functions.asked, ...(counted ? { counted } : {}) };
}

/** It may still say what it used. An answer that was accepted counts, whatever happens after it. */
const LAST_WORDS_MS = 30_000;

const STOPPED: Partial<Record<StopReason, Ending>> & { cancelled: Ending } = {
  cancelled: { outcome: 'cancelled', error: 'the run was cancelled' },
  timeout: { outcome: 'timed_out', error: 'the time limit was reached' },
  overflow: { outcome: 'failed', error: 'the assistant produced too much output' },
  failed_to_start: { outcome: 'failed', error: 'the assistant could not be started' },
};

/** Our functions know what was answered, and the events of the program how it ended. */
export function outcomeOf(
  ended: Ended,
  violation: Ending | null,
  ending: Ending,
): Ending & Partial<Pick<AgentResult, 'structured' | 'whole_job_read' | 'left_open' | 'asked_back'>> {
  const answer = handedIn(ended);
  if (answer?.outcome === 'suspicious') return answer;
  if (violation && ['broke_rules', 'failed'].includes(violation.outcome)) return violation;
  if (answer?.outcome === 'completed') return answer;
  if (violation) return violation;
  if (answer) return answer;
  return ending.outcome === 'completed' ? { outcome: 'failed', error: whyNoAnswer(ended) } : ending;
}
