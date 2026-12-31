import path from 'node:path';
import { PRODUCT, type RepoRef, repoKey } from '@invitedhands/protocol';
import type { Args, Command } from '../command.ts';
import { DECISION_TEXT, noticeConditions, viewConditions } from '../conditions.ts';
import type { Context } from '../context.ts';
import {
  LookupCache,
  type LookupResult,
  lookupPackage,
  MAX_LOOKUPS,
  type PackageName,
  REGISTRY_HOST,
} from '../discovery/lookup.ts';
import { scanFolder } from '../discovery/scan.ts';
import type { Dependency, Scan } from '../discovery/types.ts';
import { CliError, EXIT, type ExitCode, messageOf } from '../errors.ts';
import { addProject, isChosen, wanted } from '../repositories.ts';
import { plural, safe } from '../terminal.ts';
import { showElsewhere } from './elsewhere.ts';
import { tryRepositories } from './projects.ts';

const { bin } = PRODUCT;

function scanNamed(ctx: Context, named: string | undefined): Scan {
  const folder = path.resolve(ctx.deps.cwd, named ?? '.');
  try {
    return scanFolder(folder);
  } catch {
    throw new CliError(EXIT.usage, `${folder} is not a folder that can be read.`);
  }
}

/** Hundreds are common, and nobody picks a project from them. */
const FEW = 10;

function names(items: { name: string }[], max: number): string {
  const shown = items.slice(0, max).map((item) => safe(item.name, 100));
  return `  ${shown.join(', ')}${items.length > max ? `, and ${items.length - max} more` : ''}`;
}

function printScan(ctx: Context, scan: Scan): void {
  const { term } = ctx;
  term.print(
    `Read in ${scan.folder}: ${scan.files.length > 0 ? scan.files.join(', ') : 'no supported file found'}`,
  );
  term.print('Nothing was run, and none of these names left this computer.');
  const groups: [string, Dependency[], number][] = [
    ['Packages you depend on directly', scan.dependencies.filter((item) => item.relation === 'direct'), 60],
    [
      'Declared, but not in a lockfile (they may be private)',
      scan.dependencies.filter((item) => item.relation === 'declared_not_locked'),
      60,
    ],
    ['Packages that those need', scan.dependencies.filter((item) => item.relation === 'transitive'), FEW],
  ];
  for (const [title, items, most] of groups)
    if (items.length > 0) term.print('', `${title} (${items.length}):`, names(items, most));
  if (scan.remotes.length > 0) {
    term.print(
      '',
      'Repositories this folder is connected to (often your own project):',
      ...scan.remotes.map((remote) => `  ${remote.owner}/${remote.name} (Git remote "${remote.remote}")`),
    );
  }
  if (scan.skipped.length > 0) {
    term.print('', `Skipped, and never sent anywhere (${scan.skipped.length}):`);
    for (const item of scan.skipped.slice(0, 20))
      term.print(`  ${safe(item.name, 80)} in ${safe(item.file, 80)}: ${item.why}`);
    if (scan.skipped.length > 20) term.print(`  and ${scan.skipped.length - 20} more`);
  }
  for (const note of scan.notes) term.print('', `Note: ${safe(note, 300)}`);
}

/** Which names may leave this computer: those that a lockfile proves to be public. */
function lookupCandidates(scan: Scan): PackageName[] {
  const names = scan.dependencies.filter((item) => item.proven_public && item.relation === 'direct');
  return [
    ...new Map(names.map(({ ecosystem, name }) => [`${ecosystem}:${name}`, { ecosystem, name }])).values(),
  ];
}

async function lookup(ctx: Context, args: Args, scan: Scan): Promise<LookupResult[]> {
  const { term } = ctx;
  const cache = new LookupCache(ctx.paths, ctx.deps.now);
  const wantedNames = lookupCandidates(scan);
  const cached = wantedNames.map((item) => cache.get(item));
  const results = cached.filter((item) => item !== null);
  const open = wantedNames.filter((_, index) => cached[index] === null);
  const asking = open.slice(0, MAX_LOOKUPS);
  if (asking.length === 0) {
    if (results.length === 0) term.note('No package is proven to be public, so there is nothing to look up.');
    return results;
  }
  term.note(
    '',
    `This sends ${plural(asking.length, 'package name')} to a public website for packages, one request each:`,
  );
  for (const ecosystem of ['npm', 'pypi'] as const) {
    const items = asking.filter((item) => item.ecosystem === ecosystem);
    if (items.length > 0)
      term.note(`  to https://${REGISTRY_HOST[ecosystem]}: ${items.map((item) => item.name).join(', ')}`);
  }
  if (open.length > MAX_LOOKUPS)
    term.note(`  ${open.length - MAX_LOOKUPS} more names are left out. Run it again for those.`);
  term.note(
    'Nothing else is sent: no versions, no file, no account. As with any request, they see your IP address.',
  );
  if (!args.flag('yes')) {
    if (!term.interactive)
      throw new CliError(EXIT.usage, 'No name was sent. Add --yes to agree for this run.');
    if (!(await term.confirm('Send these names now?'))) {
      term.print('No name was sent.');
      return results;
    }
  }
  const fresh: LookupResult[] = [];
  for (const item of asking) {
    try {
      fresh.push(await lookupPackage(item, ctx.deps.fetch));
    } catch (error) {
      term.note(`Stopped at ${item.name}: ${messageOf(error)}. The rest was not sent.`);
      break;
    }
  }
  cache.put(fresh);
  return [...results, ...fresh];
}

