import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import {
  type Changeset,
  candidateDigest,
  digestOf,
  endsInReport,
  type Policy,
  PolicySchema,
  type Role,
  taskDigest,
  type Work,
  type WorkType,
} from '@invitedhands/protocol';
import { type Config, ConfigSchema } from '../../src/config.ts';
import { bareEnvironment, neutralFolder } from '../../src/platform/index.ts';
import { MemoryTree, type Tree } from '../../src/workspace/index.ts';
import { newFolder } from '../system.ts';
import type { RecordedCall } from './conformance.ts';

export const NOW = Date.UTC(2026, 11, 28, 12);

/** What a test is asked to do when it ends. */
type Ending = Pick<TestContext, 'after'>;

export function tempDir(t: Ending): string {
  const path = newFolder('hands-test-', (remove) =>
    t.after(() => {
      // Already gone when an outer temporary folder was removed first.
      if (existsSync(path)) chmodSync(path, 0o700);
      remove();
    }),
  );
  return path;
}

/** Writes files below a new directory. */
export function tree(t: TestContext, files: Record<string, string | Uint8Array>): string {
  const root = tempDir(t);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/** The same files as a job has them. */
export const memory = (files: Record<string, string | Uint8Array>): MemoryTree =>
  new MemoryTree(
    Object.entries(files).map(([path, content]) => [
      path,
      { bytes: Buffer.from(content as string), executable: false },
    ]),
  );

/** Each file of a project with its text. */
export async function textsOf(project: Tree): Promise<Record<string, string>> {
  const texts: Record<string, string> = {};
  for (const path of (await project.walk()).files.keys()) texts[path] = String(await project.read(path));
  return texts;
}

export interface RawEntry {
  mode?: '100644' | '100755' | '120000' | '160000' | '40000';
  /** Exact bytes, or nested entries for a directory, or a commit id for a submodule. */
  content: string | Uint8Array | [name: string | Uint8Array, entry: RawEntry][];
}

export interface TestRepo {
  url: string;
  commit: string;
  dir: string;
}

export const GIT_ENV = {
  ...bareEnvironment(join(neutralFolder(), 'nonexistent')),
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  // Fixed, so that the same files always give the same commit id.
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};

/** What `git init --bare` writes, and that a client may name the commit it wants. */
const BARE =
  '[core]\n\trepositoryformatversion = 0\n\tbare = true\n[uploadpack]\n\tallowAnySHA1InWant = true\n';
const SIGNED = `${GIT_ENV.GIT_AUTHOR_NAME} <${GIT_ENV.GIT_AUTHOR_EMAIL}> ${Date.parse(GIT_ENV.GIT_AUTHOR_DATE) / 1000} +0000`;

/**
 * Builds Git objects byte by byte, so that names and modes that `git add` would refuse are possible. It starts no Git,
 * because nearly every test needs a repository, and a dozen programs for each took longer than most of the tests.
 */
export function rawRepo(t: Ending, entries: [string | Uint8Array, RawEntry][]): TestRepo {
  const dir = join(tempDir(t), 'repo.git');
  for (const folder of ['hooks', 'objects', 'refs/heads']) mkdirSync(join(dir, folder), { recursive: true });
  const save = (type: 'blob' | 'tree' | 'commit', content: string | Uint8Array): string => {
    const bytes = Buffer.from(content as string);
    const object = Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]);
    const id = createHash('sha1').update(object).digest('hex');
    const folder = join(dir, 'objects', id.slice(0, 2));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, id.slice(2)), deflateSync(object));
    return id;
  };
  const write = (items: [string | Uint8Array, RawEntry][]): string => {
    const parts: Uint8Array[] = [];
    for (const [name, { mode, content }] of items) {
      const nested = Array.isArray(content);
      const id = nested
        ? write(content as [string, RawEntry][])
        : mode === '160000'
          ? (content as string)
          : save('blob', content as string | Uint8Array);
      parts.push(
        Buffer.concat([
          Buffer.from(`${mode ?? (nested ? '40000' : '100644')} `),
          Buffer.from(name as string),
        ]),
        Buffer.from([0]),
        Buffer.from(id, 'hex'),
      );
    }
    return save('tree', Buffer.concat(parts));
  };
  const commit = save('commit', `tree ${write(entries)}\nauthor ${SIGNED}\ncommitter ${SIGNED}\n\ntest\n`);
  writeFileSync(join(dir, 'config'), BARE);
  writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dir, 'refs/heads/main'), `${commit}\n`);
  return { url: pathToFileURL(dir).href, commit, dir };
}

