import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { type PullRequestReading, pullRequestProblems } from '@invitedhands/interop';
import { checkRequested, PLATFORM_LIMITS, parsePolicy, sentencesOf } from '@invitedhands/protocol';
import { assessPullRequest } from '../../interop/test/helpers.ts';
import { FakeGitHub, type FakePull } from '../src/fake.ts';
import {
  GraphqlGitHub,
  PULL_CONTENT_BYTES,
  PULL_READ_REQUESTS,
  type PullReading,
  UpstreamError,
} from '../src/index.ts';
import { buildPullQuery } from '../src/pull-reader.ts';

/**
 * A stand-in for GitHub that stores commits and answers by commit and blob id, as GitHub does. Its answers are
 * constructed from the public documentation and schema. They were not recorded from GitHub.
 */

const OLD = '0'.repeat(40);
const BASE = 'b'.repeat(40);
const HEAD = 'e'.repeat(40);
const PUSHED = 'f'.repeat(40);
const REF = { owner: 'org', name: 'project', number: 3 };
const POLICY = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\nchecks: {}\n';
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
const user = (login: string, type = 'User'): object => ({ __typename: type, login });

interface Entry {
  mode: number;
  type: 'blob' | 'commit' | 'tree';
  oid: string;
  bytes: Buffer;
}
type Tree = Record<string, Entry>;

function file(content: string | Uint8Array, mode = 0o100644): Entry {
  const bytes = Buffer.from(content);
  const oid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  return { mode, type: 'blob', oid, bytes };
}
const submodule = (digit: string): Entry => ({
  mode: 0o160000,
  type: 'commit',
  oid: digit.repeat(40),
  bytes: Buffer.alloc(0),
});

const labeled = (minute: number, who: object | null, extra: object = {}): object => ({
  __typename: 'LabeledEvent',
  createdAt: at(minute),
  label: { name: 'ai-check-welcome' },
  actor: who,
  intent: null,
  ...extra,
});
const labelEvents = (...nodes: object[]): object => ({
  labelEvents: { pageInfo: { hasPreviousPage: false }, nodes },
});

const pullNode = (): Record<string, unknown> => ({
  number: REF.number,
  state: 'OPEN',
  isDraft: false,
  headRefOid: HEAD,
  // GitHub does not keep this one current, so it must not be used while the target branch exists.
  baseRefName: 'main',
  baseRefOid: OLD,
  baseRef: { target: { oid: BASE } },
  locked: false,
  title: 'Correct the guide',
  body: 'Corrects a word.\r\n',
  bodyHTML: '<p dir="auto">Corrects a word.</p>',
  authorAssociation: 'NONE',
  createdAt: at(0),
  lastEditedAt: null,
  author: { ...user('contributor'), databaseId: 4711 },
  editor: null,
  assignedActors: { totalCount: 0, nodes: [] },
  labels: { totalCount: 1, nodes: [{ name: 'ai-check-welcome' }] },
  ...labelEvents(labeled(5, user('maintainer'))),
  renames: { nodes: [] },
  transfers: { nodes: [] },
});

const repositoryNode = (): Record<string, unknown> => ({
  databaseId: 42,
  name: 'Project',
  visibility: 'PUBLIC',
  isArchived: false,
  isDisabled: false,
  isLocked: false,
  isFork: false,
  hasPullRequestsEnabled: true,
  pullRequestCreationPolicy: 'ALL',
  owner: { login: 'Org' },
  licenseInfo: { spdxId: 'MIT' },
  repositoryTopics: { nodes: [] },
  defaultBranchRef: {
    name: 'main',
    target: {
      __typename: 'Commit',
      oid: BASE,
      policy: {
        oid: file(POLICY).oid,
        type: 'blob',
        mode: 0o100644,
        object: {
          __typename: 'Blob',
          byteSize: POLICY.length,
          isBinary: false,
          isTruncated: false,
          text: POLICY,
        },
      },
    },
  },
});

interface Sent {
  step: 'Pull' | 'compare' | 'Sides' | 'Contents' | 'blob' | 'List';
  url: string;
  variables: Record<string, unknown>;
}

class StandIn {
  readonly commits: Record<string, Tree> = {};
  readonly sent: Sent[] = [];
  pull = pullNode();
  repository = repositoryNode();
  mergeBase = BASE;
  /** New path to old path. */
  renames: Record<string, string> = {};
  /** Changes one answer. A `Response` replaces it. */
  alter: (step: Sent['step'], answer: never) => unknown = (_, answer) => answer;
  /** What GitHub would send as text. It guesses encodings, so this can differ from the bytes. */
  asText: (bytes: Buffer) => string | null = (bytes) => {
    const text = bytes.toString('utf8');
    return bytes.includes(0) ? null : text;
  };

  constructor(before: Tree, after: Tree) {
    this.commits[BASE] = before;
    this.commits[HEAD] = after;
  }

  get reader(): GraphqlGitHub {
    return new GraphqlGitHub({ token: () => 'test-token', fetch: this.fetch as typeof fetch });
  }

  get steps(): string[] {
    return this.sent.map(({ step }) => step);
  }

  /** The commits of the target branch from which a comparison began. */
  get compared(): (string | undefined)[] {
    const urls = this.sent.filter(({ step }) => step === 'compare').map(({ url }) => url);
    return urls.map((url) => /compare\/(\w{40})/.exec(url)?.[1]);
  }

