import { z } from 'zod';
import { digestOf, utf8 } from './canonical.ts';
import {
  DEFAULT_CHECK_LABEL,
  DEFAULT_LABEL,
  DEFAULT_PLAN_LABEL,
  PLATFORM_EXCLUDED_LABELS,
  PLATFORM_LIMITS,
} from './constants.ts';
import { globProblem, pathProblem } from './paths.ts';
import { OwnerSchema, plainLine, prose } from './primitives.ts';
import { readYaml } from './yaml.ts';

/**
 * The maintainer's contribution policy: declarative data only. Unknown keys and versions disable it.
 *
 * This format is a public promise. Repositories adopt it once and must never have to change it, so version 1 only
 * grows: a new setting is `.optional()` without a default, and leaving it out means what it always meant. A default
 * would also change the digest of every existing policy. `test/compatibility.test.ts` holds frozen samples.
 */

const glob = z
  .string()
  .refine((value) => globProblem(value) === null, 'unsupported glob: use *, ** (as a whole segment) and ?');
const label = plainLine(100).trim().min(1);
const repoPath = z.string().refine((value) => pathProblem(value) === null, 'unsafe path');

/** `improvement`: any other change to the code, such as a refactoring, a small feature or better performance. */
export const TASK_TYPES = ['bugfix', 'tests', 'documentation', 'improvement'] as const;
export const TEST_PROFILES = [
  'docs-only',
  'node-test',
  'npm-test',
  'python-unittest',
  'python-pytest',
  /** The commands in `test_plan`, for every other language. */
  'custom',
] as const;
export type TaskType = (typeof TASK_TYPES)[number];
export type TestProfile = (typeof TEST_PROFILES)[number];

/** Where an image may come from. Any other address could be one inside a volunteer's own network. */
export const IMAGE_REGISTRIES = [
  'docker.io',
  'ghcr.io',
  'quay.io',
  'gcr.io',
  'mcr.microsoft.com',
  'public.ecr.aws',
  'registry.gitlab.com',
] as const;
const IMAGE = new RegExp(
  `^(?:${IMAGE_REGISTRIES.join('|').replaceAll('.', '\\.')})(?:/[a-z0-9]+(?:[._-]+[a-z0-9]+)*){1,6}(?::[\\w.-]{1,128})?@sha256:[0-9a-f]{64}$`,
);

const command = plainLine(500).trim().min(1);
/** One sentence that is either true or not. */
const point = plainLine(300).trim().min(1);
const words4000 = prose(4000).optional();
const labels = z.array(label).max(10).optional();
/** A title appears under a volunteer's name, so it cannot call people, refer to other projects or steer a CI service. */
const REACHES_OUT = /@|:\/\/|\bwww\.|\bgithub\.com\b|#(?!\{issue\})|[\w/-]#|\bGH-(?!\{issue\})/i;
const title = plainLine(100)
  .refine((text) => text.split('{title}').length === 2, 'must contain {title} exactly once')
  .refine((text) => !/[{}]/.test(text.replace('{title}', '').replaceAll('{issue}', '')), {
    message: 'only {title} and {issue} are filled in',
  })
  .refine((text) => !REACHES_OUT.test(text), 'cannot contain @names, addresses or references except #{issue}')
  .refine((text) => !/\bskip|\bno[-_ ]ci\b/i.test(text), 'cannot tell a CI service to skip its checks')
  .optional();

/** Commands run only inside the isolated container that also runs the tests, never on a volunteer's computer. */
const TestPlanSchema = z.strictObject({
  image: z
    .string()
    .max(300)
    .regex(IMAGE, `must be an image from ${IMAGE_REGISTRIES.join(', ')} that ends with its @sha256: digest`)
    .optional()
    .describe('The container image with your tools. For test_profile: custom.'),
  prepare: z
    .array(command)
    .max(5)
    .optional()
    .describe('Fetches dependencies. Only these commands can reach the public package registries.'),
  tests: z
    .array(command)
    .max(10)
    .optional()
    .describe('Your tests. One of them has to fail without a bug fix and pass with it.'),
  checks: z
    .array(command)
    .max(10)
    .optional()
    .describe('Linters, type checks, security scanners. What passed before a change must pass after it.'),
  timeout_minutes: z
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe(
      'How long all your tests and checks together may take, once through. They run up to three times: before the change, with its new tests only, and with all of it.',
    ),
});

