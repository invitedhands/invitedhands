#!/usr/bin/env node
/**
 * FAKE. This is not Claude Code and contacts nobody. It imitates the documented command line and `stream-json`
 * events closely enough to test our adapter, and misbehaves on request. The request is `behaviour.json` next to this
 * file, because the adapter passes no other information through. Like the real one, it learns its job only by calling
 * the functions of the server in `--mcp-config`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const read = (name) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(here, name), 'utf8'));
  } catch {
    return {};
  }
};
const config = read('behaviour.json');
const args = process.argv.slice(2);
const pids = [process.pid];

function record() {
  // Like the real one, which keeps files there while it works.
  const temp = process.env.CLAUDE_CODE_TMPDIR;
  if (temp) fs.writeFileSync(path.join(temp, 'work.txt'), 'text of the project');
  fs.appendFileSync(
    path.join(here, 'calls.jsonl'),
    `${JSON.stringify({ args, env: process.env, cwd: process.cwd(), found: fs.readdirSync('.'), pids })}\n`,
  );
}

const FLAGS = [
  '--print',
  '--restricted',
  '--strict-mcp-config',
  '--mcp-config <configs...>',
  '--disable-slash-commands',
  '--no-chrome',
  '--tools <tools...>',
  '--allowedTools, --allowed-tools <tools...>',
  '--permission-mode <mode>',
  '--permission-prompts <target>',
  '--max-budget-usd <amount>',
  '--no-session-persistence',
  '--output-format <format>',
  '--verbose',
];

const send = (event) => fs.writeSync(1, `${JSON.stringify(event)}\n`);
const value = (flag) => args[args.indexOf(flag) + 1];
let messages = 0;
const assistant = (...content) =>
  send({ type: 'assistant', message: { id: `msg_${++messages}`, role: 'assistant', content } });
const result = (more = {}) =>
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
    num_turns: messages,
    total_cost_usd: 0.0123,
    usage: { input_tokens: 10, output_tokens: 5 },
    modelUsage: {
      'fake-model-1': {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadInputTokens: 30,
        cacheCreationInputTokens: 0,
      },
    },
    ...more,
  });

function child(detached) {
  const started = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    { detached, stdio: 'ignore' },
  );
  pids.push(started.pid);
  started.unref();
}

const REVIEW = {
  verdict: 'pass',
  issue_reproduced: 'not_attempted',
  findings: [],
  checklist: [],
  summary: 'Fake review.',
};
const CHANGE = { summary: 'Fake change.', give_up_reason: null };

/** Speaks to the server that `--mcp-config` names. */
function connect() {
  const { mcpServers } = JSON.parse(fs.readFileSync(value('--mcp-config'), 'utf8'));
  const [[server, { url, headers }]] = Object.entries(mcpServers);
  const ask = async (method, params) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const answer = await fetch(url, { method: 'POST', headers, body });
    return (await answer.json()).result;
  };
  /** One call, which shows up in the events like one of the real program. */
  const call = async (name, input) => {
    const id = `call_${messages}`;
    assistant({ type: 'tool_use', id, name: `mcp__${server}__${name}`, input });
    const { content } = await ask('tools/call', { name, arguments: input });
    const [{ text }] = content;
    send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
    note({ name, input, text });
    return text;
  };
  return { server, ask, call };
}

const note = (call) => fs.appendFileSync(path.join(here, 'functions.jsonl'), `${JSON.stringify(call)}\n`);

/** Every part of the job, or those that `behaviour.json` names. */
async function readJob(call) {
  const first = await call('next_job', {});
  const parts = Number(/^This is part 1 of (\d+) /.exec(first)?.[1] ?? 1);
  const texts = [first];
  for (let part = 2; part <= Math.min(parts, config.parts ?? parts); part++)
    texts.push(await call('next_job', { part }));
  return texts.join('\n');
}

const names = (text) => (text.includes('[BEGIN DATA') ? text.split('\n').slice(2, -1) : []);

/** Reads the whole project, folder by folder. The one for tests is small. */
async function readProject(call) {
  const files = new Map();
  const open = [''];
  for (let folder = open.pop(); folder !== undefined; folder = open.pop()) {
    for (const name of names(await call('read_project', { folder }))) {
      const whole = folder === '' ? name : `${folder}/${name}`;
      if (name.endsWith('/')) open.push(whole.slice(0, -1));
      else files.set(whole, linesOf(await call('read_project', { files: [whole] })));
    }
  }
  return files;
}

async function readWanted(call) {
  if (!config.reads) return readProject(call);
  const files = new Map();
  for (const file of config.reads) files.set(file, linesOf(await call('read_project', { files: [file] })));
  return files;
}

