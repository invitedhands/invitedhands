import {
  DAYS_TO_END,
  filesToRead,
  type Look,
  type PolicyFile,
  readName,
  type SourceFile,
  type WatchedPackage,
  type WatchState,
  watchPackages,
  watchState,
} from '@invitedhands/interop/watch';
import { POLICY_PATH, type RepoRef, repoKey } from '@invitedhands/protocol';
import type { GitHub, Project } from './github.ts';
import { inTurns } from './service.ts';
import type { Files, Found, Watched } from './store.ts';

/** The turn of one project. */
export interface Turn {
  now: number;
  /** Whether it used all that one project may use. What is left then has its turn in the next round. */
  isUsedUp: () => boolean;
}

/** What GitHub says about one project: whether it is watched, and which packages it has. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** GitHub says when something was pushed last. After this time the newest commit is asked for all the same. */
const TRUST_PUSHED = 6 * HOUR;
const FILES_AT_ONCE = 6;
const MOST_NAMES = 20;
const TOP = 'package.json';

type Pushes = Look['pushes'];

/** Also when the project switched it off, if the person wants to go on alone. */
export const isWatched = (state: WatchState, go_on: boolean | null): boolean =>
  ['on', 'ending', 'lost'].includes(state.state) || go_on === true;

export async function seeProject(
  github: GitHub,
  before: Watched,
  { now, isUsedUp }: Turn,
): Promise<{ state: WatchState; found: Found }> {
  const { remembered } = before;
  const answer = await github.project(remembered ?? before.asked);
  const here = typeof answer === 'object' && (!remembered || answer?.id === remembered.id) ? answer : null;
  const newest = here && (await newestCommit(github, here, before.files, now));

  let asked: Promise<Pushes> | null = null;
  const pushes = (): Promise<Pushes> => {
    asked ??= here
      ? github.pushes(here, here.default_branch, now - DAYS_TO_END * DAY)
      : Promise.resolve(null);
    return asked;
  };
  const { state, remember, moved, answered } = await readSwitch(
    { github, here, pushes },
    {
      ...{ now, project: answer },
      file: here && newest ? await github.file(here, newest.commit, POLICY_PATH) : null,
      pushed: before.files?.pushed_at !== here?.pushed_at || before.files?.commit !== newest?.commit,
    },
    remembered,
  );

  const names = [...before.known_as, before.asked, ...(remember ? [remember] : [])];
  const known_as = [...new Map(names.map(({ owner, name }) => [repoKey({ owner, name }), { owner, name }]))];
  const silentSince = before.silent.github ?? now;
  const found: Found = {
    looked_at: now,
    remembered: remember,
    known_as: known_as.map(([, name]) => name).slice(-MOST_NAMES),
    moved: moved && remembered ? { at: now, from: nameOf(remembered) } : before.moved,
    silent: { github: answered ? null : silentSince, npm: before.silent.npm },
    ...{ files: before.files, packages: before.packages, packages_since: before.packages_since },
    ...{ at_npm: before.at_npm, not_at_npm: before.not_at_npm },
  };
  if (!isWatched(state, before.go_on)) {
    const files = here && newest ? { ...newest, pushed_at: here.pushed_at, ...NO_LIST } : before.files;
    return { state, found: { ...found, ...NOTHING, files } };
  }

  const read = (project: Project, commit: Newest, known: Pick<Watched, 'files' | 'packages'>) =>
    readFiles({ github, project, isUsedUp }, commit, known);
  const files = here && newest ? await read(here, newest, before) : null;
  const older = async (): Promise<readonly SourceFile[] | null> => {
    const list = await pushes();
    if (!list || !files || !here) return null;
    const oldest = list.list.at(-1);
    if (!oldest) return asSources(files);
    if (!list.complete) found.packages_since = oldest.at;
    const then = await read(here, { commit: oldest.before, at: now }, { files, packages: null });
    return then && asSources(then);
  };
  const packages = await seePackages(files, older, before.packages, now);
  if (!packages || (here && !files)) found.silent.github = silentSince;
  return { state, found: { ...found, files: files ?? before.files, packages } };
}

