import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import type { RepoRef } from '@invitedhands/protocol';
import { statePaths } from '../../src/platform/index.ts';
import { lookAround } from '../../src/watch/look.ts';
import { type Shown, whatToShow } from '../../src/watch/show.ts';
import { WatchStore } from '../../src/watch/store.ts';

/** Dates are written by the clock of the computer, and these tests name days. */
process.env.TZ = 'UTC';

/**
 * A made-up GitHub and a made-up npm, with the answers that the real ones gave on 2026-12-28: the redirect after a new
 * name, the marks for "nothing changed", and the pages of the list of pushes. No test reaches the real ones.
 */

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const START = Date.parse('2026-03-03T12:00:00Z');
export const ON = 'watch: true\n';
export const POLICY = '.github/ai-contributions.yml';

export type Files = Record<string, string | Uint8Array>;
interface State {
  sha: string;
  at: number;
  kind: string;
  files: Files;
}
export interface MadeUpVersion {
  at: number;
  by?: string;
  brings?: string[];
  scripts?: Record<string, string>;
  home?: string;
}

export const manifest = (name: string, more: object = {}): string => JSON.stringify({ name, ...more });

export class MadeUpProject {
  readonly id: number;
  owner: string;
  name: string;
  visible = true;
  /** So large that GitHub lists only a part of the files. */
  cut = false;
  branch = 'main';
  readonly states: State[] = [];

  constructor(id: number, { owner, name }: RepoRef, files: Files, at: number) {
    this.id = id;
    this.owner = owner;
    this.name = name;
    this.push(files, at, 'branch_creation');
  }

  push(files: Files, at: number, kind = 'push'): void {
    const sha = `${this.id}`.padStart(6, 'a') + `${this.states.length + 1}`.padStart(34, 'b');
    this.states.push({ sha, at, kind, files });
  }

  /** Changes some files. `null` deletes one. */
  change(files: Record<string, string | Uint8Array | null>, at: number, kind?: string): void {
    const all = { ...this.states.at(-1)!.files, ...files };
    this.push(
      Object.fromEntries(
        Object.entries(all).flatMap(([name, text]) => (text === null ? [] : [[name, text]])),
      ),
      at,
      kind,
    );
  }
}

const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), { status, headers });

export class Internet {
  now = START;
  readonly projects: MadeUpProject[] = [];
  /** Old names, and the number of the project that had them. */
  readonly moved = new Map<string, number>();
  readonly packages = new Map<string, Map<string, MadeUpVersion>>();
  /** Versions that npm has removed, with the time at which they came out. */
  readonly removed = new Map<string, Map<string, number>>();
  readonly malicious = new Map<string, string[]>();
  readonly down = new Set<string>();
  /** What each service was asked, without its address. */
  readonly asked: { host: string; path: string; headers: Headers; body: string }[] = [];

  project(repo: RepoRef, files: Files, id = this.projects.length + 1, days = 100): MadeUpProject {
    const made = new MadeUpProject(id, repo, files, START - days * DAY);
    this.projects.push(made);
    return made;
  }

  publish(name: string, version: string, facts: Partial<MadeUpVersion> = {}): void {
    const all = this.packages.get(name) ?? new Map<string, MadeUpVersion>();
    this.packages.set(name, all.set(version, { at: this.now, ...facts }));
  }

  /** A package with a quiet past. */
  usual(name: string, home: string, by = 'ann'): void {
    for (const [index, version] of ['1.0.0', '1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5'].entries())
      this.publish(name, version, { at: START - (90 - index) * DAY, by, home });
  }

  remove(name: string, version: string): void {
    const at = this.packages.get(name)!.get(version)!.at;
    this.packages.get(name)!.delete(version);
    this.removed.set(name, (this.removed.get(name) ?? new Map()).set(version, at));
  }

