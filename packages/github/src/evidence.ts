import {
  type CountedAttestation,
  candidateDigest,
  canonicalJson,
  deviceIdOf,
  digestOf,
  type Evidence,
  evaluateGate,
  type GateCheck,
  type GateResult,
  isNewerAttestation,
  isNewerCertificate,
  laterInEvidence,
  openAttestation,
  openCertificate,
  repoKey,
  stopsChange,
  taskDigest,
  wasToldMore,
} from '@invitedhands/protocol';
import { disagreeing, onlyInFile } from './file-checks.ts';

/** Checks an evidence file with nothing but the file itself: no network, no account, no trust in its summary. */

export interface EvidenceReport {
  /** Empty means that everything that can be checked offline is consistent. */
  problems: string[];
  /** Whether the certificate is signed by the expected board. `no_key`: nobody said which key to expect. */
  certificate: 'valid' | 'no_key';
  /** Worked out here from the signed statements, and never copied from the file. */
  gate: GateResult | null;
  /** What only the file wants somebody to look at. To be shown as its words, see `ONLY_IN_FILE`. */
  only_in_file: GateCheck[];
  /** Fields that came later than this program. Whoever signed the file signed them too, and nobody here checked them. */
  unknown_fields: string[];
  opened: CountedAttestation[];
}

export interface EvidenceTrust {
  /** The board's public key from a source other than the file. */
  boardKey: string | null;
}

/** A statement whose signature fits the key next to it. Whose key that is, only somebody else can say. */
export interface OpenedStatement extends CountedAttestation {
  item: Evidence['attestations'][number];
}

/** Everything in the evidence that fits together or does not, whatever the release rules say about it. */
export async function openEvidence(
  evidence: Evidence,
): Promise<{ problems: string[]; opened: OpenedStatement[] }> {
  const problems: string[] = [];
  const { task, changeset } = evidence;
  if ((await taskDigest(task)) !== evidence.task_digest)
    problems.push('the task does not match its fingerprint');
  if ((await digestOf(task.policy)) !== task.policy_digest)
    problems.push('the policy does not match its fingerprint');
  if ((await candidateDigest(changeset)) !== evidence.candidate_digest)
    problems.push('the change does not match its fingerprint');

  const opened: OpenedStatement[] = [];
  const leases = new Set<string>();
  for (const [index, item] of evidence.attestations.entries()) {
    const label = `statement ${index + 1} (${item.assigned_role})`;
    const statement = await openAttestation(item.envelope, item.public_key);
    if (!statement) {
      const newer = await isNewerAttestation(item.envelope, item.public_key);
      problems.push(
        newer
          ? `${label} has a form that this version does not know; try a newer one`
          : `${label} has no valid signature by the key next to it`,
      );
      continue;
    }
    if (statement.candidate !== evidence.candidate_digest) problems.push(`${label} is about another change`);
    if (statement.predicate.role !== item.assigned_role) problems.push(`${label} claims another role`);
    if (await wasToldMore(statement.predicate.told, evidence.earlier?.said ?? []))
      problems.push(`${label} was shown words in the name of the project that this file does not have`);
    if (leases.has(statement.predicate.lease_id))
      problems.push(`${label} reuses the job of another statement`);
    leases.add(statement.predicate.lease_id);
    opened.push({
      ...statement,
      item,
      assigned_role: item.assigned_role,
      by: {
        device_id: await deviceIdOf(item.public_key),
        owner: item.owner.toLowerCase(),
        standing: item.standing,
        revoked: false,
      },
    });
  }
  return { problems, opened };
}

const authorsIn = (opened: readonly CountedAttestation[]): CountedAttestation[] =>
  opened.filter((item) => item.assigned_role === 'implementer');

/** The release rules, applied again to these statements. Null when a change does not have exactly one author. */
export function decideAgain(
  evidence: Evidence,
  opened: CountedAttestation[],
  approved_recipes: readonly string[],
): GateResult | null {
  const { task } = evidence;
  const authors = authorsIn(opened);
  // Whoever made a pull request that existed before is no part of this network, so only their name counts.
  const implementer = task.pull_request
    ? ({
        device_id: 'outside',
        owner: task.pull_request.author ?? '',
        standing: 'verified',
        revoked: false,
      } as const)
    : authors.length === 1
      ? authors[0]!.by
      : null;
  return (
    implementer &&
    evaluateGate({
      task,
      task_digest: evidence.task_digest,
      candidate_digest: evidence.candidate_digest,
      changeset: evidence.changeset,
      implementer,
      ...(evidence.earlier ? { writers: evidence.earlier.writers.map(({ owner }) => owner) } : {}),
      attestations: opened,
      approved_recipes,
      // The age of the statements counts from the decision, not from the day somebody reads the file.
      now: evidence.decided_at,
    })
  );
}