/** An ordinary repository from a flat list of paths. */
export function plainRepo(t: Ending, files: Record<string, string>): TestRepo {
  const root: [string, RawEntry][] = [];
  for (const path of Object.keys(files).sort()) {
    const parts = path.split('/');
    let level = root;
    for (const part of parts.slice(0, -1)) {
      let next = level.find(([name]) => name === part);
      if (!next) {
        next = [part, { content: [] }];
        level.push(next);
      }
      level = next[1].content as [string, RawEntry][];
    }
    level.push([parts.at(-1)!, { content: files[path]! }]);
  }
  return rawRepo(t, root);
}

/** A repository with these two versions, the later one on its main branch. */
export function laterRepo(
  t: Ending,
  before: Record<string, string>,
  now: Record<string, string>,
): TestRepo & { before: string } {
  const [old, repo] = [plainRepo(t, before), plainRepo(t, now)];
  const env = { ...GIT_ENV, GIT_DIR: repo.dir };
  execFileSync('git', ['fetch', '--quiet', old.dir, 'main:refs/heads/before'], { env, stdio: 'ignore' });
  return { ...repo, before: old.commit };
}

const shared = new Map<string, TestRepo>();
const endings: (() => void)[] = [];
process.once('exit', () => {
  for (const end of endings) end();
});

/** The same as `plainRepo`, made once for all tests of a file. For tests that never write to the repository itself. */
export function sharedRepo(files: Record<string, string>): TestRepo {
  const key = JSON.stringify(Object.entries(files).sort());
  const repo = shared.get(key) ?? plainRepo({ after: (end) => void endings.push(end as () => void) }, files);
  shared.set(key, repo);
  return repo;
}

export interface FakeConfig {
  behaviour?: string;
  /** What `auth status` says about the login. A plan when it is missing. */
  login?: 'claude.ai' | 'api_key' | 'something_new';
  edits?: Record<string, string | null>;
  silent_writes?: Record<string, string>;
  links?: Record<string, string>;
  /** Instead of the answer that would be made from the next two, or null for none. */
  answer?: unknown;
  /** Instead of `answer`, one after the other for as long as they are given back. */
  answers?: unknown[];
  change?: object;
  review?: object;
  /** Instead of `review`, one after the other for as long as they are given back. */
  reviews?: object[];
  /** Calls of our functions between reading the job and reading the project. */
  calls?: [name: string, input: unknown][];
  /** Only these files, for a project that is too large to read all of it. */
  reads?: string[];
  /** How many parts of a long job it asks for. All of them when it is missing. */
  parts?: number;
  events?: unknown[];
  init?: unknown;
  result?: unknown;
  exit_code?: number;
  version?: string;
  missing_flags?: string[];
}

export interface Fake {
  executable: string;
  /** `found` is what lay in the folder in which it started. */
  calls(): (RecordedCall & { found: string[] })[];
  /** The job as its functions gave it out, all parts together. */
  prompt(): string;
  /** The only message it got. */
  message(): string;
  /** What it asked our functions, and what they answered. */
  asked(): { name: string; input: unknown; text: string }[];
}

