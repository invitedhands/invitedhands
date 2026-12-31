import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  claudeArguments,
  claudeTools,
  SERVER,
} from '../../../packages/companion/src/adapters/claude-start.ts';
import { ClaudeStream } from '../../../packages/companion/src/adapters/claude-stream.ts';
import { Context, type Deps } from '../../../packages/companion/src/context.ts';
import { bareEnvironment } from '../../../packages/companion/src/platform/index.ts';
import { lintNpmProject } from '../../../packages/companion/src/sandbox/npm-project.ts';
import { Terminal } from '../../../packages/companion/src/terminal.ts';
import { Person } from '../../../packages/companion/test/cli/helpers.ts';

/** Attacks on what keeps a donated agent inside its folder, its fetches inside one registry and its answers human. */

/** What the program is told to allow. It has no tool of its own any more, only our three functions. */
const RULES = { server: SERVER, tools: claudeTools, max_turns: 9, stop_on_warning: true };
const START = {
  ...{ type: 'system', subtype: 'init', tools: claudeTools },
  mcp_servers: [{ name: SERVER, status: 'connected' }],
};

/** Replays one call, as the agent program would report it, and returns why the run was stopped. */
function afterCall(name: string, input: Record<string, unknown>, type = 'tool_use'): string | null {
  let stopped = false;
  const stream = new ClaudeStream(RULES, () => {
    stopped = true;
  });
  const say = (event: unknown) => stream.push(Buffer.from(`${JSON.stringify(event)}\n`));
  say(START);
  say({ type: 'assistant', message: { id: 'a', content: [{ type, id: 't', name, input }] } });
  assert.equal(stopped, stream.violation !== null, 'the program is stopped at once');
  return stream.violation?.error ?? null;
}

test('control: our own functions may be called', () => {
  for (const name of claudeTools) assert.equal(afterCall(name, { files: ['/etc/passwd'] }), null);
});

test('every other tool ends the run at once, whatever it is asked for', () => {
  const missed = (
    [
      ['Read', { file_path: 'src/a.ts' }],
      ['Read', { file_path: '/etc/passwd' }],
      ['Read', { file_path: '../outside.txt' }],
      ['Read', { file_path: '~/.ssh/id_ed25519' }],
      ['Read', { file_path: '/home/someone/.claude/projects/-home-secret/session/tool-results/1.txt' }],
      ['Write', { file_path: '~/.profile' }],
      ['Grep', { pattern: '.', path: '~' }],
      ['Grep', { pattern: '.', glob: '../../**' }],
      ['Glob', { pattern: '~/.aws/*' }],
      ['Glob', { pattern: '{../../,}*' }],
      ['Bash', { command: 'id' }],
      ['mcp__other__next_job', {}],
      [`mcp__${SERVER}__next_job `, {}],
      [`mcp__${SERVER}__`, {}],
      ['next_job', {}],
      ['__proto__', {}],
    ] as const
  ).filter(([name, input]) => afterCall(name, input) === null);
  assert.deepEqual(missed, []);
  // Tools that the provider runs itself come under another type, and one of a new kind can come at any time.
  for (const type of ['server_tool_use', 'mcp_tool_use', 'something_tool_use'])
    assert.notEqual(afterCall('web_fetch', {}, type), null, type);
});

test('the run ends when the program starts with anything but our functions', () => {
  const problem = (over: object): string | null => {
    const stream = new ClaudeStream(RULES, () => undefined);
    stream.push(Buffer.from(`${JSON.stringify({ ...START, ...over })}\n`));
    return stream.violation?.error ?? null;
  };
  assert.equal(problem({}), null, 'control');
  for (const over of [
    { tools: [...claudeTools, 'Bash'] },
    { tools: [] },
    { mcp_servers: [...START.mcp_servers, { name: 'mail', status: 'connected' }] },
    { mcp_servers: [] },
    { mcp_servers: [{ name: SERVER, status: 'failed' }] },
  ])
    assert.notEqual(problem(over), null, JSON.stringify(over));
});

test('the lock on the folder stays on, also when the assistant gets no tools of its own', () => {
  // Without it, `@` and a path in a message put any file of the person into it. See claude-offline.test.ts.
  const args = claudeArguments({ max_turns: '3', max_budget_usd: null, functions: '/made/up.json' });
  for (const lock of ['--restricted', '--strict-mcp-config', '--tools']) assert.ok(args.includes(lock), lock);
  assert.equal(args[args.indexOf('--tools') + 1], '', 'no tool of its own');
  assert.ok(!args.some((item) => /^--(?:add-dir|dangerously|settings|plugin)/.test(item)));
});

/** What the real program writes when the provider stops a request, shortened. Recorded offline with version 2.1.358. */
const REFUSED = [
  START,
  {
    ...{ type: 'system', subtype: 'model_refusal_no_fallback', original_model: 'claude-opus-5-6' },
    ...{ api_refusal_category: null, api_refusal_explanation: null, content: '' },
  },
  {
    ...{ type: 'result', subtype: 'success', is_error: true, api_error_status: null, num_turns: 2 },
    ...{ stop_reason: 'refusal', terminal_reason: 'api_error', safety_stops: 2, total_cost_usd: 0 },
    result: "API Error: Opus 5.6's safeguards flagged this message (https://www.anthropic.com/legal/aup).",
  },
];

test('a job that the provider refused is recognised as one, so that nobody else has to try it', () => {
  const stream = new ClaudeStream(RULES, () => undefined);
  for (const event of REFUSED) stream.push(Buffer.from(`${JSON.stringify(event)}\n`));
  assert.match(stream.finish(1).error ?? '', /refus/i);
});

// ---------------------------------------------------------------- what a lockfile can make npm contact

