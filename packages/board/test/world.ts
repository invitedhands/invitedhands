import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { proofText } from '@invitedhands/github';
import { FakeGitHub, type FakePull } from '@invitedhands/github/fake';
import { FakePublicIssues } from '@invitedhands/interop/fake';
import {
  type AdminRequest,
  type AttestationRequest,
  buildFileChange,
  type Changeset,
  type ClaimResponse,
  type CommandResult,
  type CountedAttestation,
  candidateDigest,
  commandTotals,
  type DeviceKey,
  deviceIdOf,
  type EarlierAnswer,
  ErrorSchema,
  EvidenceSchema,
  evaluateGate,
  type GateResult,
  generateKey,
  type IssueSnapshot,
  openAttestation,
  POLICY_PATH,
  type Policy,
  type Predicate,
  plannedCommands,
  type ReviewRole,
  type Role,
  type Said,
  sentenceOf,
  signAttestation,
  signRequest,
  type TaskStatus,
  TEST_PROFILES,
  type TestRun,
  toldIn,
  UNKNOWN_SENTENCE,
  URI,
  type Work,
} from '@invitedhands/protocol';
import {
  type BoardConfig,
  BoardService,
  type BoardStore,
  createHandler,
  localPort,
  type NodeDriver,
  nodeDriver,
  openStore,
  type ServiceOptions,
} from '../src/index.ts';
import { onlyWhatThePageSays, tracesOf } from './kept.ts';

/** A board with fake GitHub, a clock that only moves when told, and people with devices. */

export const START = Date.parse('2026-12-28T12:00:00Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const HEAD = 'a'.repeat(40);
export const RECIPE = `sha256:${'1'.repeat(64)}`;
export const SPONSOR = { sponsor: { read_diff: true, can_explain: true, will_respond: true } };
export const REPO = { owner: 'acme', name: 'widgets' };

/** A project with tests that asks for documentation, unless `extra` says something else about them. */
export const policyText = (extra = ''): string => {
  const own = extra.replace(/^quality: \{(?!.*\btest_profile\b)/m, 'quality: {test_profile: node-test, ');
  const tasks = /^tasks:/m.test(own) ? '' : 'tasks: {types: [documentation]}\n';
  const quality = /^quality:/m.test(own) ? '' : 'quality: {test_profile: node-test}\n';
  return `version: 1\nenabled: true\n${tasks}submission: {mode: verified_only, max_pull_requests_per_week: 1}\n${quality}${own}`;
};
/** The same policy with one more setting for the quality. */
export const andQuality = (policy: string, setting: string): string =>
  policy.replace('quality: {', `quality: {${setting}, `);
/** What the computers of volunteers in these tests can run. */
export const PROFILES = { profiles: ['docs-only', 'node-test'] };

/** The weekly limit alone, without the one on pull requests that are open at the same time. */
export const weeklyPolicy = (extra = ''): string =>
  policyText(extra).replace('per_week: 1', 'per_week: 1, max_open_pull_requests: 50');

export interface Answer<T = Record<string, unknown>> {
  status: number;
  body: T;
  headers: Headers;
}

export interface Person {
  login: string;
  key: DeviceKey;
}

export interface WorldOptions {
  simulated?: boolean;
  /** False: as a real board begins. Nothing opens until the operator says so. */
  releases?: boolean;
  database?: string;
  policy?: string;
  recipes?: string[];
  max_pull_kib?: number;
  find_projects?: boolean;
  find_projects_locally?: boolean;
  origin?: string;
  webhook_secret?: string;
  service?: Partial<ServiceOptions>;
  keys?: { board: DeviceKey; operator: DeviceKey };
  github?: FakeGitHub;
  now?: number;
}

const suite = {
  exit_code: 0,
  timed_out: false,
  passed: 3,
  failed: 0,
  skipped: 0,
  failed_tests: [],
  output_digest: `sha256:${'2'.repeat(64)}`,
};
/** What a person reads. Fails for a code or a gap that the program does not know. */
export function inWords(said: Said): string {
  const text = sentenceOf(said);
  assert.notEqual(text, UNKNOWN_SENTENCE, JSON.stringify(said));
  return text;
}

export const testRun = (over: Partial<TestRun> = {}): TestRun => ({
  profile: 'node-test',
  sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: null },
  baseline: suite,
  tests_only: null,
  candidate: suite,
  tool_versions: {},
  ...over,
});

const ranTests = ({ lease, task }: Work): boolean =>
  lease.role === 'test_run' ||
  (lease.role === 'implementer' && task.type !== 'plan' && task.policy.quality.test_profile === 'node-test');

/** The same answer about every problem that earlier reviews of this change found. */
export const saysOf = ({ earlier }: Work, state: EarlierAnswer['state']): EarlierAnswer[] =>
  (earlier?.points ?? []).map(() => ({ state, note: 'I looked at that line again.' }));

/** What sends a change back. */
export const serious = (summary = 'The second line is still wrong.'): Partial<Predicate> => ({
  verdict: 'fail',
  findings: [{ severity: 'high', category: 'correctness', path: 'docs/guide.md', line: 2, summary }],
});

type Outcome = CommandResult['candidate'];

/**
 * All commands of a maintainer with the result of each, before and after the change, and with its tests alone. Unless
 * told otherwise the first two pass and the last was not tried.
 */
export function ranCommands(
  policy: Policy,
  outcomes: Record<string, [baseline: Outcome, candidate: Outcome, tests_only?: Outcome]> = {},
): TestRun {
  const commands = plannedCommands(policy).map((planned): CommandResult => {
    const [baseline, candidate, tests_only = null] = outcomes[planned.run] ?? ['pass', 'pass'];
    return { ...planned, baseline, tests_only, candidate };
  });
  const totals = (version: 'baseline' | 'candidate' | 'tests_only') => {
    const counted = commandTotals(commands, version);
    return { ...suite, ...counted, exit_code: counted.failed > 0 ? 1 : 0 };
  };
  const image_digest = policy.test_plan!.image!.split('@')[1]!;
  return testRun({
    profile: 'custom',
    sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest },
    baseline: totals('baseline'),
    tests_only: commands.some((command) => command.tests_only !== null) ? totals('tests_only') : null,
    candidate: totals('candidate'),
    commands,
  });
}

