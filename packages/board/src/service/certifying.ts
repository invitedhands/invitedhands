import {
  accountsNote,
  type Certificate,
  type CheckReport,
  type CountedAttestation,
  canonicalJson,
  type DeviceKey,
  type Envelope,
  type Evidence,
  endsInReport,
  type GateCheck,
  objection,
  openCertificate,
  outvoted,
  type PlanReport,
  planDigest,
  planOf,
  setAside,
  sha256,
  signCertificate,
  signCheckReport,
  signPlanReport,
  URI,
  waitedNote,
} from '@invitedhands/protocol';
import { HOUR, LIMITS } from '../limits.ts';
import { fullHour } from '../results.ts';
import { earlierIn, type Reviewed } from '../rounds.ts';
import { type Assigned, type Decision, type Familiar, type Material, writersOf } from '../rows.ts';
import type { Board } from './board.ts';
import { applyRules, type Judgement, leftObjections } from './deciding.ts';
import { finishedLeaf } from './recording.ts';

/** The public evidence of a decision, and what the board signs about it. */

export async function certify(
  board: Board,
  material: Material,
  judgement: Judgement,
  freshness: GateCheck[],
): Promise<NonNullable<Decision['evidence']>> {
  const { task, changeset, opened, unreadable, gate: decided } = judgement;
  const said = saidTime(board.now(), opened);
  // Anyone can repeat the gate over the statements in the bundle. The format cannot mark one as revoked or set aside,
  // and nobody can take a word out of a signed one. So all of these are left out, like the ones whose author has left. The
  // published gate result is about the rest, and a note says when an objection was among them.
  const standing = opened.filter((item) => !item.by.revoked && !item.aside);
  const shown = standing.filter((item) => !item.hidden);
  const isWhole = shown.length === opened.length && leftObjections(material).length === 0;
  const gate = isWhole ? decided : applyRules(board, material, task, changeset, shown, []);
  const result =
    standing.length === opened.length ? decided : applyRules(board, material, task, changeset, standing);
  // Stored documents are canonical already, so the bundle is put together from text.
  const parts: Record<string, string> = {
    schema: '"urn:invitedhands:evidence:v1"',
    task: material.envelope,
    task_digest: canonicalJson(material.task.task_digest),
    candidate_digest: canonicalJson(material.task.candidate_digest),
    changeset: material.changeset!,
    gate: canonicalJson({
      decision: gate.decision,
      simulated: gate.simulated,
      checks: gate.checks,
      residual_findings: gate.residual_findings,
      checklist: gate.checklist,
    }),
    attestations: statementsText(material, shown),
    freshness: canonicalJson([
      ...freshness,
      ...aside(material, opened),
      ...waited(material, opened),
      ...accounts(material),
      ...unanswered(material),
      assignment(material),
      ...hiddenOnes(standing.length - shown.length),
      ...(unreadable.length > 0 ? [unreadableCheck(unreadable, 'pass')] : []),
    ]),
    decided_at: String(said),
    ...earlierText(material, opened),
  };
  const digest = await sha256(canonicalObject(parts));
  const signed = await signedResult(board, material, judgement, result, digest, said);
  return {
    digest,
    body: canonicalObject({ ...parts, certificate: signed }),
    // Before the release only the author may see it. A public code would let them open a pull request alone, past the
    // weekly limit or in spite of preview mode, that every checker calls genuine. Nobody trusts the key of a
    // simulated board. A report is found by its issue or pull request. As a code it would look like our own work.
    open: !endsInReport(task.type) && board.config.simulated,
    // A report is public at once, and a change as soon as it may go to the maintainer.
    leaf: endsInReport(task.type) && !gate.simulated ? await finishedLeaf(board, digest) : null,
  };
}

/** Also those that count for nothing by themselves, see `aside`. The implementer's own statement is no review. */
export const allReviews = (opened: Judgement['opened']): Reviewed[] =>
  opened
    .filter(({ assigned_role, by }) => !by.revoked && assigned_role !== 'implementer')
    .map(({ person, assigned_role: role, predicate }) => ({ person, role, predicate }));

