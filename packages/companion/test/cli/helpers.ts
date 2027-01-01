import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type BoardConfig,
  BoardService,
  createHandler,
  localPort,
  nodeDriver,
  openStore,
} from '@invitedhands/board';
import { FakeGitHub } from '@invitedhands/github/fake';
import type { ForkOptions } from '@invitedhands/github/fork';
import { FakePublicIssues } from '@invitedhands/interop/fake';
import {
  buildFileChange,
  commandTotals,
  type DeviceKey,
  type Finding,
  generateKey,
  openRelease,
  POLICY_PATH,
  PRODUCT,
  type Predicate,
  plannedCommands,
  type Role,
  type TestRun,
  toldIn,
  URI,
  type Work,
} from '@invitedhands/protocol';
import type { Config } from '../../src/config.ts';
import type { Deps } from '../../src/context.ts';
import type { AgentAdapter } from '../../src/contracts.ts';
import { main } from '../../src/main.ts';
import { accountHome, bareEnvironment, statePaths } from '../../src/platform/index.ts';
import type { JobOptions, JobResult, RunnerPort } from '../../src/runner-port.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { type HistoryEntry, HistoryStore } from '../../src/state/history.ts';
import { type Prompter, Terminal } from '../../src/terminal.ts';
import { newFolder, standIn } from '../system.ts';

/** What the program knows of our own board. Nothing until the day of the start. */
export const OUR_BOARD = { ...PRODUCT };
// The tests have a board of their own, also after that day.
Object.assign(PRODUCT, { board: null, board_keys: [] });

/** `test/make-package.test.ts` runs the same tests with the package that npm publishes. */
export const CLI = process.env.PACKED_CLI ?? fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
export const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const NOW = Date.parse('2026-12-28T12:00:00Z');
export const DAY = 24 * 60 * 60 * 1000;
export const HEAD = 'a'.repeat(40);
export const RECIPE = `sha256:${'1'.repeat(64)}`;
export const REPO = { owner: 'acme', name: 'widgets' };

/** The files of the public record as they stand at GitHub. */
export interface PublicRecord {
  read: (file: string) => Promise<string | null>;
}

export const tempDir = (t: TestContext): string => newFolder('cli-test-', (remove) => t.after(remove));

/**
 * A program that really runs takes a home folder only inside the one of the account. On Windows temporary folders are
 * there already.
 */
export const homeDir = (t: TestContext): string =>
  newFolder(
    'cli-test-',
    (remove) => t.after(remove),
    process.platform === 'win32' ? tmpdir() : (accountHome() ?? tmpdir()),
  );

export function put(file: string, text: string, mode = 0o600): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, mode);
  return file;
}

// ---------------------------------------------------------------- the real program

export interface Run {
  code: number | null;
  out: string;
  err: string;
}

/**
 * Every folder the program or Git could write to points into `home`. Nothing else of the environment is passed. On
 * Windows, Node adds the real home folder when it is only left out, and these tests also remove settings.
 */
export const environment = (home: string): Record<string, string> => ({
  ...bareEnvironment(home),
  PATH: process.env.PATH ?? '',
  XDG_CONFIG_HOME: path.join(home, 'config'),
  XDG_STATE_HOME: path.join(home, 'state'),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
});

const programsOf = (home: string): string => path.join(home, '.local', 'bin');
/** Setup only looks for the program, so it does nothing. */
function install(home: string, name: string): void {
  mkdirSync(programsOf(home), { recursive: true });
  standIn(programsOf(home), name, 'process.exitCode = 1;\n');
}
/** Puts Claude Code on this computer. */
export const installAgent = (home: string, name = 'claude'): void => install(home, name);
/** Puts Docker on this computer. */
export const installDocker = (home: string): void => install(home, 'docker');

/** With this, the program starts in half the time. `tools/check.mjs` sets it. */
const { NODE_COMPILE_CACHE } = process.env;
const COMPILED = NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE } : {};

/** Keeps `cwd` inside `home` rather than equal to `home`, so Windows `localAppData` does not mistake `home` for a project override. */
function workDir(home: string): string {
  const dir = path.join(home, 'work');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Starts the real program, which takes seconds. `Person` does the same without a process of its own. */
export function cli(
  home: string,
  args: string[],
  options: { input?: string; env?: Record<string, string>; cwd?: string } = {},
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: options.cwd ?? workDir(home),
      env: { ...environment(home), ...COMPILED, ...options.env },
    });
    let [out, err] = ['', ''];
    child.stdout.setEncoding('utf8').on('data', (text) => {
      out += text;
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      err += text;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
  });
}

