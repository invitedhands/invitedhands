import { type Evidence, type GateCheck, SaidSchema, sentenceOf, stopsChange } from '@invitedhands/protocol';
import { type CheckReport, digestOf, openCheckReport } from '@invitedhands/protocol/certificate';
import { z } from 'zod';
import { AnswerSchema, asideIn, type CheckAsks, evidenceIn, InvalidAnswer, type Pull } from './check-asks.ts';
import { contentProblems, sameCommit, sameContent } from './check-content.ts';
import {
  ABOUT_OTHER,
  CheckError,
  DOES_NOT_FIT,
  LOOK_YOURSELF,
  misfit,
  OTHER_RULES,
  type PullCheckResult,
  result,
  SIMULATION,
} from './check-result.ts';
import { type Confirmation, NONE_OWN } from './confirm.ts';
import { checksAgain } from './evidence.ts';
import { ONLY_IN_FILE } from './file-checks.ts';
import { whatTheySaid, whoElse } from './report-words.ts';

/** A pull request without a code: did a maintainer ask for a check of it, and is there an answer? */

const OTHER_CONTENT = misfit('the pull request holds something else than what was reviewed');
const OWN_REVIEW = misfit('the account that opened it is one of those that reviewed it');

/** Says no more than what happened: a project can leave the tests to itself, and an objection can be set aside. */
const checkedSummary = (
  tested: boolean,
  aside: boolean,
  by: Pick<Confirmation, 'own' | 'chosen'>,
): string => {
  const { own } = by;
  const who = whoElse(by) ?? 'Independent accounts';
  return `Checked. ${who} reviewed exactly this commit${tested ? ' and ran the tests' : ''}, and ${
    aside ? 'no objection stands' : 'nobody objected'
  }.${tested ? '' : own.accounts.length > 0 ? ' Nobody ran any tests.' : ' None of them ran any tests.'}`;
};

/** Why nobody could check a pull request. It is not signed, so nothing but our own sentence for it is shown. */
const RefusalSchema = z.object({ error: SaidSchema });

/** Such a pull request claims nothing, so it does not fail because our service is down or answers nonsense. */
export const findReport = (asks: CheckAsks, pull: Pull): Promise<PullCheckResult> =>
  readReport(asks, pull).catch((error: unknown) =>
    notKnown(error instanceof InvalidAnswer ? 'unknown' : 'no_code', error, pull),
  );

function notKnown(status: 'unknown' | 'no_code', error: unknown, pull: Pull): PullCheckResult {
  const reason = error instanceof CheckError ? error.message : 'its answer could not be read';
  return result(status, [`whether somebody checked it is not known: ${reason}`], pull.head.sha);
}

async function readReport(asks: CheckAsks, pull: Pull): Promise<PullCheckResult> {
  const { owner, name, number } = asks.target;
  const head = pull.head.sha;
  const answer = await asks.board(`/v1/checks/${owner}/${name}/${number}/${head}`);
  if (answer.status === 404 || answer.status === 410) {
    // Without the reason a maintainer who asked for a check would wait for one that cannot come.
    const refusal = RefusalSchema.safeParse(answer.body);
    return result('no_code', refusal.success ? [sentenceOf(refusal.data.error)] : [], head);
  }
  if (answer.status !== 200) throw new CheckError(`the noticeboard answered ${answer.status}`);
  const report = await openReport(asks, answer.body, head);
  // Whoever opened the pull request can change the branch that it goes into. That takes no objection away.
  const elsewhere =
    report.base_branch === pull.base.ref
      ? []
      : [`it was checked for the branch ${report.base_branch}, not for ${pull.base.ref}`];
  // With a signed report there is something to check. When GitHub then fails, that is no "nobody checked it".
  if (report.result !== 'objections')
    return elsewhere.length > 0
      ? result('no_code', elsewhere, head)
      : judgeReport(asks, pull, report, answer.body).catch((error: unknown) =>
          notKnown('unknown', error, pull),
        );
  // The signature says that somebody objected. When the reasons cannot be read, that still stands.
  return judgeReport(asks, pull, report, answer.body, elsewhere).catch((error: unknown) => {
    const why = error instanceof CheckError ? error.message : 'the answer could not be read';
    return result('objections', [...elsewhere, `the reasons could not be shown: ${why}`], head, { report });
  });
}