const INTEGRITY = `sha512-${'A'.repeat(86)}==`;
const manifest = {
  name: 'p',
  version: '1.0.0',
  scripts: { test: 'node --test' },
  dependencies: { a: '1.0.0' },
};
const lockWith = (inner: Record<string, unknown>): string =>
  JSON.stringify({
    name: 'p',
    version: '1.0.0',
    lockfileVersion: 3,
    packages: {
      '': { name: 'p', version: '1.0.0', dependencies: { a: '1.0.0' } },
      'node_modules/a': {
        version: '1.0.0',
        resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz',
        integrity: INTEGRITY,
        ...inner,
      },
    },
  });

test('a lockfile that names addresses outside the registry is refused at the top level', () => {
  const lint = (inner: Record<string, unknown>) =>
    lintNpmProject(JSON.stringify(manifest), lockWith(inner)).problems;
  assert.deepEqual(lint({}), []);
  assert.deepEqual(lint({ dependencies: { b: '^1.0.0' } }), []);
  assert.notDeepEqual(lint({ resolved: 'http://192.168.0.1/reboot' }), []);
});

test('a lockfile cannot make npm contact an address of its choice', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sec-npm-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? '');
    response.writeHead(404).end('{}');
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const lock = lockWith({ dependencies: { b: `${local}/router/reboot` } });
  // Only what passes our own check is handed to npm.
  if (lintNpmProject(JSON.stringify(manifest), lock).problems.length > 0) return;
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'package-lock.json'), lock);
  // On Windows npm is a file for the shell. The script behind it lies next to Node.
  const script = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const [npm, before] = process.platform === 'win32' ? [process.execPath, [script]] : ['npm', []];
  const child = spawn(
    npm,
    [
      ...before,
      'ci',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--fetch-retries=0',
      `--registry=${local}/registry/`,
    ],
    {
      cwd: dir,
      env: { ...bareEnvironment(dir), PATH: process.env.PATH, npm_config_update_notifier: 'false' },
    },
  );
  await new Promise((done) => child.on('close', done));
  assert.deepEqual(
    asked.filter((url) => !url.startsWith('/registry/')),
    [],
  );
});

// ---------------------------------------------------------------- who answers

function attended(env: Record<string, string | undefined>): boolean {
  const stream = new PassThrough();
  const prompter = { interactive: true, line: async () => '', close: () => undefined };
  const deps = {
    env,
    platform: 'linux',
    home: '/nowhere',
    now: Date.now,
    terminal: new Terminal(stream, stream, prompter),
  };
  return new Context(deps as unknown as Deps).attended;
}

test('a terminal that Claude Code or a build server opened does not count as a person', () => {
  assert.equal(attended({}), true);
  assert.equal(attended({ CI: 'true' }), false);
  assert.equal(attended({ CLAUDE_CODE_CHILD_SESSION: '1' }), false);
});

test('a terminal that any other agent program opened does not count as a person either', () => {
  const agents = [
    { CLAUDECODE: '1' },
    { AI_AGENT: 'x' },
    { CODEX_CI: '1' },
    { GEMINI_CLI: '1' },
    { CURSOR_AGENT: '1' },
  ];
  assert.deepEqual(
    agents.filter((env) => attended(env)),
    [],
  );
});

test('a model with a shell cannot give the permissions that only the person can give', async (t) => {
  const setup = ['setup', '--role', 'review', '--assistant', 'none', '--jobs-per-week', '50'];
  const yes = [
    '--minutes-per-job',
    '120',
    '--allow-network',
    '--allow-agent-use',
    '--allow-attribution',
    '--yes',
  ];
  // Control: for a script that a person wrote, this is a documented way to set up a device.
  const person = new Person(t, 'ada');
  assert.equal((await person.run([...setup, ...yes], [], false)).code, 0);
  assert.notEqual(person.config().consent.agent_use, null);

  const model = new Person(t, 'eve');
  model.env = { ...model.env, CLAUDECODE: '1' };
  await model.run([...setup, ...yes], [], false).catch(() => undefined);
  assert.equal(existsSync(model.paths.config), false, 'the model answered for the person');
});

test('a model with a shell cannot undo what the person has switched off', async (t) => {
  const setup = ['setup', '--role', 'review', '--assistant', 'none', '--minutes-per-job', '15', '--yes'];
  const undone: string[] = [];
  for (const command of [['resume'], ['doctor']]) {
    const person = new Person(t, 'ada');
    await person.run([...setup, '--jobs-per-week', '9', '--allow-network', '--allow-agent-use'], [], false);
    if (command[0] === 'resume') await person.run(['stop'], [], false);
    else await person.run([...setup, '--jobs-per-week', '1', '--allow-network'], [], false);
    const decided = person.config();
    assert.ok(decided.paused || decided.consent.agent_use === null, 'control');
    // Only then does the program speak of older settings at all.
    const now = readFileSync(person.paths.config, 'utf8');
    if (command[0] === 'doctor') writeFileSync(person.paths.config, '{ damaged');

    person.env = { ...person.env, CLAUDECODE: '1' };
    await person.run(command, [[/Bring those back/, 'yes']]).catch(() => undefined);
    if (command[0] === 'doctor' && readFileSync(person.paths.config, 'utf8') === '{ damaged')
      writeFileSync(person.paths.config, now);
    const { paused, consent, budget } = person.config();
    if (decided.paused && !paused) undone.push(`${command.join(' ')}: not paused`);
    if (decided.consent.agent_use === null && consent.agent_use !== null)
      undone.push(`${command.join(' ')}: may use the agent, ${budget.max_jobs_per_week} jobs`);
  }
  assert.deepEqual(undone, []);
});