/** Everything that somebody can do. Take a part away with `withRole`. */
const ALL_PARTS = 'review,write,test';
export const INIT = [
  ...['setup', '--role', ALL_PARTS, '--assistant', 'claude-code'],
  ...['--jobs-per-week', '3', '--minutes-per-job', '15'],
  ...['--allow-network', '--allow-agent-use', '--allow-attribution', '--yes'],
];

export const withRole = (parts: string): string[] => INIT.map((arg) => (arg === ALL_PARTS ? parts : arg));

// ---------------------------------------------------------------- a person at a terminal, in this process

/** What to answer when the text printed since the last answer matches. An object picks a choice by its label. */
export type Answer = [expected: RegExp, answer: string | { pick: RegExp } | ((seen: string) => string)];

export const FORM_OFFER = /Write this form too\?/;
/** The setup of somebody new begins with one question for everything. This goes on to the single ones. */
export const DETAILS: Answer = [/Let .+ help open source.*\?/, { pick: /Let me choose the details first/ }];
const NO_FORM: Answer = [FORM_OFFER, { pick: /No, thanks/ }];

class Script implements Prompter {
  readonly interactive: boolean;
  readonly answers: Answer[] = [];
  readonly #screen: Screen;
  #ended = false;
  constructor(screen: Screen, interactive: boolean) {
    this.#screen = screen;
    this.interactive = interactive;
  }

  async line(question: string): Promise<string> {
    this.#screen.text += question;
    const seen = this.#screen.sinceAnswer();
    if (this.#ended) throw new Error('asked after the input was closed');
    // Offered after every first policy. Whoever does not name it in a test says no. `issue-form.test.ts` says yes.
    const isForm = FORM_OFFER.test(seen) && !this.answers[0]?.[0].test(seen);
    const next = isForm ? NO_FORM : this.answers.shift();
    assert.ok(next, `an unexpected question was asked:\n${seen}`);
    const [expected, answer] = next;
    assert.match(seen, expected);
    let text: string;
    if (typeof answer === 'string') text = answer;
    else if (typeof answer === 'function') text = answer(seen);
    else {
      const option = seen.split('\n').find((line) => /^ {2}\d+\. /.test(line) && answer.pick.test(line));
      assert.ok(option, `no choice matches ${answer.pick}:\n${seen}`);
      text = option.trim().split('.')[0]!;
    }
    this.#screen.text += `${text}\n`;
    this.#screen.mark = this.#screen.text.length;
    return text;
  }

  /** The answer never appears on the screen. */
  async hidden(question: string): Promise<string> {
    const typed = await this.line(question);
    this.#screen.text = this.#screen.text.replace(typed, '');
    this.#screen.mark = this.#screen.text.length;
    return typed;
  }

  close(): void {
    this.#ended = true;
  }
}

class Screen {
  text = '';
  mark = 0;
  sinceAnswer(): string {
    return this.text.slice(this.mark);
  }
  stream(): Writable {
    return new Writable({
      write: (chunk, _encoding, done) => {
        this.text += String(chunk);
        done();
      },
    });
  }
}

export interface Session {
  code: number;
  text: string;
}

export interface PersonOptions {
  fetch?: typeof fetch;
  runner?: Partial<RunnerPort>;
  now?: () => number;
  deps?: Partial<Deps>;
  /** For the tests that start a program of its own with this home. */
  real?: boolean;
}

/** One computer with one person. Commands run through the real `main`, with only the outside world replaced. */
export class Person {
  readonly home: string;
  readonly login: string;
  readonly runs: { work: Work; options: JobOptions }[] = [];
  readonly interrupts = new Set<() => void>();
  readonly #options: PersonOptions;
  env: Record<string, string | undefined>;

  constructor(t: TestContext, login: string, options: PersonOptions = {}) {
    this.home = (options.real ? homeDir : tempDir)(t);
    this.login = login;
    this.#options = options;
    // What is installed on the computer of the test must not change what somebody is asked.
    this.env = { ...environment(this.home), PATH: programsOf(this.home) };
  }

  get paths(): ReturnType<typeof statePaths> {
    return statePaths(this.env, process.platform, this.home);
  }

