import { PLATFORM_LIMITS } from './constants.ts';
import { acceptanceCriteria } from './issue-text.ts';
import { excludingLabel, type Policy, TASK_TYPES, type TaskType } from './policy.ts';
import type { Reason, ReasonCode } from './refused.ts';
import type { IssueSnapshot, RepoSnapshot } from './snapshot.ts';
import { hidesProse } from './text.ts';

/** Decides, from facts alone, whether a maintainer has approved this exact issue text for AI-assisted work. */

type Eligibility =
  | { eligible: true; type: TaskType; acceptance: string[]; approved_at: number | null }
  | { eligible: false; reasons: Reason[] };

const because = (code: ReasonCode, message: string): Reason => ({ code, message });
/** A condition and, when it holds, the reason. */
type Line = Reason | false;
const thatHold = (lines: readonly Line[]): Reason[] => lines.filter((line) => line !== false);

/**
 * Words for a hole that is still open. A repair in public would show everybody where it is. The maintainer has asked for
 * the work, so words that are as common in ordinary work ("security", "login", "CSRF token") are not enough.
 */
const SENSITIVE = new RegExp(
  [
    'cve-\\d{4}-\\d+|ghsa-[a-z0-9-]+|vulnerabilit(?:y|ies)|exploit(?:s|able|ed)?|zero[- ]day|0day',
    'security (?:hole|flaw)s?|remote code execution|rce|privilege escalation|become(?:s)? (?:an )?admin',
    'xss|ssrf|sqli|idor|xxe|redos|cross[- ]site (?:scripting|request forgery)|request (?:forgery|smuggling)',
    '(?:sql|command|shell|code|header|template|log) injection|prototype pollution|open redirect',
    '(?:path|directory) traversal|(?:sandbox|container) escape|direct object references?',
    '(?:buffer|heap) overflow|use[- ]after[- ]free|(?:unsafe|insecure) deseriali[sz]ation|denial[- ]of[- ]service',
    'session (?:fixation|hijack(?:ing|ed)?)|(?:hard-?coded|plain[- ]?text) (?:passwords?|secrets?|tokens?)',
    'secret key|private key|credentials?|password leak|auth(?:entication|orization)? bypass',
    '(?:hole|flaw) in (?:(?:the|our|my) )?(?:log[- ]?in|sign[- ]?in|authentication|authorization|password check)',
    'bypass(?:es|ed|ing)? (?:the |our )?(?:login|authentication|authorization|password|permissions?)',
    'accept(?:s|ed|ing)? (?:an empty|any|a wrong|the wrong) password',
    'leak(?:s|ed|ing)? (?:\\w+ ){0,2}(?:secrets?|tokens?|passwords?|cookies?)',
  ]
    .map((words) => `\\b(?:${words})\\b`)
    .join('|'),
  'i',
);

export const TYPE_LABELS: Readonly<Record<string, TaskType>> = {
  bug: 'bugfix',
  bugfix: 'bugfix',
  documentation: 'documentation',
  docs: 'documentation',
  test: 'tests',
  tests: 'tests',
  testing: 'tests',
};
/** Said about every kind of work, so they count only when no other label names one. */
const IMPROVEMENT_LABELS: ReadonlySet<string> = new Set([
  ...['improvement', 'enhancement', 'feature', 'refactor', 'refactoring', 'performance', 'cleanup'],
]);

