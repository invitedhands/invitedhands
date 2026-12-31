import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RunningBoard, startBoard } from '@invitedhands/board';
import { FakeGitHub } from '@invitedhands/github/fake';
import { generateKey, type IssueSnapshot } from '@invitedhands/protocol';
import { findProgram } from '../packages/companion/src/platform/index.ts';
import { simulatedRecipeDigest } from '../packages/companion/src/runner/index.ts';
import { askGitHub, type Files, type Project, type PullRequest } from './github.ts';

/** Everything around the people: the example project, a stand-in for GitHub and a real board on this computer. */

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const DAY = 24 * 60 * 60 * 1000;

export class World {
  readonly maintainer = 'mira-maintainer';
  readonly name = 'slug-kit';
  readonly issue: IssueSnapshot;
  readonly github = new FakeGitHub();
  readonly #folder: string;
  readonly #projects = new Map<string, Project>();
  readonly #pulls = new Map<number, PullRequest>();
  #skipped = 0;
  #board: RunningBoard | null = null;

  static async create(folder: string): Promise<World> {
    const world = new World(folder);
    world.#board = await startBoard({
      config: {
        key: (await generateKey()).key,
        operator_key: (await generateKey()).key.publicKey,
        simulated: true,
        webhook_secret: null,
        approved_recipes: [await simulatedRecipeDigest()],
      },
      reader: world.github,
      database: ':memory:',
      now: world.now,
      maintenanceMs: 0,
      onError: (where, error) => console.error(`The board had a problem in ${where}:`, error),
    });
    return world;
  }

  private constructor(folder: string) {
    this.#folder = folder;
    this.github.now = this.now;
    this.addProject(this.name);
    const issue = JSON.parse(readFileSync(join(FIXTURES, 'issue.json'), 'utf8'));
    for (const event of issue.label_events) event.at = Date.now() - DAY;
    this.issue = this.github.addIssue({ owner: this.maintainer, name: this.name }, issue);
  }

  /** Copies an example, makes a Git repository of it and puts it on the stand-in for GitHub. */
  addProject(name: string): Project {
    const folder = join(this.#folder, name);
    cpSync(join(FIXTURES, name), folder, { recursive: true });
    const project: Project = {
      folder,
      id: this.#projects.size + 1,
      files: {},
      commit: '',
      at: 0,
      states: [],
    };
    this.#projects.set(name, project);
    this.github.addRepo({
      owner: this.maintainer,
      name,
      head: '',
      license_spdx: 'MIT',
      owned_by_person: true,
    });
    git(folder, 'init', '--quiet', '--initial-branch=main', '.');
    git(folder, 'remote', 'add', 'origin', `https://github.com/${this.maintainer}/${name}.git`);
    this.publish(name, 'First version');
    return project;
  }

  /** What commit and push do. The stand-in for GitHub then shows what is in the folder now. */
  publish(name: string, message: string): void {
    const project = this.project(name);
    const { folder } = project;
    git(folder, 'add', '--all');
    git(folder, 'commit', '--quiet', '--allow-empty', '--message', message);
    const paths = git(folder, 'ls-files').split('\n');
    const state = {
      files: Object.fromEntries(paths.map((path) => [path, readFileSync(join(folder, path), 'utf8')])),
      commit: git(folder, 'rev-parse', 'HEAD'),
      at: this.now(),
    };
    Object.assign(project, state).states.push(state);
    const repo = this.github.repo({ owner: this.maintainer, name });
    repo.head = project.commit;
    repo.files = project.files;
  }

  project(name = this.name): Project {
    const project = this.#projects.get(name);
    if (!project) throw new Error(`there is no example with the name ${name}`);
    return project;
  }

  get files(): Files {
    return this.project().files;
  }

  get repository(): string {
    return `${this.maintainer}/${this.name}`;
  }

  get origin(): string {
    return this.#board!.origin;
  }

  get key(): string {
    return this.#board!.service.config.key.publicKey;
  }

  readonly now = (): number => Date.now() + this.#skipped;

  /** Lets time pass for the board and all people, without waiting. */
  skip(minutes: number): void {
    this.#skipped += minutes * 60_000;
  }

  close(): Promise<void> | undefined {
    return this.#board?.close();
  }

  // ---------------------------------------------------------------- pull requests on the stand-in for GitHub

  openPullRequest(number: number, pull: PullRequest): string {
    this.#pulls.set(number, pull);
    return `https://github.com/${this.maintainer}/${pull.project}/pull/${number}`;
  }

  /** Requests to the board are real. Requests to GitHub are answered here; any other address is an error. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === this.origin) return fetch(input, init);
    if (url.origin !== 'https://api.github.com' && url.origin !== 'https://raw.githubusercontent.com')
      throw new Error(`the demo must not contact ${url.origin}`);
    const { maintainer: login, github: facts } = this;
    return askGitHub({ login, facts, projects: this.#projects, pulls: this.#pulls }, url);
  };
}

/** Uses none of the person's Git settings. */
function git(folder: string, ...args: string[]): string {
  const identity = { NAME: 'Mira', EMAIL: 'mira@example.invalid', DATE: '2026-12-01T12:00:00Z' };
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: folder,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  for (const [name, value] of Object.entries(identity)) {
    env[`GIT_AUTHOR_${name}`] = value;
    env[`GIT_COMMITTER_${name}`] = value;
  }
  const program = findProgram('git');
  if (!program) throw new Error('Git is not installed.');
  return execFileSync(program, args, { cwd: folder, env, encoding: 'utf8' }).trim();
}