const lines = (max: number) => z.array(plainLine(200).trim().min(1)).min(1).max(max).optional();

/** What no assistant can see in the code. Every part is optional, shapes the work, and never switches a check off. */
export const RISKS = ['low', 'normal', 'high'] as const;
export const STAGES = ['experiment', 'growing', 'stable', 'maintenance'] as const;
export const PRIORITIES = [
  ...['security', 'privacy', 'reliability', 'compatibility'],
  ...['performance', 'accessibility', 'simplicity'],
] as const;
const AboutSchema = z
  .strictObject({
    purpose: prose(1000)
      .optional()
      .describe('What the project is for, who uses it and where it runs, in your own words.'),
    risk: z
      .enum(RISKS)
      .optional()
      .describe(
        'low: little happens if it breaks, so simple beats thorough. normal: as if you left it out. high: much is at stake, and skilled attackers with time and money are expected.',
      ),
    threats: prose(2000)
      .optional()
      .describe(
        'Who might attack it and what must never happen. This file is public, so name no weakness that is still open.',
      ),
    threat_model: repoPath
      .optional()
      .describe('A threat model that you already have, such as docs/threat-model.md.'),
    stage: z
      .enum(STAGES)
      .optional()
      .describe(
        'experiment: may change completely. growing: new things are welcome. stable: nothing that works may break. maintenance: only repairs, as small as possible.',
      ),
    priorities: z
      .array(z.enum(PRIORITIES))
      .min(1)
      .max(PRIORITIES.length)
      .refine((list) => new Set(list).size === list.length, 'name each one once')
      .optional()
      .describe('What wins when two goals conflict, the most important first.'),
    supports: lines(20).describe(
      'What it has to keep working on, such as "Node 20 and newer" or "no internet".',
    ),
    standards: lines(20).describe('Rules it has to meet, such as "WCAG 2.2 AA" or "GDPR".'),
    not_wanted: lines(20).describe(
      'What you would turn down however well it is done, such as "new dependencies".',
    ),
    examples: z
      .array(repoPath)
      .min(1)
      .max(5)
      .optional()
      .describe('Files that show how you like it. New work follows them.'),
  })
  .refine((about) => Object.keys(about).length > 0, 'leave it out, or say at least one thing');

/**
 * A maintainer may make contribution a condition of using the software, as any licence may set terms. This file
 * only announces the condition: the licence creates it. The user stays free to accept it, use the alternative, or
 * remove the dependency, and this software never starts work, blocks an install or raises a budget because of it.
 */
export const ConditionSchema = z.strictObject({
  terms: repoPath.describe('The licence file in this repository that contains the actual condition.'),
  contributions_per_month: z
    .int()
    .min(1)
    .max(20)
    .describe('Completed jobs (implementation, review or test run), never tokens or money.'),
  applies_to: plainLine(140).min(1).describe('Who must contribute, for example "commercial use".'),
  alternative_url: z
    .url({ protocol: /^https$/ })
    .max(300)
    .regex(/^[\x21-\x7e]+$/)
    .optional()
    .describe('Another way to use the software, such as a paid licence.'),
  when_no_work_is_available: z.literal('waived').default('waived'),
});
export type Condition = z.infer<typeof ConditionSchema>;

const people = (max: number) =>
  z
    .array(OwnerSchema)
    .min(1)
    .max(max)
    .refine(
      (list) => new Set(list.map((name) => name.toLowerCase())).size === list.length,
      'name each one once',
    );

