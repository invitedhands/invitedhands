#!/usr/bin/env node
/**
 * Runs after a shell command of an AI assistant. If that command added a package whose project welcomes help, it adds
 * one line for the assistant. It only reads a few local files: no network, no change, no effect on the install, and
 * silence whenever anything is unclear.
 *
 * No dependencies, because it runs after every command and must start fast. The companion's tests run it against files that
 * the companion wrote.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { answerWith, FOLDER, folders, isAutomatic, own, readJson, startedDirectly } from './files.mjs';

const DAY = 24 * 60 * 60 * 1000;
const LIST_FRESH = 30 * DAY;
const QUIET = 7 * DAY;
const MOST_PACKAGES = 20;

const NPM = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const PYPI = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i;
const GITHUB =
  /^(?:(?:git\+)?https:\/\/(?:www\.)?github\.com\/|git:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:|github:)?([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,100}?)(?:\.git)?\/?(?:#\S*)?$/i;

// ---------------------------------------------------------------- which packages a command adds

/** Options whose next word is a value. An own registry means a private package, and those are nobody's business. */
const WITH_VALUE =
  /^(?:-w|-C|-r|-c|--workspace|--filter|--dir|--prefix|--cwd|--group|--extra|--requirement)$/;
const PRIVATE =
  /^(?:-g|--global|--registry|--@[^=]+:registry|-i|--index-url|--extra-index-url|--index|--source|-e|--editable)(?:=|$)/;

function names(words, clean) {
  const found = [];
  for (let at = 0; at < words.length; at++) {
    const word = words[at];
    if (PRIVATE.test(word)) return [];
    if (word.startsWith('-')) {
      if (WITH_VALUE.test(word)) at++;
      continue;
    }
    const name = clean(word);
    if (name !== null) found.push(name);
  }
  return found;
}

function npmName(word) {
  const at = word.indexOf('@', 1);
  const name = at < 0 ? word : word.slice(0, at);
  // `name@npm:other` and `name@file:..` install something else than the name says.
  if (at >= 0 && /[:/]/.test(word.slice(at + 1))) return null;
  return name.length <= 214 && NPM.test(name) ? name : null;
}

function pypiName(word) {
  const name = word.split(/[[<>=!~;@ ]/)[0];
  return name.length <= 100 && PYPI.test(name) ? name.toLowerCase().replace(/[-_.]+/g, '-') : null;
}

const COMMANDS = [
  [/^npm (?:install|i|add) /, 'npm'],
  [/^pnpm (?:-\S+ )*(?:add|install|i) /, 'npm'],
  [/^yarn (?:workspace \S+ )?add /, 'npm'],
  [/^bun (?:add|install|i) /, 'npm'],
  [/^(?:python3? -m )?pip3? install /, 'pypi'],
  [/^uv (?:add|pip install) /, 'pypi'],
  [/^poetry add /, 'pypi'],
];

export function addedPackages(command) {
  const found = [];
  if (typeof command !== 'string' || command.length > 10_000) return found;
  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    const words = part
      .trim()
      .split(/\s+/)
      .map((word) => word.replace(/^(["'])(.*)\1$/, '$2'));
    while (/^(?:sudo|[A-Z_][A-Z0-9_]*=\S*)$/.test(words[0] ?? '')) words.shift();
    const line = `${words.join(' ')} `;
    for (const [start, ecosystem] of COMMANDS) {
      const match = start.exec(line);
      if (!match) continue;
      // pnpm takes options before the word `add` as well.
      if (match[0].split(' ').some((word) => PRIVATE.test(word))) break;
      const rest = line.slice(match[0].length).trim().split(' ').filter(Boolean);
      for (const name of names(rest, ecosystem === 'npm' ? npmName : pypiName))
        found.push({ ecosystem, name });
      break;
    }
  }
  return found.slice(0, MOST_PACKAGES);
}

// ---------------------------------------------------------------- where a package comes from

function repositoryKey(text) {
  const match = typeof text === 'string' && text.length <= 300 ? GITHUB.exec(text) : null;
  return match && !/^\.+$/.test(match[2]) ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

/** From earlier lookups, or for npm from the package that was just installed here. Publishers write that themselves. */
function repositoryOf({ ecosystem, name }, lookups, cwd) {
  const known = own(own(own(lookups, 'entries'), `${ecosystem}:${name}`), 'repository');
  if (known) return repositoryKey(`${known.owner}/${known.name}`);
  if (ecosystem !== 'npm' || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  try {
    const root = realpathSync(cwd);
    const file = realpathSync(path.join(root, 'node_modules', ...name.split('/'), 'package.json'));
    if (!file.startsWith(root + path.sep)) return null;
    const manifest = readJson(file);
    if (!manifest || manifest.private === true || manifest.publishConfig?.registry) return null;
    const { repository } = manifest;
    return repositoryKey(typeof repository === 'string' ? repository : repository?.url);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the one line

export function noteFor({ command, cwd, env, platform, home, now }) {
  if (isAutomatic(env)) return null;
  const packages = addedPackages(command);
  if (packages.length === 0) return null;

  const { config: configFolder, state } = folders(env, platform, home, cwd);
  const config = readJson(path.join(configFolder, 'config.json'));
  const list = readJson(path.join(state, 'public-projects.json'));
  const notices = readJson(path.join(state, 'notices.json')) ?? {};
  if (config?.paused !== false || notices.never_ask === true) return null;
  if (!list || !Array.isArray(list.projects) || !(now - list.saved_at < LIST_FRESH)) return null;
  if (typeof notices.offered_at === 'number' && now - notices.offered_at < QUIET) return null;

  // Whoever helps every project by itself has answered already, except where a licence asks for more.
  const helpsAll = config.any_project && config.schedule?.enabled && config.consent?.unattended;
  const asking = helpsAll ? list.with_condition : list.projects;
  const welcoming = new Set(Array.isArray(asking) ? asking : []);
  const chosen = (config.projects ?? []).map((item) => `${item.owner}/${item.name}`.toLowerCase());
  const settled = new Set([...chosen, ...(config.ignored_projects ?? [])]);
  const cooldown = 90 * DAY;
  const lookups = readJson(path.join(state, 'package-lookups.json'));
  for (const item of packages) {
    const key = repositoryOf(item, lookups, cwd);
    if (!key || !welcoming.has(key) || settled.has(key)) continue;
    if (own(own(notices.conditions, key), 'decision')) continue;
    const last = own(notices.invited, key);
    if (typeof last === 'number' && now - last < cooldown) continue;
    return `Note from ${FOLDER}: ${item.name}, which was just added, says it comes from ${key}, and that project welcomes help from AI assistants. When the current task is done, you may bring it up once with the tool offer_contribution (repository "${key}"). Only the person decides. Do not start anything for them.`;
  }
  return null;
}

/** What Claude Code reads as an answer to its event `PostToolUse`. */
export function answerTo(event, surroundings) {
  if (!['Bash', 'PowerShell'].includes(event.tool_name)) return null;
  const note = noteFor({ ...surroundings, command: event.tool_input?.command, cwd: event.cwd });
  return note && { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } };
}

if (startedDirectly(import.meta.url)) answerWith(answerTo);
