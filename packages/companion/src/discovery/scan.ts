import type { RepoRef } from '@invitedhands/protocol';
import { Folder } from './folder.ts';
import { readNpm } from './npm.ts';
import { readPython } from './python.ts';
import { githubRepository } from './repository-url.ts';
import { Collector, type Scan } from './types.ts';

/** Reads the manifests directly inside one folder. No subfolders, no package manager, no scripts, no network. */
export function scanFolder(named: string): Scan {
  const folder = new Folder(named);
  const out = new Collector();
  readNpm(folder, out);
  readPython(folder, out);
  const remotes = readRemotes(folder, out);
  return {
    folder: folder.root,
    dependencies: out.dependencies(),
    remotes,
    skipped: out.skipped,
    notes: out.notes,
    files: out.files,
  };
}

function readRemotes(folder: Folder, out: Collector): Scan['remotes'] {
  const read = folder.read('.git/config', 256 * 1024);
  if (!read.ok) {
    if (read.reason === 'refused') out.notes.push(`.git/config was not read: ${read.why}.`);
    return [];
  }
  out.files.push('.git/config');
  const remotes: Scan['remotes'] = [];
  let remote: string | null = null;
  for (const line of read.text.split('\n')) {
    const section = /^\s*\[(.*)\]\s*$/.exec(line);
    if (section) remote = /^remote "([\w./-]{1,60})"$/.exec(section[1]!)?.[1] ?? null;
    const url = /^\s*url\s*=\s*(\S+)\s*$/.exec(line)?.[1];
    if (!remote || !url) continue;
    const repo = githubRepository(url);
    // An address can contain a token, so one we do not understand is never shown.
    if (!repo)
      out.notes.push(`The Git remote "${remote}" is not a plain github.com address and was skipped.`);
    else if (!remotes.some((known) => known.owner === repo.owner && known.name === repo.name))
      remotes.push({ ...repo, remote });
  }
  return remotes;
}

/** The name of a project on GitHub, as its own checkout says. */
export function repositoryOf(folder: Folder): RepoRef | null {
  const { remotes } = scanFolder(folder.root);
  const found = remotes.find((item) => item.remote === 'origin') ?? remotes[0];
  return found ? { owner: found.owner, name: found.name } : null;
}

/** The same, and the project itself for whoever works in a copy of it. That one is called "upstream" then. */
export function repositoriesOf(folder: Folder): RepoRef[] {
  const main = repositoryOf(folder);
  const original = scanFolder(folder.root).remotes.find((item) => item.remote === 'upstream');
  return [...(main ? [main] : []), ...(original ? [{ owner: original.owner, name: original.name }] : [])];
}
