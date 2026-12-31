import { PRODUCT, type RepoEntry, type RepoRef, RepoRefSchema, repoKey } from '@invitedhands/protocol';
import type { Config } from './config.ts';
import type { Context } from './context.ts';
import { parseRepoName } from './discovery/repository-url.ts';
import { CliError, EXIT } from './errors.ts';
import { isNameTaken, keepNumbers, type Numbered } from './names.ts';
import { ensurePrivateDir, writePrivate } from './state/files.ts';
import { plural, safe } from './terminal.ts';

const LONGEST_NAME = 40;
/** For the few rows of a form. A project chooses its name, so a long one must not push away what matters. */
export function nameInRow({ owner, name }: RepoRef): string {
  const whole = `${owner}/${name}`;
  return whole.length > LONGEST_NAME ? `${whole.slice(0, LONGEST_NAME)}…` : whole;
}

/**
 * The board's public list, always downloaded whole. Matching happens here, so the board never learns
 * which projects somebody depends on.
 */
export async function fetchRepositories(ctx: Context, config: Config): Promise<RepoEntry[]> {
  const all = await ctx.publicClient(config).repositories();
  // Names become links and commands to copy, so an entry with an invalid name does not exist for us.
  const entries = all.filter(({ owner, name }) => RepoRefSchema.safeParse({ owner, name }).success);
  rememberPublicList(ctx, entries);
  keepNumbers(ctx, entries);
  return entries;
}

const KEPT_PROJECTS = 10_000;

/** For the plugins, which may not use the network. Losing it only means that they stay silent. */
function rememberPublicList(ctx: Context, entries: RepoEntry[]): void {
  const listed = entries.filter((entry) => entry.accepting && !entry.by_invitation).slice(0, KEPT_PROJECTS);
  const text = JSON.stringify({
    version: 1,
    saved_at: ctx.deps.now(),
    projects: listed.map(repoKey),
    // All that is left to ask somebody who helps every project by itself already.
    with_condition: listed.filter((entry) => entry.condition !== null).map(repoKey),
  });
  try {
    ensurePrivateDir(ctx.paths.stateDir);
    writePrivate(ctx.paths.publicList, `${text}\n`);
  } catch {
    // The list itself was read, and that is what the person asked for.
  }
}

export function indexByKey<T extends { owner: string; name: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [repoKey(item), item]));
}

/** `command` is what the person typed before the name, so that they see the whole line. */
export function repoArgument(text: string | undefined, command: string | null = null): RepoRef {
  const repo = text === undefined ? null : parseRepoName(text);
  if (repo) return repo;
  throw new CliError(
    EXIT.usage,
    `${text === undefined ? 'It is not clear which project you mean.' : `"${safe(text, 80)}" is not the name of a project.`} The name has two parts. You see them in the address of its page: https://github.com/octo-org/octo-repo is octo-org/octo-repo. The whole address works too.`,
    command === null ? null : `For example: ${PRODUCT.bin} ${command} octo-org/octo-repo`,
  );
}

export const isIgnored = (config: Config, repo: RepoRef): boolean =>
  config.ignored_projects.includes(repoKey(repo));
export const isChosen = (config: Config, repo: RepoRef): boolean =>
  config.projects.some((project) => repoKey(project) === repoKey(repo));

const allowProject = (config: Config, repo: RepoRef): Config => ({
  ...config,
  ignored_projects: config.ignored_projects.filter((key) => key !== repoKey(repo)),
});

export function addProject(
  config: Config,
  repo: Numbered,
  reason: Config['projects'][number]['reason'],
): Config {
  const allowed = allowProject(config, repo);
  const isTaken = isNameTaken(config, repo);
  if (isChosen(config, repo) && !isTaken) return allowed;
  const { owner, name, number } = repo;
  const others = <T extends RepoRef>(kept: T[]): T[] => kept.filter((one) => repoKey(one) !== repoKey(repo));
  return {
    ...allowed,
    projects: [...others(config.projects), { owner, name, number, reason }],
    // What was promised to the project that had this name before.
    commitments: isTaken ? others(config.commitments) : config.commitments,
  };
}

/** No more jobs from it. It stays chosen, because an empty list would mean any project. */
export const refuseProject = (config: Config, repo: RepoRef): Config => ({
  ...config,
  ignored_projects: [...new Set([...config.ignored_projects, repoKey(repo)])],
});

export function ignoreProject(config: Config, repo: RepoRef): Config {
  return {
    ...config,
    projects: config.projects.filter((project) => repoKey(project) !== repoKey(repo)),
    ignored_projects: [...new Set([...config.ignored_projects, repoKey(repo)])],
  };
}

export const seatsWanted = (entry: RepoEntry): number =>
  entry.reviews_wanted + entry.checks_wanted + entry.implementations_wanted;

export function wanted(entry: RepoEntry): string {
  if (!entry.accepting) return 'does not accept work now';
  const parts = [
    entry.reviews_wanted > 0 ? plural(entry.reviews_wanted, 'review') : '',
    entry.checks_wanted > 0
      ? plural(entry.checks_wanted, 'check of a pull request', 'checks of pull requests')
      : '',
    entry.implementations_wanted > 0
      ? plural(entry.implementations_wanted, 'change to write', 'changes to write')
      : '',
  ].filter(Boolean);
  if (parts.length === 0) return 'has nothing to do right now';
  const last = parts.pop();
  return `wants ${parts.length > 0 ? `${parts.join(', ')} and ` : ''}${last}${entry.own_commands ? ', brings its own test commands' : ''}${entry.by_invitation ? ', only from people whom its maintainer named' : ''}`;
}

/** `40` or `#40`. */
export function issueArgument(text: string, example: string): number {
  const number = Number(/^#?(\d{1,9})$/.exec(text.trim())?.[1]);
  if (number > 0) return number;
  throw new CliError(
    EXIT.usage,
    'Say which issue, with its number. It is behind the # in its title and at the end of its address.',
    `For example: ${PRODUCT.bin} ${example}`,
  );
}