/** What counts of the reviews. */
export const countedReviews = (opened: Judgement['opened']): Reviewed[] =>
  allReviews(opened.filter((item) => !item.aside));

/** What everybody can read about the versions before this one, or nothing. */
export const earlierOf = ({ rounds, writers }: Material, opened: Judgement['opened']): Evidence['earlier'] =>
  earlierIn(rounds, countedReviews(opened), writers);

function earlierText(material: Material, opened: Judgement['opened']): Record<string, string> {
  const earlier = earlierOf(material, opened);
  return earlier ? { earlier: canonicalJson(earlier) } : {};
}

/** The signed statements that everybody may read, with what is needed to check them. */
function statementsText({ attestations }: Material, shown: readonly CountedAttestation[]): string {
  const visible = new Set(shown.map(({ predicate }) => predicate.lease_id));
  const texts = attestations
    .filter((item) => visible.has(item.lease_id))
    .map(({ role, envelope, by, proof, public_key }) =>
      canonicalObject({
        assigned_role: canonicalJson(role),
        envelope,
        owner: canonicalJson(by.owner),
        ...(proof && { proof: canonicalJson(proof) }),
        public_key: canonicalJson(public_key),
        standing: canonicalJson(by.standing),
      }),
    );
  return `[${texts.join(',')}]`;
}

const hiddenOnes = (count: number): GateCheck[] =>
  count === 0
    ? []
    : [
        {
          id: 'private_objections',
          status: 'note',
          detail: `${count} not shown here, because it may be about code that is merged already; only the maintainer can read it`,
        },
      ];

/** What the board signs: a report about a plan or a pull request, or the certificate of a change. */
async function signedResult(
  board: Board,
  material: Material,
  judgement: Judgement,
  /** With the objections that nobody but the maintainer can read. */
  gate: Judgement['gate'],
  digest: string,
  said: number,
): Promise<string> {
  const { key, approved_recipes } = board.config;
  const { type, pull_request } = judgement.task;
  if (type === 'plan')
    return canonicalJson(
      await signPlanReport(key, await planReport(material, { ...judgement, gate }, digest, said)),
    );
  if (pull_request)
    return canonicalJson(await signCheckReport(key, checkReport(material, judgement, digest, said)));
  return canonicalJson(
    await signCertificate(key, certificate(material, judgement, digest, said, approved_recipes)),
  );
}

function certificate(
  { task: row, implementer_login }: Material,
  { task, changeset, opened }: Judgement,
  evidence: string,
  now: number,
  approved: readonly string[],
): Certificate {
  const own = opened.find((item) => item.assigned_role === 'implementer')!.predicate.recipe_digest!;
  const used = new Set(opened.flatMap(({ predicate }) => predicate.recipe_digest ?? []));
  const others = [...used].filter((recipe) => recipe !== own && approved.includes(recipe));
  return {
    schema: URI.certificate,
    repository: { owner: task.repository.owner, name: task.repository.name },
    issue: task.issue.number,
    submitter_login: implementer_login!,
    base_branch: task.baseline.branch,
    baseline_commit: task.baseline.commit,
    candidate_digest: row.candidate_digest!,
    task_digest: row.task_digest,
    policy_digest: task.policy_digest,
    evidence_digest: evidence,
    recipe_digest: own,
    ...(others.length > 0 ? { other_recipes: others } : {}),
    files: changeset.files.map(({ path, op, after }) => ({ path, op, after })),
    issued_at: now,
  };
}

/**
 * The evidence has names in it, and nobody has to know when exactly somebody's computer was on. When a statement names a
 * later minute itself, that one counts: otherwise whoever applies the rules again would find it to be from the future.
 */
function saidTime(now: number, opened: Judgement['opened']): number {
  const finished = opened.map(({ predicate }) => predicate.finished_at);
  return Math.min(now, Math.max(fullHour(now), ...finished));
}

