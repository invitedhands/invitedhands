#!/usr/bin/env node
/**
 * Starts the program: the version next to this file, or a newer one that this computer checked and put into the
 * program's own folder. The timer starts a copy of this file from there. That one has no version next to it, so the
 * timer gets only versions that were checked.
 *
 * A Node from 2021 has to read this file as well, because only then can it say that it is too old. So nothing else of
 * ours is loaded before that is known.
 */
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NAME = 'invitedhands';

/**
 * The same folder as in `platform/paths.ts`. It comes from the account and never from a variable, because an assistant
 * can hand on the variables of a project.
 */
function programFolder() {
  let home;
  try {
    home = userInfo().homedir;
  } catch {
    // In some containers, this account stands in no list of the computer.
    return null;
  }
  if (process.platform === 'win32') return path.join(home, 'AppData', 'Local', NAME, 'State', 'program');
  if (process.platform === 'darwin')
    return path.join(home, 'Library', 'Application Support', NAME, 'State', 'program');
  return path.join(home, '.local', 'state', NAME, 'program');
}

// Only a text is a version. A list with one text in it would pass the pattern as well.
const numbers = (text) =>
  typeof text === 'string'
    ? (/^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text)?.slice(1).map(Number) ?? null)
    : null;

function isBelow(one, other) {
  const at = one.findIndex((number, index) => number !== other[index]);
  return at >= 0 && one[at] < other[at];
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

/** The version in this folder, or null when it is not complete. */
function versionIn(folder, code) {
  const { version, engines } = readJson(path.join(folder, 'package.json'));
  const start = path.join(folder, ...code);
  const needs = /^>=(\d+\.\d+\.\d+)$/.exec(engines?.node)?.[1] ?? '0.0.0';
  return numbers(version) && existsSync(start) ? { start, version, needs } : null;
}

const CODE = ['companion', 'cli.js'];

/** The version that `which.json` in this folder names. Never through a link, and a damaged file is said. */
function namedIn(folder) {
  const file = path.join(folder, 'which.json');
  try {
    if (lstatSync(file).isFile()) {
      const { version } = JSON.parse(readFileSync(file, 'utf8'));
      if (numbers(version)) return version;
    }
  } catch (error) {
    if (error.code === 'ENOENT') return null;
  }
  process.stderr.write(
    `${NAME} cannot read ${file}, so the version that was checked here is not used. Please install it again.\n`,
  );
  return null;
}

/**
 * `alone`: no version stands next to this file, as with the copy that the timer starts. Then `which.json` lies next to
 * it. The trial of a new version relies on that, so every later version of this file has to keep it.
 */
function checkedVersion(alone) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const folder = alone && existsSync(path.join(here, 'which.json')) ? here : programFolder();
  if (folder === null) return null;
  const version = namedIn(folder);
  const found = version && versionIn(path.join(folder, version), CODE);
  return found && found.version === version ? found : null;
}

const works = ({ needs }) => !isBelow(numbers(process.versions.node) ?? [0, 0, 0], numbers(needs));

function choose() {
  const above = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const own = versionIn(above, CODE);
  // Developers start it from the source, and there no other version may take over.
  const source = own ? null : versionIn(above, ['src', 'cli.ts']);
  if (source) return source;
  const checked = checkedVersion(!own);
  if (!own || !checked) return own ?? checked;
  const isNewer = isBelow(numbers(own.version), numbers(checked.version));
  return works(checked) && (isNewer || !works(own)) ? checked : own;
}

/** An assistant that gets no answer at all says only that something failed. */
function tellAssistant(words) {
  createInterface({ input: process.stdin }).on('line', (line) => {
    let asked;
    try {
      asked = JSON.parse(line);
    } catch {
      return;
    }
    if (asked?.id === undefined || typeof asked.method !== 'string') return;
    const result = {
      protocolVersion: asked.params?.protocolVersion,
      capabilities: {},
      serverInfo: { name: NAME, version: '0' },
      instructions: `${words} Say this when the person asks about ${NAME}.`,
    };
    const answer = asked.method === 'initialize' ? { result } : { error: { code: -32601, message: words } };
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: asked.id, ...answer })}\n`);
  });
}

function sayWhyNot(words) {
  process.stderr.write(`${words}\n`);
  if (process.argv[2] === 'mcp') tellAssistant(words);
  else process.exitCode = 1;
}

const chosen = choose();
if (!chosen) sayWhyNot(`${NAME} is not complete on this computer. Please install it again.`);
else if (!works(chosen))
  sayWhyNot(
    `${NAME} needs Node.js ${chosen.needs} or newer, and this is ${process.versions.node}. The newest is at https://nodejs.org.`,
  );
else import(pathToFileURL(chosen.start).href);
