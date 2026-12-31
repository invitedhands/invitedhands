import { type GitHubReader, type Reading, type ReadRequest, UpstreamError } from '@invitedhands/github';
import {
  type Consent,
  checkReservations,
  conditionProblems,
  nativeOrigin,
  PortCache,
  type PublicIssuePort,
  repositoryFiles,
  resolveConsent,
} from '@invitedhands/interop';
import {
  acceptanceCriteria,
  checkEligibility,
  type IssueSnapshot,
  inertText,
  mayHelp,
  type Origin,
  POLICY_PATH,
  type Policy,
  type PolicyResult,
  parsePolicy,
  planRequested,
  type Reason,
  type ReasonCode,
  sha256,
  type TaskType,
} from '@invitedhands/protocol';
import { DAY } from './limits.ts';
import { Memo } from './memo.ts';
import type { ContributorFacts } from './rows.ts';
import type { SlowPolicies } from './slow-policies.ts';

/** What a project allows, taken from every policy format in it, and whether somebody else is on an issue already. */

export interface Project extends Reading {
  /** Whether agents may contribute, from all files together. */
  consent: Consent;
  /**
   * Our own policy file alone, which decides about checks of pull requests. A check writes nothing, so a project that
   * closes itself to agents in another file can still ask for one.
   */
  own: OwnPolicy;
}

export type OwnPolicy =
  { ok: true; policy: Policy; digest: string; origin: Origin } | { ok: false; reasons: Reason[] };

/** An issue in a project that agreed. */
export interface OpenIssue extends Project {
  issue: IssueSnapshot;
  consent: Extract<Consent, { status: 'authorized' }>;
}

export interface Attempt {
  stage: 'lease' | 'release';
  now: number;
  type: TaskType | 'plan';
  provider: string | undefined;
  paths?: string[];
  /** Asked only when the project has rules about people. */
  contributor: () => Promise<ContributorFacts>;
}

/** `personal` obstacles concern this person or agent. Somebody else may still do the work. */
export interface Obstacles {
  reasons: Reason[];
  personal: boolean;
}

const FILES = repositoryFiles();
/** Written for people: software cannot tell a ban in it from a welcome. */
const PROSE = FILES.filter((path) => /(^|\/)AI_POLICY\.md$/.test(path));
const RELEASE_MAX_AGE_MS = 60_000;
/** What the contract can carry and a person can be expected to read. */
const MAX_SENTENCES = 20;
const MAX_SENTENCE = 500;
/** Rules about changes and pull requests. A plan is neither. Rules about people and their agents hold for it, too. */
const ABOUT_CHANGES: ReadonlySet<string> = new Set(['issue_scope', 'pace', 'sponsor_confirms']);
type Kind = OpenIssue['consent']['conditions'][number]['kind'];
/** A rule about the issue is in the way of everybody. The others only concern one person or their assistant. */
const RULE_OF: Record<Kind, { code: ReasonCode; personal: boolean }> = {
  issue_scope: { code: 'not_invited', personal: false },
  sponsor_confirms: { code: 'not_invited', personal: false },
  provider: { code: 'other_assistant', personal: true },
  pace: { code: 'enough_from_you', personal: true },
  contributor: { code: 'not_on_their_list', personal: true },
};
const NO_OBSTACLES: Obstacles = { reasons: [], personal: false };

/** Words that come from a project's files. In a code span they stay inert, even if somebody shows them as Markdown. */
const quote = (text: string): string => inertText(text, 250);
const NO_FILE: Reason = { code: 'policy_missing', message: `it has no ${POLICY_PATH}` };

const unread = (): Promise<never> => Promise.reject(new UpstreamError('no public lists are connected'));
/** Stands in when no lists are connected. Work then stops wherever a project uses a platform that needs them. */
export const NO_LISTS: PublicIssuePort = { openIssues: unread, comments: unread };

