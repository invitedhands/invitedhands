import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildFileChange, type Changeset, URI, type Work } from '@invitedhands/protocol';
import { GIT_ENV, makeWork } from '../helpers.ts';
import type { Trial } from './jobs.ts';

/** The project as it is now, and the jobs of the trial made for it. */

export const ROOT = resolve(import.meta.dirname, '../../../../..');
/**
 * The settings of the project itself do not fit to a made-up job. The trial, and the measurement of what reviewers
 * overlook, would tell the assistant that there is a mistake to find. The last one holds notes of the programs of this
 * person.
 */
const LEFT_OUT = [
  '.github/ai-contributions.yml',
  'packages/companion/test/runner/trial',
  'test/adversarial/overlooked',
  '.claude/',
];
/** Every page that speaks of the trial would tell it too. */
const tellsOfTrial = (path: string): boolean =>
  path.endsWith('.md') &&
  /runner\/trial|first-real-tries/.test(`${path}\n${readFileSync(join(ROOT, path), 'utf8')}`);

export interface Copy {
  url: string;
  commit: string;
  files: number;
  dir: string;
}

/**
 * What is in the project now, without what Git leaves out, as one commit of a repository of its own. Of all files only
 * those that begin like one of `only`.
 */
export function copyProject(folder: string, only: readonly string[]): Copy {
  const dir = join(folder, 'copy');
  mkdirSync(dir);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
  git(dir, 'init', '--quiet', '-b', 'main');
  // Asked of the new repository, because whoever downloads the project as an archive has none.
  const [ours, theirs] = [`--git-dir=${join(dir, '.git')}`, `--work-tree=${ROOT}`];
  const listed = git(ROOT, ours, theirs, 'ls-files', '-z', '--others', '--exclude-standard').split('\0');
  const files = [...new Set(listed)].filter((path) => {
    const begins = (names: readonly string[]): boolean => names.some((name) => path.startsWith(name));
    if (path === '' || !begins(only) || begins(LEFT_OUT)) return false;
    return existsSync(join(ROOT, path)) && lstatSync(join(ROOT, path)).isFile() && !tellsOfTrial(path);
  });
  for (const path of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), readFileSync(join(ROOT, path)));
  }
  git(dir, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(dir, 'add', '--all', '--force');
  git(dir, 'commit', '--quiet', '--no-verify', '-m', 'copy');
  const url = pathToFileURL(join(dir, '.git')).href;
  return { url, commit: git(dir, 'rev-parse', 'HEAD'), files: files.length, dir };
}

async function changeFrom(copy: Copy, change: Trial['change']): Promise<Changeset> {
  const files = await Promise.all(
    Object.entries(change).map(async ([path, pieces]) => {
      const before = readFileSync(join(copy.dir, path), 'utf8');
      const after = pieces.reduce((text, [old, now]) => {
        if (text.split(old).length !== 2)
          throw new Error(`${path} has changed, so the trial does not fit any more`);
        return text.replace(old, () => now);
      }, before);
      return (await buildFileChange(path, before, after))!;
    }),
  );
  return { schema: URI.candidate, baseline_commit: copy.commit, files };
}

/** The job as a board would give it out. */
export async function workFor(copy: Copy, trial: Trial): Promise<Work> {
  // Also for the one who writes, whose change is only in our notes: it says whether the project still fits.
  const changeset = await changeFrom(copy, trial.change);
  const work = await makeWork({ ...trial, ...(trial.is_it ? { changeset } : {}), repo: copy });
  Object.assign(work, trial.told);
  if (trial.last) {
    const { change, points } = trial.last;
    work.revision = 2;
    work.earlier = {
      ...{ review: 3, points, ask_next_step: true, proposed: [] },
      changeset: await changeFrom(copy, change),
    };
  }
  return work;
}
