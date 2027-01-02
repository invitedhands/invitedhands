import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join, parse } from 'node:path';
import { type TestContext, test } from 'node:test';
import { readAccount } from '../../src/adapters/claude-code.ts';
import { agentEnvironment } from '../../src/adapters/environment.ts';
import {
  builtInAdapters,
  claudeArguments,
  claudeTools,
  createClaudeCodeAdapter,
  isStandardAdapter,
} from '../../src/adapters/index.ts';
import type { AgentJob, AgentResult } from '../../src/contracts.ts';
import { accountHome, HERE, isIn } from '../../src/platform/index.ts';
import { namelessBase } from '../../src/workspace/temp.ts';
import { type FakeConfig, installFake, memory, tempDir } from './helpers.ts';

/** Every executable here is a fake from `fakes/`. No real agent is started and no model is called. */

const HARMLESS = ['--version', '--help'];

const job = (role: AgentJob['role'] = 'implementer'): AgentJob => ({
  role,
  project: memory({ 'a.txt': 'x' }),
  prompt: 'p',
  marker: 'a'.repeat(32),
  about: { kind: 'question', form: {} },
  limits: { wall_clock_ms: 90_000, max_turns: 5, max_cost_usd: null },
});

async function runFake(t: TestContext, config: FakeConfig, role?: AgentJob['role']): Promise<AgentResult> {
  const { executable } = installFake(tempDir(t), 'claude', config);
  return createClaudeCodeAdapter({ test_executable: executable }).start(job(role)).result;
}

test('Claude Code: a missing answer is reported as missing, and usage as reported by the agent', async (t) => {
  const result = await runFake(t, { answer: null });
  assert.deepEqual([result.outcome, result.structured], ['failed', null]);
  assert.match(result.error!, /without handing in an answer/);
  assert.equal(result.model, 'fake-model-1');
  assert.deepEqual(result.usage, {
    input_tokens: 130,
    output_tokens: 20,
    cost_usd_estimate: 0.0123,
    source: 'reported_by_agent',
  });
});

test('Claude Code: its temporary files go when it ends, and it is told to save nothing of the job', async (t) => {
  for (const behaviour of ['complete', 'malformed']) {
    const fake = installFake(tempDir(t), 'claude', { behaviour });
    const adapter = createClaudeCodeAdapter({ test_executable: fake.executable });
    await adapter.start(job()).result;
    const { env, args, cwd, found } = fake.calls().find((call) => call.env.CLAUDE_CODE_TMPDIR)!;
    for (const place of [env.CLAUDE_CODE_TMPDIR!, args[args.indexOf('--mcp-config') + 1]!, cwd])
      assert.equal(existsSync(place), false, behaviour);
    // `--restricted` keeps from its AI what lies outside of this folder. Started in `/`, that would be nothing.
    assert.match(cwd, /[\\/]invitedhands-\w+[\\/]project$/);
    assert.deepEqual(found, []);
    assert.ok(args.includes('--no-session-persistence'));
    for (const name of ['SKIP_PROMPT_HISTORY', 'DISABLE_FILE_CHECKPOINTING', 'DISABLE_AUTO_MEMORY'])
      assert.equal(env[`CLAUDE_CODE_${name}`], '1', name);
  }
});

test('Claude Code: temporary files have one folder, and a settings folder in the project is left out', async (t) => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  t.after(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  });
  // Only a name: nothing is made there.
  const own = join(accountHome()!, '.claude-elsewhere');
  for (const [folder, kept] of [
    [join(process.cwd(), '.claude'), undefined],
    ['settings', undefined],
    [join(parse(accountHome()!).root, 'elsewhere', '.claude'), undefined],
    [own, own],
  ] as const) {
    process.env.CLAUDE_CONFIG_DIR = folder;
    const fake = installFake(tempDir(t), 'claude');
    await createClaudeCodeAdapter({ test_executable: fake.executable }).start(job()).result;
    const { env } = fake.calls().find((call) => call.env.CLAUDE_CODE_TMPDIR)!;
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) assert.equal(env[name], env.CLAUDE_CODE_TMPDIR, name);
    for (const call of fake.calls().filter(({ args }) => !HARMLESS.includes(args[0]!)))
      assert.equal(call.env.CLAUDE_CONFIG_DIR, kept, folder);
  }
});

test('Claude Code: folders outside of the account are not handed on, also for the login check', async (t) => {
  const names = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CLAUDE_CONFIG_DIR', 'TMPDIR'] as const;
  const before = names.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  const fake = installFake(tempDir(t), 'claude');
  const account = accountHome()!;
  const elsewhere = join(parse(account).root, 'elsewhere');
  // The program itself writes into its place for temporary files, so this one must be there.
  const temporary = tempDir(t);
  for (const name of names) process.env[name] = name === 'TMPDIR' ? temporary : elsewhere;
  await createClaudeCodeAdapter({ test_executable: fake.executable }).authStatus();
  const { env } = fake.calls().find(({ args }) => args[0] === 'auth')!;
  assert.deepEqual(
    [env.HOME, env.USERPROFILE, env.APPDATA, env.LOCALAPPDATA, env.CLAUDE_CONFIG_DIR],
    [account, account, join(account, 'AppData', 'Roaming'), join(account, 'AppData', 'Local'), undefined],
  );
  const base = realpathSync(namelessBase());
  assert.ok(isIn(base, env.TMPDIR!, HERE), env.TMPDIR);
  assert.deepEqual([env.TEMP, env.TMP], [env.TMPDIR, env.TMPDIR]);
  assert.equal(existsSync(env.TMPDIR!), false);
});