  config(): Config {
    return JSON.parse(readFileSync(this.paths.config, 'utf8'));
  }

  /** The button or command that stops everything writes no more than this. */
  pauseElsewhere(): void {
    writeFileSync(this.paths.config, JSON.stringify({ ...this.config(), paused: true }));
  }

  history(): HistoryEntry[] {
    return new HistoryStore(this.paths, () => NOW).read().entries;
  }

  /** Fails when a question is missing, unexpected or left over. */
  async run(
    args: string[],
    answers: Answer[] = [],
    interactive = true,
    over: Partial<Deps> = {},
  ): Promise<Session> {
    const screen = new Screen();
    const script = new Script(screen, interactive);
    script.answers.push(...answers);
    const deps = this.deps(new Terminal(screen.stream(), screen.stream(), script), over, screen.stream());
    const code = await main(args, deps);
    assert.equal(script.answers.length, 0, `questions that were never asked, after:\n${screen.text}`);
    return { code, text: screen.text };
  }

  /** The outside world of this computer. Without a terminal of its own, nobody sits in front of it. */
  deps(terminal = silent(), over: Partial<Deps> = {}, stdout: Writable = new PassThrough()): Deps {
    const now = this.#options.now ?? (() => NOW);
    return {
      env: this.env,
      platform: process.platform,
      cwd: workDir(this.home),
      home: this.home,
      terminal,
      stdin: new PassThrough(),
      stdout,
      now,
      fetch: this.#options.fetch ?? offline,
      runner: async () => this.#runner(now),
      prepareBranch: async () => {
        throw new Error('no branch is prepared in this test');
      },
      gitIdentity: async () => null,
      openBrowser: async () => false,
      onInterrupt: (handler) => {
        this.interrupts.add(handler);
        return () => this.interrupts.delete(handler);
      },
      ...this.#options.deps,
      ...over,
    };
  }

  #runner(now: () => number): RunnerPort {
    const { runner } = this.#options;
    const run = async (work: Work, options: JobOptions): Promise<JobResult> => {
      this.runs.push({ work, options });
      const result = await (runner?.run ? runner.run(work, options) : finished(work, now()));
      const { account } = options;
      // The real one writes the number of the account into what is signed.
      return result.outcome === 'finished' && account !== undefined
        ? { ...result, predicate: { ...result.predicate, account } }
        : result;
    };
    return {
      adapters: async () => [fakeAdapter()],
      sandbox: async () => createSimulatedSandbox(),
      profiles: async () => ['docs-only', 'node-test'],
      close: async () => undefined,
      ...runner,
      run,
    };
  }

  /** Setup and connecting, exactly as a person would do it. `setup` is the whole command, see `withRole`. */
  async join(world: World, setup: string[] = [], more: Answer[] = []): Promise<this> {
    assert.equal((await this.run(setup.length > 0 ? setup : INIT, [], false)).code, 0);
    return this.joinOnly(world, more);
  }

  /** `more` answers what is asked after connecting, on a computer that could help by itself. */
  async joinOnly(world: World, more: Answer[] = []): Promise<this> {
    const args = ['connect', '--board', world.config.origin, '--login', this.login];
    // Whoever has GitHub's program with this name is asked first. `make-gist.test.ts` says yes.
    const account = await this.#options.deps?.gh?.(['api', '--method', 'GET', 'user'], '');
    const { code, text } = await this.run(args, [
      ...(account?.out.includes(`"login":"${this.login}"`)
        ? [[/May "gh" create this gist as /, 'no'] satisfies Answer]
        : []),
      [
        /Copy the address from your browser and paste it here/,
        (seen) => {
          const id = 'c'.repeat(31) + world.github.gists.size.toString(16);
          world.github.gists.set(id, { owner: this.login, text: proofOnScreen(seen) });
          return `https://gist.github.com/${this.login}/${id}`;
        },
      ],
      ...more,
    ]);
    assert.equal(code, 0, text);
    return this;
  }
}

/** The three lines for the gist, as a person copies them from the screen. The service accepts nothing around them. */
export const proofOnScreen = (seen: string): string =>
  /^.* device enrolment\ndevice: .*\nboard: .*$/m.exec(seen)![0];