  asking(host: string, part = ''): string[] {
    return this.asked.filter((one) => one.host === host && one.path.includes(part)).map(({ path }) => path);
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? '');
    this.asked.push({ host: url.host, path: url.pathname + url.search, headers, body });
    if (this.down.has(url.host) || this.down.has(url.pathname)) return json({ message: 'rate limit' }, 429);
    if (url.host === 'api.github.com') return this.#github(url, init);
    if (url.host === 'raw.githubusercontent.com') return this.#file(url);
    if (url.host === 'registry.npmjs.org') return this.#npm(url, headers, body);
    throw new TypeError(`nobody may ask ${url.host}`);
  };

  #github(url: URL, init: RequestInit | undefined): Response {
    const [, first, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    if (first === 'repositories') return this.#facts(this.projects.find(({ id }) => id === Number(rest[0])));
    const [owner = '', name = '', what, ...more] = rest;
    const project = this.projects.find((one) => one.owner === owner && one.name === name);
    const moved = this.moved.get(`${owner}/${name}`);
    if (!project && moved !== undefined) {
      if (init?.redirect !== 'manual') throw new TypeError('fetch failed');
      return json({}, 301, { location: `https://api.github.com/repositories/${moved}` });
    }
    if (!project?.visible || what === undefined) return this.#facts(project);
    const newest = project.states.at(-1)!;
    if (what === 'commits') return new Response(newest.sha);
    if (what === 'git') {
      const state = project.states.find(({ sha }) => sha === more[1]);
      if (!state) return json({ message: 'Not Found' }, 404);
      const listed = Object.entries(state.files).filter(([path]) => !project.cut || path < 'p');
      const tree = listed.map(([path, text]) => ({
        path,
        type: 'blob',
        sha: shaOf(text),
      }));
      return json({ tree, truncated: project.cut });
    }
    if (what === 'activity' && url.searchParams.get('ref') === `refs/heads/${project.branch}`)
      return pushes(project, url);
    return json({ message: 'Not Found' }, 404);
  }

  #facts(project: MadeUpProject | undefined): Response {
    if (!project?.visible) return json({ message: 'Not Found' }, 404);
    const { id, owner, name, branch } = project;
    const pushed_at = new Date(project.states.at(-1)!.at).toISOString();
    return json({ id, name, owner: { login: owner }, default_branch: branch, pushed_at });
  }

  #file(url: URL): Response {
    const [, owner, name, commit, ...parts] = url.pathname.split('/').map(decodeURIComponent);
    const project = this.projects.find((one) => one.owner === owner && one.name === name && one.visible);
    const text = project?.states.find(({ sha }) => sha === commit)?.files[parts.join('/')];
    return text === undefined
      ? new Response('404: Not Found', { status: 404 })
      : new Response(text as string);
  }

  #npm(url: URL, headers: Headers, body: string): Response {
    if (url.pathname === '/-/npm/v1/security/advisories/bulk') return json(this.#listed(JSON.parse(body)));
    const name = decodeURIComponent(url.pathname.slice(1));
    const versions = this.packages.get(name);
    const removed = [...(this.removed.get(name) ?? [])];
    if (!versions || versions.size === 0) return json({ error: 'Not found' }, 404);
    const answer = {
      name,
      maintainers: [{ name: [...versions.values()].at(-1)!.by ?? 'ann' }],
      time: Object.fromEntries(
        [...removed, ...[...versions].map(([version, { at }]): [string, number] => [version, at])].map(
          ([version, at]) => [version, new Date(at).toISOString()],
        ),
      ),
      versions: Object.fromEntries([...versions].map(([version, facts]) => [version, publicFacts(facts)])),
    };
    const etag = `W/"${shaOf(JSON.stringify(answer))}"`;
    return headers.get('if-none-match') === etag
      ? new Response(null, { status: 304 })
      : json(answer, 200, { etag });
  }

  #listed(asked: Record<string, string[]>): object {
    return Object.fromEntries(
      Object.entries(asked).flatMap(([name, versions]) => {
        const bad = (this.malicious.get(name) ?? []).filter((version) => versions.includes(version));
        const url = 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc';
        const entry = (version: string) => ({ url, cwe: ['CWE-506'], vulnerable_versions: `=${version}` });
        return bad.length > 0 ? [[name, bad.map(entry)]] : [];
      }),
    );
  }
}

const publicFacts = ({ by = 'ann', brings = [], scripts = {}, home }: MadeUpVersion): object => ({
  _npmUser: { name: by },
  maintainers: [{ name: by }],
  dependencies: Object.fromEntries(brings.map((one) => [one, '^1.0.0'])),
  scripts,
  dist: { tarball: 'https://registry.npmjs.org/never/-/asked-1.0.0.tgz' },
  ...(home ? { repository: `github:${home}` } : {}),
});

/** Newest first, a hundred on a page. */
function pushes({ states }: MadeUpProject, url: URL): Response {
  const all = states.map(({ at, kind }, index) => ({
    activity_type: kind,
    before: states[index - 1]?.sha ?? '0'.repeat(40),
    timestamp: new Date(at).toISOString(),
  }));
  const start = Number(url.searchParams.get('after')?.replace(/=+$/, '') ?? 0);
  const next = new URL(url);
  next.searchParams.set('after', `${start + 100}==`);
  const link = `<${next}>; rel="next"`;
  const page = all.reverse().slice(start, start + 100);
  return json(page, 200, all.length > start + 100 ? { link } : {});
}

function shaOf(text: string | Uint8Array): string {
  let sum = 7;
  for (const letter of String(text)) sum = (sum * 31 + letter.charCodeAt(0)) % 4_294_967_291;
  return `${sum}`.padStart(40, '0');
}

const homes: string[] = [];
after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

/** One computer that watches. */
export class Computer {
  readonly internet: Internet;
  readonly store: WatchStore;
  readonly paths: ReturnType<typeof statePaths>;
  readonly helps: RepoRef[];
  readonly maintains: RepoRef[];

  constructor(
    internet: Internet,
    { helps = [], maintains = [] }: { helps?: RepoRef[]; maintains?: RepoRef[] } = {},
  ) {
    const home = mkdtempSync(path.join(tmpdir(), 'watch-test-'));
    homes.push(home);
    this.paths = statePaths({}, 'linux', home);
    this.internet = internet;
    this.helps = helps;
    this.maintains = maintains;
    this.store = new WatchStore(this.paths);
  }

  async look(): Promise<Shown[]> {
    const { fetch } = this.internet;
    await lookAround({ store: this.store, fetch, now: () => this.internet.now }, [
      ...this.helps,
      ...this.maintains,
    ]);
    return this.shown;
  }

  get shown(): Shown[] {
    return whatToShow(this.store.load(), this.maintains, this.internet.now);
  }

  /** The only project of this computer, after another look. */
  async one(): Promise<Shown> {
    const [first] = await this.look();
    if (!first) throw new Error('this computer watches nothing');
    return first;
  }
}
