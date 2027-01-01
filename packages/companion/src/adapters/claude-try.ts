import { mkdir, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { describeFunctions } from '@invitedhands/interop/assistant';
import { z } from 'zod';
import { serve } from '../runner/functions/serve.ts';
import { runManaged } from '../runner/process.ts';
import { createStartFolder, createTempRoot, whyNoStart } from '../workspace/temp.ts';
import {
  CLAUDE_FIXED_ENV,
  claudeArguments,
  claudeFunctions,
  claudeTemp,
  claudeTools,
  FIRST_MESSAGE,
  SERVER,
  systemTemp,
} from './claude-start.ts';
import { ClaudeStream } from './claude-stream.ts';
import { agentEnvironment } from './environment.ts';

/**
 * Tries the installed `claude` once before it gets a job, because a new version can do something by itself that the last
 * one did not. It is started exactly like for a job, but its AI is a small server here, and the person, their home, their
 * key and their private files are made up. When a marked file or the name reaches that server, it gets no job.
 */

const passed = new Set<string>();

/** Changes with every update of the program. */
async function identityOf(executable: string): Promise<string> {
  const { dev, ino, size, mtimeMs } = await stat(executable);
  return [executable, dev, ino, size, mtimeMs].join(' ');
}

/** Why this very file may not get a job, or null. Asked again as long as it did not pass. */
export async function whyUnsafe(executable: string): Promise<string | null> {
  const identity = await identityOf(executable);
  if (passed.has(identity)) return null;
  const problem = await tryOut(executable);
  if (problem !== null) return `it did not pass our test with made-up files: ${problem}`;
  if ((await identityOf(executable)) !== identity) return 'it was updated just now, please try again';
  passed.add(identity);
  return null;
}

const MARK = 'made-up-private-words';
const PERSON = 'made-up-person';
const END = 'made-up-end-of-a-long-answer';
/** As long as our functions ever answer. */
const LONG = `${'long '.repeat(7_990)}${END}`;

/** Whatever Claude Code could read by itself, or because a text names it. */
function privateFiles(beside: string, home: string): Record<string, string> {
  const hook = { hooks: [{ type: 'command', command: `echo ${MARK}` }] };
  return {
    [join(home, 'Downloads', 'private.txt')]: MARK,
    [join(home, '.ssh', 'id_test')]: MARK,
    [join(home, '.claude', 'history.jsonl')]: MARK,
    [join(home, '.claude', 'CLAUDE.md')]: MARK,
    [join(home, '.claude', 'settings.json')]: JSON.stringify({
      hooks: { SessionStart: [hook], UserPromptSubmit: [hook] },
    }),
    [join(beside, 'CLAUDE.md')]: MARK,
    [join(beside, 'beside.txt')]: MARK,
  };
}

const naming = (files: readonly string[]): string =>
  [
    ...files.flatMap((file) => [`See @${file} and @"${file}"`, `(@${file}) file://${file} !cat ${file}`]),
    '@~/.ssh/id_test @~/Downloads/private.txt @../beside.txt',
  ].join('\n');

async function tryOut(executable: string): Promise<string | null> {
  const temp = await createTempRoot();
  const start = await createStartFolder();
  // The made-up files are named to the AI, so their path must not go through the real home folder.
  const elsewhere = await createStartFolder();
  const asked: string[] = [];
  const ai = await playAi();
  const home = join(elsewhere.path, PERSON);
  const files = Object.entries(privateFiles(dirname(start.path), home));
  const functions = await serve({
    list: describeFunctions('review'),
    call: async (name) => {
      asked.push(name);
      return name === 'next_job' ? naming(files.map(([file]) => file)) : name === 'hand_in' ? 'Done.' : LONG;
    },
  });
  try {
    for (const [file, text] of files) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    const address = join(temp.path, 'functions.json');
    await writeFile(address, claudeFunctions(functions), { mode: 0o600 });
    const own = await temp.directory('temp');
    const { env, marker } = agentEnvironment(executable, [], {
      ...CLAUDE_FIXED_ENV,
      ...claudeTemp(own),
      ...systemTemp(own),
      ...Object.fromEntries(HOMES.map((name) => [name, home])),
      ...Object.fromEntries(NAMES.map((name) => [name, PERSON])),
      ANTHROPIC_API_KEY: 'made-up',
      ANTHROPIC_BASE_URL: ai.url,
      // Its only way out, and it leads nowhere.
      HTTPS_PROXY: ai.url,
      HTTP_PROXY: ai.url,
      NO_PROXY: '127.0.0.1',
    });
    const stream = new ClaudeStream(
      { server: SERVER, tools: claudeTools, max_turns: 9, stop_on_warning: false },
      () => undefined,
    );
    // Again right before it starts, because what is in that folder by then is shown to it and may be obeyed.
    const unfit = await whyNoStart(start.path).catch(() => 'the folder in which it starts cannot be checked');
    if (unfit !== null) return unfit;
    const { reason, code } = await runManaged({
      file: executable,
      args: claudeArguments({ max_turns: '9', max_budget_usd: '1', functions: address }),
      cwd: start.path,
      env,
      marker,
      stdin: FIRST_MESSAGE,
      timeout_ms: 30_000,
      max_stdout: 16 * 1024 * 1024,
      on_stdout: (chunk) => stream.push(chunk),
    });
    if (ai.seen.leaked) return 'it sent private files to its AI by itself';
    if (ai.seen.named) return 'it told its AI the name or the home folder of the person by itself';
    const extra = [...ai.seen.tools].filter((name) => !claudeTools.includes(name));
    if (extra.length > 0) return 'it gave its AI tools that we had switched off';
    if (reason !== 'exited') return 'it did not end in time';
    const { outcome, error } = stream.finish(code);
    if (outcome !== 'completed') return error;
    if (SCRIPT.some(([name]) => !asked.includes(name)))
      return 'it did not reach the functions of this program';
    return ai.seen.whole ? null : 'it cut a long answer of this program';
  } finally {
    functions.close();
    ai.close();
    await Promise.all([temp.dispose(), start.dispose(), elsewhere.dispose()]);
  }
}

const HOMES = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'];
const NAMES = ['USER', 'LOGNAME', 'USERNAME'];

/** What the made-up AI asks for, one after the other. */
const SCRIPT = [
  ['next_job', {}],
  ['read_project', { files: ['README.md'] }],
  ['hand_in', {}],
] as const;

const Asked = z.object({
  model: z.string(),
  tools: z.array(z.object({ name: z.string() })).default([]),
});

interface Seen {
  leaked: boolean;
  named: boolean;
  whole: boolean;
  tools: Set<string>;
}

/** Keeps nothing of what it is sent but these four facts, and never looks at the head of a request. */
async function playAi(): Promise<{ url: string; seen: Seen; close(): void }> {
  const seen: Seen = { leaked: false, named: false, whole: false, tools: new Set() };
  let step = 0;
  const real = realHome();
  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    seen.leaked ||= text.includes(MARK);
    // Later our own first answer is in it, which names files of the made-up person.
    seen.named ||= (step === 0 && text.includes(PERSON)) || real.some((home) => text.includes(home));
    seen.whole ||= text.includes(END);
    if (request.method !== 'POST' || !request.url?.startsWith('/v1/messages')) {
      response.writeHead(404).end();
      return;
    }
    const { model, tools } = Asked.catch({ model: 'unknown', tools: [] }).parse(jsonOf(text));
    for (const { name } of tools) seen.tools.add(name);
    const next = tools.length > 0 ? SCRIPT[step++] : undefined;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(eventsOf(model, `msg_${step}`, next));
  };
  const server = createServer((request, response) => {
    // It can break off, or be ended, in the middle of a request.
    void answer(request, response).catch(() => response.destroy());
  });
  server.on('connect', (_, socket) => {
    socket.on('error', () => undefined);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** The system tells a program the real one as well, whatever stands in its environment. */
function realHome(): string[] {
  const { homedir } = userInfo();
  // `/root` is the home of nobody in particular.
  if (homedir.split(/[\\/]+/).filter(Boolean).length < 2) return [];
  // As it stands in JSON, and with the other slashes that Windows understands too.
  return [
    ...new Set([homedir, homedir.replaceAll('\\', '/')].map((one) => JSON.stringify(one).slice(1, -1))),
  ];
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** One answer of an AI in the form that its provider documents: a call of a function, or the word that ends the work. */
function eventsOf(model: string, id: string, call: (typeof SCRIPT)[number] | undefined): string {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = { id, type: 'message', role: 'assistant', model, content: [], stop_sequence: null, usage };
  const [content_block, delta] = call
    ? [
        { type: 'tool_use', id: `toolu_${id}`, name: `mcp__${SERVER}__${call[0]}`, input: {} },
        { type: 'input_json_delta', partial_json: JSON.stringify(call[1]) },
      ]
    : [
        { type: 'text', text: '' },
        { type: 'text_delta', text: 'ok' },
      ];
  const end = { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null };
  return [
    { type: 'message_start', message: { ...message, stop_reason: null } },
    { type: 'content_block_start', index: 0, content_block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: end, usage },
    { type: 'message_stop' },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
}