test('Claude Code: the home folder in two parts is the one of the account', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const names = ['HOMEDRIVE', 'HOMEPATH'] as const;
  const before = names.map((name) => [name, process.env[name]] as const);
  t.after(() => {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  const account = accountHome()!;
  for (const folder of [join(parse(account).root, 'elsewhere'), join(process.cwd(), 'home')]) {
    process.env.HOMEDRIVE = parse(folder).root.slice(0, 2);
    process.env.HOMEPATH = folder.slice(2);
    const fake = installFake(tempDir(t), 'claude');
    await createClaudeCodeAdapter({ test_executable: fake.executable }).authStatus();
    const { env } = fake.calls().find(({ args }) => args[0] === 'auth')!;
    assert.equal(`${env.HOMEDRIVE}${env.HOMEPATH}`, account, folder);
  }
});

test('Claude Code: nobody gets a tool of the program, only our three functions', () => {
  const args = claudeArguments({ max_turns: '1', max_budget_usd: null, functions: '/x/functions.json' });
  const after = (flag: string): string => args[args.indexOf(flag) + 1]!;
  assert.equal(after('--tools'), '');
  assert.deepEqual(claudeTools, [
    'mcp__project__next_job',
    'mcp__project__read_project',
    'mcp__project__hand_in',
  ]);
  assert.deepEqual(after('--allowedTools').split(','), claudeTools);
  for (const flag of ['--restricted', '--strict-mcp-config', '--no-session-persistence'])
    assert.ok(args.includes(flag), flag);
  assert.doesNotMatch(args.join(' '), /bypass|dangerous|--bare|--add-dir|Bash|Web|Read|Write/);
});

test('Claude Code: old versions and versions without a needed flag are refused before anything starts', async (t) => {
  for (const [config, problem] of [
    [{ version: '2.1.298' }, /too old/],
    [{ version: '1.9.999' }, /too old/],
    [{ version: 'unknown' }, /does not report/],
    [{ missing_flags: ['--restricted'] }, /does not support --restricted$/],
    [{ missing_flags: ['--mcp-config'] }, /does not support --mcp-config$/],
  ] as const) {
    const fake = installFake(tempDir(t), 'claude', config as FakeConfig);
    const adapter = createClaudeCodeAdapter({ test_executable: fake.executable });
    assert.match((await adapter.detect()).problems.join(), problem);
    assert.equal((await adapter.start(job()).result).outcome, 'failed');
    assert.equal((await adapter.authStatus()).state, 'unknown');
    assert.ok(fake.calls().every(({ args }) => HARMLESS.includes(args[0]!)));
  }
});

test('Claude Code: the login check keeps the state and drops the account', async (t) => {
  const fake = installFake(tempDir(t), 'claude');
  const status = await createClaudeCodeAdapter({ test_executable: fake.executable }).authStatus();
  assert.deepEqual(status, { state: 'signed_in', method: 'plan' });
  const email = null;
  assert.deepEqual(readAccount(1, ''), { state: 'signed_out', method: 'unknown', email });
  assert.deepEqual(readAccount(0, '{"authMethod":"none"}'), {
    state: 'signed_out',
    method: 'unknown',
    email,
  });
  assert.deepEqual(readAccount(0, '{"authMethod":"api_key"}'), {
    state: 'signed_in',
    method: 'api_key',
    email,
  });
  assert.deepEqual(readAccount(0, 'not json'), { state: 'signed_in', method: 'unknown', email });
  assert.deepEqual(readAccount(null, ''), { state: 'unknown', method: 'unknown', email });
});

test('a program in the workspace cannot pose as one from the search path', async (t) => {
  const before = process.env.PATH;
  t.after(() => {
    process.env.PATH = before;
  });
  process.env.PATH = ['.', 'relative/bin', '', before].join(delimiter);
  const fake = installFake(tempDir(t), 'claude');
  await createClaudeCodeAdapter({ test_executable: fake.executable }).start(job()).result;
  for (const call of fake.calls())
    assert.ok(
      call.env.PATH!.split(delimiter).every((entry) => isAbsolute(entry)),
      call.env.PATH,
    );
});

test('no shipped adapter claims to be verified, and the risk of work without a person is said', () => {
  const adapters = builtInAdapters();
  assert.deepEqual(
    adapters.map(({ id, support }) => [id, support.attended, support.unattended]),
    [
      ['claude-code', 'untested_live', 'untested_live'],
      ['codex', 'disabled', 'disabled'],
      ['opencode', 'disabled', 'disabled'],
    ],
  );
  assert.deepEqual(adapters[0]!.support.unattended_logins, ['plan', 'api_key']);
  assert.match(adapters[0]!.support.limits, /do not say clearly .* could limit your account/);
  assert.deepEqual(adapters.map(isStandardAdapter), [true, false, false]);
  for (const { support } of adapters.slice(1))
    assert.match(
      support.limits,
      /^\w+(?: CLI)? cannot work here yet\. .* To ask for it, .*: https:\/\/github\.com\/\S+\/issues$/,
    );
  assert.equal(isStandardAdapter({ ...adapters[0]! }), false);
  assert.equal(isStandardAdapter(createClaudeCodeAdapter({ test_executable: '/x' })), false);
});

test('on Windows, an agent is told not to look for programs in the project', (t) => {
  const NAME = 'NoDefaultCurrentDirectoryInExePath';
  const platform = t.mock.property(HERE, 'platform', 'linux');
  assert.equal(agentEnvironment(process.execPath, []).env[NAME], undefined);
  platform.mock.mockImplementation('win32');
  assert.equal(agentEnvironment(process.execPath, []).env[NAME], '1');
});
