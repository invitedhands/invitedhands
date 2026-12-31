import {
  candidateDigest,
  digestOf,
  type Evidence,
  isSerious,
  openAttestation,
  openPlanReport,
  type Plan,
  type PlanReport,
  planDigest,
  planOf,
  type RepoRef,
  repoKey,
  taskDigest,
} from '@invitedhands/protocol';
import { BoardError } from '../client.ts';
import { knownTrust } from '../commands/check.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { safe } from '../terminal.ts';

/** The split that volunteers suggest, checked with nothing but signatures before anybody reads it. */

export interface SuggestedPlan {
  plan: Plan;
  /** Who wrote and who read it, in our own words. */
  about: string[];
  /** Written by strangers or their agents, the serious ones first. */
  objections: string[];
}

export type PlanState =
  { kind: 'ready'; suggested: SuggestedPlan } | { kind: 'waiting' | 'in_work' | 'nobody' };

/** Why it does not count, or what is in it. */
async function openPlan(
  evidence: Evidence,
  { repo, issue, keys }: { repo: RepoRef; issue: number; keys: readonly string[] },
): Promise<{ plan: Plan; report: PlanReport; objections: string[] } | string> {
  let report: PlanReport | null = null;
  for (const key of keys) report ??= await openPlanReport(evidence.certificate, key);
  if (!report) return 'the signature is not by this board';
  if (repoKey(report.repository) !== repoKey(repo) || report.issue !== issue)
    return 'it is about another issue';
  const { certificate: _, ...bundle } = evidence;
  const plan = planOf(evidence.changeset);
  const same =
    report.evidence_digest === (await digestOf(bundle)) &&
    report.task_digest === (await taskDigest(evidence.task)) &&
    report.candidate_digest === (await candidateDigest(evidence.changeset));
  if (!plan || !same || report.plan_digest !== (await planDigest(plan)))
    return 'it was changed after the board signed it';

  const rejected: string[] = [];
  const findings: { serious: boolean; text: string }[] = [];
  for (const item of evidence.attestations) {
    const statement = await openAttestation(item.envelope, item.public_key);
    // An older attempt may have been about another version of the plan.
    if (!statement || statement.candidate !== report.candidate_digest) continue;
    const { role, verdict, summary } = statement.predicate;
    // Nobody has to name a single problem to say no.
    if (role !== 'implementer' && verdict !== 'pass')
      rejected.push(
        `${item.owner} ${verdict === 'fail' ? 'rejects this plan' : 'comes to no clear result'}: ${safe(summary, 850)}`,
      );
    for (const finding of statement.predicate.findings)
      findings.push({
        serious: isSerious(finding),
        text: `${finding.severity}: ${safe(finding.summary, 900)}`,
      });
  }
  const serious = findings.filter((finding) => finding.serious);
  const others = findings.filter((finding) => !finding.serious);
  const objections = [...rejected, ...[...serious, ...others].map(({ text }) => text)];
  if (objections.length === 0 && report.result === 'objections')
    objections.push('The report says that somebody objected, and gives no reason.');
  return { plan, report, objections };
}

/** From the person, from the enrolment of this computer or from the program. Otherwise the board names its key itself. */
async function keysOf(
  ctx: Context,
  board: string,
  given: string | null,
): Promise<{ keys: readonly string[]; known: boolean }> {
  if (given !== null) return { keys: [given], known: true };
  const trust = (await knownTrust(ctx)).find((one) => one.board === board);
  if (trust) return { keys: [trust.board_key].flat(), known: true };
  return { keys: [(await ctx.client(board, null).info()).board_key], known: false };
}

export async function planFromVolunteers(
  ctx: Context,
  { repo, issue, board, key }: { repo: RepoRef; issue: number; board: string; key: string | null },
): Promise<PlanState> {
  let answer: Awaited<ReturnType<ReturnType<Context['client']>['plan']>>;
  try {
    answer = await ctx.client(board, null).plan(repo, issue);
  } catch (error) {
    if (error instanceof BoardError && error.status === 404) return { kind: 'nobody' };
    throw error;
  }
  if (answer.state !== 'ready') return { kind: answer.state };
  const trust = await keysOf(ctx, board, key);
  const opened = answer.evidence
    ? await openPlan(answer.evidence, { repo, issue, keys: trust.keys })
    : 'there is no plan in the answer';
  if (typeof opened === 'string')
    throw new CliError(
      EXIT.problem,
      `The answer of ${board} cannot be used: ${opened}. Nothing was done with it.`,
    );
  const { plan, report, objections } = opened;
  const readers = report.read_by.length === 0 ? 'Nobody read it yet' : `Read by ${report.read_by.join(', ')}`;
  return {
    kind: 'ready',
    suggested: {
      plan,
      about: [
        ...(answer.outdated
          ? [
              `#${issue} was changed after this plan was written. Check whether the parts still fit. For a new plan, take the label off the issue and put it on again.`,
            ]
          : []),
        `Suggested by ${report.written_by}. ${readers}. They used their own AI for that.`,
        trust.known
          ? `The signature of ${board} is right.`
          : `The signature fits the key that ${board} names itself, so this only says that nothing changed on the way.`,
      ],
      objections,
    },
  };
}
