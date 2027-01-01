import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What the scripts of this plugin share: our own files on this computer, read without the program itself. */

export const FOLDER = 'invitedhands';
const MAX_BYTES = 8 * 1024 * 1024;

/** As far as it exists, the folder that a path really leads to. */
function realOf(place) {
  try {
    return realpathSync(place);
  } catch {
    const above = path.dirname(place);
    return above === place ? place : path.join(realOf(above), path.basename(place));
  }
}

/** Whether a place is this folder or lies in it, by its name or by where it leads. */
function isIn(folder, place) {
  return [
    [folder, place],
    [realOf(folder), realOf(place)],
  ].some(([above, below]) => {
    const way = path.relative(above, below);
    return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
  });
}

function accountHome() {
  try {
    return userInfo().homedir || null;
  } catch {
    return null;
  }
}

/**
 * `HOME` and `USERPROFILE` are variables too, and a project can set them for a script of ours. So a home folder
 * outside the one of the account does not count. The same rule as `trustedHome` of the companion.
 */
export function trustedHome(home, account = accountHome()) {
  return account && !isIn(account, home) ? account : home;
}

/**
 * The folders of the companion, by the rules of its own `platform/paths.ts`, but stricter: a project can set variables
 * for this script, and must not choose what it reads. So no variable may lead into the project or out of the home
 * folder.
 */
export function folders(env, platform, home, cwd) {
  const account = accountHome();
  // Somebody who works in their home folder, or above it, has no project that could be told apart from it.
  const projects = [cwd, env.CLAUDE_PROJECT_DIR].filter(
    (folder) => folder && path.isAbsolute(folder) && !(account && isIn(folder, account)),
  );
  const inProject = (place) => projects.some((folder) => isIn(folder, place));
  // `HOME` and `USERPROFILE` are variables too.
  const own = account && inProject(home) ? account : home;
  const absolute = (value, fallback) => {
    if (!value || !path.isAbsolute(value)) return fallback;
    // A share of another computer is filled by whoever runs that one.
    if (platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) return fallback;
    return isIn(own, value) && !inProject(value) ? value : fallback;
  };
  if (platform === 'win32') {
    const config = path.join(absolute(env.LOCALAPPDATA, path.join(own, 'AppData', 'Local')), FOLDER);
    return { config, state: path.join(config, 'State') };
  }
  if (platform === 'darwin') {
    const config = path.join(own, 'Library', 'Application Support', FOLDER);
    return { config, state: path.join(config, 'State') };
  }
  return {
    config: path.join(absolute(env.XDG_CONFIG_HOME, path.join(own, '.config')), FOLDER),
    state: path.join(absolute(env.XDG_STATE_HOME, path.join(own, '.local', 'state')), FOLDER),
  };
}

/** A regular, reasonably small file, or null. */
export function readText(file) {
  try {
    const stats = lstatSync(file);
    return stats.isFile() && stats.size <= MAX_BYTES ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** The object in it, or null. */
export function readJson(file) {
  try {
    const data = JSON.parse(readText(file) ?? '');
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

export const own = (object, key) =>
  object !== null && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;

/** Somewhere without a person, such as a build server. */
export const isAutomatic = ({ CI, GITHUB_ACTIONS, BUILD_NUMBER, TF_BUILD }) =>
  Boolean((CI && !['0', 'false'].includes(CI)) || GITHUB_ACTIONS || BUILD_NUMBER || TF_BUILD);

export function startedDirectly(url) {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(url);
  } catch {
    return false;
  }
}

/** Reads what Claude Code says and prints the answer. A line of ours is never worth an error in somebody's session. */
export function answerWith(answerTo) {
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const { env, platform } = process;
    const answer = answerTo(event, { env, platform, home: trustedHome(homedir()), now: Date.now() });
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  } catch {
    // Silence.
  }
}