  private readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const path = url.replace('https://api.github.com', '');
    if (path !== '/graphql') return this.rest(path, new Headers(init.headers));
    const { query, variables } = JSON.parse(String(init.body)) as {
      query: string;
      variables: Record<string, string>;
    };
    const step = /^query (\w+)/.exec(query)![1] as Sent['step'];
    const answers: Record<string, () => object> = {
      Pull: () => ({ ...this.repository, pullRequest: this.pull }),
      Sides: () => ({
        before: this.sides(variables.before!, variables),
        after: this.sides(variables.after!, variables),
      }),
      Contents: () => this.contents(variables),
    };
    return this.reply({ step, url: path, variables }, { data: { repository: answers[step]!() } });
  };

  private reply(sent: Sent, answer: unknown): Response {
    this.sent.push(sent);
    const altered = this.alter(sent.step, answer as never);
    if (altered instanceof Response) return altered;
    return new Response(Buffer.isBuffer(altered) ? new Uint8Array(altered) : JSON.stringify(altered));
  }

  private rest(url: string, headers: Headers): Response {
    const comparison = /\/compare\/(\w{40})\.\.\.(\w{40})\?/.exec(url);
    if (comparison) return this.reply({ step: 'compare', url, variables: {} }, this.compare(comparison));
    const id = /\/git\/blobs\/(\w{40})$/.exec(url)?.[1];
    assert.ok(id, `unexpected request: ${url}`);
    assert.equal(headers.get('accept'), 'application/vnd.github.raw+json');
    return this.reply({ step: 'blob', url, variables: {} }, this.blob(id)!.bytes);
  }

  private compare([, base, head]: RegExpExecArray): object {
    const before = this.commits[this.mergeBase]!;
    const after = this.commits[head!]!;
    const gone = new Set(Object.values(this.renames));
    const files = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((path) => !gone.has(path))
      .flatMap((path): object[] => {
        const [old, now] = [before[path], after[path]];
        const previous = this.renames[path];
        if (previous)
          return [{ filename: path, previous_filename: previous, status: 'renamed', sha: now!.oid }];
        if (old?.oid === now?.oid && old?.mode === now?.mode) return [];
        return [
          {
            filename: path,
            status: !old ? 'added' : now ? 'modified' : 'removed',
            sha: (now ?? old)!.oid,
          },
        ];
      });
    return {
      base_commit: { sha: base },
      merge_base_commit: { sha: this.mergeBase },
      files: files.slice(0, 300),
    };
  }

  private sides(commit: string, variables: Record<string, string>): object | null {
    const tree = this.commits[commit];
    if (!tree) return null;
    const paths = Object.entries(variables).filter(([name]) => /^p\d+$/.test(name));
    return {
      __typename: 'Commit',
      oid: commit,
      ...Object.fromEntries(
        paths.map(([name, path]) => [name.replace('p', 'f'), this.treeEntry(tree, path)]),
      ),
    };
  }

  private treeEntry(tree: Tree, path: string): object | null {
    const found = tree[path];
    if (found)
      return {
        oid: found.oid,
        type: found.type,
        mode: found.mode,
        object: found.type === 'blob' ? { __typename: 'Blob', byteSize: found.bytes.length } : null,
      };
    const folder = Object.keys(tree).some((name) => name.startsWith(`${path}/`));
    return folder
      ? { oid: '1'.repeat(40), type: 'tree', mode: 0o40000, object: { __typename: 'Tree' } }
      : null;
  }

  private contents(variables: Record<string, string>): object {
    const ids = Object.entries(variables).filter(([name]) => /^b\d+$/.test(name));
    return Object.fromEntries(
      ids.map(([name, id]) => {
        const found = this.blob(id);
        return [name, found && { __typename: 'Blob', oid: id, text: this.asText(found.bytes) }];
      }),
    );
  }

  private blob(id: string): Entry | null {
    const all = Object.values(this.commits).flatMap((tree) => Object.values(tree));
    return all.find((entry) => entry.type === 'blob' && entry.oid === id) ?? null;
  }
}

const numbered = (count: number, content: string): Tree =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`docs/${index}.md`, file(`${content} ${index}\n`)]),
  );
const small = (): StandIn =>
  new StandIn({ 'docs/a.md': file('teh guide\n') }, { 'docs/a.md': file('the guide\n') });

async function read(hub: StandIn, contents = true): Promise<PullReading> {
  const reading = await hub.reader.readPullRequest(REF, { contents });
  assert.ok(reading);
  return reading;
}

/** Fails to compile when the reading no longer fits the port that decides about it. */
const forAssessment = (reading: PullReading): PullRequestReading => reading;

async function codes(hub: StandIn): Promise<string[]> {
  const result = await assessPullRequest(forAssessment(await read(hub)));
  return result.checkable ? [] : result.problems.map(({ code }) => code);
}

const isUpstream = (error: unknown): boolean => {
  assert.ok(error instanceof UpstreamError, String(error));
  return true;
};

test('a second look asks neither for the description nor for the files', async () => {
  const hub = small();
  const first = await read(hub, false);
  hub.sent.length = 0;
  hub.pull = { ...pullNode(), body: undefined, bodyHTML: undefined };
  const again = await hub.reader.readPullRequest(REF, { contents: false, brief: true });
  assert.deepEqual(hub.steps, ['Pull', 'compare']);
  assert.equal(hub.steps.length, PULL_READ_REQUESTS.brief);
  assert.doesNotMatch(buildPullQuery(REF, true).query, /\bbody(?:HTML)?\b/);
  assert.match(buildPullQuery(REF).query, /\bbody bodyHTML\b/);
  const { shown: _, ...snapshot } = first.snapshot;
  assert.deepEqual(again, {
    ...first,
    ...{ files: [], complete: false, snapshot: { ...snapshot, body: '' } },
    requests: PULL_READ_REQUESTS.brief,
  });
  // Nobody can take it for a pull request without changes.
  assert.equal((await assessPullRequest(forAssessment(again!))).checkable, false);
  // Without the wish, the same answer is a gap.
  await assert.rejects(read(hub, false), isUpstream);

  const github = new FakeGitHub();
  github.addRepo({ owner: REF.owner, name: REF.name, head: BASE });
  await github.addPullRequest(REF, { number: REF.number, after: { 'a.md': 'x\n' }, body: 'Text' });
  github.calls = 0;
  const fake = (await github.readPullRequest(REF, { contents: false, brief: true }))!;
  assert.deepEqual([fake.files, fake.complete, fake.snapshot.body], [[], false, '']);
  assert.equal(github.calls, PULL_READ_REQUESTS.brief);
});

