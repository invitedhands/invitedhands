import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { VersionSchema } from '@invitedhands/protocol/versions';
import { bareEnvironment, neutralFolder } from '../platform/index.ts';
import { runManaged } from '../runner/process.ts';
import { START } from './on-disk.ts';

const LONGEST_MS = 60_000;
const lines = [
  {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {} },
  },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
];

/**
 * Starts a new version before it counts, in both ways in which it will be started. Afterwards nothing goes back by
 * itself, and a version that does not start cannot fetch a better one, so it has to work now.
 */
export async function startsWell(folder: string, version: string): Promise<boolean> {
  const start = path.join(folder, START);
  // As an assistant does it: the version stands next to the file.
  if ((await versionThatAnswers(start)) !== version) return false;
  // As the timer does it: the file stands alone and looks for the version that counts. That is still the old one.
  const alone = path.join(folder, path.basename(START));
  copyFileSync(start, alone);
  try {
    if (!VersionSchema.safeParse(await versionThatAnswers(alone)).success) return false;
  } finally {
    rmSync(alone);
  }
  return await startsWhenItCounts(folder, version);
}

/**
 * The timer once more, for the new version: in a folder like the one of the program, where it counts already, under
 * the folder with its number. It finds its libraries further up, in the folder that is being tried.
 */
async function startsWhenItCounts(folder: string, version: string): Promise<boolean> {
  const trial = path.join(folder, 'trial');
  const program = path.join(trial, 'program');
  const numbered = path.join(program, VersionSchema.parse(version));
  try {
    mkdirSync(numbered, { recursive: true });
    for (const name of readdirSync(folder))
      if (name !== 'node_modules' && name !== 'trial')
        cpSync(path.join(folder, name), path.join(numbered, name), { recursive: true });
    const alone = path.join(program, path.basename(START));
    copyFileSync(path.join(folder, START), alone);
    writeFileSync(path.join(program, 'which.json'), JSON.stringify({ version }));
    return (await versionThatAnswers(alone)) === version;
  } finally {
    rmSync(trial, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** In an empty home folder it is not set up, so it knows no address to ask and has no job. */
export async function versionThatAnswers(start: string): Promise<string | null> {
  const home = mkdtempSync(path.join(tmpdir(), 'new-version-'));
  try {
    const { reason, code, stdout } = await runManaged({
      file: process.execPath,
      args: [start, 'mcp'],
      cwd: neutralFolder(),
      env: bareEnvironment(home),
      stdin: lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
      timeout_ms: LONGEST_MS,
      max_stdout: 1024 * 1024,
    });
    const answers = stdout.toString().trim().split('\n').map(parse);
    const [first, second] = [1, 2].map((id) => answers.find((one) => one?.id === id)?.result);
    const tools = second?.tools;
    const works = reason === 'exited' && code === 0 && Array.isArray(tools) && tools.length > 0;
    return (works && first?.serverInfo?.version) || null;
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

interface Answer {
  id?: number;
  result?: { serverInfo?: { version?: string }; tools?: unknown };
}

function parse(line: string): Answer | null {
  try {
    return JSON.parse(line) as Answer | null;
  } catch {
    return null;
  }
}
