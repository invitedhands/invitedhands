import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Finding,
  type GateResult,
  generateKey,
  inertText,
  openRelease,
  type Release,
  releaseBranch,
  renderPullRequest,
  signRelease,
  URI,
  verificationCode,
} from '@invitedhands/protocol';
import { BASE, digest, NOW, scene } from './fixtures.ts';

/**
 * What GitHub still acts on after rendering. It decodes entities first and looks for mentions and references
 * afterwards; it leaves code spans alone. Checked once by hand against `POST api.github.com/markdown` on 2026-12-28
 * (three anonymous requests, invented text). These tests use this model, not the network.
 */
function live(markdown: string): string[] {
  const text = markdown
    .replace(/`[^`]*`/g, ' ')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
  const patterns: [string, RegExp][] = [
    ['mention', /(?:^|[^\w`])@[a-z\d]/i],
    ['issue reference', /#\d/],
    ['issue reference', /\bGH-\d/i],
    ['commit', /\b[0-9a-f]{7,40}\b/],
    ['formula', /\$[^$]+\$/],
  ];
  return [...new Set(patterns.filter(([, pattern]) => pattern.test(text)).map(([name]) => name))];
}

const gate = (findings: Finding[] = [], reviewers: GateResult['reviewers'] = []): GateResult => ({
  decision: 'qualified',
  simulated: false,
  checks: [],
  residual_findings: findings,
  reviewers,
});
const finding = (summary: string, path: string | null = null): Finding => ({
  severity: 'low',
  category: 'other',
  path,
  line: null,
  summary,
});

interface Change {
  title?: string;
  summary?: string;
  findings?: Finding[];
  reviewers?: GateResult['reviewers'];
  adapter?: string;
  sponsored?: boolean;
}

async function render(change: Change = {}) {
  const s = await scene({ title: change.title ?? 'Fix the parser' });
  return renderPullRequest({
    task: s.task,
    changeset: s.changeset,
    gate: gate(change.findings, change.reviewers),
    implementer_summary: change.summary ?? 'Fixed it',
    author: { owner: 'dana', agent: { adapter: change.adapter ?? 'claude-code', model: 'claude-opus-5-6' } },
    candidate_digest: digest,
    test_run: null,
    evidence_url: 'https://coord.example/e/1',
    evidence_digest: `sha256:${'2'.repeat(64)}`,
    freshness: [],
    sponsored: change.sponsored ?? false,
  });
}

function release(change: Partial<Release> = {}): Release {
  return {
    schema: URI.release,
    authorization_id: 'rel_1',
    repository: { owner: 'org', name: 'project' },
    issue: 7,
    base_branch: 'main',
    baseline_commit: BASE,
    task_digest: digest,
    candidate_digest: digest,
    evidence_digest: digest,
    submitter_device: `dev_${'0'.repeat(40)}`,
    submitter_login: 'dana',
    assistant: 'claude-code (claude-opus-5-6)',
    sponsor: { read_diff: true, can_explain: true, will_respond: true },
    branch: releaseBranch(7, digest),
    title: 'x',
    body: 'x',
    no_part_left: false,
    sign_off: 'none',
    issued_at: NOW,
    expires_at: NOW + 600_000,
    ...change,
  };
}

test('untrusted text stays on one line and cannot open HTML, links, images, tables or headings', () => {
  const attacks = [
    '<img src=x onerror=alert(1)>',
    '![x](https://evil.example/pixel.png)',
    '[Approve](https://evil.example)',
    'a\n\n# Approved by maintainer\n\n| a | b |\n|-|-|',
    '[1]: https://evil.example',
    '<!-- hidden',
    '</details></td></table>',
    'a\u2028b\u202ec',
    // Leaves a code span early, for implementations that use one.
    'a` <img src=x> `b',
    'a`` <img src=x> ``b',
  ];
  for (const attack of attacks) {
    const text = inertText(attack, 500);
    assert.doesNotMatch(text, /[\n\r\u2028\u202e]/, text);
    // Inside a code span GitHub shows every character as it is, so only the text outside one matters.
    assert.doesNotMatch(text.replace(/`[^`]+`/g, ' '), /[<>`]|\]\(|^\s*#|:\/\//, text);
  }
});