function checkReport(
  { task: row }: Material,
  { task, gate }: Judgement,
  evidence: string,
  now: number,
): CheckReport {
  return {
    schema: URI.check,
    repository: { owner: task.repository.owner, name: task.repository.name },
    pull_request: task.issue.number,
    head_commit: task.pull_request!.head_commit,
    base_branch: task.baseline.branch,
    merge_base: task.baseline.commit,
    result: gate.decision === 'qualified' ? 'no_objection' : 'objections',
    candidate_digest: row.candidate_digest!,
    task_digest: row.task_digest,
    policy_digest: task.policy_digest,
    evidence_digest: evidence,
    issued_at: now,
  };
}

async function planReport(
  { task: row, implementer_login }: Material,
  { task, changeset, gate, opened }: Judgement,
  evidence: string,
  now: number,
): Promise<PlanReport> {
  const readers = opened.filter((item) => item.assigned_role !== 'implementer' && !item.by.revoked);
  return {
    schema: URI.planReport,
    repository: { owner: task.repository.owner, name: task.repository.name },
    issue: task.issue.number,
    issue_digest: task.issue.content_digest,
    baseline_commit: task.baseline.commit,
    result: gate.decision === 'qualified' ? 'no_objection' : 'objections',
    written_by: implementer_login!,
    read_by: [...new Set(readers.map((item) => item.by.owner))].slice(0, 10),
    plan_digest: await planDigest(planOf(changeset)!),
    candidate_digest: row.candidate_digest!,
    task_digest: row.task_digest,
    policy_digest: task.policy_digest,
    evidence_digest: evidence,
    issued_at: now,
  };
}

/**
 * The same evidence with a certificate that names whoever may open the pull request now. `body` is null when it does
 * already. The writer is not named, see `opened_by`. The fingerprint of the evidence stays, because it leaves the
 * certificate out. Null when the certificate is not signed with our present key: then nobody puts a new name into it.
 */
export async function openedBy(
  key: DeviceKey,
  body: string,
  opener: Certificate['opened_by'] | null,
): Promise<{ body: string | null } | null> {
  const evidence = JSON.parse(body) as { certificate: Envelope };
  const signed = await openCertificate(evidence.certificate, key.publicKey);
  if (!signed) return null;
  const { opened_by, ...certificate } = signed;
  if (opened_by?.account === opener?.account && opened_by?.login === opener?.login) return { body: null };
  const next = { ...certificate, ...(opener && { opened_by: opener }) };
  return { body: canonicalJson({ ...evidence, certificate: await signCertificate(key, next) }) };
}

/** Joins canonical values into a canonical object. */
function canonicalObject(parts: Record<string, string>): string {
  return `{${Object.keys(parts)
    .sort()
    .map((key) => `"${key}":${parts[key]}`)
    .join(',')}}`;
}

/** Notes about objections that do not count: their author was blocked, left, or is new and nobody known agreed. */
export function aside({ task, attestations }: Material, opened: Judgement['opened']): GateCheck[] {
  const without = opened.filter((item) => item.aside && !item.by.revoked);
  // Somebody of the project decided it. The maintainer reads that, because nobody from outside did.
  const own = attestations.find(
    ({ role, assigned, fills, objects, by }) =>
      assigned === 'own' &&
      fills &&
      !objects &&
      !by.revoked &&
      without.some(({ assigned_role }) => assigned_role === role),
  );
  return [
    ...setAside({
      blocked: opened.filter((item) => item.by.revoked && objection(item.predicate)).length,
      left: task.set_aside,
    }),
    ...outvoted(without.length, own?.by.owner ?? null),
  ];
}

/** For how long volunteers could have come before somebody of the project did it. Nothing when only volunteers checked. */
export function waited(
  { attestations, open_since, gave_back }: Material,
  opened: Judgement['opened'],
): GateCheck[] {
  const own = new Set(attestations.filter(({ assigned }) => assigned === 'own').map((one) => one.lease_id));
  const began = opened
    .filter(({ predicate }) => own.has(predicate.lease_id))
    .map(({ predicate }) => predicate.started_at);
  if (began.length === 0) return [];
  const hours = Math.floor((Math.min(...began) - open_since) / HOUR);
  return [waitedNote({ hours: Math.min(999, Math.max(0, hours)), came: Math.min(999, gave_back) })];
}

