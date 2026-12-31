import { PULL_READ_REQUESTS } from '@invitedhands/github';
import type { Role } from '@invitedhands/protocol';

/** Board limits. They protect maintainers, volunteers and the free hosting quota, in that order. */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const LEASE_MS: Record<Role, number> = {
  implementer: 60 * MINUTE,
  correctness: 45 * MINUTE,
  security: 45 * MINUTE,
  test_run: 45 * MINUTE,
  final: 45 * MINUTE,
};

export const LIMITS = {
  /** No amount of renewing keeps a lease longer than this. */
  leaseCapMs: 3 * HOUR,
  devicesPerOwner: 3,
  leasesPerOwner: 2,
  /** A younger account cannot join, or somebody could make as many as they need for one change. */
  accountAgeMs: 365 * DAY,
  /**
   * A project that nobody made up for us: so many people had a pull request merged there before that time, and its first
   * star is as old. GitHub sets these dates.
   */
  established: { forMs: 365 * DAY, people: 10 },
  /**
   * Who is not new. `before`: in established projects of so many other owners a pull request of theirs was merged as
   * long ago. `here`: the same for changes that they worked on with us, and the first of these jobs was so long ago.
   */
  known: { before: { owners: 2 }, here: { owners: 3, overMs: 30 * DAY } },
  /** At most so many new people for one change, its author included, and never for the security review. */
  newPeople: { perChange: 1, leases: 1 },
  claimsPerDay: 12,
  /** Checks that somebody makes in their own project because nobody else came. They are nothing they do for others. */
  ownChecksPerDay: 60,
  /** What volunteers get for each version before the project may check it, or less when the policy says so. */
  ownChecksVersionDays: 2,
  declinesPerDay: 3,
  /** Whoever gave back so many jobs since they finished one gets one a day, until they finish another. */
  givenBackInARow: 3,
  /** The cause can be the project. So after this many from one person's projects, there are no more from there that day. */
  givenBackThere: 2,
  /** After this many attempts without a candidate, an issue waits for a new approval. */
  abandonmentsPerApproval: 2,
  /**
   * A change goes back when all reviewers have finished, or so long after the first serious objection. A writer whose
   * versions of one change came back `backOften` times waits `againMs` before the next one, and so does whoever gave one
   * back. Everybody else can go on at once. A reviewer whose serious point all others call none does not review that
   * change any more.
   */
  rounds: { waitMs: 48 * HOUR, backOften: 2, againMs: DAY },
  /** Counted from the last step, see `TaskRow.stepped_at`. As long as a review counts, see `evidenceMaxAgeMs`. */
  taskLifetimeMs: 14 * DAY,
  /** How often the board notes that a computer still asks. */
  seenEveryMs: 30 * DAY,
  releaseValidMs: 10 * MINUTE,
  /** Work does not end for so long after a permission ran out: its pull request can be open without a report. */
  unreportedMs: DAY,
  /**
   * How long only the writer can open the pull request, how long somebody else has for it, and how many get a try.
   * `closedMs`: whoever closed what they opened for somebody else gets nothing to open for so long.
   */
  openings: { writerMs: DAY, forMs: 30 * MINUTE, perChange: 5, closedMs: 30 * DAY },
  /**
   * When so many versions of one account within `withinMs` are dangerous, as two people say about each, and more than one
   * in `one_in`, it gets no work for a while. Longer the second time.
   */
  keptOut: { versions: 2, one_in: 3, withinMs: 30 * DAY, firstMs: 30 * DAY, againMs: 180 * DAY },
  /** Whoever leaves while others look at a change of theirs writes nothing for so long, see `leftInReview`. */
  leftInReviewMs: 30 * DAY,
  submissionWindowMs: 7 * DAY,
  listRefreshMs: 10 * MINUTE,
  /** The longer a pull request waits for its maintainer, the less often it is worth asking GitHub about it. */
  statesEveryMs: { least: 10 * MINUTE, most: 6 * HOUR },
  refreshesPerClaim: 2,
  issueReadsPerClaim: 3,
  /** Each costs up to ten requests to GitHub, see `GITHUB_REQUESTS`. */
  pullReadsPerClaim: 2,
  /** A pull request that was checked or cannot be checked is read again after this, to see whether the label is new. */
  pullAgainMs: HOUR,
  maxBackoffMs: DAY,
  /** Pull requests that the policy asks to check without a label. Older ones need the label. */
  standingAgeMs: 30 * DAY,
  /** Nobody should check half-finished work. */
  standingQuietMs: HOUR,
  standingPerAuthor: { atOnce: 1, perWeek: 2 },
  /** So many wait in the database. The rest is found when these are done. */
  standingKept: 20,
  /**
   * Policy files that are this short together took about 19 ms at most, whatever was in them, and twice as much
   * 34 ms; see `measure:policy`. A lower number would not help honest projects: a note that a cut off request leaves behind puts
   * their files aside for an hour.
   */
  harmlessPolicyLength: 2048,
  /** Many times what the longest honest files take. */
  slowPolicyMs: SECOND,
  /** Reading is over after this. A note that is still there belongs to a request that was ended. */
  policyReadingMs: 5 * SECOND,
  /** Files that were too slow are tried again after this. */
  slowPolicyAgainMs: HOUR,
  /** With fewer project owners than this nobody is drawn, or the first projects would wait for people who are not there. */
  ownersForChance: 3,
  /** Chance decided when at least so many people could have been drawn. */
  peopleForChance: 3,
  /**
   * After this one more person is drawn for a review that still waits. A shorter time helps whoever has many accounts,
   * see `measure:accounts`, and a longer one makes everybody wait for a computer that is off.
   */
  drawEveryMs: 12 * HOUR,
  /** Programs ask all day. That somebody still does is written down only so often. */
  askedAgainMs: 3 * HOUR,
  /** One request draws for so many changes at most. */
  drawsPerClaim: 5,
  /** For so many people that we know one new account takes part in a draw. With a few people it is a few more. */
  knownForOneNew: 3,
  /** So many of those we know and of the others are looked at for one draw. */
  peopleToDraw: 60,
  /** Of one account in 30 days, so many reports that a job must not be passed on count. More say something about them. */
  reportsPerOwner: 3,
  reportsMs: 30 * DAY,
  /** A project that stopped because of such reports starts again by itself after this. */
  stoppedMs: 7 * DAY,
  /** The operator sees projects whose work so many people gave back in the same time. */
  givenBackOften: 5,
  /** From so many reviews of one change on that ended without an answer, the maintainer hears of it. */
  unansweredReviews: 3,
  /** Nobody reviews the same author again so soon. */
  sameAuthorMs: 30 * DAY,
  /** A seat that is still open after this can go to somebody who reviewed the same author, so that nobody waits for ever. */
  seatWaitMs: 2 * DAY,
  /** A review is not handed out on facts older than this. */
  reviewFactsMs: 10 * MINUTE,
  /** How often maintenance compares idle work with GitHub again. */
  recheckOpenMs: 6 * HOUR,
  recheckSubmittedMs: DAY,
  recheckOnReadMs: 10 * MINUTE,
  recheckBatch: 5,
  /** Open tasks that one maintenance run looks at, from a random position on. */
  maintenanceTasks: 1000,
  /** A claim for any project reads this many waiting tasks at a time, and stops when it knows enough of them. */
  reviewsPerPage: 50,
  reviewPages: 6,
  /**
   * A project counts as new for this long, and until so many people finished something there. All new projects together
   * get one job in `oneIn` while others wait: whoever adds one after the other gets no more than that.
   */
  newProjects: { forMs: 30 * DAY, helpers: 2, oneIn: 5 },
  /**
   * With so many jobs today, and more than one in `oneIn` of all, the projects of one owner get no new work from people
   * who named no project, while others wait. Reviews of what has begun go on.
   */
  perProjectOwner: { least: 10, oneIn: 5 },
  /**
   * So many issues of a project one person can keep for themselves with a comment, the oldest ones. Of the people who
   * want the same issue, the first few are remembered.
   */
  spokenFor: { perPerson: 2, perIssue: 10 },
  /** What is offered can be gone once GitHub was read. So often a claim looks for something else. */
  claimRounds: 6,
  /** Permissions that ran out in one project, for which we look whether the pull request was opened without a report. */
  unreportedAtOnce: 5,
  /** One event of GitHub makes us look at so many tasks at most. */
  tasksPerEvent: 2,
  /** A signature takes up to a millisecond, and the free plan gives a whole run ten. The next run does the rest. */
  signaturesAtOnce: 6,
  /** Enough choices for a volunteer. Reading more would only cost more. */
  choices: 12,
  /** It looks at this many projects. For each kind of work it draws them from the projects of so many people. */
  projectsPerClaim: 12,
  peopleScanned: 24,
  /** The public list may cost this many read rows a day, under a third of the free quota, however long it is. */
  listRowsPerDay: 1_500_000,
  /** Below this many rows it is made anew every time, so that a small network sees every change at once. */
  listAlwaysNew: 500,
  cleanupBatch: 100,
  retentionEveryMs: DAY,
  /** How often it is noted that a timer ran. The slower one runs every 15 minutes, so within an hour each is noted. */
  timerNotedEveryMs: 45 * MINUTE,
  requestsPerMinute: 120,
  /** Requests to GitHub that one account may cause. */
  upstreamPerTenMinutes: 40,
  retryAfterS: 1800,
  /** Requests to GitHub that everybody without a device may cause together. */
  publicUpstreamPerTenMinutes: 60,
  /**
   * So many proofs of an account we look at in ten minutes. Whoever connects a computer gives theirs back. All of them
   * together are a quarter of what GitHub allows us in an hour. When strangers have used them up, an address without a
   * wrong try gets one look out of `firstTries`. Only somebody with hundreds of addresses can use up those as well, and
   * then nobody new gets in until they stop. `perAccount`: what an account did before takes several requests, and whoever
   * leaves can connect again. Enough for three computers and two mistakes.
   */
  proofs: { perAddress: 20, together: 200, firstTries: 100, perAccount: 5 },
  /**
   * Finding projects by their label: one search every five minutes, and a look at one project that it found. An owner
   * gets `perOwner` looks in `forgetMs`, and a project that does not take part gets the next one after that, or after
   * `failedMs` when GitHub did not answer. Together at most 288 looks a day.
   */
  finding: { againMs: 4 * MINUTE, perOwner: 3, forgetMs: 7 * DAY, failedMs: DAY },
  /** How often we look whether a name in a policy still belongs to the same account. */
  namesAgainMs: 7 * DAY,
  /** Once an hour. A little less, because the scheduled runs do not come to the second. */
  versionsAgainMs: 50 * MINUTE,
  /**
   * The line of a day comes an hour after midnight. A look at GitHub that did not end well is repeated after half an
   * hour. `daysAtOnce`: so many lines in one run after the board was off. `page`: so many in one answer.
   */
  record: { waitMs: HOUR, againMs: 30 * MINUTE, daysAtOnce: 3, page: 100 },
  /** New looks at GitHub in ten minutes for people who add a project without an account. */
  strangersRegister: { perAddress: 5, together: 30 },
  /** Until then the answer about a project that cannot take part stays the same. */
  registerAgainMs: 2 * MINUTE,
  /** While somebody else reads an issue list, which takes seconds. */
  retryWhileReadingS: 60,
  /** Of so many issues with a label we remember those that are free, and with fewer than `least` others as well. */
  issuesKept: { free: 100, least: 20 },
  /** Of so many issues we ask GitHub who put the label on, to find out whether somebody may read private notes. */
  issuesForSay: 20,
} as const;