/** Why there is no permission. Empty when there is. */
export function refusals({ consent, own }: Pick<Project, 'consent' | 'own'>): Reason[] {
  if (consent.status === 'authorized') return [];
  if (consent.status === 'none') return [NO_FILE];
  if (consent.status === 'lead_only') return [{ code: 'policy_for_another', message: quote(consent.reason) }];
  const isOurs = consent.reasons.some(({ source }) => source === 'native');
  const code = !isOurs ? 'policy_forbids' : own.ok ? 'policy_off' : 'policy_has_mistakes';
  return consent.reasons.slice(0, 3).map(({ reason }) => ({ code, message: quote(reason) }));
}

export interface Wanted {
  type: TaskType | 'plan';
  approved_at: number | null;
  acceptance: string[];
}

/** What this issue is approved for. With a label for plans it is never ordinary work, even if that label does not count. */
export function wantedAs(
  { repo }: Project,
  issue: IssueSnapshot,
  policy: Policy,
): Wanted | { reasons: Reason[] } {
  const wanted = policy.plans?.eligible_labels.map((label) => label.toLowerCase()) ?? [];
  if (issue.labels.some((label) => wanted.includes(label.toLowerCase()))) {
    const plan = planRequested(repo, issue, policy);
    const acceptance = issue.shown?.criteria ?? acceptanceCriteria(issue.body);
    return plan.wanted ? { type: 'plan', approved_at: plan.approved_at, acceptance } : plan;
  }
  const eligible = checkEligibility(repo, issue, policy);
  return eligible.eligible ? eligible : { reasons: eligible.reasons };
}

/** What the project wants the person who submits to confirm, word for word, on top of our own three statements. */
export function sentencesToConfirm({ conditions }: OpenIssue['consent'], type: TaskType): string[] {
  const asked = conditions.flatMap((condition) =>
    condition.kind === 'sponsor_confirms' && condition.types.includes(type) ? [condition.statement] : [],
  );
  return [...new Set(asked)];
}

async function ownPolicy(native: PolicyResult, text: string | null): Promise<OwnPolicy> {
  if (native.ok && text !== null)
    return { ok: true, policy: native.policy, digest: native.digest, origin: await nativeOrigin(text) };
  const problems = native.ok || native.reason === 'missing' ? [] : native.problems;
  const mistakes = problems
    .slice(0, 3)
    .map((problem): Reason => ({ code: 'policy_has_mistakes', message: quote(problem) }));
  return { ok: false, reasons: mistakes.length > 0 ? mistakes : [NO_FILE] };
}

/**
 * A file for people may hold a ban. Its sentence for the person who submits comes at the end, when a ban would have
 * cost several people their work, so nothing starts and the project is not listed as accepting work. Only our preview
 * mode, where nothing is ever submitted, is not affected. A maintainer who names the file under `guidelines` in our own
 * file has said that both hold together. Every such file has to be named, because each could hold a ban.
 */
export function unclearRules(
  { text_files, own }: Pick<Project, 'text_files' | 'own'>,
  policy: Policy,
): Reason | null {
  const named = own.ok ? own.policy.guidelines : [];
  const path = PROSE.find((name) => (text_files[name] ?? null) !== null && !named.includes(name));
  return path && policy.submission.mode !== 'preview'
    ? {
        code: 'rules_for_people',
        message: `the rules about AI in \`${path}\` are written for people, and software cannot tell whether they allow this work; if they do, the maintainer can name that file under \`guidelines\` in \`${POLICY_PATH}\``,
      }
    : null;
}

export class Projects {
  readonly #reader: GitHubReader;
  readonly #lists: PortCache;
  readonly #slow: SlowPolicies | undefined;
  /** Reading policy files is the most expensive thing done for a claim, and the same files give the same answer. */
  readonly #answers = new Memo<Pick<Project, 'consent' | 'own'>>(500);

  constructor(reader: GitHubReader, lists: PublicIssuePort, slow?: SlowPolicies) {
    this.#reader = reader;
    this.#slow = slow;
    this.#lists = new PortCache(lists);
  }