/** Puts a copy of a fake program into `directory` and tells it how to behave. */
export function installFake(
  directory: string,
  name: 'claude' | 'version-only',
  config: FakeConfig = {},
): Fake {
  const executable = join(directory, `${name}.mjs`);
  copyFileSync(join(import.meta.dirname, 'fakes', `${name}.mjs`), executable);
  chmodSync(executable, 0o755);
  writeFileSync(join(directory, 'behaviour.json'), JSON.stringify(config));
  const lines = (file: string): unknown[] =>
    existsSync(join(directory, file))
      ? readFileSync(join(directory, file), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : [];
  return {
    executable,
    calls: () => lines('calls.jsonl') as ReturnType<Fake['calls']>,
    prompt: () => readFileSync(join(directory, 'prompt.txt'), 'utf8'),
    message: () => readFileSync(join(directory, 'message.txt'), 'utf8'),
    asked: () => lines('functions.jsonl') as ReturnType<Fake['asked']>,
  };
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...ConfigSchema.parse({
      version: 1,
      board: null,
      login: 'tester',
      roles: ['implementer', 'correctness', 'security', 'test_run', 'final'],
      write_plans: true,
      consent: { network: NOW, agent_use: NOW, attribution: NOW, unattended: null },
    }),
    ...overrides,
  };
}

export interface WorkOptions {
  role: Role;
  repo: TestRepo;
  type?: WorkType;
  policy?: Record<string, unknown>;
  changeset?: Changeset;
  title?: string;
  body?: string;
  criteria?: string[];
  part?: Work['task']['part'];
}

export async function makeWork(options: WorkOptions): Promise<Work> {
  const type = options.type ?? 'bugfix';
  const policy: Policy = PolicySchema.parse({
    version: 1,
    enabled: true,
    // For a pull request that already exists, the list of types must not matter.
    tasks: { types: [endsInReport(type) ? 'tests' : type] },
    ...(type === 'pull_request' ? { checks: {} } : type === 'plan' ? { plans: {} } : {}),
    quality: { test_profile: type === 'documentation' ? 'docs-only' : 'node-test' },
    ...options.policy,
  });
  const digest = `sha256:${'0'.repeat(64)}`;
  const task: Work['task'] = {
    schema: 'urn:invitedhands:task:v1',
    epoch: 1,
    repository: { host: 'github.com', owner: 'octo', name: 'demo' },
    origin: {
      source: 'github',
      adapter_version: '1',
      external_id: null,
      external_url: null,
      authorization: { kind: 'policy_file', reference: '.github/ai-contributions.yml', digest },
    },
    issue: { number: 7, content_digest: digest },
    baseline: { branch: 'main', commit: options.repo.commit },
    policy,
    policy_digest: await digestOf(policy),
    type,
    ...(type === 'pull_request' ? { pull_request: { head_commit: 'c'.repeat(40), author: 'stranger' } } : {}),
    ...(options.part ? { part: options.part } : {}),
    acceptance_criteria: options.criteria ?? ['sum(2, 2) returns 4'],
    untrusted: { title: options.title ?? 'sum is wrong', body: options.body ?? 'It subtracts.' },
  };
  return {
    lease: { id: 'lease_1', role: options.role, fence: 1, expires_at: NOW + 60 * 60_000 },
    task_id: 'task_1',
    task,
    task_digest: await taskDigest(task),
    candidate: options.changeset
      ? { digest: await candidateDigest(options.changeset), changeset: options.changeset }
      : null,
    feedback: [],
    revision: 0,
  };
}

/** A tiny project with a bug, its fix and a regression test. */
export const PROJECT = {
  'package.json': '{ "name": "demo", "type": "module" }\n',
  'src/sum.js': 'export const sum = (a, b) => a - b;\n',
  'test/zero.test.js':
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../src/sum.js';\n\ntest('adds zero', () => assert.equal(sum(5, 0), 5));\n",
};
export const FIX = 'export const sum = (a, b) => a + b;\n';
export const REGRESSION_TEST =
  "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../src/sum.js';\n\ntest('adds two numbers', () => assert.equal(sum(2, 2), 4)); // simulate: needs src/sum.js \"a + b\"\n";
