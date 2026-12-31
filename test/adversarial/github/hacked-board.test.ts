import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPullRequestUrl, type PullCheckOptions, type PullCheckResult } from '@invitedhands/github';
import {
  buildFileChange,
  type Changeset,
  type Evidence,
  generateKey,
  POLICY_PATH,
} from '@invitedhands/protocol';
import { type KeptLine, nextLine, recordDay, signLine } from '@invitedhands/protocol/record';
import {
  BASE,
  BOARD,
  bundleOf,
  CHANGE,
  certified,
  HEAD,
  messageFor,
  pages,
  reported,
  signer,
  taskFor,
  team,
} from '../../../packages/github/test/signed-evidence.ts';

/**
 * Somebody has the board with its key. They cannot invent accounts at GitHub, but they have a few of their own, and with
 * the key they can sign everything that the board says. The check of the pull request runs in the project.
 */

const board = (await generateKey()).key;
const RULES = 'quality: {independent_reviews: 3, trusted_reviewers: [the-maintainer]}\n';
const THIS_YEAR = `${recordDay(Date.now()).slice(0, 4)}.jsonl`;
const START = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';
/** A commit that somebody made in their own copy. GitHub shows it below the name of the project as well. */
const COPY = 'd'.repeat(40);

interface Step {
  sha: string;
  message?: string;
  files: Changeset['files'];
}
interface Told {
  /** The project's own file on the main branch. */
  settings?: string;
  /** The same file as it is by now, if it was changed after the pull request was opened. */
  now?: string;
  /** The same in the copy. */
  copied?: string;
  /** The commits of the pull request. Our own push makes one. */
  steps?: Step[];
  body?: string;
  /** What GitHub says about the pull request besides. */
  pull?: object;
  /** The public record that the check knows, and its file of this year at GitHub. */
  record?: PullCheckOptions['record'];
  published?: string;
}