/** The setups that the statements name. For whoever cannot know which ones the board approved. */
export const namedRecipes = (opened: readonly CountedAttestation[]): string[] => [
  ...new Set(opened.flatMap((item) => item.predicate.recipe_digest ?? [])),
];

/** The checks of an existing pull request, worked out here, and what only the file says. */
export async function checksAgain(
  evidence: Evidence,
): Promise<{ checks: GateCheck[]; only_in_file: GateCheck[]; opened: OpenedStatement[] }> {
  const { opened } = await openEvidence(evidence);
  // Only the board knows which setups it approved, see `confirmSigners`.
  const checks = decideAgain(evidence, opened, namedRecipes(opened))?.checks ?? [];
  return { checks, only_in_file: onlyInFile(checks, evidence.gate.checks), opened };
}

/** What the file says and the rules do not. Another wording, or a check that only one of the two knows, is fine. */
function contradicted(gate: GateResult, file: Evidence['gate'], opened: CountedAttestation[]): string[] {
  const problems: string[] = [];
  if (gate.decision !== file.decision)
    problems.push(`the rules give "${gate.decision}", but the file says "${file.decision}"`);
  if (gate.simulated !== file.simulated)
    problems.push('the file is wrong about whether this is a simulation');
  if (file.decision === 'qualified' && file.checks.some(stopsChange))
    problems.push('the file says "qualified" and names a check that stands in the way');
  for (const id of disagreeing(gate.checks, file.checks))
    problems.push(`the file is wrong about whether "${id.replaceAll('_', ' ')}" stands in the way`);
  const signed = new Set(opened.flatMap(({ predicate }) => predicate.findings.map(canonicalJson)));
  if (file.residual_findings.some((finding) => !signed.has(canonicalJson(finding))))
    problems.push('the file names findings that are in none of the signed statements');
  return problems;
}

export async function checkEvidence(evidence: Evidence, trust: EvidenceTrust): Promise<EvidenceReport> {
  const { problems, opened: statements } = await openEvidence(evidence);
  const opened = statements.map(({ item: _, ...statement }) => statement);
  const { task } = evidence;
  const unknown_fields = laterInEvidence(evidence);

  // The recipe a statement names only counts if somebody we trust approved it, never because the statement says so.
  let recipes: readonly string[] | null = null;
  let certified: EvidenceReport['certificate'] = 'no_key';
  if (trust.boardKey !== null) {
    const certificate = await openCertificate(evidence.certificate, trust.boardKey);
    if (!certificate)
      problems.push(
        (await isNewerCertificate(evidence.certificate, trust.boardKey))
          ? 'the certificate has a form that this version does not know; try a newer one'
          : 'the certificate is not signed by the expected board',
      );
    else {
      certified = 'valid';
      recipes = [certificate.recipe_digest, ...(certificate.other_recipes ?? [])];
      const { certificate: _, ...bundle } = evidence;
      const same =
        certificate.candidate_digest === evidence.candidate_digest &&
        certificate.task_digest === evidence.task_digest &&
        certificate.policy_digest === task.policy_digest &&
        certificate.issue === task.issue.number &&
        repoKey(certificate.repository) === repoKey(task.repository);
      if (!same) problems.push('the certificate is about something else');
      else if (certificate.evidence_digest !== (await digestOf(bundle)))
        problems.push('the file was changed after the board signed the certificate');
    }
  }
  // Without a trusted source the setups in use are taken as given, and the caller says so.
  recipes ??= namedRecipes(opened);

  // A look at a pull request of somebody else is no evidence for a change of ours.
  const gate = task.pull_request ? null : decideAgain(evidence, opened, recipes);
  if (!gate) {
    const authors = authorsIn(opened).length;
    problems.push(`there must be exactly one statement by the author of the change, found ${authors}`);
    return { problems, gate, only_in_file: [], unknown_fields, opened, certificate: certified };
  }
  problems.push(...contradicted(gate, evidence.gate, opened));
  const only_in_file = onlyInFile(gate.checks, evidence.gate.checks);
  return { problems, gate, only_in_file, unknown_fields, opened, certificate: certified };
}
