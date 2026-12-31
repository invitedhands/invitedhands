import { matchesAny, type TaskType } from '@invitedhands/protocol';
import type { Condition, Route } from './contract.ts';

/** Checks the rules that depend on the person, the timing or the issue. A fact nobody supplied counts against. */

export interface ContributionFacts {
  /** `lease`: before work starts. `release`: right before a pull request is opened. */
  stage: 'lease' | 'release';
  now: number;
  type: TaskType;
  issue_labels: string[];
  /** GitHub login of the person who will open the pull request. */
  login?: string | undefined;
  /** Provider of the agent that writes the change, for example `anthropic`. */
  provider?: string | undefined;
  /** This person's pull requests through us in this repository. */
  contributions_last_7_days?: number | undefined;
  /** Null when there is none. */
  last_contribution_at?: number | null | undefined;
  /** Paths the candidate touches. Required at release. */
  paths?: string[] | undefined;
  /** Sentences the sponsor confirmed, word for word. */
  confirmed?: string[] | undefined;
}

const hasLabel = (labels: string[], wanted: string): boolean =>
  labels.some((label) => label.toLowerCase() === wanted.toLowerCase());

/** Whether this way of being in scope covers this issue and change. */
const covers = (route: Route, { type, issue_labels: labels, paths }: ContributionFacts): boolean =>
  route.types.includes(type) &&
  (route.label === null || hasLabel(labels, route.label)) &&
  (route.within === null || (paths ?? []).every((path) => matchesAny(route.within!, path) !== null));

function problem(condition: Condition, facts: ContributionFacts): string | null {
  const release = facts.stage === 'release';
  switch (condition.kind) {
    case 'issue_scope': {
      if (release && facts.paths === undefined) return 'the changed paths are not known';
      if (condition.routes.some((route) => covers(route, facts))) return null;
      const labels = condition.routes.flatMap((route) => route.label ?? []);
      return `this issue or change is outside what the project opened to agents${labels.length > 0 ? ` (label ${labels.join(' or ')})` : ''}`;
    }
    case 'provider': {
      if (!facts.provider)
        return 'the project limits which AI providers may contribute, and yours is not known';
      const provider = facts.provider.toLowerCase();
      if (condition.deny.includes(provider)) return `the project does not accept work made with ${provider}`;
      return condition.allow === null || condition.allow.includes(provider)
        ? null
        : `the project accepts only work made with ${condition.allow.join(', ') || 'no provider'}`;
    }
    case 'pace': {
      const { contributions_last_7_days: count, last_contribution_at: last } = facts;
      if (count === undefined || last === undefined)
        return 'your recent contributions to this project are not known';
      if (count >= condition.max_per_week)
        return `the project accepts ${condition.max_per_week} contribution(s) per person per week`;
      const next = last === null ? 0 : last + condition.cooldown_hours * 3_600_000;
      return facts.now >= next
        ? null
        : `the project asks for ${condition.cooldown_hours} hours between contributions`;
    }
    case 'contributor': {
      if (!facts.login)
        return 'the project keeps a list of trusted people, and the submitting account is not known';
      const login = facts.login.toLowerCase();
      if (condition.denied.includes(login)) return 'the project has blocked this account';
      return condition.vouched.includes(login)
        ? null
        : 'the project accepts only people on its vouch list; a maintainer can add this account';
    }
    case 'sponsor_confirms':
      if (!release || !condition.types.includes(facts.type)) return null;
      return facts.confirmed?.includes(condition.statement)
        ? null
        : `the person submitting must confirm: ${condition.statement}`;
    default:
      return unknownCondition(condition);
  }
}

/** Reached only by a client older than the rule it was given. */
function unknownCondition(condition: never): string {
  return `this version does not know the rule ${String((condition as { kind?: unknown }).kind)}`;
}

/** Empty means every condition is met. Call before each implementer lease and again right before release. */
export function conditionProblems(conditions: readonly Condition[], facts: ContributionFacts): string[] {
  return [...new Set(conditions.flatMap((condition) => problem(condition, facts) ?? []))];
}