/** Every owner has their own, because work of one person counts as one share, see `askerOf`. */
const maintainerOf = ({ owner }: { owner: string }): string =>
  owner === REPO.owner ? 'maintainer' : `maintainer-of-${owner}`;

export class World {
  now: number;
  readonly github: FakeGitHub;
  /** Public lists of other platforms, empty unless a test fills them. */
  readonly lists = new FakePublicIssues();
  /** Another one when a test sets the database back. */
  driver: NodeDriver;
  readonly store: BoardStore;
  readonly service: BoardService;
  readonly keys: { board: DeviceKey; operator: DeviceKey };
  readonly config: BoardConfig;
  readonly errors: unknown[] = [];
  readonly logs: unknown[] = [];
  readonly handle: (request: Request) => Promise<Response>;
  #gists = 0;
  #rest = 0;

  static async create(options: WorldOptions = {}): Promise<World> {
    const keys = options.keys ?? {
      board: (await generateKey()).key,
      operator: (await generateKey()).key,
    };
    const world = new World(options, keys);
    if (!options.github) {
      world.addRepo(REPO, options.policy ?? policyText());
      world.addIssue(1);
    }
    return world;
  }

  constructor(options: WorldOptions, keys: World['keys']) {
    this.keys = keys;
    this.now = options.now ?? START;
    this.github = options.github ?? new FakeGitHub();
    this.driver = nodeDriver(options.database ?? ':memory:');
    this.store = openStore(this.driver, () => this.now, { releases: options.releases ?? true });
    this.config = {
      origin: options.origin ?? 'https://board.test',
      key: keys.board,
      operator_key: keys.operator.publicKey,
      simulated: options.simulated ?? false,
      webhook_secret: options.webhook_secret ?? null,
      approved_recipes: options.recipes ?? [RECIPE],
      ...(options.max_pull_kib ? { max_pull_kib: options.max_pull_kib } : {}),
      find_projects: options.find_projects ?? false,
      find_projects_locally: options.find_projects_locally ?? false,
    };
    this.service = new BoardService({
      config: this.config,
      store: localPort(this.store),
      reader: this.github,
      lists: this.lists,
      now: () => this.now,
      onError: (_where, error) => this.errors.push(error),
      ...options.service,
    });
    this.handle = createHandler(this.service, {
      now: () => this.now,
      anonymousPerMinute: 100_000,
      log: (entry) => this.logs.push(entry),
    });
  }

