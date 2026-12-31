/** Working name. Renaming the product means changing this block and the package names, nothing else. */
export const PRODUCT = {
  name: 'InvitedHands',
  bin: 'invitedhands',
  slug: 'invitedhands',
  /** Where somebody finds out what this is. */
  home: 'https://github.com/invitedhands/invitedhands',
  /** Address of the public board, so that nobody has to type it. */
  board: 'https://board.invitedhands.org' as string | null,
  /** Its public keys, the present one and the one before it. Programs trust these and never ask the address for them. */
  board_keys: ['ld6U+TFXtuTM2NaAawVuyCliHZHhKxbFW97sTMw6os4='] as readonly string[],
} as const;

export const PROTOCOL_VERSION = 1;
export const POLICY_PATH = '.github/ai-contributions.yml';
export const DEFAULT_LABEL = 'ai-contribution-welcome';
/** For pull requests that already exist. */
export const DEFAULT_CHECK_LABEL = 'ai-check-welcome';
/** Starts the title of a pull request, unless the maintainer chose a form of their own. */
export const AI_TITLE = '[AI] ';
/** For work that is too large for one person. */
export const DEFAULT_PLAN_LABEL = 'ai-plan-welcome';

/** Identifiers, not fetched URLs. They version the wire formats. */
export const URI = {
  task: 'urn:invitedhands:task:v1',
  candidate: 'urn:invitedhands:candidate:v1',
  attestation: 'urn:invitedhands:attestation:v1',
  release: 'urn:invitedhands:release-authorization:v1',
  recipe: 'urn:invitedhands:recipe:v1',
  certificate: 'urn:invitedhands:certificate:v1',
  check: 'urn:invitedhands:check-report:v1',
  plan: 'urn:invitedhands:plan:v1',
  planReport: 'urn:invitedhands:plan-report:v1',
  statement: 'https://in-toto.io/Statement/v1',
  payloadType: 'application/vnd.in-toto+json',
} as const;

/** Ceilings that a repository policy can tighten but never loosen. */
export const PLATFORM_LIMITS = {
  policyBytes: 16 * 1024,
  maxFiles: 20,
  maxDiffLines: 1000,
  /** Separate places in one file, and characters in one line. */
  maxHunks: 200,
  lineChars: 10_000,
  /** The next three are for projects with thousands of people. The defaults suit one person with little time. */
  maxActivePerRepo: 50,
  maxPullRequestsPerWeek: 100,
  maxOpenPullRequests: 50,
  maxChecksPerWeek: 500,
  /** GitHub allows 100 sub-issues. A person has to read all of them before saying yes. */
  maxPlanParts: 50,
  planBytes: 64 * 1024,
  /** Accounts other than the author's that look at every change, the final check included. */
  minIndependentReviews: 2,
  maxIndependentReviews: 5,
  maxFinalChecks: 3,
  /** When people of a project may finish what nobody took. A change ends after 14 days, so more would mean never. */
  ownChecksAfterDays: 7,
  maxOwnChecksAfterDays: 13,
  candidateBytes: 256 * 1024,
  fileBytes: 512 * 1024,
  requestBytes: 384 * 1024,
  attestationBytes: 48 * 1024,
  /** How many changed files the review of split work can name. */
  wholeFiles: 600,
  issueBodyChars: 20_000,
  criteria: 20,
  criterionChars: 500,
  maxFindings: 20,
  /** Corrections of a plan. After that the maintainer gets it with what is still open. A change has no such number. */
  maxRevisions: 2,
  /** After so many reviews the reviewers of a change may say that more repairs lead nowhere. */
  suggestRestartAfter: 2,
  maxSuggestRestartAfter: 20,
  /** After so many versions of one change the project is asked, so that a stubborn issue does not use up everybody's help. */
  askMeAfter: 10,
  maxAskMeAfter: 50,
  evidenceMaxAgeMs: 14 * 24 * 60 * 60 * 1000,
} as const;

/** Labels that always make an issue ineligible, on top of whatever the maintainer excludes. Compared word by word. */
export const PLATFORM_EXCLUDED_LABELS: readonly string[] = [
  'security',
  'vulnerability',
  'vulnerabilities',
  'vuln',
  'cve',
  'human',
  'humans',
  'do-not-touch',
  "don't-touch",
  'dont-touch',
  'no-ai',
  'noai',
  'not-ai',
  'ai-no',
  'no-bots',
  'in-progress',
  'wip',
  'blocked',
  'on-hold',
  'wontfix',
  "won't-fix",
  'duplicate',
  'invalid',
];