const nameOf = ({ owner, name }: RepoRef): RepoRef => ({ owner, name });
/** Of a project that nobody watches, only the state of its switch is kept, and at which commit that was. */
const NOTHING = { packages: null, packages_since: null, at_npm: [], not_at_npm: [], moved: null };
const NO_LIST = { list: [], complete: false };

/** `at`: when GitHub was asked for it. */
type Newest = Pick<Files, 'commit' | 'at'>;

async function newestCommit(
  github: GitHub,
  project: Project,
  before: Files | null,
  now: number,
): Promise<Newest | null> {
  const nothingPushed = before !== null && before.pushed_at === project.pushed_at;
  if (nothingPushed && now - before.at < TRUST_PUSHED) return { commit: before.commit, at: before.at };
  const commit = await github.commit(project);
  return commit === null ? null : { commit, at: now };
}

interface Sources {
  github: GitHub;
  here: Project | null;
  pushes: () => Promise<Pushes>;
}

/** Asks until the rules know enough. `answered`: whether GitHub answered everything. */
async function readSwitch(
  { github, here, pushes }: Sources,
  first: Look,
  before: Watched['remembered'],
): Promise<
  Exclude<ReturnType<typeof watchState>, { ask: unknown }> & {
    answered: boolean;
  }
> {
  let look = first;
  const older = new Map<string, PolicyFile | null>();
  let answer = watchState(look, before);
  while ('ask' in answer) {
    if (answer.ask === 'pushes') look = { ...look, pushes: (await pushes()) ?? null };
    else {
      const files = await inTurns(answer.ask, FILES_AT_ONCE, async (commit) =>
        here ? await github.file(here, commit, POLICY_PATH) : null,
      );
      for (const [index, commit] of answer.ask.entries()) older.set(commit, files[index]!);
    }
    answer = watchState({ ...look, older }, before);
  }
  const missing = [first.project, ...(here ? [look.file, ...older.values()] : [])].includes(null);
  return { ...answer, answered: !missing && look.pushes !== null };
}

/** Reads only what changed since the last time. */
async function readFiles(
  { github, project, isUsedUp }: { github: GitHub; project: Project; isUsedUp: () => boolean },
  { commit, at }: Newest,
  before: { files: Files | null; packages: readonly WatchedPackage[] | null },
): Promise<Files | null> {
  const { files: old } = before;
  const pushed_at = project.pushed_at;
  if (old?.complete && old.commit === commit) return { ...old, at, pushed_at };
  const tree = await github.tree(project, commit);
  if (!tree) return null;
  const known = new Map(old?.list.map((file) => [`${file.sha} ${file.path}`, file]));
  const sha = new Map(tree.files.map((file) => [file.path, file.sha]));
  // GitHub cuts the list of a very large project, and this file stands near its end.
  if (!tree.complete && !sha.has(TOP)) sha.set(TOP, commit);
  const paths = filesToRead([...sha.keys()], before.packages ?? []);
  const list = await inTurns(paths, FILES_AT_ONCE, async (path) => {
    const same = { path, sha: sha.get(path)! };
    const there = known.get(`${same.sha} ${path}`);
    if (there) return there;
    if (isUsedUp()) return null;
    const file = await github.file(project, commit, path);
    return file && { ...same, package: readName(file.text ?? '') };
  });
  const read = list.filter((file) => file !== null);
  return {
    ...{ at, pushed_at, commit },
    list: read,
    complete: tree.complete && read.length === list.length,
  };
}

const asSources = ({ list }: Files): SourceFile[] =>
  list.map((file) => ({ path: file.path, text: JSON.stringify(file.package) }));

async function seePackages(
  files: Files | null,
  older: () => Promise<readonly SourceFile[] | null>,
  before: readonly WatchedPackage[] | null,
  now: number,
): Promise<WatchedPackage[] | null> {
  const look = { now, files: files && { list: asSources(files), complete: files.complete } };
  const first = watchPackages(look, before);
  if (!first || !('ask' in first)) return first;
  const second = watchPackages({ ...look, older: await older() }, before);
  return second && 'ask' in second ? null : second;
}
