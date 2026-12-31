import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  type Certificate,
  canonicalJson,
  commitFacts,
  commitMessage,
  type Envelope,
  generateKey,
  isNewerCertificate,
  openAttestation,
  openCertificate,
  type Predicate,
  signEnvelope,
  toldIn,
  type Work,
} from '../src/index.ts';

/**
 * Projects keep one version of our check for years, and evidence is public for ever. `frozen/statements.json` holds two
 * statements that a made-up reviewer signed: one with only what is needed, and one with everything that could stand in
 * it. It is never edited. If this fails, somebody's evidence cannot be read any more: make the new field optional.
 */
const frozen: {
  key: string;
  candidate: string;
  said: Pick<Work, 'explained' | 'tests_are_right'>;
  statements: { envelope: Envelope; predicate: Predicate }[];
} = JSON.parse(readFileSync(new URL('frozen/statements.json', import.meta.url), 'utf8'));

/** The same for what the service signs: one that its writer opens, and one that somebody else opens. */
const certificates: {
  key: string;
  all: { envelope: Envelope; certificate: Certificate; commit: string }[];
  newer: Envelope;
} = JSON.parse(readFileSync(new URL('frozen/certificates.json', import.meta.url), 'utf8'));

test('a certificate from before the first release can always be read, and the commit says the same', async () => {
  for (const { envelope, certificate, commit } of certificates.all) {
    assert.deepEqual(await openCertificate(envelope, certificates.key), certificate);
    assert.equal(await isNewerCertificate(envelope, certificates.key), false);
    const written = certificate.opened_by ? { written_by: certificate.submitter_login } : {};
    assert.equal(commitFacts({ ...certificate, ...written }), commit);
  }
});

test('the words of a commit stay the same, because a check of another version compares every letter', () => {
  const [{ certificate, commit }] = certificates.all as [(typeof certificates.all)[number]];
  const about = { ...certificate, title: '[AI] Correct the title (#12)', assistant: 'codex (gpt-5-codex)' };
  const record = { number: 3, digest: certificate.task_digest };
  const signer = { name: 'Dana', email: 'dana@example.org' };
  assert.equal(
    commitMessage({ ...about, record }, signer),
    `Correct the title\n\n${commit}\nRecord 3 ${record.digest}\n\nAssisted-by: codex (gpt-5-codex)\nSigned-off-by: Dana <dana@example.org>\n`,
  );
});

test('a certificate with a field that came later can be read, and one of another form is newer', async () => {
  const { newer, key } = certificates;
  const read = await openCertificate(newer, key);
  assert.equal(read?.submitter_login, 'ann');
  assert.equal(await isNewerCertificate(newer, key), false);
  assert.equal(await openCertificate(newer, frozen.key), null);

  const board = (await generateKey()).key;
  const other = canonicalJson({ ...read, schema: 'urn:invitedhands:certificate:v2' });
  const envelope = await signEnvelope(board, newer.payloadType, other);
  assert.equal(await openCertificate(envelope, board.publicKey), null);
  assert.equal(await isNewerCertificate(envelope, board.publicKey), true);
  assert.equal(await isNewerCertificate(envelope, key), false, 'the key of somebody else');
});

test('a statement that was signed before the first release can always be read', async () => {
  for (const { envelope, predicate } of frozen.statements)
    assert.deepEqual(await openAttestation(envelope, frozen.key), { candidate: frozen.candidate, predicate });
});

test('the fingerprints of what a project said stay the same', async () => {
  assert.deepEqual(await toldIn(frozen.said), frozen.statements[1]!.predicate.told);
});
