import type { Evidence } from './api/evidence.ts';
import { assistantName, modelName, UNKNOWN_ASSISTANT } from './assistant-name.ts';
import { bySeverity, type CommandResult, type Predicate, type TestRun } from './attestation.ts';
import { type Changeset, changesetStats } from './changeset.ts';
import { CODE_LABEL, EVIDENCE_LABEL } from './code-in-text.ts';
import { AI_TITLE, PRODUCT } from './constants.ts';
import { aboutAccounts, setAsideIn } from './freshness.ts';
import type { GateResult } from './gate.ts';
import { aboutOwnChecks, ownPeople, reviewedAndLast, whyOwnChecks } from './own-checks.ts';
import { type Policy, untested } from './policy.ts';
import { CRA_STATEMENTS, statementsOf } from './statements.ts';
import type { GateCheck } from './static-checks.ts';
import { endsInReport, type TaskEnvelope } from './task.ts';
import { inertText, inertTitle } from './text.ts';

/** What a maintainer reads at the top of a pull request. Every sentence in it is ours, except what stands in a code span. */

export interface PullRequestFacts {
  task: TaskEnvelope;
  changeset: Changeset;
  gate: GateResult;
  implementer_summary: string;
  /** Whose account and which AI wrote the change. */
  author: { owner: string; agent: Pick<Predicate['agent'], 'adapter' | 'model'> };
  /** The account that opens the pull request, when it is not the one that wrote the change. */
  opener?: string;
  candidate_digest: string;
  test_run: TestRun | null;
  evidence_url: string;
  /** Of the evidence without its certificate. In the project of the maintainer nobody can swap it later. */
  evidence_digest: string;
  /** The list with this name in the evidence. */
  freshness: readonly Pick<GateCheck, 'id' | 'detail'>[];
  /** The list with this name in the evidence, when the change went back before. */
  earlier?: Evidence['earlier'];
  /** See `madeWithoutWords`. */
  without_words?: string | null;
  /** True only when a person submits the change and made the statement. Otherwise it says that nobody read it. */
  sponsored?: boolean;
  /** For one part of a goal: no other part is left that could bring the review of all parts together. */
  no_part_left?: boolean;
  /** Sentences the project asked for and the person who submits confirmed, word for word. */
  confirmed?: readonly string[];
  /** The last line, if another contribution format asks for one. Other tools read it, so it must arrive unchanged. */
  source_marker?: string | null;
}

/** Has no character that starts a mention, a link or formatting, so it needs no cleaning. */
const MARKER = /^[a-z][a-z0-9 ._:/+=-]{0,199}$/i;

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The maintainer may choose the form. That AI made the change is always said first in the description. */
export function pullRequestTitle(task: TaskEnvelope): string {
  const own = endsInReport(task.type) ? undefined : task.policy.submission.titles?.[task.type];
  const form = (own ?? `${AI_TITLE}{title} (#{issue})`).replaceAll('{issue}', String(task.issue.number));
  const room = Math.max(20, 100 - (form.length - '{title}'.length));
  return form.replace('{title}', () => inertTitle(task.untrusted.title, room));
}

function outcome({ baseline, candidate }: CommandResult): string {
  if (candidate === 'pass') return baseline === 'pass' ? 'passed' : 'passed, and did not before the change';
  if (candidate === 'timeout') return 'did not finish';
  return baseline === 'fail' ? 'failed, as it did before the change' : 'failed';
}

/** What people of the project checked themselves. */
const ownChecks = ({ gate }: Pick<PullRequestFacts, 'gate'>) => gate.reviewers.filter(({ own }) => own);
const byVolunteers = ({ gate }: Pick<PullRequestFacts, 'gate'>) =>
  gate.reviewers.filter(({ own, named, role }) => !own && !named && role !== 'final');
/** Whom the maintainer named for the security review. If they wrote the change too, they are among `ownChecks`. */
const byNamed = ({ gate }: Pick<PullRequestFacts, 'gate'>) =>
  gate.reviewers.filter(({ own, named }) => named && !own);