export function silent(): Terminal {
  const prompter: Prompter = {
    interactive: false,
    line: async (question) => assert.fail(`nobody can answer: ${question}`),
    hidden: async (question) => assert.fail(`nobody can answer: ${question}`),
    close: () => undefined,
  };
  return new Terminal(new PassThrough(), new PassThrough(), prompter);
}

export const offline: typeof fetch = async (input) => {
  throw new Error(`the network must not be used here: ${String(input)}`);
};

export const fakeAdapter = (over: Partial<AgentAdapter> = {}): AgentAdapter => ({
  contract_version: 1,
  id: 'claude-code',
  display_name: 'Claude Code',
  provider: 'anthropic',
  support: {
    attended: 'untested_live',
    unattended: 'disabled',
    limits: 'A stand-in for tests.',
    metering: 'reported_after_run',
    spend_stop: 'client_estimate',
    allowance_readable: false,
    terms_url: null,
    terms_checked: null,
  },
  detect: async () => ({ installed: true, version: '1.0.0', executable: '/fake', problems: [] }),
  authStatus: async () => ({ state: 'signed_in', method: 'unknown' }),
  start: () => {
    throw new Error('an agent was started in a test');
  },
  ...over,
});

/** What somebody who runs the tests of this project hands in when all of them pass. */
function passed({ policy }: Work['task']): TestRun {
  const profile = policy.quality.test_profile;
  const suite = {
    ...{ exit_code: 0, timed_out: false, passed: 3, failed: 0, skipped: 0, failed_tests: [] },
    output_digest: `sha256:${'2'.repeat(64)}`,
  };
  const works = { baseline: 'pass', tests_only: null, candidate: 'pass' } as const;
  const commands = plannedCommands(policy).map((command) => ({ ...command, ...works }));
  const candidate = profile === 'custom' ? { ...suite, ...commandTotals(commands, 'candidate') } : suite;
  return {
    profile,
    sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: null },
    baseline: profile === 'docs-only' ? null : candidate,
    tests_only: null,
    candidate,
    ...(commands.length > 0 ? { commands } : {}),
    tool_versions: {},
  };
}

/** A plausible result. It says `live`, because simulated work can never reach the steps that are tested here. */
export async function finished(work: Work, now: number, over: Partial<Predicate> = {}): Promise<JobResult> {
  const { role } = work.lease;
  const change = await buildFileChange('docs/guide.md', 'one\ntwo\nthree\n', 'one\nTWO\nthree\n');
  const told = await toldIn(work);
  return {
    outcome: 'finished',
    changeset:
      role === 'implementer'
        ? { schema: URI.candidate, baseline_commit: work.task.baseline.commit, files: [change!] }
        : null,
    predicate: {
      role,
      mode: 'live',
      performed_by: 'agent',
      task_digest: work.task_digest,
      policy_digest: work.task.policy_digest,
      baseline_commit: work.task.baseline.commit,
      recipe_digest: RECIPE,
      lease_id: work.lease.id,
      agent:
        role === 'test_run'
          ? {
              ...{ adapter: 'none', adapter_version: 'none', provider: 'none', model: 'none' },
              model_confidence: 'not_applicable',
            }
          : {
              ...{ adapter: 'claude-code', adapter_version: '1', provider: 'anthropic', model: 'fixture' },
              model_confidence: 'self_reported',
            },
      verdict: 'pass',
      issue_reproduced: 'yes',
      findings: [],
      // Whoever looks at a later version answers each earlier problem.
      ...(work.earlier?.points.length
        ? { earlier: work.earlier.points.map(() => ({ state: 'solved' as const, note: 'I looked again.' })) }
        : {}),
      ...(told.length > 0 ? { told } : {}),
      test_run: role === 'test_run' ? passed(work.task) : null,
      summary: 'Corrected the second line.',
      started_at: now - 60_000,
      finished_at: now,
      ...over,
    },
    local_log_path: null,
  };
}

// ---------------------------------------------------------------- the real board, with a fake GitHub

const SENT =
  'version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: verified_only}\n';
/** The project says what tests it has. A project without any needs nobody to run them. */
export const withTests = (quality: string): string => `${SENT}quality: {${quality}}\n`;
export const POLICY = withTests('test_profile: node-test');

export class World {
  readonly github = new FakeGitHub();
  readonly config: BoardConfig;
  readonly requests: { method: string; path: string; query: string; signed: boolean; body: string }[] = [];
  readonly #handle: (request: Request) => Promise<Response>;
  /** What the board does by itself from time to time. */
  readonly lookAround: () => Promise<void>;
  now = NOW;