  async read(request: ReadRequest): Promise<Project | null> {
    const reading = await this.#reader.read({ ...request, text_files: FILES });
    if (!reading) return null;
    // An answer that skips a file we asked about would otherwise look like "the file does not exist".
    const skipped =
      FILES.some((path) => reading.text_files[path] === undefined) ||
      request.blob_paths?.some((path) => reading.blobs[path] === undefined);
    if (skipped) throw new UpstreamError('GitHub returned an incomplete answer');
    return { ...reading, ...(await this.#answer(reading)) };
  }

  async #answer({ repo, text_files, issue }: Reading): Promise<Pick<Project, 'consent' | 'own'>> {
    const key = await sha256(JSON.stringify([repo, text_files]));
    const known = this.#answers.get(key);
    if (known) return known;
    const interpret = async () => {
      const native = await parsePolicy(repo.policy_text);
      return {
        consent: await resolveConsent(text_files, repo, native),
        own: await ownPolicy(native, repo.policy_text),
      };
    };
    const texts = [repo.policy_text, ...FILES.map((path) => text_files[path])];
    const answer = await (this.#slow
      ? this.#slow.guard(`${repo.owner}/${repo.name}`, texts, interpret, issue?.number)
      : interpret());
    this.#answers.set(key, answer);
    return answer;
  }

  /**
   * What stands in the way of starting or submitting right now. Most of it passes, and anybody can write a comment
   * that looks like a claim on another platform, so an obstacle delays work and never destroys it.
   */
  async obstacles(project: OpenIssue, attempt: Attempt): Promise<Obstacles> {
    const { consent, issue, repo } = project;
    const { stage, now, provider, paths } = attempt;
    const isPlan = attempt.type === 'plan';
    const everybody = (code: ReasonCode, message: string): Obstacles => ({
      reasons: [{ code, message }],
      personal: false,
    });
    if (consent.policy.volunteers && !mayHelp(consent.policy, (await attempt.contributor()).login))
      return {
        ...everybody(
          'not_on_their_list',
          'The maintainer of this project named the people who may work on it.',
        ),
        personal: true,
      };
    // No rule that is asked about a plan depends on the type.
    const type = attempt.type === 'plan' ? 'documentation' : attempt.type;
    const conditions = consent.conditions.filter(({ kind }) => !isPlan || !ABOUT_CHANGES.has(kind));
    const sentences = isPlan ? [] : sentencesToConfirm(consent, type);
    if (sentences.length > MAX_SENTENCES || sentences.some((text) => text.length > MAX_SENTENCE))
      return everybody(
        'too_many_confirmations',
        'This project asks for more or longer confirmations than we can show to a person.',
      );
    const unclear = stage === 'lease' ? unclearRules(project, consent.policy) : null;
    if (unclear) return { reasons: [unclear], personal: false };
    if (conditions.length > 0) {
      const { login, pull_requests } = await attempt.contributor();
      const facts = {
        stage,
        now,
        type,
        issue_labels: issue.labels,
        login,
        provider,
        contributions_last_7_days: pull_requests.filter((at) => at > now - 7 * DAY).length,
        last_contribution_at: pull_requests.length > 0 ? Math.max(...pull_requests) : null,
        paths,
        // The release asks for them itself and says which one is missing.
        confirmed: sentences,
      };
      const broken = conditions.flatMap((condition) =>
        conditionProblems([condition], facts).map((problem) => ({
          ...RULE_OF[condition.kind],
          message: `A rule of this project is in the way: ${quote(problem)}.`,
        })),
      );
      // First what nobody can get around.
      broken.sort((a, b) => Number(a.personal) - Number(b.personal));
      const [first] = broken;
      if (first)
        return {
          reasons: broken.slice(0, 3).map(({ code, message }) => ({ code, message })),
          personal: first.personal,
        };
    }
    // Whoever does the whole issue somewhere else does not stand in the way of a plan that the maintainer asked for.
    if (isPlan) return NO_OBSTACLES;
    const reservation = await checkReservations(
      { repo, issue, files: project.text_files },
      { cache: this.#lists, now, ...(stage === 'release' ? { max_age_ms: RELEASE_MAX_AGE_MS } : {}) },
    );
    if (reservation.may_lease) return NO_OBSTACLES;
    const why = quote(reservation.reason);
    return reservation.outcome === 'held'
      ? everybody('maybe_taken', `Somebody else may be working on this issue already: ${why}.`)
      : everybody('not_shown', `GitHub could not show who has it: ${why}.`);
  }
}