test('an ordinary pull request becomes a change that can be checked', async () => {
  const hub = small();
  const reading = await read(hub);
  const result = await assessPullRequest(reading);
  assert.ok(result.checkable);
  assert.equal(reading.head_commit, HEAD);
  assert.equal(result.changeset.baseline_commit, BASE);
  assert.deepEqual(result.changeset.files[0]?.hunks, [
    { start: 0, remove: ['teh guide'], add: ['the guide'] },
  ]);
  assert.equal(reading.repo.policy_text, POLICY);
  assert.deepEqual(
    [reading.base_ref, reading.author],
    ['main', { login: 'contributor', id: 4711, is_bot: false }],
  );
});

test('facts cost three requests and contents one more, for 1, 5 and 20 files alike', async () => {
  for (const count of [1, 5, 20]) {
    const hub = new StandIn(numbered(count, 'old'), numbered(count, 'new'));
    const facts = await read(hub, false);
    assert.deepEqual(hub.steps, ['Pull', 'compare', 'Sides'], `${count} files`);
    assert.equal(hub.sent.length, PULL_READ_REQUESTS.facts);
    assert.deepEqual(pullRequestProblems(facts), []);
    assert.ok(facts.files.every(({ before, after }) => before?.content === null && after?.content === null));

    const full = await hub.reader.readPullRequest(REF, { contents: true, earlier: facts });
    assert.equal(hub.sent.length, PULL_READ_REQUESTS.facts + PULL_READ_REQUESTS.contents);
    assert.equal(full?.files.length, count);
    assert.ok((await assessPullRequest(full!)).checkable, `${count} files`);
  }
});

