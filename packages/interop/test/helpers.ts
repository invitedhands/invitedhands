import { readFileSync } from 'node:fs';
import { type IssueSnapshot, type PolicyResult, parsePolicy } from '@invitedhands/protocol';
import {
  assessContents,
  type PullAssessment,
  type PullRequestReading,
  pullRequestProblems,
  type RepositoryFacts,
  repositoryFiles,
  type TextFiles,
} from '../src/index.ts';

export const NOW = 1_798_300_000_000;
export const HOUR = 3_600_000;

export const fixture = (path: string): string =>
  readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8');

/** Both steps at once. The board downloads the contents only when the first one finds no problem. */
export async function assessPullRequest(pull: PullRequestReading): Promise<PullAssessment> {
  const problems = pullRequestProblems(pull);
  return problems.length > 0 ? { checkable: false, problems } : assessContents(pull);
}

export function repo(extra: Partial<RepositoryFacts> = {}): RepositoryFacts {
  return {
    owner: 'octo-org',
    name: 'example',
    is_public: true,
    is_archived: false,
    is_disabled: false,
    is_fork: false,
    accepts_outside_pull_requests: true,
    default_branch: 'main',
    head: 'c'.repeat(40),
    license_spdx: 'MIT',
    policy_text: null,
    topics: [],
    ...extra,
  };
}

/** Every file our adapters ask for, absent unless given. */
export const files = (present: Record<string, string> = {}): TextFiles => ({
  ...Object.fromEntries(repositoryFiles().map((path) => [path, null])),
  ...present,
});

export const NATIVE = `version: 1
enabled: true
tasks:
  types: [bugfix, tests, documentation]
  max_active: 3
changes:
  max_diff_lines: 600
  allowed_paths: ["**"]
  protected_paths: ["src/auth/**"]
quality:
  test_profile: npm-test
submission:
  mode: verified_only
`;

export async function native(text: string | null): Promise<[RepositoryFacts, PolicyResult]> {
  return [repo({ policy_text: text }), await parsePolicy(text)];
}

export function issue(extra: Partial<IssueSnapshot> = {}): IssueSnapshot {
  return {
    number: 7,
    state: 'open',
    locked: false,
    title: 'Fix the example',
    body: '## Acceptance criteria\n- It works\n',
    author: 'octo-org',
    author_trusted: true,
    assignees: [],
    labels: [],
    label_events: [],
    edited_at: null,
    edited_by: null,
    competing_pull_requests: [],
    truncated: false,
    ...extra,
  };
}