/** What it costs to look at something on GitHub. The policy file always comes first and is one request. */
export const GITHUB_REQUESTS = {
  /** The issue comes in the same answer. */
  issue: 1,
  /** Whether somebody has a say in a project. */
  say: 2,
  pull_request: 1 + PULL_READ_REQUESTS.brief,
  /** The policy, both lists of issues, that of the pull requests and what became of ours. */
  lists: 5,
  /** Counted before a pull request is read for the first time, and corrected afterwards. */
  new_pull_request: 1 + PULL_READ_REQUESTS.facts + PULL_READ_REQUESTS.contents,
} as const;

export const RETENTION = {
  /** Patches and signed statements of work that nobody was allowed to open a pull request for. */
  discardedMs: 7 * DAY,
  /** The same for work with a permission: the evidence link in the pull request has to keep working for a while. */
  submittedMs: 90 * DAY,
  /** What only the maintainer can read. */
  privateNotesMs: 90 * DAY,
  /** For whose projects somebody new has helped. */
  helpedMs: 365 * DAY,
  /** Why people gave work back. */
  givenBackMs: 90 * DAY,
  /** Who wrote or read a plan. At one pull request a week, 50 parts take a year. */
  planPeopleMs: 365 * DAY,
  /** That somebody was kept out, counted from its end. Until then the next time is the second one. */
  keptOutMs: 180 * DAY,
  /** A computer that asks nothing any more. */
  idleMs: 365 * DAY,
  webhookMs: 7 * DAY,
  auditMs: 180 * DAY,
} as const;

export const BODY_LIMITS = { small: 16 * 1024, attestation: 128 * 1024 } as const;
export { DAY, HOUR, MINUTE };

/** When the Worker fetches what it needs for itself: the second time in `wrangler.jsonc`. */
export const LOOK_AROUND = '2-57/5 * * * *';