export const PolicySchema = z
  .strictObject({
    version: z.literal(1).describe('Policy format version. Unknown versions disable the policy.'),
    enabled: z.boolean().describe('Set to false to pause all work immediately.'),
    invitation: z
      .strictObject({
        message: plainLine(280).optional(),
        suggested_share_percent: z
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe(
            'The share of their AI use you suggest people give, for example 5. Shown as a suggestion; people choose a number of sessions.',
          ),
        mode: z
          .enum(['voluntary', 'license_condition'])
          .default('voluntary')
          .describe('license_condition: your own licence makes contributing a condition of use.'),
        condition: ConditionSchema.optional(),
      })
      .prefault({}),
    volunteers: z
      .strictObject({
        only: people(200).describe('The GitHub names of everybody who may write, review or test for you.'),
      })
      .optional()
      .describe(
        'Leave this out to let everybody help who takes part. With it only the people you name can. They have no other rights through it. Your trusted_reviewers and security_reviewers need not be named again.',
      ),
    tasks: z
      .strictObject({
        eligible_labels: z
          .array(label)
          .min(1)
          .max(5)
          .default([DEFAULT_LABEL])
          .describe('Applying one of these labels is the consent for that issue.'),
        eligible_issues: z
          .array(z.int().positive())
          .max(50)
          .default([])
          .describe('Issues approved by number, without a label.'),
        approvers: z
          .array(OwnerSchema)
          .max(20)
          .default([])
          .describe('Accounts whose label counts as approval. Empty means any person who can label issues.'),
        explicit_opt_in_required: z.literal(true).default(true),
        types: z
          .array(z.enum(TASK_TYPES))
          .default([])
          .describe(
            'The kinds of work volunteers may do on issues with your label. Leave this out if you only want something else from this file, such as checks or the watch.',
          ),
        type_labels: z
          .strictObject({ bugfix: labels, tests: labels, documentation: labels, improvement: labels })
          .optional()
          .describe('Your own labels for the kinds of work, for example bugfix: ["kind/bug"].'),
        max_active: z.int().min(1).max(PLATFORM_LIMITS.maxActivePerRepo).default(1),
        excluded_labels: z.array(label).max(30).default([]),
        require_acceptance_criteria: z
          .boolean()
          .default(true)
          .describe('Only accept issues with an "Acceptance criteria" list.'),
      })
      .prefault({}),
    changes: z
      .strictObject({
        max_files: z.int().min(1).max(PLATFORM_LIMITS.maxFiles).default(5),
        max_diff_lines: z.int().min(1).max(PLATFORM_LIMITS.maxDiffLines).default(200),
        allowed_paths: z.array(glob).min(1).max(50).default(['**']),
        protected_paths: z
          .array(glob)
          .max(100)
          .default([])
          .describe(
            'Files nobody may change. "migrations" or "*.sql" applies in every folder; naming a folder covers its contents.',
          ),
      })
      .prefault({}),
    quality: z
      .strictObject({
        independent_reviews: z
          .int()
          .min(1)
          .max(PLATFORM_LIMITS.maxIndependentReviews)
          .default(2)
          .describe(
            'How many volunteers review each change. 1 only together with trusted_reviewers: the volunteer then looks for safety, and the final check covers the rest.',
          ),
        require_independent_test_run: z
          .boolean()
          .default(true)
          .describe(
            'true: a volunteer who did not write the change runs your tests before you see it. false: no volunteer runs anything, because the tests that your project runs on every pull request are enough for you.',
          ),
        require_security_review: z.literal(true).default(true),
        security_reviewers: people(50)
          .optional()
          .describe(
            'Accounts whose AI does the security review of every change, your own for example. Leave this out to let any volunteer do it. How it is done stands in review_checklist.security and about. They get no other review here, except the final check if they are under trusted_reviewers as well. Work waits until they have time.',
          ),
        allow_reviewer_test_overlap: z
          .boolean()
          .default(false)
          .describe(
            'Allow one person to be both a reviewer and the independent test runner. Labelled in the evidence.',
          ),
        trusted_reviewers: people(50)
          .optional()
          .describe(
            'Accounts you trust, your own for example. Their AI has the last look at every change, after everything else has passed, and only then a pull request opens. They get no other review here. Work waits until they have time.',
          ),
        final_checks: z
          .int()
          .min(1)
          .max(PLATFORM_LIMITS.maxFinalChecks)
          .optional()
          .describe('How many of your trusted reviewers have to agree at the end. Leave this out for one.'),
        own_checks_after_days: z
          .union([z.int().min(0).max(PLATFORM_LIMITS.maxOwnChecksAfterDays), z.literal('never')])
          .optional()
          .describe(
            'If no volunteer comes: after so many days the owner of the project, whoever put the label on and the reviewers you named can finish the checks with their own AI, also for a change that their own AI wrote. The result says so. 0 is right away, never switches it off. Leave this out for 7.',
          ),
        suggest_restart_after: z
          .union([z.int().min(1).max(PLATFORM_LIMITS.maxSuggestRestartAfter), z.literal('never')])
          .optional()
          .describe(
            'A change goes back as long as reviewers find something serious. After so many reviews they may also say that it should begin again from your own code, or that you should be asked. never: they cannot. Leave this out for 2.',
          ),
        ask_me_after: z
          .union([z.int().min(1).max(PLATFORM_LIMITS.maxAskMeAfter), z.literal('never')])
          .optional()
          .describe(
            'After so many versions of one change it waits for a word from you, so that one stubborn issue does not use up the help of many people. never: only you end such a change. Leave this out for 10.',
          ),
        on_missing_evidence: z.literal('withhold').default('withhold'),
        test_profile: z
          .enum(TEST_PROFILES)
          .default('docs-only')
          .describe('How to run your tests: a built-in profile, or custom for the commands in test_plan.'),
      })
      .prefault({}),
    submission: z
      .strictObject({
        mode: z
          .enum(['preview', 'verified_only'])
          .default('preview')
          .describe(
            'preview: nothing is ever submitted. verified_only: one pull request per qualified result.',
          ),
        max_pull_requests_per_week: z.int().min(1).max(PLATFORM_LIMITS.maxPullRequestsPerWeek).default(1),
        max_open_pull_requests: z
          .int()
          .min(1)
          .max(PLATFORM_LIMITS.maxOpenPullRequests)
          .default(1)
          .describe(
            'How many finished pull requests may wait for you at once. While that many are open nothing new starts, so an absence never leaves you with a pile.',
          ),
        disclose_ai_assistance: z.literal(true).default(true),
        human_merge_required: z.literal(true).default(true),
        sign_off: z
          .enum(['none', 'dco', 'cla'])
          .default('none')
          .describe('What the submitting person must personally certify before a pull request is opened.'),
        titles: z
          .strictObject({ bugfix: title, tests: title, documentation: title, improvement: title })
          .optional()
          .describe('Titles of pull requests and commits, for example bugfix: "fix: {title} (#{issue})".'),
        credit: z
          .boolean()
          .optional()
          .describe(
            'false: leaves out the one line at the end of a pull request that names us and says that other projects can ask for help, too. Leave this out to keep the line.',
          ),
      })
      .prefault({}),
    checks: z
      .strictObject({
        eligible_labels: z
          .array(label)
          .min(1)
          .max(5)
          .default([DEFAULT_CHECK_LABEL])
          .describe('Putting one of these labels on a pull request asks volunteers to check it once.'),
        pull_requests: z
          .enum(['labelled', 'outside', 'all'])
          .default('labelled')
          .describe(
            'labelled: only those with the label. outside: also every new one by somebody who is not a member of the project. all: also those by members. Bots only with the label.',
          ),
        max_per_week: z
          .int()
          .min(1)
          .max(PLATFORM_LIMITS.maxChecksPerWeek)
          .default(10)
          .describe('The most checks a week that start without a label.'),
        max_active: z.int().min(1).max(PLATFORM_LIMITS.maxActivePerRepo).default(1),
      })
      .optional()
      .describe(
        'Independent checks of pull requests that already exist, whoever made them. Leave this out to keep it off.',
      ),
    plans: z
      .strictObject({
        eligible_labels: z
          .array(label)
          .min(1)
          .max(5)
          .default([DEFAULT_PLAN_LABEL])
          .describe(
            'Putting one of these labels on an issue asks volunteers to suggest how to split it into parts.',
          ),
        max_active: z.int().min(1).max(PLATFORM_LIMITS.maxActivePerRepo).default(1),
      })
      .optional()
      .describe(
        'Volunteers may suggest how to split large work. A suggestion changes nothing: you turn it into issues yourself. Leave this out to keep it off.',
      ),
    instructions: z
      .strictObject({
        general: words4000,
        bugfix: words4000,
        tests: words4000,
        documentation: words4000,
        improvement: words4000,
        reviews: words4000.describe('Only for the people and agents who review.'),
      })
      .optional()
      .describe('How you want the work done, in your own words. Every agent that works for you gets them.'),
    about: AboutSchema.optional().describe(
      'What nobody can see in your code: what it is for, what is at stake and what you care about. Everybody who plans, writes or reviews for you gets it, so that the work fits a club website as well as a hospital.',
    ),
    review_checklist: z
      .strictObject({
        correctness: z.array(point).max(20).optional(),
        security: z.array(point).max(20).optional(),
      })
      .optional()
      .describe('Statements that must be true for every change. Reviewers answer each one; a "no" stops it.'),
    cra: z
      .boolean()
      .optional()
      .describe(
        'true: help with the Cyber Resilience Act of the EU. The security review of every change to code also answers seven questions based on that law, and the answers stay in the pull request. This says neither that the law applies to you nor that your project complies. Leave this out to keep it off.',
      ),
    watch: z
      .boolean()
      .optional()
      .describe(
        'true: the computers of people who help you look at new versions of your packages and say when one looks unusual, because somebody may have taken over your account. It uses public data and no AI, and writes nothing anywhere. Switching it off again takes 14 days, and everybody who watches sees it. Leave this out to keep it off.',
      ),
    test_plan: TestPlanSchema.optional(),
    guidelines: z
      .array(repoPath)
      .max(10)
      .default([])
      .describe('Existing files that contributors should follow, such as CONTRIBUTING.md.'),
  })
  .superRefine((policy, ctx) => {
    if ((policy.invitation.mode === 'license_condition') !== (policy.invitation.condition !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['invitation', 'condition'],
        message: 'set condition exactly when mode is license_condition',
      });
    }
    const { independent_reviews: reviews, trusted_reviewers: trusted, final_checks: finals } = policy.quality;
    if (reviews < PLATFORM_LIMITS.minIndependentReviews && !trusted)
      ctx.addIssue({
        code: 'custom',
        path: ['quality', 'independent_reviews'],
        message:
          'two accounts have to look at every change; use at least 2, or name trusted_reviewers for a final check',
      });
    const both = policy.quality.security_reviewers?.find((name) =>
      trusted?.some((other) => other.toLowerCase() === name.toLowerCase()),
    );
    if (reviews < PLATFORM_LIMITS.minIndependentReviews && both !== undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['quality', 'security_reviewers'],
        message: `two accounts have to look at every change; use at least 2 independent_reviews, or name ${both} in only one of the two lists`,
      });
    if (finals !== undefined && finals > (trusted?.length ?? 0))
      ctx.addIssue({
        code: 'custom',
        path: ['quality', 'final_checks'],
        message: 'name at least as many trusted_reviewers',
      });
    if (untested(policy) && policy.tasks.types.some((type) => type !== 'documentation')) {
      ctx.addIssue({
        code: 'custom',
        path: ['quality', 'test_profile'],
        message:
          'the docs-only profile can only verify documentation tasks; choose a test profile, narrow tasks.types, or leave the tests to your own project with require_independent_test_run: false',
      });
    }
    for (const [path, message] of testPlanProblems(policy))
      ctx.addIssue({ code: 'custom', path: ['test_plan', ...path], message });
  });