/** Never reads as if strangers had checked it. Null when only volunteers did. */
function whatTheProjectDid(facts: PullRequestFacts): string | null {
  const { task, author, freshness, gate } = facts;
  const writers = (facts.earlier?.writers ?? []).map(({ owner }) => owner);
  const show = (name: string): string => inertText(name, 40);
  const own = ownChecks(facts);
  const about = aboutOwnChecks(own, author.owner, show, writers);
  if (about === null) return null;
  const listed = new Set(
    [...(task.policy.quality.trusted_reviewers ?? []), ...(task.policy.quality.security_reviewers ?? [])].map(
      (name) => name.toLowerCase(),
    ),
  );
  const early = own.every((entry) => entry.early);
  const stepped_in = early && own.some((entry) => listed.has(entry.owner.toLowerCase()));
  const why = whyOwnChecks(task.policy, freshness, byVolunteers(facts).length > 0, early, stepped_in);
  const twice = reviewedAndLast(gate.reviewers, show);
  const said = [
    ...(twice === null ? [] : [`${twice.charAt(0).toUpperCase()}${twice.slice(1)}.`]),
    // With a single check, that sentence says all of it.
    ...(twice !== null && own.length === 1 ? [] : [`${why} So ${about}.`]),
  ];
  return `**Checked by the project itself.** ${said.join(' ')}`;
}

/** Everybody who wrote a part of this version, and how often it went back. Null for a change that never did. */
function whatWasBefore({ earlier, author }: PullRequestFacts): string | null {
  if (!earlier) return null;
  const { versions } = earlier;
  const others = earlier.writers.filter(
    ({ owner, part }) => part && owner.toLowerCase() !== author.owner.toLowerCase(),
  );
  const names = inertText(others.map(({ owner }) => owner).join(', '), 400);
  const back =
    versions === 1 ? 'One version before this went back' : `${versions} versions before this went back`;
  const wrote =
    others.length === 0
      ? ''
      : ` ${others.length === 1 ? 'Another account' : `${others.length} other accounts`} wrote a part of it with AI: ${names}.`;
  return `${back} after reviews.${wrote}`;
}

/**
 * The words that writers and reviewers got in the name of the project. They can make a reviewer accept something, and
 * whoever has taken over an account there can say them, too. Null when nobody said anything.
 */
function whatTheProjectSaid({ earlier, without_words }: PullRequestFacts): string | null {
  const all = earlier?.said ?? [];
  if (all.length === 0) return null;
  const said = all.slice(-MAX_LISTED).map(({ by, words, tests }) => {
    const names = tests.length > 0 ? ` (${inertText(tests.join(', '), 300)})` : '';
    const what = words === null ? `the tests are right as they are${names}` : inertText(words, 300);
    return `${by === null ? 'an account that is gone' : inertText(by, 40)}: ${what}`;
  });
  const more = all.length > MAX_LISTED ? ` The evidence has ${all.length - MAX_LISTED} more.` : '';
  const unread = without_words ? ` ${without_words}` : '';
  return `**Said in the name of this project,** to everybody who worked on this: ${said.join('; ')}.${more}${unread} If one of these was not you, somebody else can answer for your project.`;
}