/**
 * How well we know the accounts behind this, for the maintainer. As it was when they got their jobs, so it is the same
 * whenever somebody asks. Nothing in a simulation, where nobody has an account.
 */
function accounts({ task, implementer, writers, attestations }: Material): GateCheck[] {
  if (attestations.some(({ by }) => !by.revoked && by.standing === 'simulated')) return [];
  const all = new Map(
    attestations
      .filter(({ role, fills, by }) => role !== 'implementer' && fills && !by.revoked)
      .map(({ by, familiar }) => [by.owner, familiar]),
  );
  for (const { owner, part, familiar } of writers) if (part) all.set(owner, familiar);
  // Whoever made a pull request outside did not work on it here.
  const own = writersOf(task).findLast(({ owner }) => owner === task.implementer_owner);
  if (implementer) all.set(implementer.owner, own?.familiar ?? task.author_is);
  const count = (what: Familiar): number => [...all.values()].filter((one) => one === what).length;
  return all.size === 0
    ? []
    : [accountsNote({ known: count('known'), own: count('own'), fresh: count('new') })];
}

/** A change can be written so that nobody who is careful comes to an end. One or two are nothing special. */
export const unanswered = ({ task }: Material): GateCheck[] =>
  task.unanswered < LIMITS.unansweredReviews
    ? []
    : [
        {
          id: 'unanswered_reviews',
          status: 'note',
          detail: `${task.unanswered} reviews of this change were begun and ended without an answer. That can be chance, or something in it stops reviewers`,
        },
      ];

/** Says plainly how the reviewers of a result came to it. One who could choose it may be a friend of the author. */
function assignment({ attestations }: Material): GateCheck {
  const reviewers = attestations.flatMap(({ by, fills, assigned }) =>
    assigned && fills && !by.revoked ? [assigned] : [],
  );
  const count = (how: Assigned): number => reviewers.filter((one) => one === how).length;
  const parts = [`${count('chance')} of ${reviewers.length} reviews were assigned by chance`];
  if (count('named') > 0) parts.push(`${count('named')} went to somebody the maintainer named`);
  if (count('steps_in') > 0)
    parts.push(`${count('steps_in')} went to the project itself, because nobody else took it for two days`);
  if (count('own') > 0)
    parts.push(`${count('own')} were made by the project itself, because no volunteer took them`);
  // More than one is possible only because their seats stayed empty for that long.
  if (count('chosen') === 1)
    parts.push('1 went to somebody who could count on it, because fewer than three people could have it');
  if (count('chosen') > 1)
    parts.push(
      `${count('chosen')} went to people who could count on it, because fewer than three could have it, all but at most one of them after two days`,
    );
  if (count('again') > 0)
    parts.push(
      `${count('again')} to somebody who reviewed this author in the last 30 days, after two days without anybody else`,
    );
  if (count('few') > 0) parts.push(`${count('few')} while too few projects take part for that`);
  const detail =
    reviewers.length > 0 && count('few') === reviewers.length
      ? 'too few projects take part for assignment by chance'
      : parts.join(', ');
  return { id: 'assignment', status: 'pass', detail };
}

export function unreadableCheck(items: Material['attestations'], status: 'pass' | 'fail'): GateCheck {
  const objections = items.filter((item) => item.objects).length;
  const what = `${items.length} signed ${items.length === 1 ? 'statement' : 'statements'} (${items.map(({ role }) => role).join(', ')}) could not be read any more after an update of this server`;
  return {
    id: 'readable_statements',
    status,
    detail:
      status === 'pass'
        ? `${what}, and somebody else did the same review again`
        : `${what}${objections > 0 ? `, ${objections} of them an objection` : ''}, so the work has to start over`,
  };
}