export type Policy = z.infer<typeof PolicySchema>;

/** Each can be used without the others, and what the file does not name is off. */
export const FEATURES = ['work', 'checks', 'plans', 'cra', 'watch'] as const;
export type Feature = (typeof FEATURES)[number];
/** What a file switches on. With `enabled: false` only the watch goes on, because an attacker could write that. */
export function featuresOf(policy: Policy): Feature[] {
  const on: Record<Feature, boolean> = {
    work: policy.enabled && policy.tasks.types.length > 0,
    checks: policy.enabled && policy.checks !== undefined,
    plans: policy.enabled && policy.plans !== undefined,
    cra: policy.enabled && policy.cra === true,
    watch: policy.watch === true,
  };
  return FEATURES.filter((feature) => on[feature]);
}
/** Whose AI may do the security review, in small letters. Null: any volunteer's. A plan has none of its own. */
export const securityReviewers = (
  { quality }: Pick<Policy, 'quality'>,
  is_plan = false,
): ReadonlySet<string> | null =>
  is_plan || !quality.security_reviewers
    ? null
    : new Set(quality.security_reviewers.map((name) => name.toLowerCase()));

/** Whether this account may write, review or test for the project. Some checks are only for those named for them. */
export function mayHelp(
  { volunteers, quality }: Pick<Policy, 'volunteers' | 'quality'>,
  login: string,
): boolean {
  if (!volunteers) return true;
  const name = login.toLowerCase();
  return [
    ...volunteers.only,
    ...(quality.trusted_reviewers ?? []),
    ...(quality.security_reviewers ?? []),
  ].some((one) => one.toLowerCase() === name);
}