/** What the check says when GitHub has these commits. It answers every way to ask for them that I know. */
async function check(evidence: Evidence, told: Told = {}): Promise<PullCheckResult> {
  const { settings = START, copied = settings } = told;
  const steps = told.steps ?? [{ sha: HEAD, message: await messageFor(evidence), files: CHANGE.files }];
  const line = [{ sha: BASE, message: 'Before', files: [] as Changeset['files'] }, ...steps];
  const blob = { mode: '100644', type: 'blob' };
  const [mainFile, copyFile, newFile] = ['1f'.repeat(20), '2f'.repeat(20), '3f'.repeat(20)] as const;
  const texts = new Map([
    [mainFile, settings],
    [copyFile, copied],
    [newFile, told.now ?? settings],
  ]);

  const at = (place: string): number => {
    const ref = decodeURIComponent(place).replace(/^[^:]*:/, '');
    return ref === 'main' ? 0 : line.findIndex(({ sha }) => sha === ref);
  };
  const tree = (index: number, today = false) => {
    const files = new Map([['docs/a.md', CHANGE.files[0]!.before!]]);
    for (const { path, after } of line.slice(0, index + 1).flatMap((step) => step.files))
      if (after) files.set(path, after);
      else files.delete(path);
    const copied = line.slice(0, index + 1).some(({ sha }) => sha === COPY);
    const file = copied ? copyFile : today ? newFile : mainFile;
    return {
      ...{ sha: line[index]!.sha, truncated: false },
      tree: [...files, [POLICY_PATH, file]].map(([path, sha]) => ({ path, sha, ...blob })),
    };
  };
  const listed = (from: number, to: number) =>
    line.slice(from + 1, to + 1).flatMap(({ files }) =>
      files.map(({ path, op, after }) => ({
        ...{
          filename: path,
          sha: after,
          status: { add: 'added', modify: 'modified', delete: 'removed' }[op],
        },
      })),
    );
  const commit = ({ sha, message = 'Something' }: Step) => ({ sha, commit: { message } });
  const compare = (from: number, to: number) => {
    const between = line.slice(from + 1, to + 1);
    return {
      status: from === to ? 'identical' : from < to ? 'ahead' : 'behind',
      ...{ ahead_by: between.length, behind_by: Math.max(from - to, 0), total_commits: between.length },
      ...{ base_commit: { sha: line[from]!.sha }, merge_base_commit: { sha: line[Math.min(from, to)]!.sha } },
      ...{ commits: between.map(commit), files: listed(from, to) },
    };
  };
  const last = line.length - 1;
  const known = pages();
  // Whoever made a pull request that existed before is none of the signers.
  const author = evidence.attestations.find(({ assigned_role }) => assigned_role === 'implementer');
  const answer = (path: string, ref: string | null): unknown => {
    const [, range] = /\/compare\/(.+)$/.exec(path) ?? [];
    if (range) {
      const [from, to] = range.split('...').map(at) as [number, number];
      return from < 0 || to < 0 ? null : compare(from, to);
    }
    const [, pinned] = /\/git\/trees\/([^/]+)$/.exec(path) ?? [];
    if (pinned) return at(pinned) < 0 ? null : tree(at(pinned), pinned === 'main');
    const [, stored] = /\/git\/blobs\/([^/]+)$/.exec(path) ?? [];
    if (stored) return content(stored);
    if (path.endsWith(`/contents/${POLICY_PATH}`) && (ref ?? 'main') === 'main') return content(newFile);
    if (path.endsWith(`/contents/${POLICY_PATH}`))
      return content(tree(at(ref ?? 'main')).tree.at(-1)?.sha ?? '');
    if (path.endsWith('/pulls/7/commits')) return line.slice(1).map(commit);
    if (path.endsWith('/pulls/7/files')) return listed(0, last);
    if (path.endsWith('/pulls/7'))
      return {
        body: told.body ?? `Verification code: \`${evidence.candidate_digest}\``,
        user: { login: 'dana', id: author?.proof?.account ?? 424_242 },
        ...{ state: 'open', merged: false, head: { sha: HEAD } },
        base: { ref: 'main', sha: BASE, repo: { default_branch: 'main' } },
        ...{ commits: last, changed_files: listed(0, last).length, title: 't' },
        ...told.pull,
      };
    if (path.endsWith('/issues/7/events')) return [];
    if (/^\/v1\/(?:evidence|checks)\//.test(path)) return evidence;
    return known.get(path) ?? null;
  };
  const content = (sha: string) =>
    texts.has(sha)
      ? { sha, encoding: 'base64', content: Buffer.from(texts.get(sha)!).toString('base64') }
      : null;
  return checkPullRequestUrl('https://github.com/org/project/pull/7', {
    ...{ board: BOARD, board_key: board.publicKey, record: told.record },
    fetch: (async (address: string, init?: RequestInit) => {
      const { host, pathname, searchParams } = new URL(address);
      if (host === 'raw.githubusercontent.com')
        return new Response(pathname.endsWith(`/${THIS_YEAR}`) ? told.published : null, {
          status: pathname.endsWith(`/${THIS_YEAR}`) ? 200 : 404,
        });
      const found = answer(pathname, searchParams.get('ref')) as { content?: string } | null;
      const raw = new Headers(init?.headers).get('accept')?.includes('raw') && found?.content;
      if (raw) return new Response(Buffer.from(raw, 'base64'));
      return Response.json(found ?? {}, { status: found ? 200 : 404 });
    }) as typeof fetch,
  });
}

test('control: evidence with the rules of the project is genuine', async () => {
  const { status, problems } = await check(await certified(board, await bundleOf()));
  assert.deepEqual([status, problems], ['genuine', []]);
});

test('evidence that was made with other rules than the ones of the project is not genuine', async () => {
  // Three reviews and the last look of the maintainer became two reviews by accounts of the attacker.
  const softer = await certified(board, await bundleOf({ task: await taskFor() }));
  const { status, signers } = await check(softer, { settings: START + RULES });
  assert.notEqual(status, 'genuine', `the maintainer reads: ${signers}`);
});

const HIDDEN = (await buildFileChange('.github/workflows/nightly.yml', null, 'on: schedule\n'))!;

test('a change that starts at a commit from somebody’s copy is not genuine', async () => {
  // The commit in the copy brings one more file and softer rules. The pull request brings both along.
  const task = await taskFor({ baseline: { branch: 'main', commit: COPY } });
  const changeset = { ...CHANGE, baseline_commit: COPY };
  const seats = (await team('ann', 'bob')).map((seat) => ({ ...seat, signed: { baseline_commit: COPY } }));
  const evidence = await certified(board, await bundleOf({ task, changeset, seats }), {
    baseline_commit: COPY,
  });
  const steps: Step[] = [
    { sha: COPY, files: [HIDDEN] },
    { sha: HEAD, message: await messageFor(evidence), files: CHANGE.files },
  ];
  const { status, signers } = await check(evidence, { settings: START + RULES, copied: START, steps });
  assert.notEqual(status, 'genuine', `the maintainer reads: ${signers}`);
});

test('a change for an old branch with softer rules is not genuine', async () => {
  // The board only hands out work for the main branch. An old branch still has the file from the first day.
  const task = await taskFor({ baseline: { branch: 'v1', commit: BASE } });
  const evidence = await certified(board, await bundleOf({ task }));
  const pull = { base: { ref: 'v1', sha: BASE, repo: { default_branch: 'main' } } };
  // In this made-up GitHub the line of commits is the one of `v1`.
  const { status, signers } = await check(evidence, { settings: START, pull });
  assert.notEqual(status, 'genuine', `the maintainer reads: ${signers}`);
});

test('the maintainer hears that the rules are other ones since a pull request was opened', async () => {
  // GitHub keeps the commit from the day when it was opened, also after a push:
  // https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/changing-the-base-branch-of-a-pull-request
  // So whoever opened one before the project got stricter can bring any change under the old rules.
  const evidence = await certified(board, await bundleOf());
  const { status, notes, signers } = await check(evidence, { settings: START, now: START + RULES });
  assert.ok(
    status !== 'genuine' || /rules|settings/.test(notes.join()),
    `the maintainer reads: ${signers} ${notes.join()}`,
  );
  // Nobody reads such a sentence when the rules are the same.
  const same = await check(evidence, { settings: START });
  assert.deepEqual(
    [same.status, same.notes.filter((note) => /rules/.test(note))],
    ['genuine', []],
    'control',
  );
});

const CHECKS = `${START}checks: {}\n`;

/** A report about a pull request that existed before. Nobody but the board says what was reviewed. */
async function report({ author = 'dana', from = BASE } = {}): Promise<Evidence> {
  const pull = { type: 'pull_request' as const, pull_request: { head_commit: HEAD, author } };
  const baseline = { branch: 'main', commit: from };
  const task = await taskFor({ ...pull, baseline }, 'checks: {}\n');
  const signed = { baseline_commit: from };
  const seats = (await team('eve', 'ann', 'bob')).slice(1).map((seat) => ({ ...seat, signed }));
  const changeset = { ...CHANGE, baseline_commit: from };
  return reported(board, await bundleOf({ seats, task, changeset }), { pull_request: 7, merge_base: from });
}

test('a report is only believed when the pull request holds what the reviewers read', async () => {
  const evidence = await report();
  const body = 'Corrects two pages.';
  const settings = CHECKS;
  const honest = await check(evidence, { settings, body, steps: [{ sha: HEAD, files: CHANGE.files }] });
  assert.equal(honest.status, 'checked', 'control');

  // The board showed the reviewers only the harmless files. Their computers do not ask GitHub what is in there.
  const more = await check(evidence, {
    settings,
    body,
    steps: [{ sha: HEAD, files: [...CHANGE.files, HIDDEN] }],
  });
  assert.notEqual(more.status, 'checked', `one more file, and the maintainer reads: ${more.summary}`);
  const other = await check(evidence, { settings, body, steps: [{ sha: HEAD, files: [HIDDEN] }] });
  assert.notEqual(other.status, 'checked', `something else, and the maintainer reads: ${other.summary}`);
  const steps = [
    { sha: COPY, files: [HIDDEN] },
    { sha: HEAD, files: CHANGE.files },
  ];
  const later = await check(evidence, { settings, body, steps });
  assert.notEqual(
    later.status,
    'checked',
    `an earlier commit left out, and the maintainer reads: ${later.summary}`,
  );
});

test('who made a pull request does not count as one of its reviewers', async () => {
  // Ann made it and reviewed it. The board says that somebody else made it.
  const ann = { login: 'ann', id: (await signer('ann')).proof.account };
  const told = { settings: CHECKS, body: 'Corrects two pages.', steps: [{ sha: HEAD, files: CHANGE.files }] };
  const { status, signers } = await check(await report(), { ...told, pull: { user: ann } });
  assert.notEqual(status, 'checked', `the maintainer reads: ${signers}`);
  // The same when the evidence names the right login: then the rules see it.
  const said = await check(await report({ author: 'ann' }), { ...told, pull: { user: ann } });
  assert.notEqual(said.status, 'checked', 'control');
});

test('a report about a merged pull request does not leave out its first commits', async () => {
  const steps = [
    { sha: COPY, files: [HIDDEN] },
    { sha: HEAD, files: CHANGE.files },
  ];
  const told = { settings: CHECKS, body: 'Corrects two pages.', steps };
  const evidence = await report({ from: COPY });
  const open = await check(evidence, told);
  assert.notEqual(open.status, 'checked', 'control: while it is open');
  const merged = await check(evidence, { ...told, pull: { merged: true, state: 'closed' } });
  assert.notEqual(merged.status, 'checked', `the maintainer reads: ${merged.signers}`);
});

/** Three lines of the public record. `of`: what happened on these days, one sign for each. */
async function threeLines(key = board, of = '012'): Promise<[KeptLine, KeptLine, KeptLine]> {
  const lines: KeptLine[] = [];
  for (const [n, sign] of [...of].entries()) {
    const day = `${THIS_YEAR.slice(0, 4)}-01-0${n + 1}`;
    lines.push(await signLine(key, nextLine(lines.at(-1) ?? null, day, `sha256:${sign.repeat(64)}`)));
  }
  return lines as [KeptLine, KeptLine, KeptLine];
}
const asFile = (lines: readonly unknown[]): string => lines.map((line) => JSON.stringify(line)).join('\n');
const RECORD = { board: BOARD, repository: 'invitedhands/record', keys: [{ key: board.publicKey }] };

test('a line of the public record that is no line of this board helps nobody', async () => {
  const [first, second, third] = await threeLines();
  const stranger = (await generateKey()).key;
  const [, , made_up] = await threeLines(stranger, '345');
  const evidence = await certified(board, await bundleOf());
  const naming = async ({ number, digest }: { number: number; digest: string }, told: Told = {}) => {
    const message = await messageFor(evidence, null, { number, digest });
    return check(evidence, {
      ...{ record: RECORD, published: asFile([first, second, third].map(({ envelope }) => envelope)) },
      steps: [{ sha: HEAD, message, files: CHANGE.files }],
      ...told,
    });
  };
  assert.equal((await naming(third)).status, 'genuine', 'control');
  assert.equal((await naming(first)).status, 'genuine', 'an old line is normal');
  // A stranger cannot write there, but a copy of the file can hold anything.
  const noise = [
    null,
    1,
    'x',
    {},
    [],
    { payload: 'x' },
    made_up.envelope,
    { ...third.envelope, payload: 'e30=' },
  ];
  const mixed = asFile([...noise, first.envelope, second.envelope, third.envelope, ...noise]);
  assert.equal(
    (await naming(third, { published: `{\n${mixed}\n}{` })).status,
    'genuine',
    'noise stops nobody',
  );
  for (const [why, line] of Object.entries({
    'signed by a stranger': made_up,
    'the number of one line and the digest of another': { number: 1, digest: third.digest },
  }))
    assert.equal((await naming(line, { published: mixed })).status, 'unconfirmed', why);
});

test('a check that does not know the public record accuses nobody of a change', async () => {
  const [, , { number, digest }] = await threeLines();
  const evidence = await certified(board, await bundleOf());
  const steps = [
    { sha: HEAD, message: await messageFor(evidence, null, { number, digest }), files: CHANGE.files },
  ];
  // A project keeps the version of the check that it has chosen, so an old one meets new commits for years.
  const { status, summary, problems, notes } = await check(evidence, { steps, record: null });
  assert.notEqual(status, 'altered', problems.join());
  assert.match([summary, ...problems, ...notes].join('\n'), /public record/, 'it says what it cannot know');
});

test('a line that is newer than the copy which GitHub shows is no reason to accuse anybody', async () => {
  const [first, second, third] = await threeLines();
  const evidence = await certified(board, await bundleOf());
  const steps = [{ sha: HEAD, message: await messageFor(evidence, null, third), files: CHANGE.files }];
  // GitHub keeps such a file for five minutes, on each of its servers from another moment on.
  const published = asFile([first.envelope, second.envelope]);
  const { status, summary } = await check(evidence, { steps, record: RECORD, published });
  assert.notEqual(status, 'genuine', 'control');
  assert.doesNotMatch(summary, /made it up/);
});
