import {
  type Changeset,
  changesetStats,
  type Finding,
  type Predicate,
  planIssues,
  planOf,
  renderDiff,
  type Work,
} from '@invitedhands/protocol';
import { fullText, plural, safe } from '../terminal.ts';
import type { Said } from './private.ts';

/** What a person reads about a result before it leaves this computer. */

function describeChecklist({ checklist }: Predicate): string[] {
  if (!checklist) return [];
  const hold = checklist.filter(({ holds }) => holds === 'yes').length;
  return [
    `  Checklist of the maintainer: ${hold} of ${plural(checklist.length, 'point')} hold`,
    // Everything that somebody wrote is sent, so it is shown, also next to a yes.
    ...checklist.flatMap(({ holds, note }, index) =>
      holds === 'yes' && note.trim() === ''
        ? []
        : [`    Point ${index + 1} ${POINT[holds]}: ${safe(note, 300)}`],
    ),
  ];
}
/** What an answer to a point on the checklist means. */
export const POINT = { yes: 'holds', no: 'does not hold', not_applicable: 'does not apply' } as const;

/** Only after the last part of large work, when somebody looked at all parts together. */
const describeUnread = ({ unread = [] }: Predicate): string[] =>
  unread.length === 0
    ? []
    : ['  Files that were not read:', ...unread.map((path) => `    ${safe(path, 240)}`)];

const describeActivity = ({ activity }: Predicate): string[] =>
  activity
    ? [
        `  How it worked, as this program counted: it saw ${activity.shown.parts} of ${plural(activity.shown.of, 'part')} of the job, opened ${plural(activity.files_opened, 'other file')}, searched ${plural(activity.searches, 'time')}, and had to correct its answer ${plural(activity.sent_back, 'time')}`,
        `  Fingerprint of the log of this job, which stays on this computer: ${activity.log}`,
      ]
    : [];

export const VERDICT: Record<Predicate['verdict'], string> = {
  pass: 'no objection',
  fail: 'found a problem',
  inconclusive: 'no clear result',
};

export const findingLine = (item: Finding): string =>
  `    ${item.severity}: ${safe(item.summary, 600)}${item.path ? ` (${safe(item.path, 240)}${item.line ? `, line ${item.line}` : ''})` : ''}`;

/** Such a hole is open today, so it is kept apart from the result, which everybody can read later. */
export const describeAside = (aside: Finding[]): string[] =>
  aside.length === 0
    ? []
    : [
        '  Only for the maintainers, about code that was there before. It never becomes public:',
        ...aside.map(findingLine),
      ];

export function describeResult(predicate: Predicate): string[] {
  const { agent, findings, test_run: run } = predicate;
  return [
    `  Verdict: ${VERDICT[predicate.verdict]}`,
    ...(predicate.issue_reproduced === 'not_applicable'
      ? []
      : [`  Issue reproduced: ${predicate.issue_reproduced.replaceAll('_', ' ')}`]),
    '  Summary:',
    fullText(predicate.summary, '    | '),
    `  Findings: ${findings.length === 0 ? 'none' : ''}`.trimEnd(),
    ...findings.map(findingLine),
    ...describeChecklist(predicate),
    ...describeUnread(predicate),
    ...(run
      ? [
          `  Tests (${run.profile}, ${run.sandbox.kind}, ${run.sandbox.strength.replaceAll('_', ' ')}): ${run.candidate.passed} passed, ${run.candidate.failed} failed, ${run.candidate.skipped} skipped`,
          ...(run.commands ?? []).map(
            ({ run: command, candidate }) =>
              `    ${{ pass: 'works', fail: 'fails', timeout: 'took too long' }[candidate]}: ${safe(command, 500)}`,
          ),
        ]
      : []),
    // Tests are run by this program alone.
    agent.adapter === 'none'
      ? '  Done by: this program, without an AI'
      : `  Done by: an assistant, ${safe(agent.adapter, 60)} ${safe(agent.adapter_version, 60)}, model ${safe(agent.model || 'unknown', 120)} (as the assistant reports it)`,
    ...describeActivity(predicate),
    ...(predicate.account === undefined
      ? []
      : [`  Signed for the account with the number ${predicate.account} at GitHub`]),
    ...(predicate.mode === 'simulated'
      ? ['  This is simulated work. It never counts and never becomes a pull request.']
      : []),
  ];
}

/** A plan is read as the issues that it would become, because nobody can judge it as a changed file. */
export function describeChange({ task }: Work, changeset: Changeset): string[] {
  const plan = task.type === 'plan' ? planOf(changeset) : null;
  if (!plan) return ['  The change:', fullText(renderDiff(changeset), '    ')];
  const issues = planIssues(plan, { parent: task.issue.number, by_volunteers: true }) ?? [];
  return [
    `  The suggested split into ${plural(plan.parts.length, 'part')}:`,
    fullText(plan.goal, '    | '),
    fullText(plan.summary, '    | '),
    ...issues.flatMap(({ part, title, body }, index) => [
      '',
      `  Part ${index + 1}${part.by === 'maintainer' ? ', for the maintainer' : ''}:`,
      fullText(title, '    | '),
      '    |',
      fullText(body, '    | '),
    ]),
  ];
}

/** In our own words, because what the assistant wrote is on the next page. */
export function resultInARow(
  { task }: Work,
  changeset: Changeset | null,
  { predicate, aside }: Said,
): string {
  const { verdict, findings, test_run: run } = predicate;
  if (changeset) {
    const { files, lines } = changesetStats(changeset);
    return task.type === 'plan'
      ? 'Your assistant suggested how to split the work.'
      : `The change: ${plural(files, 'file')}, ${plural(lines, 'line')}. ${run ? 'Its tests ran here.' : 'No tests were run here.'}`;
  }
  const notes =
    aside.length > 0
      ? ` ${aside.length === 1 ? 'One note goes' : `${aside.length} notes go`} only to the maintainer.`
      : '';
  return `Your assistant says: ${VERDICT[verdict]}, ${findings.length === 0 ? 'no findings' : plural(findings.length, 'finding')}.${notes}`;
}

/** For an author who runs no tests although the project has some. Somebody has to, and it says who. */
export function notTested({ task: { policy, type } }: Work, { test_run: run }: Predicate): string[] {
  const { test_profile: profile, require_independent_test_run: byVolunteer } = policy.quality;
  if (run || type === 'plan' || profile === 'docs-only') return [];
  return [
    `  No tests were run on this computer. ${byVolunteer ? 'Somebody else runs them first, and the reviews start after they passed.' : 'The project runs its own tests on the pull request.'}`,
  ];
}

/** For the list of jobs, where it stands after "sent:". */
export function described({ task }: Work, changeset: Changeset | null, { verdict }: Predicate): string {
  if (!changeset) return VERDICT[verdict];
  return task.type === 'plan' ? 'a suggested split into parts' : 'a change';
}
