import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCT } from '@invitedhands/protocol/basics';
import { PUBLISHER_KEYS } from '../../packages/companion/src/program/lines.ts';
import { loadProject, mainBranch } from '../../packages/companion/src/workspace/in-memory.ts';
import { checkVersion } from './check.ts';
import { makeKeys } from './new-keys.ts';
import { HOME, onStick, pluggedIn } from './places.ts';
import { commandAt, firstSigner, isOfSigner, startOf } from './program.ts';
import { endKey, endVersions, signVersion } from './sign.ts';
import { plain, Stopped, terminal } from './talk.ts';
import { ADDRESS, type Asked, Problem, readKey, type World } from './world.ts';

/** The commands of `tools/publisher.mjs`, and the number with which the program ends. */
export async function publisher(asked: Asked, world?: World): Promise<number> {
  const is_terminal = process.stdin.isTTY && process.stdout.isTTY;
  const here = { is_terminal, is_copy: COPY !== null, env: process.env };
  const refusal = world ? null : whyNotHere(asked.command, here);
  if (refusal) {
    console.log(refusal);
    return 2;
  }
  const all = world ?? thisWorld(asked);
  const { talk } = all;
  const run = async (): Promise<number> => {
    try {
      return await command(asked, all);
    } catch (error) {
      if (!(error instanceof Problem) && !(error instanceof Stopped)) throw error;
      talk.say('', error instanceof Stopped ? 'Stopped. Nothing was changed.' : plain(error.message));
      return 1;
    }
  };
  return talk.around && asked.command !== 'check' ? talk.around(run) : run();
}

async function command(typed: Asked, world: World): Promise<number> {
  // Many people write "v1.4.0".
  const asked = { ...typed, rest: typed.rest.map((one) => one.replace(/^v(?=\d)/i, '')) };
  const key = keyFile(asked);
  if (asked.command === 'check') return (await checkVersion(world, asked.rest[0])) ? 0 : 1;
  if (asked.command === 'keys') await makeKeys(world, asked, key);
  else if (asked.command === 'sign') await signVersion(world, asked, key);
  else if (asked.command === 'end') await endVersions(world, asked, key);
  else await endKey(world, key);
  return 0;
}

/** The folder of the key, when this is the program that lies there. The one in the project is written in TypeScript. */
const COPY = import.meta.url.endsWith('.js') ? fileURLToPath(new URL('../../../', import.meta.url)) : null;
const PROJECT = fileURLToPath(new URL('../../', import.meta.url));
const keyFile = ({ values }: Asked): string => values.key ?? path.join(COPY ?? HOME, 'key.json');

/** What an assistant sees, its provider sees as well. */
const ASSISTANTS = 'CLAUDECODE CLAUDE_CODE_CHILD_SESSION AI_AGENT CODEX_CI GEMINI_CLI CURSOR_AGENT'.split(
  ' ',
);

/** Null when the command may run. `is_copy`: this program lies next to the key, where nobody can change it at GitHub. */
export function whyNotHere(
  command: string,
  { is_terminal, is_copy, env }: { is_terminal: boolean; is_copy: boolean; env: NodeJS.ProcessEnv },
  places = (): string[] => [HOME, ...pluggedIn().map(({ folder }) => onStick(folder))],
): string | null {
  if (command === 'check') return null;
  if (!is_terminal || ASSISTANTS.some((name) => env[name]))
    return 'Please open a terminal yourself and type this there. An assistant would read along.';
  if (env.STY || env.TMUX)
    return 'Please type this in a terminal without screen or tmux. They can keep what must not stay on the screen.';
  if (is_copy) return null;
  const home = places().find((one) => existsSync(startOf(one)));
  if (home)
    return `Please use the program next to your key: ${commandAt(home)} ${command}\nWhoever has your GitHub account can change the one in this folder.`;
  return command === 'keys'
    ? null
    : `There is no program to sign with here. If it lives on a USB stick, put the stick in and type the same again.\nIf only the paper is left, make new keys first: node tools/publisher.mjs keys --replace`;
}

function thisWorld(asked: Asked): World {
  const key = COPY === null ? null : readKey(keyFile(asked));
  const load = async (commit: string): Promise<Map<string, Uint8Array>> => {
    const { tree, skipped } = await loadProject({ url: ADDRESS, commit, only: isOfSigner });
    const odd = skipped.find(({ path: name }) => isOfSigner(name));
    if (odd) throw new Error(`${odd.path} is not an ordinary file`);
    const files = new Map<string, Uint8Array>();
    for (const name of (await tree.walk()).files.keys()) files.set(name, await tree.read(name));
    return files;
  };
  return {
    ...{ talk: terminal, fetch: globalThis.fetch, home: COPY, board: PRODUCT.board },
    // Only our own check of a version reads what lies next to it.
    root: COPY === null ? PROJECT : process.cwd(),
    keys: key ? { daily: key.public_key, paper: key.paper_key } : PUBLISHER_KEYS,
    older: key?.before ?? null,
    newest: () => orSay(mainBranch({ url: ADDRESS })).then(({ commit }) => commit),
    sourceAt: (commit) => orSay(load(commit)),
    drives: pluggedIn,
    putProgram: COPY === null ? (home) => firstSigner(home, PROJECT) : undefined,
  };
}

const orSay = <T>(answer: Promise<T>): Promise<T> =>
  answer.catch((error: Error) => {
    throw new Problem(`GitHub did not give out the source: ${plain(error.message)}. Nothing was signed.`);
  });