/** After how many days people of the project may finish what no volunteer took. Null: never. */
export function ownChecksAfter({ quality }: Pick<Policy, 'quality'>): number | null {
  const { own_checks_after_days: days = PLATFORM_LIMITS.ownChecksAfterDays } = quality;
  return days === 'never' ? null : days;
}

/** After how many reviews the reviewers of a change may say how it should go on. Null: never. */
export function suggestsAfter({ quality }: Pick<Policy, 'quality'>): number | null {
  const { suggest_restart_after: reviews = PLATFORM_LIMITS.suggestRestartAfter } = quality;
  return reviews === 'never' ? null : reviews;
}

/** After how many versions of one change the project is asked. Null: never. */
export function asksAfter({ quality }: Pick<Policy, 'quality'>): number | null {
  const { ask_me_after: versions = PLATFORM_LIMITS.askMeAfter } = quality;
  return versions === 'never' ? null : versions;
}

/** How many different accounts one finished change needs, unless people of the project finish it. With fewer on a list nothing is ever finished. */
export function accountsNeeded(policy: Pick<Policy, 'quality'>): { volunteers: number; trusted: number } {
  const { quality } = policy;
  // Whoever is on both lists can do both.
  const named = quality.trusted_reviewers?.some((one) => securityReviewers(policy)?.has(one.toLowerCase()));
  const tested =
    quality.require_independent_test_run && !untested(policy) && !quality.allow_reviewer_test_overlap;
  return {
    volunteers: 1 + quality.independent_reviews + (tested ? 1 : 0),
    trusted: quality.trusted_reviewers ? (quality.final_checks ?? 1) - (named ? 1 : 0) : 0,
  };
}