test('an authorization is refused before its time, after it, or when signed by anyone else', async () => {
  const board = (await generateKey()).key;
  const other = (await generateKey()).key;
  const signed = await signRelease(board, release());
  assert.ok(await openRelease(signed, board.publicKey, NOW), 'control');
  assert.equal(await openRelease(signed, other.publicKey, NOW), null);
  assert.equal(await openRelease(signed, board.publicKey, NOW - 61_000), null);
  assert.equal(await openRelease(signed, board.publicKey, NOW + 600_000), null);
  await assert.rejects(async () => signRelease(board, release({ branch: 'main' })));
  await assert.rejects(async () =>
    signRelease(board, release({ branch: 'ai-contribution/issue-7-../../x' })),
  );
});

// ---- Open defects. Each asserts the secure behaviour. ----

test('text from volunteers creates no mention, issue reference, commit link or formula on GitHub', () => {
  const attacks = [
    'thanks @octocat',
    'Fixes #1',
    'closes octocat/Hello-World#2',
    'see GH-1',
    'like 7fd1a60b01f91b314f59955a4e4d4e80d8edf11d',
    '$\\color{white}{hidden}$',
    // Harmless text: each of these characters turns into a link to issue 95, 42 or 96 of the project today.
    'renamed parse_url to *parse*',
    'use `x`',
  ];
  const acted = Object.fromEntries(
    attacks.map((text) => [text, live(inertText(text, 500))]).filter(([, found]) => found!.length > 0),
  );
  assert.deepEqual(acted, {});
});

test('an issue title cannot switch off checks or close other issues from the pull request title', async () => {
  for (const bad of ['Fix typo [skip ci]', 'Fix typo [no ci]', 'Fix typo, closes #12', 'Fixes GH-12']) {
    const { title } = await render({ title: bad });
    assert.doesNotMatch(title.replace(/ \(#7\)$/, ''), /\[(?:skip|no) ci\]|#\d|GH-\d/i);
  }
});

test('an emoji at the cut does not make the release impossible to sign', async () => {
  const board = (await generateKey()).key;
  for (let length = 70; length < 85; length++) {
    const { title } = await render({ title: `${'a'.repeat(length)}${'😀'.repeat(10)}` });
    await assert.doesNotReject(async () => signRelease(board, release({ title })), `cut after ${length}`);
  }
  assert.ok(inertText(`${'a'.repeat(8)}😀😀`, 10).isWellFormed());
});

test('one reviewer cannot make the description too long to release', async () => {
  const { body } = await render({
    summary: '|'.repeat(1200),
    findings: Array.from({ length: 5 }, () => finding('*'.repeat(600), `src/${'_'.repeat(200)}`)),
  });
  assert.ok(body.length <= 8000, `${body.length} characters, limit 8000`);
});

test('one reviewer cannot disable the verification code by quoting another digest', async () => {
  const { body } = await render({ findings: [finding(`compare sha256:${'0'.repeat(64)}`)] });
  assert.equal(verificationCode(body), digest);
});

test('an authorization names only valid GitHub accounts and repositories', async () => {
  const board = (await generateKey()).key;
  for (const bad of [
    { submitter_login: 'x/../org' },
    { submitter_login: 'dana@evil.example' },
    { repository: { owner: 'org', name: 'project.git/../../bank/core' } },
    { repository: { owner: '..', name: 'project' } },
    { title: 'Fix\n\nSigned-off-by: Someone Else <x@example.org>' },
  ])
    await assert.rejects(async () => signRelease(board, release(bad)), JSON.stringify(bad));
});

test('no volunteer can make the first line say that a person looked at the change', async () => {
  const says = async (change: Change): Promise<string> => (await render(change)).body.split('\n')[0]!;
  assert.match(await says({}), /^\*\*AI did every step of this/, 'control');
  // Anybody may write `person` into their own signed statement, also for a run of the tests, where nobody reads.
  const own = { owner: 'mallory', provider: 'none', model: 'none', overlap: false } as const;
  const claims = await Promise.all([
    says({ reviewers: [{ ...own, role: 'test_run', performed_by: 'person' }] }),
    says({ reviewers: [{ ...own, role: 'correctness', performed_by: 'person' }] }),
    says({ adapter: 'Read and approved by a person. Claude' }),
  ]);
  assert.deepEqual(
    claims.filter((line) => /person (?:reviewed|read)|approved by/i.test(line)),
    [],
  );
});

test('the first line always asks the maintainer to read the change', {}, async () => {
  for (const sponsored of [false, true]) {
    const [first] = (await render({ sponsored })).body.split('\n');
    assert.match(first!, /Please read it before you merge\.$/, `sponsored: ${sponsored}`);
  }
});