/** The first thing a maintainer reads: how much of this was AI, and whether any person has looked at it. */
function whoMadeIt(facts: PullRequestFacts): string {
  const { gate, sponsored, author, opener } = facts;
  const name = assistantName(author.agent);
  const opened =
    opener === undefined ? '' : `. The account ${inertText(opener, 40)} opened it and did not write it`;
  const wrote = `${name.startsWith(UNKNOWN_ASSISTANT) ? `An ${name}` : `\`${name}\``} wrote it for the account ${inertText(author.owner, 40)}${opened}`;
  if (sponsored)
    return `**AI wrote this change.** ${wrote}. I have read it, can explain it, and will answer review comments. Please read it before you merge.`;
  // Anybody can say that they read it. Here only the word of somebody counts whom the maintainer named, and the gate
  // gives this role to nobody else.
  const last = gate.reviewers.filter((entry) => entry.role === 'final');
  const names = (entries: typeof last): string =>
    inertText([...new Set(entries.map((entry) => entry.owner))].join(', '), 100);
  const people = last.filter((entry) => entry.performed_by === 'person');
  if (people.length > 0)
    return `**AI wrote this change.** ${wrote}. ${names(people)}, whom you named as a reviewer you trust, says that a person reviewed it. Please read it before you merge.`;
  const nobody = 'We asked no person to read it, so you may be the first. Please read it before you merge.';
  const named = byNamed(facts);
  const alone = ownChecks(facts).length === 0 && named.length === 0;
  const checked = alone
    ? 'the assistants of other volunteers checked it'
    : byVolunteers(facts).length > 0
      ? 'the assistants of other volunteers did some of the checks'
      : 'no volunteer checked it';
  const capital = `${checked.charAt(0).toUpperCase()}${checked.slice(1)}`;
  const chosen = [
    ...(named.length > 0 ? [`the security review was made for ${names(named)}, whom you named for it`] : []),
    ...(last.length > 0 ? [`the last check was made for ${names(last)}, whom you trust`] : []),
  ];
  if (chosen.length > 0)
    return `**AI did every step of this.** ${wrote}. ${[capital, ...chosen].join(chosen.length > 1 ? '; ' : ', and ')}. ${nobody}`;
  // Who opened it is a sentence of its own, so what comes after it is one, too.
  const and_checked = opener === undefined ? `, and ${checked}` : `. ${capital}`;
  return `**AI did every step of this.** ${wrote}${and_checked}. ${nobody}`;
}

/** The evidence has all of them. A description has to stay readable, and below the limit for its length. */
const MAX_LISTED = 10;

/** The maintainer's own commands and checklist, in the terms the maintainer used. */
type Answers = NonNullable<GateResult['checklist']>;

/** The answers to our questions about the law, one security review after the other. */
function lawAnswers({ gate, task }: Pick<PullRequestFacts, 'gate' | 'task'>): Answers {
  const own = task.policy.review_checklist?.security?.length ?? 0;
  const asked = statementsOf(task, 'security').length;
  // By their place and not by their words: a maintainer can have one of them on the own list as well.
  return (gate.checklist ?? [])
    .filter((entry) => entry.role === 'security')
    .filter((_, at) => at % asked >= own);
}
/** Only those of the first review stand in the text. */
const firstLawAnswers = (facts: PullRequestFacts): Answers =>
  lawAnswers(facts).slice(0, CRA_STATEMENTS.length);

/**
 * All of them with their reasons, folded up. The evidence is deleted one day and a pull request stays, so here they
 * can still be found when somebody asks how a change was checked.
 */
function lawDetails(facts: PullRequestFacts): string[] {
  const answers = firstLawAnswers(facts);
  if (answers.length === 0) return [];
  return [
    '',
    '<details><summary>The answers to the questions based on the EU Cyber Resilience Act</summary>',
    '',
    ...answers.map(
      ({ statement, holds, note }) =>
        `- **${holds === 'yes' ? 'Yes' : 'Does not apply'}:** ${statement}${note.trim() ? ` Note: ${inertText(note, 160)}` : ''}`,
    ),
    '',
    'This is what a review found in this change on that day. It is no promise by the person whose AI it was.',
    '',
    '</details>',
  ];
}

function ownStandards(facts: PullRequestFacts): string[] {
  const commands = facts.test_run?.commands ?? [];
  const lines = commands
    .slice(0, MAX_LISTED)
    .map((entry) => `- Your ${entry.kind} ${inertText(entry.run, 120)}: ${outcome(entry)}.`);
  if (commands.length > MAX_LISTED)
    lines.push(`- The evidence lists ${commands.length - MAX_LISTED} more commands.`);
  const all = lawAnswers(facts);
  const law = firstLawAnswers(facts);
  const answers = (facts.gate.checklist ?? []).filter((entry) => !all.includes(entry));
  if (law.length > 0) {
    const yes = law.filter((entry) => entry.holds === 'yes').length;
    const rest = law.length - yes;
    lines.push(
      `- Security questions based on the EU Cyber Resilience Act, in our words and only about this change: the security review answered yes to ${yes} of ${law.length}${rest > 0 ? ` and gave a reason why ${rest} ${rest === 1 ? 'does' : 'do'} not apply` : ''}. This is no statement that the project complies.`,
    );
  }
  if (answers.length === 0) return lines;
  const aside = answers.filter((entry) => entry.holds === 'not_applicable');
  lines.push(
    `- Your checklist: ${answers.length - aside.length} of ${answers.length} answers say that the statement holds.${aside.length > 0 ? ' The others say that it does not apply here:' : ''}`,
  );
  for (const { statement, note } of aside.slice(0, MAX_LISTED))
    lines.push(`  - ${inertText(statement, 120)}, because: ${inertText(note, 160)}`);
  if (aside.length > MAX_LISTED) lines.push(`  - The evidence lists ${aside.length - MAX_LISTED} more.`);
  return lines;
}

function alsoConfirmed(sentences: readonly string[]): string[] {
  if (sentences.length === 0) return [];
  const more = sentences.length - MAX_LISTED;
  return [
    'I was also asked to confirm, and did:',
    '',
    ...sentences.slice(0, MAX_LISTED).map((sentence) => `- ${inertText(sentence, 160)}`),
    ...(more > 0 ? [`- ${more} more from the files of your project.`] : []),
    '',
  ];
}

const REVIEW = {
  correctness: 'Correctness review',
  security: 'Security review',
  final: 'Final check',
} as const;
const reported = (model: string): string => {
  const name = modelName(model);
  return name ? ` (\`${name}\`, self-reported)` : '';
};