/** Whether volunteers can do anything here with their AI. Otherwise nobody should be asked to lend it. */
export const wantsVolunteers = (policy: Policy): boolean =>
  featuresOf(policy).some((feature) => feature === 'work' || feature === 'checks' || feature === 'plans');

/** Whether volunteers have to run something and the policy names nothing that they could run on code. */
export const untested = ({ quality }: Pick<Policy, 'quality'>): boolean =>
  quality.require_independent_test_run && quality.test_profile === 'docs-only';

function testPlanProblems({
  quality: { test_profile: profile, require_independent_test_run: required },
  test_plan: plan,
  tasks: { types },
}: Policy): [path: string[], message: string][] {
  const problems: [string[], string][] = [];
  const given = (name: 'prepare' | 'tests' | 'checks'): boolean => (plan?.[name]?.length ?? 0) > 0;
  if (profile === 'custom') {
    if (!plan?.image) problems.push([['image'], 'test_profile: custom needs an image']);
    if (!given('tests') && !given('checks')) problems.push([[], 'test_profile: custom needs a command']);
    if (required && types.includes('bugfix') && !given('tests'))
      problems.push([
        ['tests'],
        'a bug fix has to be proven by a test; add the command that runs your tests',
      ]);
  } else if (plan) {
    if (profile === 'docs-only')
      problems.push([[], 'the docs-only profile runs nothing; use test_profile: custom']);
    for (const name of ['image', 'prepare', 'tests'] as const)
      if (name === 'image' ? plan.image : given(name))
        problems.push([[name], `only for test_profile: custom; ${profile} brings its own`]);
  }
  return problems;
}