/** The lines of one file without their numbers, or null when it was not shown. */
const linesOf = (text) =>
  text.includes('[BEGIN DATA')
    ? text
        .split('\n')
        .slice(
          3,
          text.split('\n').findIndex((line) => line.startsWith('[END DATA')),
        )
        .map((line) => line.replace(/^\d+\t/, ''))
    : null;

/** What `edits` asks for, in the form that the function takes. */
function filesFor(edits, project) {
  return Object.entries(edits).map(([path, content]) => {
    const old = project.get(path);
    if (content === null) return { path, remove: true };
    if (!old) return { path, text: content };
    return { path, edits: [{ old: old.join('\n'), new: content.replace(/\n$/, '') }] };
  });
}

async function work() {
  fs.writeFileSync(path.join(here, 'message.txt'), fs.readFileSync(0, 'utf8'));
  const { server, ask, call } = connect();
  const { tools } = await ask('tools/list', {});
  const own = tools.map(({ name }) => `mcp__${server}__${name}`);
  const init = { type: 'system', subtype: 'init', model: 'fake-model-1', cwd: process.cwd() };
  send({ ...init, tools: own, mcp_servers: [{ name: server, status: 'connected' }], ...config.init });
  // Writes that never show up in the event stream, as after a real escape.
  for (const [file, content] of Object.entries(config.silent_writes ?? {})) fs.writeFileSync(file, content);
  for (const [file, target] of Object.entries(config.links ?? {})) fs.symlinkSync(target, file);
  for (const event of config.events ?? []) send(event);
  switch (config.behaviour) {
    case 'hang':
      process.on('SIGTERM', () => undefined);
      child(false);
      record();
      setInterval(() => undefined, 1000);
      return;
    case 'flood':
      record();
      for (;;)
        send({
          type: 'assistant',
          message: { id: 'one', content: [{ type: 'text', text: 'x'.repeat(1 << 20) }] },
        });
    case 'malformed':
      record();
      fs.writeSync(1, 'Sure! I have fixed the bug.\n{"type": "result", "subtype": "succ');
      return;
    case 'forbidden_tool':
      record();
      assistant({ type: 'tool_use', id: 'shell', name: 'Bash', input: { command: 'id' } });
      break;
    case 'write_outside': {
      record();
      const file = path.resolve(process.cwd(), '../escaped.txt');
      assistant({ type: 'tool_use', id: 'out', name: 'Write', input: { file_path: file, content: 'x' } });
      fs.writeFileSync(file, 'x');
      break;
    }
    case 'leave_children':
      child(true);
      child(false);
      record();
      break;
    case 'signed_out':
      record();
      result({ is_error: true, result: 'Not logged in · Please run /login', modelUsage: {} });
      process.exit(1);
      break;
    case 'quota':
      record();
      result({ is_error: true, api_error_status: 429, result: 'You have hit your limit', modelUsage: {} });
      process.exit(1);
      break;
    default:
      record();
  }
  if (config.result === null) return;
  // A run that fails has nothing to hand in.
  if (!config.result?.is_error && config.answer !== null) await doJob(call, tools);
  result(config.result);
  process.exitCode = config.exit_code ?? 0;
}

async function doJob(call, tools) {
  fs.writeFileSync(path.join(here, 'prompt.txt'), await readJob(call));
  for (const [name, input] of config.calls ?? []) await call(name, input);
  const { properties = {} } = tools.find(({ name }) => name === 'hand_in').inputSchema;
  const project = 'files' in properties || 'verdict' in properties ? await readWanted(call) : new Map();
  const made = (review) =>
    config.answer ??
    ('files' in properties
      ? { ...CHANGE, files: filesFor(config.edits ?? {}, project), ...config.change }
      : { ...REVIEW, ...review });
  const nth = (list, time) => list[Math.min(time, list.length - 1)];
  for (let time = 0; time < 3; time++) {
    const answer = config.answers
      ? nth(config.answers, time)
      : made(nth(config.reviews ?? [config.review], time));
    if (/^(?:Accepted|Closed)\./.test(await call('hand_in', answer))) return;
  }
}

if (args[0] === '--version') {
  record();
  console.log(`${config.version ?? '2.1.358'} (Claude Code)`);
} else if (args[0] === '--help') {
  record();
  console.log(
    FLAGS.filter((flag) => !(config.missing_flags ?? []).includes(flag.split(/[ ,]/)[0])).join('\n'),
  );
} else if (args[0] === 'auth') {
  record();
  const signedIn = config.behaviour !== 'signed_out_status';
  console.log(
    JSON.stringify({
      loggedIn: signedIn,
      authMethod: signedIn ? (config.login ?? 'claude.ai') : 'none',
      email: 'someone@example.com',
    }),
  );
  process.exitCode = signedIn ? 0 : 1;
} else if (args.includes('--print')) await work();