/** What the reviews behind a signed report say, and who GitHub shows to have made them. */
async function judgeReport(
  asks: CheckAsks,
  pull: Pull,
  report: CheckReport,
  body: unknown,
  elsewhere: string[] = [],
): Promise<PullCheckResult> {
  const head = pull.head.sha;
  const { certificate: _, ...bundle } = AnswerSchema.parse(body);
  if (report.evidence_digest !== (await digestOf(bundle).catch(() => null)))
    throw new InvalidAnswer(NOT_VALID);
  const evidence = evidenceIn(body);
  const { checks, only_in_file, opened } = await checksAgain(evidence);
  const said = (wanted: (check: GateCheck) => boolean): string[] => [
    ...checks.filter(wanted).map(({ detail }) => detail),
    ...only_in_file.filter(wanted).map(({ detail }) => `${ONLY_IN_FILE}: ${detail}`),
  ];
  const aside = asideIn(bundle);
  const who = asks.isSimulation(evidence) ? null : await whoReviewed(asks, pull, report, evidence);
  const passed = checks.some(({ id, status }) => id === 'test_results' && status === 'pass');
  const words = whatTheySaid(evidence, opened, passed);
  const { summary: against, objections, remarks, done } = words;
  const saysTheFirstLine = ({ id }: GateCheck): boolean => id === 'own_checks' && words.only_project;
  const notes = [...aside, ...said((check) => check.status === 'note' && !saysTheFirstLine(check))];
  const shown = { signers: who ? who.signers : SIMULATION, reported: who?.reported ?? null, remarks };

  // Reviews of another commit or branch are no reasons here. They end below, like any that do not fit.
  if (report.result === 'objections' && sameCommit(report, evidence)) {
    const unsure = who?.result === 'objections' && who.signers ? [] : (who?.problems ?? []);
    // A review that did not agree is missing in our rules as well. That says nothing new next to its reasons.
    const others = said((check) =>
      against === null ? stopsChange(check) : check.status === 'fail' && check.id !== 'no_objection',
    );
    return result('objections', [...elsewhere, ...others], head, {
      ...{ report, notes: [...notes, ...unsure], ...shown, objections, done },
      ...(against === null ? {} : { summary: against }),
    });
  }
  if (who && who.result !== 'confirmed') {
    const why =
      who.result === 'unconfirmed'
        ? (who.summary ??
          'There is a report, but GitHub does not show who made it, which can happen when somebody leaves. Ask for a new check, or read the change yourself.')
        : `There is a report. ${DOES_NOT_FIT}`;
    return result('no_code', [], head, { notes: who.problems, summary: why });
  }
  // Rules that change after the merge say nothing about what was looked at before it.
  if (who && !pull.merged && !(await asks.followsRulesOfNow(evidence.task)))
    return result('no_code', [], head, {
      notes: [OTHER_RULES],
      summary: `There is a report, but it does not count. ${LOOK_YOURSELF}`,
    });
  const by = who ?? { own: NONE_OWN };
  const summary = `${checkedSummary(who ? who.tested : passed, aside.length > 0, by)}${who?.twice ?? ''}`;
  return result('checked', [], head, { report, notes, ...shown, summary });
}

const NOT_VALID = 'the noticeboard sent a report that is not valid for this commit';

/** The signed report, when it is about exactly this commit. */
async function openReport(asks: CheckAsks, body: unknown, head: string): Promise<CheckReport> {
  const { owner, name, number } = asks.target;
  const report = await asks.signedForm(body, openCheckReport);
  const about = report && `${report.repository.owner}/${report.repository.name}`.toLowerCase();
  if (
    !report ||
    about !== `${owner}/${name}`.toLowerCase() ||
    report.pull_request !== number ||
    report.head_commit !== head
  )
    throw new CheckError(NOT_VALID);
  return report;
}

/** Compares what was reviewed with the pull request before GitHub is asked about the accounts. */
async function whoReviewed(
  asks: CheckAsks,
  pull: Pull,
  report: CheckReport,
  evidence: Evidence,
): Promise<Confirmation> {
  const { user, base, merged } = pull;
  const head = pull.head.sha;
  if (!sameCommit(report, evidence)) return ABOUT_OTHER;
  const [compared, now, before] = await Promise.all([
    // Once it is merged, the branch holds all of it and nothing is left to compare with. The commit that the
    // service names is no replacement, because it could leave out the first commits.
    asks.compare(merged ? base.sha : base.ref, head),
    asks.treeAt(head),
    asks.treeAt(report.merge_base),
  ]);
  const same =
    sameContent(report, evidence, compared) &&
    contentProblems(evidence.changeset.files, now, before).length === 0;
  if (!same) return OTHER_CONTENT;
  const who = await asks.confirm(evidence, pull);
  // Somebody of the project may do that when no volunteer came, and then the report says so.
  const reviewed = evidence.attestations.some(
    ({ proof }) => proof && proof.account === user?.id && !who.own.accounts.includes(proof.account),
  );
  return reviewed && who.result === 'confirmed' ? OWN_REVIEW : who;
}
