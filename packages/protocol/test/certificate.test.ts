import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Certificate,
  checkPullRequest,
  digestOf,
  generateKey,
  openCertificate,
  type PullRequestFiles,
  signCertificate,
  URI,
  verificationCode,
} from '../src/index.ts';

const digest = await digestOf('x');
const certificate: Certificate = {
  schema: URI.certificate,
  repository: { owner: 'Org', name: 'Project' },
  issue: 7,
  submitter_login: 'Dana',
  base_branch: 'main',
  baseline_commit: 'a'.repeat(40),
  candidate_digest: digest,
  task_digest: digest,
  policy_digest: digest,
  evidence_digest: digest,
  recipe_digest: digest,
  files: [
    { path: 'src/a.js', op: 'modify', after: 'b'.repeat(40) },
    { path: 'old.md', op: 'delete', after: null },
  ],
  issued_at: 1,
};
const genuine: PullRequestFiles = {
  owner: 'org',
  name: 'project',
  author: 'dana',
  base_branch: 'main',
  commits: 1,
  files: structuredClone(certificate.files),
};

test('an untouched pull request is genuine', () => {
  assert.deepEqual(checkPullRequest(certificate, genuine), { status: 'genuine', problems: [] });
});

test('code added, changed or removed after verification is caught', () => {
  const cases: [string, (pull: PullRequestFiles) => void][] = [
    [
      'never verified',
      (pull) => pull.files.push({ path: 'src/backdoor.js', op: 'add', after: 'c'.repeat(40) }),
    ],
    [
      'differs',
      (pull) => {
        pull.files[0]!.after = 'd'.repeat(40);
      },
    ],
    [
      'differs',
      (pull) => {
        pull.files[0]!.op = 'other';
      },
    ],
    ['missing', (pull) => pull.files.pop()],
    [
      'opened by',
      (pull) => {
        pull.author = 'mallory';
      },
    ],
    [
      'opened by',
      (pull) => {
        pull.author = null;
      },
    ],
    [
      'targets next',
      (pull) => {
        pull.base_branch = 'next';
      },
    ],
    [
      'contains 3 commits',
      (pull) => {
        pull.commits = 3;
      },
    ],
    [
      'not this repository',
      (pull) => {
        pull.name = 'other';
      },
    ],
  ];
  for (const [reason, attack] of cases) {
    const pull = structuredClone(genuine);
    attack(pull);
    const result = checkPullRequest(certificate, pull);
    assert.equal(result.status, 'altered');
    assert.match(result.problems.join(), new RegExp(reason));
  }
});

test('only the board can issue a certificate', async () => {
  const board = (await generateKey()).key;
  const attacker = (await generateKey()).key;
  assert.deepEqual(
    await openCertificate(await signCertificate(board, certificate), board.publicKey),
    certificate,
  );
  assert.equal(await openCertificate(await signCertificate(attacker, certificate), board.publicKey), null);
});

test('only our own line carries the code, and two different ones cancel each other out', () => {
  const line = `Verification code: \`${digest}\` ([check it](https://x.example)).`;
  assert.equal(verificationCode(`Closes #7\n\n${line}\n`), digest);
  assert.equal(verificationCode(`- low: \`compare sha256:${'0'.repeat(64)}\`\n${line}`), digest);
  for (const copy of [`> **Verification code:** ${digest}`, `verification code ${digest}`])
    assert.equal(verificationCode(copy), digest, 'a look-alike is found, so that it can be refused');
  assert.equal(verificationCode('none'), null);
  assert.equal(verificationCode(digest), null);
  assert.equal(verificationCode(`${line}\n${line.replace(digest, `sha256:${'0'.repeat(64)}`)}`), null);
});