  static async create(over: Partial<BoardConfig> = {}, record?: PublicRecord): Promise<World> {
    const world = new World((await generateKey()).key, over, record);
    world.addProject(REPO, POLICY);
    world.addIssue(1);
    return world;
  }

  private constructor(key: DeviceKey, over: Partial<BoardConfig>, record?: PublicRecord) {
    this.config = {
      origin: 'https://board.test',
      key,
      operator_key: null,
      simulated: false,
      webhook_secret: null,
      approved_recipes: [RECIPE],
      ...over,
    };
    const now = (): number => this.now;
    const service = new BoardService({
      config: this.config,
      store: localPort(openStore(nodeDriver(':memory:'), now, { releases: true })),
      reader: this.github,
      lists: new FakePublicIssues(),
      now,
      onError: (where, error) => {
        throw new Error(`board failed in ${where}`, { cause: error });
      },
      ...(record ? { record } : {}),
    });
    this.lookAround = () => service.lookAround();
    this.#handle = createHandler(service, { now, anonymousPerMinute: 100_000 });
  }

  readonly #numbers = new Map<string, number>();

  /** Called again, it is the same project with other rules. */
  addProject(repo: { owner: string; name: string }, policy: string, licence: string | null = 'MIT'): void {
    const name = `${repo.owner}/${repo.name}`;
    const project_id = this.#numbers.get(name) ?? 100 + this.#numbers.size;
    this.#numbers.set(name, project_id);
    this.github.addRepo({
      ...repo,
      project_id,
      head: HEAD,
      license_spdx: licence,
      files: { [POLICY_PATH]: policy, 'docs/guide.md': 'one\ntwo\nthree\n' },
    });
  }

  addIssue(number: number, repo = REPO, title = `Fix the guide, part ${number}`): void {
    this.github.addIssue(repo, {
      number,
      title,
      body: 'The guide is wrong.\n\n## Acceptance criteria\n\n- The second line is correct\n',
      labels: ['ai-contribution-welcome', 'documentation'],
      // Another owner is another person. Reviewers are drawn by person, so three projects of one count as one.
      label_events: [
        {
          label: 'ai-contribution-welcome',
          actor: repo.owner === REPO.owner ? 'maintainer' : `${repo.owner}-maintainer`,
          at: NOW - DAY,
        },
      ],
    });
  }

  /** What GitHub shows to everybody: a gist by its address, today or in one version, and an account by its number. */
  async #atGitHub({ url, headers }: Request): Promise<Response> {
    assert.equal(headers.get('authorization'), null, 'no login is sent');
    const [, kind, id = '', version] = new URL(url).pathname.split('/');
    const all = await Promise.all([...this.github.gists.keys()].map((key) => this.github.readGist(key)));
    const gist =
      kind === 'user' ? all.find((one) => one?.owner_id === Number(id)) : await this.github.readGist(id);
    if (!gist || (version !== undefined && gist.version !== version))
      return new Response(null, { status: 404 });
    const owner = { login: gist.owner, id: gist.owner_id, created_at: '2019-04-01T00:00:00Z' };
    const files = { 'proof.txt': { content: gist.text } };
    return Response.json(kind === 'user' ? owner : { owner, files, history: [{ version: gist.version }] });
  }

  fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (/^https:\/\/api\.github\.com\/(?:gists|user)\//.test(url.href)) return this.#atGitHub(request);
    assert.equal(url.origin, this.config.origin, `an unexpected host was contacted: ${url}`);
    this.requests.push({
      method: request.method,
      path: url.pathname,
      query: url.search,
      signed: request.headers.has('signature'),
      body: await request.clone().text(),
    });
    const answer = await this.#handle(request);
    // Every server says what time it is.
    answer.headers.set('date', new Date(this.now).toUTCString());
    return answer;
  };

  sent(method: string, part: string): number {
    return this.requests.filter((request) => request.method === method && request.path.includes(part)).length;
  }
}

export const YES: Answer[] = [
  [/Do this job now\?/, 'yes'],
  [/Send .* to https/, { pick: /Yes, send/ }],
];

/** Takes and uploads one job in the given role. */
export async function contribute(person: Person, role: Role): Promise<Session> {
  const session = await person.run(['work', '--role', role], YES);
  assert.equal(session.code, 0, session.text);
  return session;
}