export interface PlannedCommand {
  kind: 'test' | 'check';
  run: string;
}

export type PolicyResult =
  | { ok: true; policy: Policy; digest: string }
  | { ok: false; reason: 'missing' | 'too_large' | 'invalid_yaml' | 'invalid_policy'; problems: string[] };

/** Top-level keys that start with `x-` belong to other tools. Every version ignores them. */
function withoutExtensions(data: unknown): unknown {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return data;
  return Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('x-')));
}

function explain(issue: z.core.$ZodIssue): string {
  if (issue.code !== 'unrecognized_keys') return issue.message;
  const names = issue.keys.map((key) => `"${key}"`).join(', ');
  return `unknown setting ${names}; check the spelling, or update this tool if the setting is newer than it is`;
}

export async function parsePolicy(text: string | null): Promise<PolicyResult> {
  if (text === null) return { ok: false, reason: 'missing', problems: ['no policy file'] };
  if (utf8.encode(text).length > PLATFORM_LIMITS.policyBytes) {
    return { ok: false, reason: 'too_large', problems: [`larger than ${PLATFORM_LIMITS.policyBytes} bytes`] };
  }
  const read = readYaml(text);
  if (!read.ok) return { ok: false, reason: 'invalid_yaml', problems: read.problems };
  const parsed = PolicySchema.safeParse(withoutExtensions(read.value));
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'invalid_policy',
      problems: parsed.error.issues
        .slice(0, 20)
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${explain(issue)}`.slice(0, 300)),
    };
  }
  return { ok: true, policy: parsed.data, digest: await digestOf(parsed.data) };
}

/**
 * Whether the file asks others to watch the project. This line is read by itself, because switching it off is a
 * critical change: a mistake somewhere else in the file, or a setting newer than this program, must not look like it.
 */
export function asksForWatch(file: string | null): boolean {
  if (file === null) return false;
  const read = utf8.encode(file).length > PLATFORM_LIMITS.policyBytes ? null : readYaml(file);
  if (read?.ok) return (read.value as { watch?: unknown } | null)?.watch === true;
  return /^(?:watch|"watch"|'watch')[ \t]*:[ \t]+(?:true|True|TRUE)[ \t]*(?:#[^\n]*)?\r?$/m.test(file);
}

/** `type: security`, `area/security` and `Security` all contain the word that matters. */
export function asWords(text: string): string {
  const plain = text.normalize('NFKC').toLowerCase().trim();
  const found = plain.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // A label can be a symbol only. Then the symbol is what matters.
  return ` ${found.join(' ') || plain} `;
}

/** The first label that keeps an issue out, or null. */
export function excludingLabel(policy: Policy, labels: readonly string[]): string | null {
  const excluded = [...PLATFORM_EXCLUDED_LABELS, ...policy.tasks.excluded_labels].map(asWords);
  // Somebody who keeps out everything with "ai" still means the label that lets an issue in.
  const inviting = [
    ...policy.tasks.eligible_labels,
    ...(policy.checks?.eligible_labels ?? []),
    ...(policy.plans?.eligible_labels ?? []),
  ].map(asWords);
  return (
    labels.find((name) => {
      const own = asWords(name);
      return !inviting.includes(own) && excluded.some((term) => own.includes(term));
    }) ?? null
  );
}

/**
 * Whether an announced condition can be what it claims. GitHub reports an SPDX id only for a recognised standard
 * licence. Those already permit use without contributing, so a condition next to one is a request, not a duty.
 */
export function conditionStatus(
  policy: Policy,
  licenseSpdx: string | null,
): 'none' | 'declared' | 'license_conflict' {
  if (policy.invitation.mode !== 'license_condition') return 'none';
  return licenseSpdx === null || licenseSpdx === 'NOASSERTION' ? 'declared' : 'license_conflict';
}