test('everything after the first request is asked for by commit or blob id, never by pull request number', async () => {
  const hub = small();
  hub.asText = () => null;
  await read(hub);
  const [first, ...rest] = hub.sent;
  assert.equal(first?.variables.number, REF.number);
  assert.deepEqual(
    rest.map(({ step }) => step),
    ['compare', 'Sides', 'Contents', 'blob', 'blob'],
  );
  assert.ok(rest.every(({ url }) => !/\/pulls?\//.test(url)));
  assert.ok(rest.every(({ variables }) => !('number' in variables)));
  assert.equal(rest[0]?.url, `/repos/Org/Project/compare/${BASE}...${HEAD}?per_page=1&page=1`);
  assert.deepEqual([rest[1]?.variables.before, rest[1]?.variables.after], [BASE, HEAD]);
});

test('a push between two requests never mixes two versions', async () => {
  const push = (hub: StandIn): void => {
    hub.commits[PUSHED] = { 'docs/a.md': file('something else\n'), 'docs/b.md': file('hidden\n') };
    hub.pull = { ...hub.pull, headRefOid: PUSHED };
  };
  for (const step of ['Pull', 'compare', 'Sides']) {
    const hub = small();
    hub.alter = (current, answer) => {
      if (current === step) push(hub);
      return answer;
    };
    const reading = await read(hub);
    assert.equal(reading.head_commit, HEAD, `push after ${step}`);
    assert.deepEqual(
      reading.files.map(({ path, after }) => [path, String(Buffer.from(after!.content!))]),
      [['docs/a.md', 'the guide\n']],
    );
  }

  const hub = small();
  const facts = await read(hub, false);
  push(hub);
  const full = await hub.reader.readPullRequest(REF, { contents: true, earlier: facts });
  assert.equal(full?.head_commit, HEAD);
  assert.equal(String(Buffer.from(full!.files[0]!.after!.content!)), 'the guide\n');
  assert.equal((await read(hub)).head_commit, PUSHED, 'only a fresh reading shows the new version');
});

test('contents of a version that GitHub no longer has are a failure, not an empty file', async () => {
  const hub = small();
  const facts = await read(hub, false);
  hub.commits[HEAD] = {};
  await assert.rejects(hub.reader.readPullRequest(REF, { contents: true, earlier: facts }), isUpstream);
});

test('an earlier reading of another pull request is a mistake of the caller', async () => {
  const hub = small();
  const earlier = await read(hub, false);
  const other = hub.reader.readPullRequest({ ...REF, number: 4 }, { contents: true, earlier });
  await assert.rejects(other, TypeError);
});

test('more than 20 files are counted, but neither listed nor downloaded', async () => {
  for (const [count, complete] of [
    [21, true],
    [300, false],
    [420, false],
  ] as const) {
    const hub = new StandIn(numbered(count, 'old'), numbered(count, 'new'));
    const reading = await read(hub);
    assert.deepEqual(hub.steps, ['Pull', 'compare'], `${count} files`);
    assert.deepEqual([reading.files, reading.complete], [[], complete]);
    assert.equal(reading.changed_files, Math.min(count, 300), 'GitHub names at most 300');
    assert.deepEqual(await codes(hub), ['too_many_files']);
  }
});

test('a pull request without changes costs two requests', async () => {
  const same = { 'a.md': file('same\n') };
  const hub = new StandIn(same, same);
  assert.equal((await read(hub)).changed_files, 0);
  assert.equal(hub.sent.length, 2);
  assert.deepEqual(await codes(hub), ['no_changes']);
});

test('a renamed file is both the old path and the new one', async () => {
  const hub = new StandIn({ 'old.md': file('text\n') }, { 'new.md': file('text\n') });
  hub.renames = { 'new.md': 'old.md' };
  const reading = await read(hub);
  assert.deepEqual(
    reading.files.map(({ path, before, after }) => [path, before !== null, after !== null]),
    [
      ['old.md', true, false],
      ['new.md', false, true],
    ],
  );
  assert.deepEqual(await codes(hub), []);

  hub.alter = (step, answer: { files: { previous_filename?: string }[] }) => {
    if (step === 'compare') delete answer.files[0]!.previous_filename;
    return answer;
  };
  await assert.rejects(read(hub), isUpstream, 'without the old name, a deletion would go unseen');
});

test('twenty renamed files are forty, so nothing is downloaded', async () => {
  const hub = new StandIn({}, {});
  for (let index = 0; index < 20; index++) {
    hub.commits[BASE]![`old/${index}.md`] = file(`${index}\n`);
    hub.commits[HEAD]![`new/${index}.md`] = file(`${index}\n`);
    hub.renames[`new/${index}.md`] = `old/${index}.md`;
  }
  assert.equal((await read(hub)).files.length, 40);
  assert.deepEqual(hub.steps, ['Pull', 'compare', 'Sides']);
  assert.deepEqual(await codes(hub), ['too_many_files']);
});

test('dangerous kinds of files are recognised from the Git tree and never downloaded', async () => {
  const text = file('text\n');
  const cases: [string, Tree, Tree, string[]][] = [
    ['invisible character', {}, { 'docs/a\u200b.md': text }, ['unsafe_path']],
    ['way out of the folder', {}, { '../a.md': text }, ['unsafe_path']],
    ['new submodule', {}, { lib: submodule('1') }, ['submodule']],
    ['moved submodule', { lib: submodule('1') }, { lib: submodule('2') }, ['submodule']],
    ['new symbolic link', {}, { link: file('/etc/passwd', 0o120000) }, ['symlink']],
    ['file becomes a link', { a: text }, { a: file('/etc/passwd', 0o120000) }, ['symlink']],
    [
      'same content, now a program',
      { 'a.sh': text },
      { 'a.sh': { ...text, mode: 0o100755 } },
      ['permissions'],
    ],
    ['new program', {}, { 'a.sh': file('echo\n', 0o100755) }, ['permissions']],
    ['workflow', {}, { '.github/workflows/a.yml': text }, ['protected_path']],
  ];
  for (const [name, before, after, expected] of cases) {
    const hub = new StandIn(before, after);
    assert.deepEqual(await codes(hub), expected, name);
    for (const { url, variables } of hub.sent)
      assert.ok(!JSON.stringify([url, variables.b0]).includes(file('/etc/passwd').oid), name);
  }
});

test('hostile paths travel as variables and never inside a query or an address', async () => {
  const path = 'a") { oid } } } # ?x=1&\u200b.md';
  const hub = new StandIn({}, { [path]: file('x\n') });
  await read(hub);
  assert.ok(hub.sent.every(({ url }) => !url.includes('oid }')));
  assert.equal(hub.sent.find(({ step }) => step === 'Sides')?.variables.p0, path);
});

test('a file replaced by a folder is a deletion and an addition', async () => {
  const hub = new StandIn({ guide: file('text\n') }, { 'guide/index.md': file('text\n') });
  const reading = await read(hub);
  assert.deepEqual(
    reading.files.map(({ path, before, after }) => [path, before?.mode ?? null, after?.mode ?? null]),
    [
      ['guide', '100644', null],
      ['guide/index.md', null, '100644'],
    ],
  );
  assert.equal(reading.complete, true);
});

test('a listed file that no tree contains makes the reading incomplete', async () => {
  const hub = new StandIn({}, { 'a.md': file('x\n'), 'b.md': file('y\n') });
  hub.alter = (step, answer: { data: { repository: { after: Record<string, unknown> } } }) => {
    if (step === 'Sides') answer.data.repository.after.f1 = null;
    return answer;
  };
  const reading = await read(hub);
  assert.equal(reading.complete, false);
  assert.ok(!hub.steps.includes('Contents'));
  assert.ok((await codes(hub)).includes('incomplete'));
});

test('contents are the exact bytes, whatever GitHub makes of them', async () => {
  const samples: Record<string, Buffer> = {
    'crlf.txt': Buffer.from('one\r\ntwo\r\n'),
    'no-newline.txt': Buffer.from('one\ntwo'),
    'mark.txt': Buffer.from('\ufeffone\n'),
    'empty.txt': Buffer.alloc(0),
    'latin1.txt': Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
    'binary.bin': Buffer.from([0, 1, 2, 255]),
  };
  const tree = Object.fromEntries(Object.entries(samples).map(([path, bytes]) => [path, file(bytes)]));
  const hub = new StandIn({}, tree);
  // GitHub might drop the mark or change line ends. The blob id then no longer fits, and the bytes are fetched.
  hub.asText = (bytes) =>
    bytes.includes(0) ? null : bytes.toString('utf8').replaceAll('\r\n', '\n').replace('\ufeff', '');
  const reading = await read(hub);
  for (const { path, after } of reading.files)
    assert.deepEqual(Buffer.from(after!.content!), samples[path], path);
  assert.deepEqual(hub.steps.slice(3), ['Contents', 'blob', 'blob', 'blob', 'blob']);
  assert.deepEqual(await codes(hub), ['not_text', 'not_text'], 'two of them are not text at all');
});

test('at most five files are fetched one by one, and the others stay visibly unread', async () => {
  const hub = new StandIn({}, numbered(9, 'new'));
  hub.asText = () => null;
  const reading = await read(hub);
  assert.equal(hub.steps.filter((step) => step === 'blob').length, PULL_READ_REQUESTS.single_files);
  assert.equal(reading.files.filter(({ after }) => after!.content === null).length, 4);
  assert.deepEqual(new Set(await codes(hub)), new Set(['not_read']));
});

test('sizes are known before anything is downloaded, for one file and for all together', async () => {
  const large = 'x'.repeat(PLATFORM_LIMITS.fileBytes + 1);
  const one = new StandIn({}, { 'large.txt': file(large), 'small.txt': file('x\n') });
  const reading = await read(one);
  const ids = Object.values(one.sent.at(-1)!.variables);
  assert.ok(ids.includes(file('x\n').oid) && !ids.includes(file(large).oid));
  assert.equal(reading.files[0]?.after?.size, large.length);
  assert.equal(reading.files[0]?.after?.content, null);
  assert.deepEqual(await codes(one), ['file_too_large']);

  const count = Math.floor(PULL_CONTENT_BYTES / PLATFORM_LIMITS.fileBytes) + 1;
  assert.ok(count <= PLATFORM_LIMITS.maxFiles, 'the total limit can be reached');
  const full = (index: number): Entry =>
    file(String.fromCharCode(97 + index).repeat(PLATFORM_LIMITS.fileBytes));
  const all = new StandIn(
    {},
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`${i}.txt`, full(i)])),
  );
  assert.ok((await read(all)).files.every(({ after }) => after!.content === null));
  assert.ok(!all.steps.includes('Contents'));
});