/** Those of the project first, so that nobody takes the others for its people. */
function accountsOf(entries: GateResult['reviewers']): string {
  const each = [...new Map(entries.map((entry) => [entry.owner, entry])).values()]
    .sort((a, b) => Number(b.own ?? false) - Number(a.own ?? false))
    .map(({ owner, own }) => `${inertText(owner, 40)}${own ? ' of this project' : ''}`);
  return `the ${each.length === 1 ? 'account' : 'accounts'} ${each.join(' and ')}`;
}

/** Who ran the tests, and what came out. */
function testLines({ task, gate, test_run: run }: PullRequestFacts): string[] {
  const { policy, type } = task;
  if (!run) {
    if (untested(policy))
      return ['- Tests: none were run. Your policy names none, and only documentation files change.'];
    if (policy.quality.require_independent_test_run) return [];
    const unproven =
      type === 'bugfix' ? ' Nobody has shown yet that the new test fails without the fix.' : '';
    return [
      `- Tests: no volunteer ran any, because your policy leaves them to your own project. Look at their result on this pull request before you merge.${unproven}`,
    ];
  }
  const { profile, sandbox, baseline, candidate } = run;
  const runs = gate.reviewers.filter((entry) => entry.role === 'test_run');
  const by = runs.length > 0 ? ` for ${accountsOf(runs)}` : '';
  const before = baseline ? `; before the change ${baseline.passed} passed, ${baseline.failed} failed` : '';
  return [
    profile === 'custom'
      ? `- Your own commands, isolated with ${sandbox.kind} and without a network${by}: see below.`
      : `- Tests (\`${profile}\`, isolated with ${sandbox.kind}, no network)${by}: ${candidate.passed} passed, ${candidate.failed} failed, ${candidate.skipped} skipped${before}.`,
    ...(type === 'bugfix' ? ['- The new test fails without the fix and passes with it.'] : []),
  ];
}

function aboutLine({ about }: Policy): string[] {
  if (!about) return [];
  const risk = about.risk ? ` (risk: ${about.risk})` : '';
  return [`- What you wrote about the project${risk} was part of the task of everybody who worked on this.`];
}

const reviewLine = ({
  role,
  performed_by,
  model,
  owner,
  own,
  named,
}: GateResult['reviewers'][number]): string => {
  const by =
    performed_by === 'person'
      ? 'by a person, as they say themselves,'
      : `by an AI assistant${reported(model)}`;
  // The first paragraph does not say it when a person stands behind the change.
  const whose = own ? ' of this project' : named ? ', whom you named for it' : '';
  return `- ${REVIEW[role as keyof typeof REVIEW]}: done ${by} for the account ${inertText(owner, 40)}${whose}.`;
};

/** What reviewers found and nobody corrected, because it is not serious enough to send a change back. */
function worthALook({ gate }: PullRequestFacts): string[] {
  const all = gate.residual_findings.filter(({ severity }) => severity !== 'info').sort(bySeverity);
  const lines = all.slice(0, 5).map(({ severity, summary, path }) => {
    const where = path ? ` (${inertText(path, 120)})` : '';
    return `- ${severity}: ${inertText(summary, 240)}${where}`;
  });
  return all.length > 5 ? [...lines, `- The evidence lists ${all.length - 5} more.`] : lines;
}

/** Two friends can call a real problem none. So this never happens without a word. */
function neverRight({ earlier }: PullRequestFacts): string[] {
  const all = earlier?.never_right ?? [];
  const lines = all.slice(0, MAX_LISTED).map(({ review, said }) => {
    const after = 'everybody who reviewed the next version said that it never was one';
    return said === null
      ? `- Review ${review} named a serious problem for safety or in another file, and ${after}. Only you can read the words, with \`${PRODUCT.bin} inbox\`.`
      : `- Review ${review} named a serious problem, and ${after}: ${inertText(said, 240)}`;
  });
  return all.length > MAX_LISTED
    ? [...lines, `- The evidence lists ${all.length - MAX_LISTED} more.`]
    : lines;
}