const discover: Command = {
  name: 'discover',
  summary: 'Find projects that you use and that ask for help.',
  usage: ['discover [folder]', 'discover [folder] --lookup', 'discover --elsewhere'],
  about: [
    'Looks into one folder of your own project, to find out which other projects it uses. It reads package.json,',
    'package-lock.json, pyproject.toml, requirements.txt, uv.lock, poetry.lock and .git/config directly inside the folder',
    '(default: the current one). It runs nothing and does not look into subfolders.',
    '',
    'Without --lookup no package name leaves this computer. With it you see the exact names first and agree for this run.',
    'Package names that are not proven public by a lockfile are left out.',
    '',
    'With --elsewhere you see where else help is wanted: other platforms for volunteers, what each one needs and what',
    'differs there. This only shows the way. Nothing is claimed, written or started.',
  ],
  options: {
    lookup: { type: 'boolean', help: 'Ask the public websites for packages where these ones come from.' },
    elsewhere: { type: 'boolean', help: 'Show requests on other volunteer platforms and how to help there.' },
    yes: { type: 'boolean', help: 'With --lookup or --elsewhere: agree to the request shown, for this run.' },
  },
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    if (args.flag('elsewhere')) return showElsewhere(ctx, args);
    const { term } = ctx;
    const scan = scanNamed(ctx, args.rest[0]);
    printScan(ctx, scan);
    const results = args.flag('lookup') ? await lookup(ctx, args, scan) : [];

    const config = ctx.configs.load();
    const reachable = config !== null && config.consent.network !== null && config.board !== null;
    const { entries, problem } = reachable
      ? await tryRepositories(ctx, config)
      : {
          entries: [],
          problem:
            (config?.board ?? ctx.usualBoard) === null
              ? 'There is no noticeboard yet, so it is not known which of them ask for help.'
              : `This computer is not connected to the noticeboard, so it is not known which of them ask for help. To begin: ${bin} ${config ? 'connect' : 'setup'}`,
        };
    const used = new Map<string, RepoRef>();
    for (const repo of [
      ...results.flatMap((item) => (item.repository ? [item.repository] : [])),
      ...scan.remotes,
    ])
      used.set(repoKey(repo), { owner: repo.owner, name: repo.name });
    for (const project of config?.projects ?? []) used.set(repoKey(project), project);
    const matched = entries.filter(
      (entry) => used.has(repoKey(entry)) && !config?.ignored_projects.includes(repoKey(entry)),
    );
    const conditions = await viewConditions(ctx, config, matched);

    if (results.length > 0) {
      term.print(
        '',
        'Where the packages say their source is. Publishers write this themselves, so check before you trust it:',
      );
      for (const item of results)
        term.print(
          `  ${item.name}: ${item.repository ? `${item.repository.owner}/${item.repository.name}` : `unknown, ${item.why}`}`,
        );
    } else if (!args.flag('lookup') && scan.dependencies.length > 0) {
      term.print(
        '',
        `Know where a package lives? ${bin} projects add <owner/name>`,
        `Or ask the public websites for packages: ${bin} discover --lookup`,
      );
    }
    if (config) await offerToAdd(ctx, results);
    const welcoming = matched.filter((entry) => entry.condition === null);
    if (welcoming.length > 0) {
      term.print(
        '',
        'Of these, taking part in this program:',
        ...welcoming.map((entry) => `  ${entry.owner}/${entry.name}: ${wanted(entry)}`),
      );
    } else if (!problem && used.size > 0) term.print('', 'None of these projects asks for help here.');
    for (const view of conditions.filter((item) => item.shown)) {
      term.print(
        '',
        `${view.entry.owner}/${view.entry.name} asks for something in return, in its licence. ${DECISION_TEXT[view.decision]}`,
      );
      if (view.decision === 'undecided')
        term.print(`To decide: ${bin} terms ${view.entry.owner}/${view.entry.name}`);
    }
    if (problem) term.print('', problem);
    noticeConditions(ctx, conditions);
    return EXIT.ok;
  },
};

async function offerToAdd(ctx: Context, results: LookupResult[]): Promise<void> {
  const { term } = ctx;
  if (!ctx.attended) return;
  const config = ctx.requireConfig();
  const fresh = new Map<string, RepoRef>();
  for (const { repository } of results)
    if (repository && !isChosen(config, repository) && !config.ignored_projects.includes(repoKey(repository)))
      fresh.set(repoKey(repository), repository);
  const options = [...fresh.values()];
  if (options.length === 0) return;
  term.print('', 'You can add these to your projects. Adding starts nothing.');
  options.forEach((repo, index) => {
    term.print(`  ${index + 1}. ${repo.owner}/${repo.name}`);
  });
  const answer = await term.ask('Numbers to add, separated by spaces, or nothing:');
  const picked = answer
    .split(/[\s,]+/)
    .flatMap((text) => (/^\d{1,3}$/.test(text) ? (options[Number(text) - 1] ?? []) : []));
  if (picked.length === 0) return;
  ctx.configs.update((old) => picked.reduce((next, repo) => addProject(next, repo, 'dependency'), old));
  term.print(`Added: ${picked.map((repo) => `${repo.owner}/${repo.name}`).join(', ')}`);
}

export const discoverCommands = [discover];