  // ------------------------------------------------------------ GitHub

  addRepo(ref: { owner: string; name: string }, policy: string): void {
    this.github.addRepo({
      collaborators: ['maintainer', maintainerOf(ref)],
      ...ref,
      head: HEAD,
      files: { [POLICY_PATH]: policy, 'docs/guide.md': 'one\ntwo\nthree\n', 'README.md': 'hello\n' },
    });
  }

  addIssue(number: number, over: Partial<IssueSnapshot> = {}, ref = REPO): IssueSnapshot {
    return this.github.addIssue(ref, {
      number,
      title: `Fix the guide, part ${number}`,
      body: 'The guide is wrong.\n\n## Acceptance criteria\n\n- The second line is correct\n',
      labels: ['ai-contribution-welcome', 'documentation'],
      label_events: [{ label: 'ai-contribution-welcome', actor: maintainerOf(ref), at: START - DAY }],
      ...over,
    });
  }

  /**
   * Once, as soon as GitHub has answered and before the board can use the answer. `skip`: the answers before that one.
   * Everything the board writes then rests on something that is over.
   */
  meanwhile(
    run: () => unknown,
    {
      of = 'read',
      skip = 0,
    }: { of?: 'read' | 'readPullRequest' | 'readAccounts' | 'pullRequestsFrom'; skip?: number } = {},
  ): void {
    const github = this.github as unknown as Record<string, (...rest: unknown[]) => Promise<unknown>>;
    const real = github[of]!;
    let left = skip;
    github[of] = async (...rest) => {
      const answer = await real.apply(github, rest);
      if (left-- > 0) return answer;
      github[of] = real;
      await run();
      return answer;
    };
  }

  issue(number: number, ref = REPO): IssueSnapshot {
    return this.github.repo(ref).issues.get(number)!;
  }

  reapprove(number: number): void {
    this.issue(number).label_events = [
      { label: 'ai-contribution-welcome', actor: 'maintainer', at: this.now },
    ];
  }

  /** A pull request by somebody outside the network, with the label. The same number again is a push. */
  async addPull(number: number, over: Partial<FakePull> = {}, base_ref = 'main', ref = REPO): Promise<void> {
    const author = over.author === undefined ? { login: 'Dana', is_bot: false } : over.author;
    await this.github.addPullRequest(ref, {
      before: { 'docs/guide.md': 'one\ntwo\nthree\n' },
      after: { 'docs/guide.md': `one\nTWO ${number}\nthree\n` },
      head_commit: 'e'.repeat(40),
      merge_base: HEAD,
      base_ref,
      ...over,
      number,
      author,
      snapshot: {
        title: 'Improve the guide',
        body: 'It corrects the second line.',
        labels: ['ai-check-welcome'],
        label_events: [{ label: 'ai-check-welcome', actor: maintainerOf(ref), at: START - DAY }],
        ...over.snapshot,
      },
    });
  }

  // ------------------------------------------------------------ requests

  async send<T = Record<string, unknown>>(
    key: DeviceKey | null,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Answer<T>> {
    const leaves = method === 'DELETE' && key !== null;
    const traces = leaves ? tracesOf(this.driver, key.deviceId) : [];
    const answer = await this.deliver<T>(await this.sign(key, method, path, body, headers));
    if (leaves && answer.status === 200) onlyWhatThePageSays(this.driver, traces);
    return answer;
  }

  async sign(
    key: DeviceKey | null,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Request> {
    const url = new URL(path, this.config.origin);
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    return new Request(url, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(key ? await signRequest(key, method, url, text, this.now) : {}),
        ...headers,
      },
      ...(method === 'GET' ? {} : { body: text }),
    });
  }

  async deliver<T = Record<string, unknown>>(request: Request): Promise<Answer<T>> {
    const response = await this.handle(request);
    const body = await response.json();
    // Whatever a test asks for, a refusal has to be one that the program has words for.
    if (!response.ok) inWords(ErrorSchema.parse(body).error);
    return { status: response.status, body: body as T, headers: response.headers };
  }

  async admin(request: AdminRequest | Record<string, unknown>): Promise<Record<string, unknown>> {
    const answer = await this.send(this.keys.operator, 'POST', '/v1/admin', request);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  }

  // ------------------------------------------------------------ people

