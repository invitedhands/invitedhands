import { digestOf, PRODUCT, type RepoEntry, repoKey } from '@invitedhands/protocol';
import type { Config } from './config.ts';
import type { Context } from './context.ts';
import { isOther } from './names.ts';
import { plural, safe } from './terminal.ts';

/**
 * A maintainer's licence may make contributing a condition of use. This program passes that information on once and
 * records what the person decided. It enforces nothing, blocks nothing and tells nobody.
 */

export type Condition = NonNullable<RepoEntry['condition']>;
export type Conditional = RepoEntry & { condition: Condition };

export const hasCondition = (entry: RepoEntry): entry is Conditional => entry.condition !== null;

/** Covers the status too: the same words next to another licence can mean something else. */
export const conditionDigest = (condition: Condition): Promise<string> => digestOf(condition);

export const licenceLink = (entry: Conditional): string =>
  `https://github.com/${entry.owner}/${entry.name}/blob/HEAD/${entry.condition.terms.split('/').map(encodeURIComponent).join('/')}`;

export const WAIVED = 'A month without available work is waived.';

/** An address that the project chose. It can lead anywhere. */
export const otherWay = ({ alternative_url: address }: Conditional['condition']): string[] =>
  address
    ? [
        'The project names another way to use it. This address is from the project, and nobody here has checked it:',
        `  | ${safe(address, 300)}`,
      ]
    : ['The project names no other way to use it.'];

export function describeCondition(entry: Conditional): string[] {
  const { condition } = entry;
  const jobs = condition.contributions_per_month;
  const request = condition.status === 'license_conflict';
  return [
    `${entry.owner}/${entry.name}`,
    `  ${request ? 'Asks' : 'Its licence asks'} for ${plural(jobs, 'completed job')} a month: a review, a test run or a change.`,
    '  In the words of the project, it applies to:',
    `    | ${safe(condition.applies_to, 140)}`,
    `  ${WAIVED}`,
    `  Licence text: ${licenceLink(entry)}`,
    ...otherWay(condition).map((line) => `  ${line}`),
    ...(request
      ? [
          '  The published licence is a standard one that already allows use without contributing.',
          '  So this is a request, not a duty.',
        ]
      : []),
  ];
}

export type Decision = 'undecided' | 'accepted' | 'alternative' | 'remove' | 'changed';

export interface ConditionView {
  entry: Conditional;
  digest: string;
  decision: Decision;
  /** Already explained in full once, with these exact terms. */
  shown: boolean;
}

export async function viewConditions(
  ctx: Context,
  config: Config | null,
  entries: RepoEntry[],
): Promise<ConditionView[]> {
  const notices = ctx.notices.load();
  const views: ConditionView[] = [];
  for (const entry of entries.filter(hasCondition)) {
    const key = repoKey(entry);
    const digest = await conditionDigest(entry.condition);
    const promised = config?.commitments.find((item) => repoKey(item) === key);
    // What the person decided was about the project that had this name before.
    const isAnother = promised !== undefined && isOther(promised, entry);
    const commitment = isAnother ? undefined : promised;
    const known = !isAnother && Object.hasOwn(notices.conditions, key) ? notices.conditions[key] : undefined;
    const same = known?.digest === digest;
    let decision: Decision = 'undecided';
    if (commitment) decision = commitment.condition_digest === digest ? 'accepted' : 'changed';
    else if (known?.decision === 'alternative' || known?.decision === 'remove')
      decision = same ? known.decision : 'changed';
    views.push({ entry, digest, decision, shown: same });
  }
  return views;
}

export const DECISION_TEXT: Record<Decision, string> = {
  undecided: 'You have not decided yet.',
  accepted: 'You accepted this on this computer.',
  alternative: 'You chose the project’s other way to use it.',
  remove: 'You chose to stop using the project.',
  changed: 'The terms changed after your decision, so it needs a new one.',
};

/** Explains each new or changed condition once. Silent when nobody is there to read it. */
export function noticeConditions(ctx: Context, views: ConditionView[]): void {
  if (!ctx.attended) return;
  const due = views.filter((view) => !view.shown);
  if (due.length === 0) return;
  const { term } = ctx;
  term.print(
    '',
    due.length === 1
      ? 'One project you use asks for something in return, in its licence. You decide what to do about it.'
      : `${due.length} projects you use ask for something in return, in their licences. You decide what to do about it.`,
  );
  for (const view of due) {
    term.print('', ...describeCondition(view.entry));
    if (view.decision === 'changed') term.print(`  ${DECISION_TEXT.changed}`);
    term.print(`  Decide with: ${PRODUCT.bin} terms ${view.entry.owner}/${view.entry.name}`);
  }
  term.print('', 'This is shown once. Nothing is blocked, and nobody is told what you decide.');
  ctx.notices.update((notices) => {
    for (const view of due) {
      notices.conditions[repoKey(view.entry)] = {
        digest: view.digest,
        shown_at: ctx.deps.now(),
        decision: null,
      };
    }
  });
}

/** Jobs a month that the weekly budget leaves room for. */
const monthlyCapacity = (config: Config): number => Math.floor((config.budget.max_jobs_per_week * 52) / 12);

export function budgetGap(config: Config): string | null {
  const promised = config.commitments.reduce((sum, item) => sum + item.contributions_per_month, 0);
  const room = monthlyCapacity(config);
  if (promised <= room) return null;
  return `Your limit of ${config.budget.max_jobs_per_week} jobs a week allows about ${room} a month, and you promised ${promised} in total. The limit was not changed.`;
}

export interface Progress {
  repository: string;
  done: number;
  needed: number;
}

export function commitmentProgress(ctx: Context, config: Config): Progress[] {
  return config.commitments.map((item) => ({
    repository: `${item.owner}/${item.name}`,
    done: ctx.history.uploadedThisMonth(item),
    needed: item.contributions_per_month,
  }));
}