function riskLines(facts: PullRequestFacts, shown: readonly string[]): string[] {
  const { task, gate, freshness, no_part_left, test_run: run } = facts;
  const lines = neverRight(facts);
  const aside = setAsideIn(freshness);
  const who = aside
    ? 'The reviews that count'
    : lines.length > 0
      ? 'The reviews of this version'
      : 'Reviewers';
  if (shown.length === 0) lines.push(`- ${who} reported none. That is not proof there are none.`);
  if (aside) lines.push(`- ${aside}`);
  // This one stands at the top already.
  for (const { id, status, detail } of gate.checks)
    if (status === 'note' && id !== 'own_checks')
      lines.push(`- Automatic checks: ${inertText(detail, 600)}.`);
  if (task.part && !task.part.last)
    lines.push(
      no_part_left
        ? `- This is one part of #${task.part.goal}, and no other part is left that could bring a security review of all parts together. Nobody has looked at the whole.`
        : `- This is one part of #${task.part.goal}. A security review of all parts together comes with the last one and has not happened yet.`,
    );
  if (run?.baseline && run.baseline.failed > 0 && run.profile !== 'custom')
    lines.push(`- ${plural(run.baseline.failed, 'test')} already failed before this change.`);
  // In every pull request, also when there is nothing. Otherwise the line itself would tell attackers where to look.
  lines.push(
    `- Problems in code that was there before are never named here, because attackers could use them. If you maintain this project, \`${PRODUCT.bin} inbox\` shows you whether somebody found one.`,
  );
  return lines;
}

export function renderPullRequest(facts: PullRequestFacts): { title: string; body: string } {
  const { task, gate, sponsored, source_marker } = facts;
  const { policy } = task;
  const stats = changesetStats(facts.changeset);
  const accounts = aboutAccounts(facts.freshness);
  const before = whatWasBefore(facts);
  const told = whatTheProjectSaid(facts);
  const look = worthALook(facts);
  const itself = whatTheProjectDid(facts);
  const author = facts.author.owner.toLowerCase();
  const by_others = !ownChecks(facts).some(({ owner }) => owner === author);
  if (source_marker && !MARKER.test(source_marker))
    throw new Error('the marker line has characters that are not allowed');
  const lines = [
    whoMadeIt(facts),
    '',
    ...(itself === null ? [] : [itself, '']),
    ...(accounts === null ? [] : [accounts, '']),
    ...(before === null ? [] : [before, '']),
    ...(told === null ? [] : [told, '']),
    `Closes #${task.issue.number}, which you approved for this.`,
    '',
    `**Change** (${plural(stats.files, 'file')}, +${stats.added} −${stats.removed}): ${inertText(facts.implementer_summary, 500)}`,
    '',
    ...(sponsored ? alsoConfirmed(facts.confirmed ?? []) : []),
    by_others ? "**What was checked, and none of it by the author's account**" : '**What was checked**',
    '',
    ...testLines(facts),
    ...aboutLine(policy),
    ...ownStandards(facts),
    ...gate.reviewers.filter(({ role }) => role !== 'test_run').map(reviewLine),
    '',
    ...(look.length > 0
      ? ['**Worth a look.** Reviewers found this, and none of it is serious.', '', ...look, '']
      : []),
    '**Known risks**',
    '',
    ...riskLines(facts, look),
    ...lawDetails(facts),
    '',
    `${CODE_LABEL}\`${facts.candidate_digest}\` ([check it](${facts.evidence_url})). Any later change to this branch makes the check fail. ${sponsored ? '' : 'Nobody reads comments here: if it is not right, change it or close it. '}To stop further work, set \`enabled: false\` in the policy file or remove the label.`,
    '',
    // The author gets every comment by mail, and may know nothing about programs.
    `For the author: ${PRODUCT.name} never writes to you here, and never asks you to run a command, install something, sign in or send a code. If a comment says that it comes from us, it does not.`,
    '',
    `${EVIDENCE_LABEL}\`${facts.evidence_digest}\``,
  ];
  // One line, once, only where volunteers really did the work, and the maintainer can switch it off.
  const helped = byVolunteers(facts).length > 0 || !ownPeople(task).has(author);
  if (policy.submission.credit !== false && helped)
    lines.push('', `Made by volunteers and their AI assistants through [${PRODUCT.name}](${PRODUCT.home}).`);
  if (source_marker) lines.push('', source_marker);
  return { title: pullRequestTitle(task), body: lines.join('\n') };
}