  gist(login: string, text: string): string {
    const id = (++this.#gists).toString(16).padStart(32, '0');
    const owner_id = this.github.numbers.get(login.toLowerCase());
    this.github.gists.set(id, { owner: login, text, ...(owner_id === undefined ? {} : { owner_id }) });
    return id;
  }

  /** What GitHub answers everybody about the proof of an account. Null when somebody asks for anything else. */
  async proofAtGitHub(url: string): Promise<Response | null> {
    const [, kind, id = '', version] = new URL(url).pathname.split('/');
    if (kind !== 'gists' && kind !== 'user') return null;
    const gists = await Promise.all([...this.github.gists.keys()].map((key) => this.github.readGist(key)));
    const gist =
      kind === 'gists' ? await this.github.readGist(id) : gists.find((one) => one?.owner_id === Number(id));
    if (!gist || (kind === 'gists' && gist.version !== version)) return new Response(null, { status: 404 });
    const account = { login: gist.owner, id: gist.owner_id, created_at: '2019-04-01T00:00:00Z' };
    return Response.json(
      kind === 'user'
        ? account
        : { owner: account, files: { 'proof.txt': { content: gist.text } }, history: [{ version }] },
    );
  }

  /** What GitHub answers everybody about a pull request, its files and the rules of the project. */
  async pullAtGitHub(url: string, number: number, ref = REPO): Promise<Response> {
    const { files, head_commit, merge_base, base_ref, author, snapshot } = (await this.github.readPullRequest(
      { ...ref, number },
    ))!;
    const tree = (side: 'before' | 'after') => ({
      truncated: false,
      tree: files.flatMap(({ path, [side]: file }) =>
        file ? [{ path, type: 'blob', mode: file.mode, sha: file.id }] : [],
      ),
    });
    const { default_branch, files: main } = this.github.repo(ref);
    const encoded = (text: string) => ({ encoding: 'base64', content: Buffer.from(text).toString('base64') });
    const pages: Record<string, unknown> = {
      [`pulls/${number}`]: {
        body: 'It corrects the second line.',
        user: author && { login: author.login },
        merged: false,
        base: { ref: base_ref, sha: merge_base, repo: { default_branch } },
        head: { sha: head_commit },
      },
      [`compare/${base_ref}...${head_commit}`]: {
        total_commits: 1,
        merge_base_commit: { sha: merge_base },
        commits: [{ commit: { message: 'Correct the second line' } }],
        files: files.map(({ path, before, after }) => ({
          filename: path,
          sha: (after ?? before)!.id,
          status: before === null ? 'added' : after === null ? 'removed' : 'modified',
        })),
      },
      [`git/trees/${head_commit}`]: tree('after'),
      [`git/trees/${merge_base}`]: tree('before'),
      [`contents/${POLICY_PATH}`]: encoded(main[POLICY_PATH]!),
      [`issues/${number}`]: {
        created_at: new Date(START - 2 * DAY).toISOString(),
        user: author && { login: author.login, type: 'User' },
      },
      [`issues/${number}/events`]: snapshot.label_events.map(({ label, actor, at }) => ({
        event: 'labeled',
        created_at: new Date(at).toISOString(),
        actor: actor && { login: actor, type: 'User' },
        label: { name: label },
        performed_via_github_app: null,
      })),
    };
    const path = new URL(url).pathname.split('/').slice(4).join('/');
    return path in pages ? Response.json(pages[path]) : new Response(null, { status: 404 });
  }

  async enrolment(login: string, key: DeviceKey): Promise<Record<string, unknown>> {
    return {
      public_key: key.publicKey,
      login,
      proof: this.config.simulated
        ? { kind: 'simulated' }
        : { kind: 'gist', gist_id: this.gist(login, proofText(key.deviceId, this.config.origin)) },
    };
  }

  async person(login: string): Promise<Person> {
    const { key } = await generateKey();
    const answer = await this.send(key, 'POST', '/v1/devices', await this.enrolment(login, key));
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return { login, key };
  }

  /** Somebody whom nobody knows: no project ever merged anything of theirs. Everybody else in these tests is known. */
  async stranger(login: string): Promise<Person> {
    this.github.past.set(login.toLowerCase(), []);
    return this.person(login);
  }

  async people(...logins: string[]): Promise<Person[]> {
    const people: Person[] = [];
    for (const login of logins) people.push(await this.person(login));
    return people;
  }

  /** This person finished a job somewhere else, at this time. It was begun more than a day ago. */
  finishes({ login }: Person, at = this.now): void {
    this.driver.exec(
      `INSERT OR REPLACE INTO participation
         (owner, task_id, revision, role, repo, issue, epoch, granted_at, ended_at, type)
       SELECT owner, 'task_before', 0, 'correctness', 'some/where', 1, 1, ?, ?, 'documentation'
       FROM devices WHERE login = ? LIMIT 1`,
      this.now - DAY - 1,
      at,
      login,
    );
  }

  /** People who have finished a job before. */
  async experienced(...logins: string[]): Promise<Person[]> {
    const people = await this.people(...logins);
    for (const person of people) this.finishes(person, this.now - DAY);
    return people;
  }

  async register(by: Person, ref = REPO): Promise<void> {
    const answer = await this.send(by.key, 'POST', '/v1/repositories', ref);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }

  // ------------------------------------------------------------ work

  async claim(
    by: Person,
    roles: Role[],
    over: Record<string, unknown> = {},
  ): Promise<{ work: Work | null; reasons: string[]; retry_after_s: number }> {
    const answer = await this.send(by.key, 'POST', '/v1/claims', { roles, ...PROFILES, ...over });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const { reasons, ...body } = answer.body as never as ClaimResponse;
    return { ...body, reasons: reasons.map(inWords) } as never;
  }

  async mustClaim(by: Person, roles: Role[], over: Record<string, unknown> = {}): Promise<Work> {
    const { work, reasons } = await this.claim(by, roles, over);
    assert.ok(work, `${by.login} got no work: ${reasons.join('; ')}`);
    return work;
  }

  async changeset(second = 'TWO', over: Partial<Changeset> = {}): Promise<Changeset> {
    const change = await buildFileChange('docs/guide.md', 'one\ntwo\nthree\n', `one\n${second}\nthree\n`);
    return { schema: URI.candidate, baseline_commit: HEAD, files: [change!], ...over };
  }

  /** The number that GitHub shows for this person. Simulated people have none. */
  accountOf({ login }: Person): number | undefined {
    const [row] = this.driver.exec('SELECT owner FROM devices WHERE login = ?', login);
    const [kind, id] = String(row?.owner).split(':');
    return kind === 'github' ? Number(id) : undefined;
  }

  predicate(work: Work, over: Partial<Predicate> = {}, by?: Person): Predicate {
    const account = by && this.accountOf(by);
    return {
      ...(account === undefined ? {} : { account }),
      role: work.lease.role,
      mode: this.config.simulated ? 'simulated' : 'live',
      performed_by: 'agent',
      task_digest: work.task_digest,
      policy_digest: work.task.policy_digest,
      baseline_commit: work.task.baseline.commit,
      recipe_digest: RECIPE,
      lease_id: work.lease.id,
      agent: {
        adapter: 'test',
        adapter_version: '1',
        provider: 'none',
        model: 'fixture',
        model_confidence: 'self_reported',
      },
      verdict: 'pass',
      issue_reproduced: 'yes',
      findings: [],
      // An author who ran the tests as well, so that the reviews do not wait for somebody who does.
      test_run: ranTests(work) ? testRun() : null,
      ...(work.earlier?.points.length ? { earlier: saysOf(work, 'solved') } : {}),
      summary: 'Corrected the second line.',
      started_at: this.now - MINUTE,
      finished_at: this.now,
      ...over,
    };
  }

  async submitCandidate(
    by: Person,
    work: Work,
    changeset?: Changeset,
    over: Partial<Predicate> = {},
  ): Promise<Answer<TaskStatus>> {
    const change = changeset ?? (await this.changeset());
    const told = await toldIn(work);
    const attestation = await signAttestation(
      by.key,
      await candidateDigest(change),
      this.predicate(work, { ...(told.length > 0 ? { told } : {}), ...over }, by),
    );
    return this.send<TaskStatus>(by.key, 'POST', `/v1/leases/${work.lease.id}/candidate`, {
      fence: work.lease.fence,
      changeset: change,
      attestation,
    });
  }

  /** `more`: what travels next to the signed statement. */
  async submitReview(
    by: Person,
    work: Work,
    over: Partial<Predicate> = {},
    more: Partial<AttestationRequest> = {},
  ): Promise<Answer> {
    const told = await toldIn(work);
    const predicate = this.predicate(work, { ...(told.length > 0 ? { told } : {}), ...over }, by);
    const attestation = await signAttestation(by.key, work.candidate!.digest, predicate);
    return this.send(by.key, 'POST', `/v1/leases/${work.lease.id}/attestation`, {
      fence: work.lease.fence,
      attestation,
      ...more,
    });
  }

  /** Somebody asks for one check of our project and finishes it. */
  async review(by: Person, role: Role, over: Partial<Predicate> = {}): Promise<Work> {
    const work = await this.mustClaim(by, [role], { repositories: [REPO] });
    const answer = await this.submitReview(by, work, over);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return work;
  }

  async status(by: Person, task: string): Promise<TaskStatus> {
    const answer = await this.send<TaskStatus>(by.key, 'GET', `/v1/tasks/${task}`);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  }

  /** The state as stored, without any side effect of asking. */
  state(task: string): string {
    return String(this.driver.exec('SELECT state FROM tasks WHERE id = ?', task)[0]?.state);
  }

  count(table: string): number {
    return Number(this.driver.exec(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n);
  }

  /** Rows inserted, updated or deleted since the database was opened. */
  written(): number {
    return Number(this.driver.exec('SELECT total_changes() AS n')[0]!.n);
  }

  /** An implementer with a candidate that waits for reviews. Equal changes would share a verification code. */
  async candidate(issue = 1, login = `author${issue}`, over: Partial<Predicate> = {}): Promise<Candidate> {
    const author = await this.person(login);
    await this.register(author);
    const work = await this.mustClaim(author, ['implementer'], {
      repositories: [REPO],
      issue,
      profiles: TEST_PROFILES,
    });
    const change = await this.changeset(issue === 1 ? 'TWO' : `TWO ${issue}`);
    const answer = await this.submitCandidate(author, work, change, over);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return { author, work, task: work.task_id, digest: answer.body.candidate_digest! };
  }

  async reviewers(prefix = 'reviewer'): Promise<{ correct: Person; secure: Person; tester: Person }> {
    const [correct, secure, tester] = await this.people(
      `${prefix}-correct`,
      `${prefix}-secure`,
      `${prefix}-tester`,
    );
    return { correct: correct!, secure: secure!, tester: tester! };
  }

  async qualified(issue = 1): Promise<Candidate & { people: Awaited<ReturnType<World['reviewers']>> }> {
    const candidate = await this.candidate(issue);
    return { ...candidate, people: await this.approve(candidate.task, `reviewer${issue}`) };
  }

  /** Three new people find nothing wrong with this change. */
  async approve(task: string, prefix = 'reviewer'): ReturnType<World['reviewers']> {
    const people = await this.reviewers(prefix);
    for (const [person, role] of [
      [people.correct, 'correctness'],
      [people.secure, 'security'],
      [people.tester, 'test_run'],
    ] as const) {
      // Nobody is asked to run anything in a project without tests.
      if (this.state(task) === 'qualified') break;
      const work = await this.mustClaim(person, [role]);
      assert.equal(work.task_id, task);
      const answer = await this.submitReview(person, work);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
    }
    assert.equal(this.state(task), 'qualified');
    return people;
  }

  /**
   * Three people look, and one of them finds something serious. Everybody looks before a change goes back, so this is one
   * whole round. `more`: what the other reviewer says.
   */
  async sendBack(
    task: string,
    over: Partial<Predicate> = serious(),
    {
      role = 'correctness',
      prefix = 'critic',
      more = {},
    }: { role?: ReviewRole; prefix?: string; more?: Partial<Predicate> } = {},
  ): ReturnType<World['reviewers']> {
    const people = await this.reviewers(prefix);
    const all = [
      [people.correct, 'correctness'],
      [people.secure, 'security'],
      [people.tester, 'test_run'],
    ] as const;
    const first = all.filter(([, its]) => its === role);
    for (const [person, its] of [...first, ...all.filter(([, its]) => its !== role)]) {
      if (this.state(task) !== 'independent_review') break;
      const work = await this.mustClaim(person, [its]);
      assert.equal(work.task_id, task);
      const says = its === role ? over : its === 'test_run' ? {} : more;
      const answer = await this.submitReview(person, work, says);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
    }
    assert.equal(this.state(task), 'changes_requested');
    return people;
  }

  /** Everybody looks before a change goes back. New people take what is left, and find nothing. */
  async restOfRound(task: string, over: Partial<Predicate> = {}): Promise<void> {
    for (const role of ['correctness', 'security', 'test_run'] as const) {
      if (this.state(task) !== 'independent_review') return;
      const person = await this.person(`rest-${role.replace('_', '-')}-${++this.#rest}`);
      const { work } = await this.claim(person, [role], { repositories: [REPO] });
      if (!work) continue;
      assert.equal(work.task_id, task);
      const answer = await this.submitReview(person, work, over);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
    }
  }

  /** The next version of a change that went back. */
  async nextVersion(
    by: Person,
    second: string,
    over: Partial<Changeset> = {},
  ): Promise<{ work: Work; answer: Answer<TaskStatus> }> {
    const work = await this.mustClaim(by, ['implementer'], { repositories: [REPO], issue: 1 });
    const changeset = await this.changeset(second, { baseline_commit: work.task.baseline.commit, ...over });
    const answer = await this.submitCandidate(by, work, changeset);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return { work, answer };
  }

  release<T = Record<string, unknown>>(
    by: Person,
    task: string,
    body: unknown = SPONSOR,
  ): Promise<Answer<T>> {
    return this.send<T>(by.key, 'POST', `/v1/tasks/${task}/release`, body);
  }

  /** What a person does with a permission: open the pull request and report it. */
  async submit({ author, task }: Pick<Candidate, 'author' | 'task'>, number: number): Promise<void> {
    const answer = await this.release<{ authorization: { payload: string } }>(author, task);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    this.openPull(number, JSON.parse(atob(answer.body.authorization.payload)).branch, author.login);
    const path = `/v1/tasks/${task}/submitted`;
    const reported = await this.send(author.key, 'POST', path, { pull_request: number });
    assert.equal(reported.status, 200, JSON.stringify(reported.body));
  }

  /** An event from GitHub about this pull request or issue. The body only says where to look. */
  async event(number: number, about: 'pull_request' | 'issue' = 'pull_request'): Promise<Answer> {
    const body = JSON.stringify({
      action: 'closed',
      [about]: { number },
      repository: { name: REPO.name, owner: { login: REPO.owner } },
    });
    const signature = createHmac('sha256', 'webhook-secret').update(body).digest('hex');
    return this.send(null, 'POST', '/v1/webhooks/github', body, {
      'content-type': 'application/json',
      'x-github-event': about === 'issue' ? 'issues' : about,
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': `sha256=${signature}`,
    });
  }

  openPull(
    number: number,
    branch: string,
    login: string,
    over: Record<string, unknown> = {},
    ref = REPO,
  ): void {
    const { pulls } = this.github.repo(ref);
    pulls.set(number, {
      number,
      // Whoever changes it again does not open it again.
      created_at: pulls.get(number)?.created_at ?? this.now,
      state: 'open',
      author: login,
      head_ref: branch,
      head_commit: 'b'.repeat(40),
      head_owner: login,
      base_ref: 'main',
      ...over,
    });
  }
}

export interface Candidate {
  author: Person;
  work: Work;
  task: string;
  digest: string;
}

/** What anybody can do with a public bundle: open every statement and decide again. */
export async function decideAgain(body: unknown): Promise<GateResult> {
  const evidence = EvidenceSchema.parse(body);
  const attestations: CountedAttestation[] = [];
  for (const { envelope, public_key, owner, standing, assigned_role } of evidence.attestations) {
    const opened = await openAttestation(envelope, public_key);
    assert.ok(opened);
    const by = { device_id: await deviceIdOf(public_key), owner, standing, revoked: false };
    attestations.push({ ...opened, assigned_role, by });
  }
  const { task, task_digest, candidate_digest, changeset, decided_at: now } = evidence;
  const outside = { device_id: 'outside', owner: task.pull_request?.author ?? '' };
  const implementer = attestations.find((item) => item.assigned_role === 'implementer')?.by ?? {
    ...outside,
    standing: 'verified' as const,
    revoked: false,
  };
  const approved_recipes = [RECIPE];
  return evaluateGate({
    task,
    task_digest,
    candidate_digest,
    changeset,
    implementer,
    attestations,
    approved_recipes,
    now,
  });
}
