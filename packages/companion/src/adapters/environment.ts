import { randomBytes } from 'node:crypto';
import { delimiter, dirname } from 'node:path';
import { HERE, onlyInstalled, pick, searchFolders, WINDOWS_VARIABLES } from '../platform/index.ts';

/**
 * What an agent process may see. It needs the person's home folder to find its own login, so that stays; tokens for
 * anything else, and variables that change how programs load code, do not.
 */
const KEPT = [
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  // The equivalents on Windows. Node passes on the last six there even when they are left out.
  ...WINDOWS_VARIABLES,
  ...['APPDATA', 'LOCALAPPDATA'],
  ...['USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'LOGONSERVER'],
] as const;

export const KEPT_VARIABLES: readonly string[] = [...KEPT, 'PATH'];

interface AgentEnvironment {
  env: Record<string, string>;
  /** `NAME=value`, present in every process this run starts. */
  marker: string;
}

/** `own` names the tool's documented settings folder variables. `fixed` holds values we set ourselves. */
export function agentEnvironment(
  executable: string,
  own: readonly string[],
  fixed: Record<string, string> = {},
): AgentEnvironment {
  const env = pick([...KEPT, ...own]);
  env.PATH = [...new Set([dirname(executable), dirname(process.execPath), ...searchFolders(HERE)])].join(
    delimiter,
  );
  const id = randomBytes(16).toString('hex');
  Object.assign(env, onlyInstalled(), fixed, { TERM: 'dumb', NO_COLOR: '1', INVITEDHANDS_RUN: id });
  return { env, marker: `INVITEDHANDS_RUN=${id}` };
}