export const ASKING = (more = ''): string =>
  `version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {mode: verified_only}\ninvitation: {suggested_share_percent: 5${more}}\n`;

/** A project that asks for help, one finished change to review, and `ada`, who may review it. */
export async function reviewWaiting(
  t: TestContext,
  more = '',
  roles = ['review'],
  record?: PublicRecord,
  real = false,
) {
  const world = await World.create({}, record);
  world.addProject(REPO, ASKING(more));
  world.addIssue(1);
  const options = { fetch: world.fetch, now: () => world.now };
  const author = await new Person(t, 'mona', options).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  await contribute(author, 'implementer');
  const person = await new Person(t, 'ada', { ...options, real }).join(world);
  await person.run([...withRole(roles.join()), '--board', world.config.origin], [], false);
  world.requests.length = 0;
  return { world, person };
}

/** Somebody whose agent works until it is stopped. */
export function endless(t: TestContext, world: World) {
  let begun = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const person = new Person(t, 'grace', {
    fetch: world.fetch,
    now: () => world.now,
    runner: {
      run: async (_work, { signal, onProgress }) => {
        onProgress('Reading the change');
        begun();
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        return { outcome: 'abandoned', reason: 'stopped by the person', local_log_path: null };
      },
    },
  });
  return { person, started };
}

// ---------------------------------------------------------------- a change that others agreed with

export type Prepared = Omit<ForkOptions, 'git'>;

/** Stands in for Git: records what would be committed and whether anything was pushed. */
export function fakeGit(seen: {
  prepared: Prepared[];
  pushed: number;
  cleaned: number;
}): PersonOptions['deps'] {
  return {
    prepareBranch: async () => async (input) => {
      seen.prepared.push(input);
      const release = (await openRelease(input.authorization, input.board_key, input.now))!;
      return {
        release,
        commit: 'd'.repeat(40),
        push_url: `https://github.com/author/${input.fork_name}.git`,
        compare_url: `https://github.com/acme/widgets/compare/main...author:${release.branch}`,
        paste_body: false,
        push: async () => {
          seen.pushed++;
          return 'd'.repeat(40);
        },
        cleanup: async () => {
          seen.cleaned++;
        },
      };
    },
  };
}

/** Three other people, each on their own computer, approve what is there. */
export async function othersAgree(t: TestContext, world: World, options: PersonOptions): Promise<Person[]> {
  const people: Person[] = [];
  // The author ran no tests, so nobody reads the change before somebody did.
  for (const [login, role] of [
    ['tester', 'test_run'],
    ['reviewer', 'correctness'],
    ['guardian', 'security'],
  ] as const) {
    const person = await new Person(t, login, options).join(world);
    await contribute(person, role);
    people.push(person);
  }
  return people;
}

/** `mona` wrote a version, and `critic` objected. Whoever comes next writes the second one. */
export async function wentBack(t: TestContext, world: World): Promise<void> {
  const options = { fetch: world.fetch, now: () => world.now };
  const summary = 'The third line is wrong too.';
  const against: Finding = {
    ...{ severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 3, summary },
  };
  const mona = await new Person(t, 'mona', options).join(world);
  await mona.run(['projects', 'register', 'acme/widgets']);
  await contribute(mona, 'implementer');
  await contribute(await new Person(t, 'first', options).join(world), 'test_run');
  const critic = new Person(t, 'critic', {
    ...options,
    runner: { run: (work) => finished(work, world.now, { verdict: 'fail', findings: [against] }) },
  });
  await contribute(await critic.join(world), 'correctness');
  await contribute(await new Person(t, 'second', options).join(world), 'security');
}

/** An author with a change that three other people, each on their own computer, approved. */
export async function qualified(
  t: TestContext,
  world: World,
  deps?: PersonOptions['deps'],
  runner?: PersonOptions['runner'],
) {
  const options = { fetch: world.fetch, now: () => world.now, ...(runner ? { runner } : {}) };
  const author = await new Person(t, 'author', { ...options, deps }).join(world);
  const registered = await author.run(['projects', 'register', 'acme/widgets']);
  assert.equal(registered.code, 0, registered.text);
  await contribute(author, 'implementer');
  const others = await othersAgree(t, world, options);
  return { author, others, task: author.history().find((entry) => entry.outcome === 'uploaded')!.task_id };
}