test('wrong bytes for a file are a failure, whether changed, shorter or longer', async () => {
  for (const wrong of ['THE guide\n', 'the', 'the guide\nand much more']) {
    const hub = small();
    hub.asText = () => null;
    hub.alter = (step, answer) => (step === 'blob' ? Buffer.from(wrong) : answer);
    await assert.rejects(read(hub), isUpstream, wrong);
  }
});

test('answers that contradict each other are a failure', async () => {
  interface Answer {
    base_commit: { sha: string };
    merge_base_commit: { sha: string };
    files: { sha: string }[];
    data: { repository: Record<string, { oid: string }> };
  }
  const changes: [string, Sent['step'], (answer: Answer) => void][] = [
    ['another base', 'compare', (answer) => (answer.base_commit.sha = OLD)],
    ['an unknown merge base', 'compare', (answer) => (answer.merge_base_commit.sha = OLD)],
    ['another version in the list', 'compare', (answer) => (answer.files[0]!.sha = OLD)],
    ['the tree of another commit', 'Sides', (answer) => (answer.data.repository.after!.oid = OLD)],
    ['another file', 'Contents', (answer) => (answer.data.repository.b0!.oid = OLD)],
  ];
  for (const [name, target, change] of changes) {
    const hub = small();
    hub.alter = (step, answer: Answer) => {
      if (step === target) change(answer);
      return answer;
    };
    await assert.rejects(read(hub), isUpstream, name);
  }
});

test('a failure of any single request fails the whole reading', async () => {
  const steps = ['Pull', 'compare', 'Sides', 'Contents', 'blob'] as const;
  const failures: Record<string, () => Response> = {
    'server error': () => new Response('{}', { status: 502 }),
    'used up limit': () => new Response('{}', { status: 403, headers: { 'retry-after': '77' } }),
    'not found': () => new Response('{"message":"Not Found"}', { status: 404 }),
    redirect: () => new Response(null, { status: 302, headers: { location: 'https://example.com' } }),
    'not JSON': () => new Response('<html>'),
    'other JSON': () => new Response('{"data":{"repository":{}}}'),
    'broken off': () =>
      new Response(new ReadableStream({ start: (stream) => stream.error(new Error('connection lost')) })),
  };
  for (const target of steps) {
    for (const [name, failure] of Object.entries(failures)) {
      const hub = small();
      hub.asText = () => null;
      hub.alter = (step, answer) => (step === target ? failure() : answer);
      await assert.rejects(read(hub), isUpstream, `${name} at ${target}`);
      assert.equal(hub.steps.includes(target), true);
    }
  }
});

test('a partial GraphQL answer is a failure even when its data looks complete', async () => {
  for (const target of ['Pull', 'Sides', 'Contents']) {
    const hub = small();
    hub.alter = (step, answer: object) =>
      step === target
        ? { ...answer, errors: [{ type: 'SERVICE_UNAVAILABLE', path: ['repository', 'before', 'f0'] }] }
        : answer;
    await assert.rejects(read(hub), isUpstream, target);
  }
});

test('only an explicit "not found" means that there is no such pull request', async () => {
  const answer = (repository: unknown, errors: object[]) => (): unknown => ({ data: { repository }, errors });
  const ask = async (alter: () => unknown): Promise<PullReading | null> => {
    const hub = small();
    hub.alter = alter;
    return hub.reader.readPullRequest(REF);
  };
  const none = { ...repositoryNode(), pullRequest: null };
  assert.equal(await ask(answer(null, [{ type: 'NOT_FOUND', path: ['repository'] }])), null);
  assert.equal(await ask(answer(none, [{ type: 'NOT_FOUND', path: ['repository', 'pullRequest'] }])), null);
  await assert.rejects(ask(answer(null, [])), isUpstream);
  await assert.rejects(ask(answer(none, [])), isUpstream);
});