/** Cyrillic and Greek letters that look like these Latin ones. */
const LOOK_ALIKE: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ['\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0456\u0458\u0455\u0501', 'aeopcyxijsd'],
    ['\u0410\u0415\u041e\u0420\u0421\u0423\u0425\u0406\u0408\u0405\u0500', 'AEOPCYXIJSD'],
    ['\u03b1\u03b5\u03b9\u03ba\u03bc\u03bd\u03bf\u03c1\u03c4\u03c7\u03c5\u03b7', 'aeikuvoptxun'],
    ['\u0391\u0395\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a7\u03a5\u0397', 'AEIKMNOPTXYH'],
  ].flatMap(([letters, latin]) => [...letters!].map((letter, at) => [letter, latin![at]!])),
);
const LOOK_ALIKES = new RegExp(`[${Object.keys(LOOK_ALIKE).join('')}]`, 'g');
const NUMBERED = /&#(?:x([0-9a-f]+)|(\d+));/gi;
/** Names whose sign decides how words read. Their case counts. */
const NAMED_SIGNS: Readonly<Record<string, string>> = {
  ...{ minus: '-', hyphen: '-', dash: '-', ndash: '-', mdash: '-', shy: '' },
  ...{ nbsp: ' ', ensp: ' ', emsp: ' ', Tab: ' ', NewLine: ' ' },
};
const NAMED = new RegExp(`&(${Object.keys(NAMED_SIGNS).join('|')});`, 'g');
/** What is left after those: names for other signs. */
const ENTITY = /&[a-z][a-z0-9]*;/gi;
/** Markdown and tags that change how words look and not what they say. Other tags separate words. */
const EMPHASIS =
  /~~|[*`]|<!--[^<>]{0,200}-->|<\/?(?:a|b|i|u|s|em|strong|del|ins|span|code|mark|sub|sup|kbd|small|big|font)\b[^<>]{0,200}>/gi;
const TAG = /<\/?[a-z][^<>]{0,200}>/gi;

/** The character that a numbered entity stands for, or a space where there is no such character. */
function numbered(_: string, hex: string | undefined, decimal: string | undefined): string {
  const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
  return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
}

/** Words stay the same when a line breaks between them, or when they are written in another width or alphabet. */
export function looksSensitive(text: string): boolean {
  const plain = text
    .replace(NUMBERED, numbered)
    .replace(NAMED, (_, name: string) => NAMED_SIGNS[name]!)
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(LOOK_ALIKES, (letter) => LOOK_ALIKE[letter]!)
    .replace(/<br\s*\/?>|\\(?=\r?\n)/gi, ' ')
    // The minus sign looks like a dash and is none.
    .replace(/[\p{Pd}\u2212]/gu, '-')
    .replace(/\s+/g, ' ');
  // Also without the markup, and not only so, because words can stand inside of a tag.
  const unmarked = plain.replace(EMPHASIS, '').replace(TAG, ' ').replace(/\s+/g, ' ');
  return [plain, unmarked].some((read) => {
    // Both, because a name such as CVE-2026-1 needs its hyphens and "security-hole" must lose its.
    const spaced = read
      .replace(ENTITY, ' ')
      .replace(/[-/_.:,;|\\]+/g, ' ')
      .replace(/\s+/g, ' ');
    return SENSITIVE.test(read) || SENSITIVE.test(spaced);
  });
}

/** Entities and markup can hide characters and words from a check of the raw text, so both forms are read. */
const texts = ({ title, body, shown }: IssueSnapshot): string[] => [title, body, shown?.text ?? ''];
/** A reader takes the title and what follows it for one text. */
const withTitle = ({ title, body, shown }: IssueSnapshot): string[] => [
  `${title} ${body}`,
  `${title} ${shown?.text ?? ''}`,
];
const isTooLong = ({ body }: IssueSnapshot): boolean => body.length > PLATFORM_LIMITS.issueBodyChars;

/** What is wrong with the text as GitHub displays it. One that is too long was not read, which is reason enough. */
function textProblem(item: IssueSnapshot, before = ''): Line {
  const { problem, problem_code } = item.shown ?? {};
  return !!problem && !isTooLong(item) && because(problem_code ?? 'text_unusable', `${before}${problem}`);
}
/** Only when nothing could be read. Without this, people and agents would take it for an empty one. */
const unreadable = (item: IssueSnapshot, what: string): Line =>
  item.shown?.text === '' && textProblem(item, `${what} cannot be used: `);

/** The kinds of work that the labels name. The maintainer's own labels go before the common ones. */
function labelledTypes(labels: readonly string[], policy: Policy): TaskType[] {
  const own = policy.tasks.type_labels;
  const named = TASK_TYPES.filter((type) => own?.[type]?.some((name) => labels.includes(name.toLowerCase())));
  if (named.length > 0) return named;
  const common = [
    ...new Set(labels.flatMap((name) => (Object.hasOwn(TYPE_LABELS, name) ? TYPE_LABELS[name]! : []))),
  ];
  if (common.length > 0) return common;
  return labels.some((name) => IMPROVEMENT_LABELS.has(name)) ? ['improvement'] : [];
}

export function repoProblems(repo: RepoSnapshot): Reason[] {
  return thatHold([
    !repo.is_public && because('project_not_public', 'repository is not public'),
    repo.is_archived && because('project_closed', 'repository is archived'),
    repo.is_disabled && because('project_closed', 'repository is disabled'),
    !repo.accepts_outside_pull_requests &&
      because('project_closed', 'repository does not accept outside pull requests'),
    repo.is_fork && because('project_closed', 'repository is a fork; policies in forks are not consent'),
  ]);
}

/** The evidence calls them like this. */
const ISSUE = { it: 'issue', body: 'issue', its: 'issue ' };
const PULL_REQUEST = { it: 'pull request', body: 'description', its: '' };

/** What keeps volunteers away from everything alike. `own`: what holds only for this kind of work. */
function obstacles(
  repo: RepoSnapshot,
  item: IssueSnapshot,
  policy: Policy,
  { it, body, its }: typeof ISSUE,
  own: readonly Line[],
): Reason[] {
  const excluding = excludingLabel(policy, item.labels);
  return [
    ...repoProblems(repo),
    ...thatHold([
      !policy.enabled && because('policy_off', 'policy is disabled'),
      item.state !== 'open' && because('closed', `${it} is closed`),
      item.locked && because('locked', `${it} is locked`),
      ...own,
      item.truncated &&
        because('history_too_long', `${its}history is too long to verify consent automatically`),
      isTooLong(item) && because('text_too_long', `${body} is too long`),
      texts(item).some(hidesProse) &&
        because('text_hides_characters', `${body} contains invisible characters`),
      excluding !== null && because('label_excludes', `label "${excluding}" excludes this ${it}`),
      withTitle(item).some(looksSensitive) &&
        because(
          'text_about_security',
          `${its}text looks security-sensitive; it needs a human and the project security policy`,
        ),
    ]),
  ];
}

interface Approval {
  reasons: Reason[];
  /** When the label was applied. Null when no label could be judged. */
  at: number | null;
}

/** Templates and forms attach their labels within seconds of the issue. Nobody else can label without the right to. */
const TEMPLATE_MS = 2 * 60_000;

/** Consent by label: one of `wanted` is there now, and a person who may approve put it there. */
function labelApproval(issue: IssueSnapshot, wanted: readonly string[], policy: Policy): Approval {
  const labels = issue.labels.map((name) => name.toLowerCase());
  const eligible = new Set(wanted.map((name) => name.toLowerCase()));
  const applies = (name: string): boolean => eligible.has(name) && labels.includes(name);
  const refuse = (code: ReasonCode, message: string, at: number | null = null): Approval => ({
    reasons: [because(code, message)],
    at,
  });
  if (!labels.some(applies)) return refuse('not_asked_for', 'no approval label');
  const event = issue.label_events
    .filter((entry) => applies(entry.label.toLowerCase()))
    .sort((a, b) => b.at - a.at)[0];
  if (!event) return refuse('label_by_program', 'cannot determine who applied the approval label');
  const approvers = policy.tasks.approvers.map((login) => login.toLowerCase());
  const actor = event.actor?.toLowerCase() ?? null;
  if (actor === null)
    return refuse('label_by_program', 'approval label was applied by automation, not by a person', event.at);
  if (approvers.length > 0 && !approvers.includes(actor))
    return refuse('label_by_other', 'approval label was not applied by a listed approver', event.at);
  // Issue templates attach labels for whoever opens the issue, so a label from that moment proves nothing. That holds
  // for a listed approver too: an abandoned account name can be registered again by a stranger. Later only people who
  // may label can do it.
  if (
    actor === issue.author?.toLowerCase() &&
    !issue.author_trusted &&
    (issue.created_at === undefined || event.at < issue.created_at + TEMPLATE_MS)
  )
    return refuse(
      'label_from_template',
      'approval label was applied by the author while opening it, as a template does for anybody; take it off and put it on again after two minutes',
      event.at,
    );
  return { reasons: [], at: event.at };
}

/**
 * Text edited after approval is text nobody approved. That includes edits by the approver: only the latest edit is
 * known, so theirs could cover up someone else's.
 */
const editedSince = ({ edited_at }: IssueSnapshot, approved: number | null): Line =>
  approved !== null &&
  edited_at !== null &&
  edited_at >= approved &&
  because('edited_after_label', 'issue was edited after approval; reapply the label to approve the new text');

/** What stands in the way of work on this issue, and not of a plan for it. */
function onlyForWork({ assignees, competing_pull_requests, open_blockers, parts }: IssueSnapshot): Line[] {
  return [
    assignees.length > 0 && because('assigned', 'issue is assigned to a person'),
    competing_pull_requests.length > 0 &&
      because('other_pull_request', 'an open pull request already addresses this issue'),
    (open_blockers ?? 0) > 0 &&
      because(
        'blocked',
        'issue is blocked by another issue that is still open; it can start when that one is closed',
      ),
    parts !== undefined &&
      parts.completed < parts.total &&
      because(
        'split_into_parts',
        `issue is split into ${parts.total} parts, ${parts.completed} of them finished; approve the parts, each one is a job of its own`,
      ),
  ];
}

/** The one kind of work that it is, or why that cannot be done. */
function kindOf(labels: readonly string[], policy: Policy): TaskType | Reason {
  const { tasks } = policy;
  if (tasks.types.length === 0)
    return because(
      'not_asked_for',
      'the policy does not ask for work on issues; name a kind of work in tasks.types',
    );
  const named = labelledTypes(labels, policy);
  // Without such a label, a policy with one kind of work leaves no doubt.
  const [type, another] = named.length > 0 ? named : tasks.types;
  if (!type || another)
    return because(
      'kind_unclear',
      'task type is unclear; add exactly one of the labels bug, tests, documentation or improvement, or name your own in tasks.type_labels',
    );
  return tasks.types.includes(type)
    ? type
    : because('kind_not_accepted', `task type ${type} is not accepted by the policy`);
}

export function checkEligibility(repo: RepoSnapshot, issue: IssueSnapshot, policy: Policy): Eligibility {
  const { tasks } = policy;
  const labels = issue.labels.map((name) => name.toLowerCase());
  // Consent: an issue named in the policy file, or an approval label applied by someone who may approve.
  const named = tasks.eligible_issues.includes(issue.number);
  const approval = named ? { reasons: [], at: null } : labelApproval(issue, tasks.eligible_labels, policy);
  const approved_at = approval.at;
  // People go first. A label from after that says that the maintainer wants volunteers all the same.
  const claim = issue.claimed?.find(({ since }) => approved_at === null || since >= approved_at);
  const kind = kindOf(labels, policy);
  const unusable = textProblem(issue);
  const acceptance = issue.shown?.criteria ?? acceptanceCriteria(issue.body);
  const reasons = [
    ...obstacles(repo, { ...issue, labels }, policy, ISSUE, onlyForWork(issue)),
    ...approval.reasons,
    ...thatHold([
      claim !== undefined &&
        because(
          'wanted_by_somebody',
          `@${claim.login} wants to do this; assign them, or put the label on again if volunteers should do it`,
        ),
      editedSince(issue, approved_at),
      named &&
        !issue.author_trusted &&
        issue.edited_at !== null &&
        because(
          'edited_by_author',
          'issue is approved by number but its untrusted author edited it; approve it with a label instead',
        ),
      typeof kind !== 'string' && kind,
      unusable,
      !unusable &&
        !isTooLong(issue) &&
        tasks.require_acceptance_criteria &&
        acceptance.length === 0 &&
        because('no_criteria', 'issue has no "Acceptance criteria" list'),
    ]),
  ];
  return reasons.length > 0 || typeof kind !== 'string'
    ? { eligible: false, reasons }
    : { eligible: true, type: kind, acceptance, approved_at };
}

type CheckRequest =
  /** `label`: a person asked for this one, as often as they put the label on. `policy`: once, as for all like it. */
  | { wanted: true; by: 'label'; approved_at: number }
  | { wanted: true; by: 'policy' }
  | { wanted: false; reasons: Reason[] };

/** Why the standing request in the policy does not cover this pull request, or null when it does. */
function notStanding(pull: IssueSnapshot, policy: Policy): string | null {
  const wanted = policy.checks?.pull_requests;
  if (wanted === undefined || wanted === 'labelled') return 'no approval label';
  if (pull.author_kind === undefined) return 'it is not known who opened it, so it needs the label';
  if (pull.is_draft !== false) return 'it is a draft, or that is not known, so it needs the label';
  if (pull.author_kind === 'bot') return 'it was opened by a bot, so it needs the label';
  return wanted === 'outside' && pull.author_kind === 'member'
    ? 'it was opened by a member of the project, so it needs the label'
    : null;
}

/**
 * Whether a maintainer asked for an independent check of this pull request: with a label on this one, or in the policy
 * for all of its kind. The facts have the same shape as for an issue. Later edits of the description do not matter
 * here: what gets checked is one commit, and the description is only shown to the reviewers as a claim.
 */
export function checkRequested(repo: RepoSnapshot, pull: IssueSnapshot, policy: Policy): CheckRequest {
  // Whether outsiders may open pull requests does not matter for one that exists.
  const reasons = obstacles({ ...repo, accepts_outside_pull_requests: true }, pull, policy, PULL_REQUEST, [
    !policy.checks && because('not_asked_for', 'the policy does not ask for checks of pull requests'),
    unreadable(pull, 'description'),
  ]);
  const approval = labelApproval(pull, policy.checks?.eligible_labels ?? [], policy);
  if (reasons.length === 0 && approval.reasons.length === 0 && approval.at !== null)
    return { wanted: true, by: 'label', approved_at: approval.at };
  const standing = notStanding(pull, policy);
  if (reasons.length === 0 && standing === null) return { wanted: true, by: 'policy' };
  // With a label that does not count, the reason for that helps more.
  const labelled = approval.at !== null || policy.checks?.pull_requests === 'labelled' || !policy.checks;
  if (labelled) reasons.push(...approval.reasons);
  else if (standing !== null) reasons.push(because('not_asked_for', standing));
  return { wanted: false, reasons };
}

type PlanRequest = { wanted: true; approved_at: number } | { wanted: false; reasons: Reason[] };

/** Whether a maintainer asked volunteers to suggest how this issue can be split. Always a label by a person. */
export function planRequested(repo: RepoSnapshot, issue: IssueSnapshot, policy: Policy): PlanRequest {
  const approval = labelApproval(issue, policy.plans?.eligible_labels ?? [], policy);
  const reasons = [
    ...obstacles(repo, issue, policy, ISSUE, [
      !policy.plans && because('not_asked_for', 'the policy does not ask for plans'),
      (issue.parts?.total ?? 0) > 0 && because('split_already', 'issue is split into parts already'),
      unreadable(issue, 'issue'),
    ]),
    ...approval.reasons,
    ...thatHold([editedSince(issue, approval.at)]),
  ];
  return reasons.length > 0 || approval.at === null
    ? { wanted: false, reasons }
    : { wanted: true, approved_at: approval.at };
}