test('impossible names and numbers are answered without a request', async () => {
  const hub = small();
  for (const ref of [
    { ...REF, number: 0 },
    { ...REF, number: 1.5 },
    { ...REF, number: 2 ** 31 },
    { ...REF, name: '../other' },
  ])
    assert.equal(await hub.reader.readPullRequest(ref), null);
  assert.equal(hub.sent.length, 0);
});

test('closed, merged and draft pull requests say so', async () => {
  for (const [state, expected] of [
    ['CLOSED', 'closed'],
    ['MERGED', 'merged'],
  ] as const) {
    const hub = small();
    hub.pull = { ...hub.pull, state };
    const reading = await read(hub);
    assert.deepEqual([reading.state, reading.snapshot.state], [expected, 'closed']);
    assert.deepEqual(await codes(hub), ['not_open']);
  }
  const draft = small();
  draft.pull = { ...draft.pull, isDraft: true };
  for (const [hub, expected] of [
    [draft, true],
    [small(), false],
  ] as const) {
    const reading = await read(hub);
    assert.equal(reading.snapshot.is_draft, expected);
  }
});

test('the newest commit of the target branch counts, not the one stored in the pull request', async () => {
  const hub = small();
  hub.pull = { ...hub.pull, baseRefOid: OLD };
  // The branch moved on after the work began, so the comparison starts at an older commit.
  hub.mergeBase = OLD;
  hub.commits[OLD] = hub.commits[BASE]!;
  const reading = await read(hub);
  assert.deepEqual([hub.compared, reading.merge_base], [[BASE], OLD]);
});

test('a deleted target branch is accepted only for a finished pull request', async () => {
  const hub = small();
  hub.commits[OLD] = hub.commits[BASE]!;
  hub.mergeBase = OLD;
  hub.pull = { ...hub.pull, state: 'MERGED', baseRef: null };
  await read(hub);
  assert.deepEqual(hub.compared, [OLD]);
  hub.pull = { ...hub.pull, state: 'OPEN' };
  await assert.rejects(read(hub), isUpstream);
});

test('a deleted fork or author does not stop the reading', async () => {
  const hub = small();
  hub.pull = { ...hub.pull, author: null, headRepository: null };
  const reading = await read(hub);
  assert.deepEqual([reading.author, reading.snapshot.author], [null, null]);
  assert.deepEqual(await codes(hub), []);
  assert.ok(!hub.sent.some(({ url }) => url.includes('contributor')), 'the fork itself is never asked');
});

test('everything but a personal account counts as a bot', async () => {
  for (const type of ['Bot', 'Mannequin', 'Organization', 'EnterpriseUserAccount', 'SomethingNew']) {
    const hub = small();
    hub.pull = { ...hub.pull, author: user('someone', type) };
    assert.deepEqual((await read(hub, false)).author, { login: 'someone', id: null, is_bot: true }, type);
  }
});

test('a person without an account number is not read, because a renamed account would go unnoticed', async () => {
  const hub = small();
  hub.pull = { ...hub.pull, author: user('someone') };
  await assert.rejects(read(hub, false), isUpstream);
  const bot = small();
  bot.pull = { ...bot.pull, author: { ...user('robot', 'Bot'), databaseId: 12 } };
  assert.deepEqual((await read(bot, false)).author, { login: 'robot', id: 12, is_bot: true });
});

async function approval(pull: object, repo: object = {}): Promise<string> {
  const hub = small();
  hub.pull = { ...hub.pull, ...pull };
  hub.repository = { ...hub.repository, ...repo };
  const reading = await read(hub, false);
  const policy = await parsePolicy(reading.repo.policy_text);
  assert.ok(policy.ok);
  const result = checkRequested(reading.repo, reading.snapshot, policy.policy);
  return result.wanted ? 'wanted' : sentencesOf(result.reasons).join('; ');
}

test('the approval rules for issues judge the labels of a pull request in the same way', async () => {
  assert.equal(await approval({}), 'wanted');
  assert.match(await approval(labelEvents(labeled(1, user('contributor')))), /author/, 'by a template');
  assert.equal(await approval(labelEvents(labeled(5, user('contributor')))), 'wanted', 'may put on labels');
  assert.match(await approval(labelEvents(labeled(5, user('triage', 'Bot')))), /automation/);
  assert.match(await approval(labelEvents(labeled(5, null))), /automation/);
  assert.match(
    await approval(labelEvents(labeled(5, user('maintainer'), { intent: { intentId: 'x' } }))),
    /automation/,
    'an agent that acts as a person',
  );
  assert.match(await approval(labelEvents()), /cannot determine/);
  assert.match(await approval({ labels: { totalCount: 0, nodes: [] } }), /label/);
  assert.match(await approval({ transfers: { nodes: [{ __typename: 'TransferredEvent' }] } }), /too long/);
  assert.match(await approval({ locked: true }), /locked/);
  assert.match(await approval({}, { isArchived: true }), /archived/);
});

test('the last edit of title or description is reported with its author', async () => {
  const edits = async (pull: object): Promise<unknown[]> => {
    const hub = small();
    hub.pull = { ...hub.pull, ...pull };
    const { snapshot } = await read(hub, false);
    return [snapshot.edited_at, snapshot.edited_by];
  };
  const renames = {
    nodes: [{ __typename: 'RenamedTitleEvent', createdAt: at(8), actor: user('contributor') }],
  };
  const edited = { lastEditedAt: at(6), editor: user('maintainer') };
  assert.deepEqual(await edits({}), [null, null]);
  assert.deepEqual(await edits(edited), [Date.parse(at(6)), 'maintainer']);
  assert.deepEqual(await edits({ ...edited, renames }), [Date.parse(at(8)), 'contributor']);
});

test('the open pull requests that were updated last are listed first, so finished ones hide no new ones', async () => {
  const sent: { query: string; variables: Record<string, string> }[] = [];
  const answer = (repository: unknown, errors?: object[]): GraphqlGitHub =>
    new GraphqlGitHub({
      token: () => 'test-token',
      fetch: (async (_: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ data: { repository }, errors }));
      }) as typeof fetch,
    });
  /** Each with the minute of its last update. */
  const nodes = (...items: [number: number, minute: number][]): object => ({
    nodes: items.map(([number, minute]) => ({ number, updatedAt: new Date(minute * 60_000).toISOString() })),
  });
  const many = Array.from({ length: 20 }, (_, index): [number, number] => [index + 10, 40 - index]);
  const list = await answer({
    l0: nodes([9, 90], [3, 35]),
    l1: nodes([3, 35], ...many),
  }).listPullRequests(REF, ['a', 'b"']);
  assert.deepEqual(list, [9, 10, 11, 12, 13, 14, 3, 15, ...many.slice(6, 18).map(([number]) => number)]);
  assert.match(sent[0]!.query, /field: UPDATED_AT, direction: DESC/);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.query, /l1: pullRequests\(first: 20, states: OPEN, labels: \[\$l1\]/);
  assert.equal(sent[0]!.variables.l1, 'b"');

  assert.deepEqual(await answer({}).listPullRequests(REF, []), []);
  assert.equal(sent.length, 1, 'no label, no request');
  const gone = answer(null, [{ type: 'NOT_FOUND', path: ['repository'] }]);
  assert.deepEqual(await gone.listPullRequests(REF, ['a']), []);
  await assert.rejects(answer(null).listPullRequests(REF, ['a']), isUpstream);
});

test('a pull request says when it was opened and what its author is in the project', async () => {
  const hub = small();
  const facts = async () => {
    const { created_at, author_kind } = (await read(hub, false)).snapshot;
    return [created_at, author_kind];
  };
  assert.deepEqual(await facts(), [Date.parse(at(0)), 'outside']);
  hub.pull = { ...hub.pull, authorAssociation: 'COLLABORATOR' };
  assert.deepEqual(await facts(), [Date.parse(at(0)), 'member']);
  hub.pull = { ...hub.pull, author: { ...user('robot', 'Bot'), databaseId: 12 } };
  assert.deepEqual(await facts(), [Date.parse(at(0)), 'bot']);
  hub.pull = { ...hub.pull, author: null };
  assert.deepEqual(await facts(), [Date.parse(at(0)), undefined]);
});

test('in the fake, everything was opened by somebody outside long before its first label, unless told otherwise', async () => {
  const github = new FakeGitHub();
  github.addRepo({ owner: 'org', name: 'project', head: BASE });
  const label = (when: number) => ({ label_events: [{ label: 'a', actor: 'reporter', at: when }] });
  const now = Date.parse(at(0));
  for (const when of [now, 7_200_000]) {
    const { created_at, author_kind } = github.addIssue(REF, { number: 1, ...label(when) });
    assert.ok(created_at !== undefined && created_at <= when - 3_600_000);
    assert.equal(author_kind, 'outside');
  }
  assert.equal(github.addIssue(REF, { number: 1, created_at: 5 }).created_at, 5);
  assert.equal(github.addIssue(REF, { number: 1, author_trusted: true }).author_kind, 'member');
  assert.equal(github.addIssue(REF, { number: 1, author: null }).author_kind, undefined);
  const kind = async (pull: Partial<FakePull>) => {
    await github.addPullRequest(REF, { number: REF.number, ...pull });
    return (await github.readPullRequest(REF))?.snapshot.author_kind;
  };
  assert.equal(await kind({}), 'outside');
  assert.equal(await kind({ author: { login: 'robot', is_bot: true } }), 'bot');
  assert.equal(await kind({ author: null }), undefined);
  assert.equal(await kind({ snapshot: { author_kind: 'member' } }), 'member');
});

test('in the fake, a pull request can be a draft, and an issue has no such state', async () => {
  const github = new FakeGitHub();
  github.addRepo({ owner: 'org', name: 'project', head: BASE });
  for (const is_draft of [true, false]) {
    await github.addPullRequest(REF, { number: REF.number, is_draft });
    const reading = await github.readPullRequest(REF);
    assert.equal(reading?.snapshot.is_draft, is_draft);
  }
  assert.equal(github.addIssue(REF, { number: 1 }).is_draft, undefined);
});

test('the fake keeps the same promises as the real reader', async () => {
  const github = new FakeGitHub();
  github.addRepo({ owner: 'org', name: 'project', head: BASE });
  assert.equal(await github.readPullRequest(REF), null);
  const label = (name: string): object => ({ snapshot: { labels: [name] } });
  await github.addPullRequest(REF, {
    number: 3,
    before: { 'a.md': 'teh\n' },
    after: { 'a.md': 'the\n' },
    ...label('AI-check-welcome'),
  });
  await github.addPullRequest(REF, { number: 2, ...label('ai-check-welcome') });
  await github.addPullRequest(REF, { number: 1, state: 'merged', ...label('ai-check-welcome') });
  await github.addPullRequest(REF, { number: 4, ...label('other') });
  assert.deepEqual(await github.listPullRequests(REF, ['ai-check-welcome']), [2, 3], 'the newest first');
  const [person, bot] = [3, 5];
  await github.addPullRequest(REF, { number: bot, author: { login: 'robot', is_bot: true } });
  const author = async (number: number) => (await github.readPullRequest({ ...REF, number }))?.author;
  assert.equal(typeof (await author(person))?.id, 'number');
  assert.equal(typeof (await author(bot))?.id, 'number');

  github.calls = 0;
  const facts = await github.readPullRequest(REF);
  assert.equal(github.calls, PULL_READ_REQUESTS.facts);
  assert.equal(facts?.files[0]?.after?.content, null);
  await github.addPullRequest(REF, { number: 3, head_commit: PUSHED, after: { 'a.md': 'other\n' } });
  const full = await github.readPullRequest(REF, { contents: true, earlier: facts! });
  assert.equal(github.calls, PULL_READ_REQUESTS.facts + PULL_READ_REQUESTS.contents);
  const result = await assessPullRequest(full!);
  assert.ok(result.checkable);
  assert.deepEqual(result.changeset.files[0]?.hunks[0]?.add, ['the']);
  assert.equal((await github.readPullRequest(REF))?.head_commit, PUSHED);

  await github.addPullRequest(REF, {
    number: 5,
    after: Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`${index}.md`, 'x\n'])),
  });
  const many = await github.readPullRequest({ ...REF, number: 5 }, { contents: true });
  assert.deepEqual([many?.changed_files, many?.files], [21, []]);
  github.outage = 'down';
  await assert.rejects(github.readPullRequest(REF), isUpstream);
});

test('the fake leaves out the same contents as the real reader', async () => {
  const github = new FakeGitHub();
  github.addRepo({ owner: 'org', name: 'project', head: BASE });
  const known = async (after: Record<string, string | Uint8Array>, more: object = {}) => {
    await github.addPullRequest(REF, { number: 3, after, ...more });
    github.calls = 0;
    const reading = await github.readPullRequest(REF, { contents: true });
    return [
      reading?.files.map((file) => file.after?.content !== null),
      github.calls - PULL_READ_REQUESTS.facts,
    ];
  };
  const largest = 'x'.repeat(PLATFORM_LIMITS.fileBytes);
  assert.deepEqual(await known({ a: largest, b: `${largest}x` }), [[true, false], 1]);
  assert.deepEqual(await known({ a: `${largest}x` }), [[false], 0]);
  assert.deepEqual(await known({ a: 'x' }, { complete: false }), [[false], 0]);
  const pages = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((name) => [name, name + largest.slice(1)]));
  assert.deepEqual(await known(pages), [Array(5).fill(false), 0], 'too much all together');
  const images = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`${n}.png`, Uint8Array.of(0xff, n)]));
  assert.deepEqual(await known(images), [[true, true, true, true, true, false], 1 + 5]);
});

test('the fake has one place for pull requests, whichever way they came there', async () => {
  const github = new FakeGitHub();
  const repo = github.addRepo({ owner: 'org', name: 'project', head: BASE });
  const read = async (pull_request: number) =>
    (await github.read({ owner: 'org', name: 'project', pull_request }))?.pull_request;
  await github.addPullRequest(REF, { number: 3, author: { login: 'dana', is_bot: false }, head_ref: 'fix' });
  const added = {
    ...{ number: 3, state: 'open' as const, author: 'dana', head_owner: 'dana', head_ref: 'fix' },
    ...{ head_commit: 'e'.repeat(40), base_ref: 'main' },
  };
  assert.deepEqual(await read(3), added);
  repo.pulls.set(4, { ...added, number: 4 });
  assert.deepEqual(await read(4), { ...added, number: 4 });
  const put = await github.readPullRequest({ ...REF, number: 4 });
  assert.deepEqual([put?.author?.login, put?.head_commit, put?.files], ['dana', added.head_commit, []]);

  repo.pulls.get(3)!.state = 'merged';
  const merged = await github.readPullRequest(REF);
  assert.deepEqual([merged?.state, merged?.snapshot.state], ['merged', 'closed']);
  assert.equal(await read(5), null);
  repo.pulls.clear();
  assert.equal(await github.readPullRequest(REF), null);
});

test('a missing optional file is an answer, although GitHub also reports it as an error', async () => {
  /** As real GitHub answers for a `file(path: ...)` that does not exist: `null`, and this beside it. */
  const notFound = (path: string, type = 'NOT_FOUND'): object => ({
    type,
    path: ['repository', ...path.split('.')],
  });
  const read = (step: 'Pull' | 'Sides', extra: object[] = []) => {
    const github = new StandIn({ 'gone.md': file('old\n') }, { 'new.md': file('new\n') });
    (github.repository.defaultBranchRef as { target: { policy: unknown } }).target.policy = null;
    github.alter = (at, answer: { files: unknown[]; errors?: object[] }) => {
      // The added file first, so that it is `f0` and the deleted one `f1`.
      if (at === 'compare') answer.files.reverse();
      if (at === 'Pull') answer.errors = [notFound('defaultBranchRef.target.policy')];
      if (at === 'Sides') answer.errors = [notFound('before.f0'), notFound('after.f1')];
      if (at === step) answer.errors!.push(...extra);
      return answer;
    };
    return github.reader.readPullRequest(REF);
  };

  const reading = await read('Pull');
  assert.deepEqual(
    reading?.files.map(({ path, before, after }) => [path, before !== null, after !== null]),
    [
      ['new.md', false, true],
      ['gone.md', true, false],
    ],
  );
  assert.equal(reading?.complete, true);

  const unexpected: [step: 'Pull' | 'Sides', error: object][] = [
    ['Pull', notFound('defaultBranchRef.target.policy', 'FORBIDDEN')],
    ['Pull', notFound('defaultBranchRef.target')],
    ['Sides', notFound('before.f0', 'FORBIDDEN')],
    ['Sides', notFound('after.f1', 'INTERNAL')],
    // Only two paths were asked about.
    ['Sides', notFound('before.f2')],
    ['Sides', notFound('before')],
  ];
  for (const [step, error] of unexpected)
    await assert.rejects(read(step, [error]), UpstreamError, JSON.stringify(error));
});
