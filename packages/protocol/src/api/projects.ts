import { z } from 'zod';
import { type NextStep, NextStepSchema } from '../attestation.ts';
import { ChangesetSchema } from '../changeset.ts';
import { readable } from '../later.ts';
import { ConditionSchema, TASK_TYPES, TEST_PROFILES } from '../policy.ts';
import { CommitSchema, OwnerSchema, ProjectNumberSchema, RepoRefSchema } from '../primitives.ts';
import { SaidSchema } from '../sentences.ts';
import { EvidenceSchema } from './evidence.ts';

/** Board HTTP API, version 1. What a project reads about itself and its changes, and what it answers. */

export const RepoEntrySchema = z.object({
  owner: z.string(),
  name: z.string(),
  /** Whoever chose this project keeps the number, so that nobody gets their help by taking over the name. */
  number: ProjectNumberSchema.optional(),
  accepting: z.boolean(),
  types: readable(z.enum(TASK_TYPES)),
  test_profile: z.enum(TEST_PROFILES).nullable(),
  submission_mode: z.enum(['preview', 'verified_only']).nullable(),
  invitation: z.string().nullable(),
  suggested_share_percent: z.int().nullable(),
  /** Set when the maintainer's licence makes contribution a condition of use. */
  condition: ConditionSchema.extend({ status: z.enum(['declared', 'license_conflict']) }).nullable(),
  /** Issues that somebody can begin now, and changes and plans that wait for their next version. */
  implementations_wanted: z.int().min(0),
  reviews_wanted: z.int().min(0),
  /**
   * Checks that only people can do whom the policy names for them: the final check when everything else is done, and the
   * security review where `quality.security_reviewers` says whose it is. Nobody else needs to come for these.
   */
  final_checks_wanted: z.int().min(0).default(0),
  /** Changes whose open checks the people of the project may do themselves by now, see `ClaimRequest.finish`. */
  own_checks_due: z.int().min(0).optional(),
  /** Pull requests that already exist and wait for a check. */
  checks_wanted: z.int().min(0).default(0),
  /** The project brings its own image and commands. People see this before they choose it. */
  own_commands: z.boolean().default(false),
  /** True when only people whom the maintainer named get work here. They have to name the project themselves. */
  by_invitation: z.boolean().optional(),
  checked_at: z.int(),
});
export type RepoEntry = z.infer<typeof RepoEntrySchema>;
export const RepoListSchema = z.object({ repositories: readable(RepoEntrySchema) });

/**
 * `not_solved`: a reviewer of a later version says so. `was_none`: all of them say that it never was a problem. A state
 * that came later reads as open, so nobody takes such a point for solved.
 */
export const PointStateSchema = z.enum(['open', 'solved', 'not_solved', 'was_none']).catch('open');
export type PointState = z.infer<typeof PointStateSchema>;

/** What the board counted itself, with the gaps of our own sentences. */
export const CountedSchema = z.discriminatedUnion('says', [
  z.object({
    says: z.literal('same_test_failed'),
    with: z.object({ number: z.int().min(2), of: z.int().min(2) }),
  }),
  z.object({ says: z.literal('same_point_again'), with: z.object({ number: z.int().min(2) }) }),
  z.object({ says: z.literal('reviewers_disagree') }),
  z.object({ says: z.literal('many_versions'), with: z.object({ number: z.int().positive() }) }),
]);
export type Counted = z.infer<typeof CountedSchema>;

/** A change in which reviewers found something serious. Volunteers go on with it, whoever is there. */
export const WentBackSchema = z.object({
  issue: z.int().positive(),
  title: z.string().max(300).nullable(),
  /** Versions that were handed in, new starts included. */
  versions: z.int().positive(),
  /** Which review it is at, or waits for. Begins with 1 again after a new start. */
  review: z.int().positive(),
  /**
   * `writing`: it waits for the next version, or somebody writes it. `asks_project`: volunteers do not go on until
   * somebody of the project says how. `put_aside`: nobody did, so it has ended. `newer`: never sent. An older program
   * reads this when the board has a state that it does not know, or it could not read the list at all.
   */
  state: z.enum(['writing', 'reviewing', 'asks_project', 'put_aside', 'newer']).catch('newer'),
  /** Serious points since the last start. Words of strangers, and nothing about safety: everybody can read this. */
  points: z.array(z.object({ text: z.string().max(1000), state: PointStateSchema })).max(100),
  /** How many there are about safety. */
  safety: z.object({ open: z.int().min(0), solved: z.int().min(0) }),
  /** Only while the project is asked, and after that when nobody answered. */
  counted: readable(CountedSchema, 20),
  /** What the reviewers chose from a fixed list. `words`: of one of them, a stranger. */
  chosen: z
    .object({
      reason: NextStepSchema.shape.why.unwrap().catch('other'),
      how_many: z.int().positive(),
      of: z.int().positive(),
      words: z.string().max(300).nullable(),
    })
    .nullable(),
  /** The test that failed in several versions. Its name is text of a stranger. `path`: null when nobody knows it. */
  test: z.object({ name: z.string().max(500), path: z.string().max(240).nullable() }).nullable(),
  /** Since the last version came or the last review was complete, to the hour. */
  since: z.int(),
  /** Without a word from the project it ends then. Null while volunteers go on. */
  put_aside_at: z.int().nullable(),
});
export type WentBack = z.infer<typeof WentBackSchema>;
export type WhyAsked = NonNullable<NextStep['why']>;

/**
 * What the board itself writes into the `reason` of a result, where an objection is not quoted. Everything else there was
 * written by a stranger, so whoever shows it says which of the two it is.
 */
export const BOARD_REASONS = {
  serious: 'a serious security objection; read the report',
  private: 'an objection that only the maintainer can read',
  unknown: 'read the report',
} as const;
export const isByBoard = (reason: string): boolean => Object.values<string>(BOARD_REASONS).includes(reason);

/**
 * Everything in one project that waits for its maintainer, most useful first, and nothing that is not public anyway.
 * One list to ask for, instead of a comment, label or e-mail for each entry.
 */
export const ResultListSchema = z.object({
  repository: RepoRefSchema,
  /** Our own pull requests that are open now. At the limit nothing new starts. */
  open_pull_requests: z.object({ now: z.int().min(0), limit: z.int().min(0) }),
  results: readable(
    z.object({
      pull_request: z.int().positive(),
      /** From GitHub, so a stranger may have written it. Null when it is not known. */
      title: z.string().max(300).nullable(),
      /** `contribution`: made by our volunteers. `check`: an existing one that they looked at. */
      kind: z.enum(['contribution', 'check']),
      /** `outdated`: it was looked at, and there are newer commits since. */
      result: z.enum(['verified', 'no_objection', 'objections', 'in_progress', 'outdated']),
      /** The commit this is about. After another push it says nothing. */
      head_commit: CommitSchema.nullable(),
      /** The first objection. Written by a stranger or their agent. */
      reason: z.string().max(300).nullable(),
      /** What the automatic checks only suspect. It stopped nothing, and a person should look at it. */
      notes: z.array(z.string().max(300)).max(20).default([]),
      /**
       * Whether a volunteer ran the tests of the project with this change. Null when there is nothing to run, and
       * while the result does not say anything about the pull request as it is now.
       */
      tests_run: z.boolean().nullable().default(null),
      evidence_url: z.string().nullable(),
      decided_at: z.int().nullable(),
    }),
    100,
  ),
  /**
   * Changes on which nobody works right now although checks are missing, longest wait first. Only on the first page.
   */
  open_checks: readable(
    z.object({
      kind: z.enum(['issue', 'pull_request']),
      number: z.int().positive(),
      title: z.string().max(300).nullable(),
      /** One entry for each open seat, in the order in which they can be done. */
      missing: z.array(z.enum(['correctness', 'security', 'test_run', 'final'])).min(1),
      /** To the hour. */
      since: z.int(),
      /** From then on the people of the project may do it themselves. Null when its policy says never. */
      yours_from: z.int().nullable(),
      /** The security review is missing, and only people can do it whom the policy names for it, now as well as later. */
      named: z.literal(true).optional(),
    }),
    100,
  ).optional(),
  /**
   * Issues that nobody can start on, because somebody has: until the change is sent, a preview or given up. Some stand in
   * another list as well. It says neither who nor since when. Only on the first page.
   */
  under_way: z.array(z.int().positive()).max(100).optional(),
  /** Changes in which reviewers found something serious, those that wait for the project first. Only on the first page. */
  went_back: z.array(WentBackSchema).max(100).optional(),
  /**
   * What a maintainer asked for and nobody can take now, or their label would do nothing and nobody would say why.
   * Only on the first page.
   */
  refused: readable(
    z.object({
      kind: z.enum(['issue', 'pull_request']),
      number: z.int().positive(),
      title: z.string().max(300).nullable(),
      reason: SaidSchema,
      /** When it is looked at again without anybody doing something. Null when the maintainer has to act first. */
      again_at: z.int().nullable(),
      /** When we looked at it last. Whatever changed after that, we do not know yet. Null when we know it without a look. */
      looked_at: z.int().nullable().default(null),
    }),
    100,
  ).default([]),
  /**
   * Work in parts whose security review of all parts together found something serious. Some of that code is merged
   * already, so this never says what was found: only the maintainer can read it. Only on the first page.
   */
  about_goals: z
    .array(
      z.object({
        goal: z.int().positive(),
        /** The part whose review it was. */
        part: z.int().positive(),
        at: z.int(),
      }),
    )
    .max(100)
    .default([]),
  /**
   * Finished changes for a project that only wants previews, the newest first. Nothing of them was sent, and nobody can
   * send them. Only on the first page.
   */
  previews: z
    .array(
      z.object({
        issue: z.int().positive(),
        /** From the issue, so a stranger may have written it. */
        title: z.string().max(300),
        notes: z.array(z.string().max(300)).max(20),
        /** Leads to a `Preview`, which everybody can open. */
        preview_url: z.string().max(500),
        decided_at: z.int(),
      }),
    )
    .max(20)
    .default([]),
  /** How many of these two did not fit. */
  left_out: z.object({ refused: z.int().min(0), previews: z.int().min(0) }),
  /** More open issues have the label than the oldest 100 that we read. Only on the first page. */
  more_open: z.boolean().default(false),
  /** Ask again with this value as `cursor` for the rest. Null at the end. */
  next: z.string().max(200).nullable(),
});
export type ResultList = z.infer<typeof ResultListSchema>;

/** What somebody of a project says about a change that volunteers cannot finish. It approves nothing. */
export const AnswerRequestSchema = z
  .strictObject({
    issue: z.int().positive(),
    /** `versions` of what they read, so that an answer to something older is refused. */
    version: z.int().positive(),
    /**
     * `explain`: it goes on, and the next ones get `words`. `test_is_right`: it goes on, and the next ones hear that the
     * tests and the checklist stay as they are. `go_on`: without a word, for example after a change in the project.
     * `start_over`: from the code of the project as it is then. `drop`: nobody works on it until the issue is approved
     * again.
     */
    answer: z.enum(['explain', 'test_is_right', 'go_on', 'start_over', 'drop']),
    words: z.string().trim().min(10).max(300).optional(),
  })
  .refine(({ answer, words }) => (answer === 'explain') === (words !== undefined), {
    path: ['words'],
    message: 'only an explanation has words, and it needs some',
  });
export type AnswerRequest = z.infer<typeof AnswerRequestSchema>;

/** Words of a stranger or of their agent. */
const WholePointSchema = z.object({
  text: z.string().max(1000),
  safety: z.boolean(),
  state: PointStateSchema,
});

/**
 * One change that went back, for the owner of the project and whoever may approve work there. Everybody else reads
 * `went_back`, which leaves out the words about safety. No verification code: nobody has finished it.
 */
export const UnfinishedSchema = z.object({
  issue: z.int().positive(),
  versions: z.int().positive(),
  /** The last version. Null after a new start, until somebody has handed one in. */
  change: ChangesetSchema.nullable(),
  /** All serious points of this start, those about safety as well. */
  points: z.array(WholePointSchema).max(100),
  /** The last version before the newest start, unless it was given up because somebody was blocked, left or did harm. */
  given_up: z.object({ change: ChangesetSchema, points: z.array(WholePointSchema).max(100) }).nullable(),
});
export type Unfinished = z.infer<typeof UnfinishedSchema>;

/** What became of the request to split one issue. When nobody asked for that, the answer is `not_found`. */
export const PlanAnswerSchema = z.object({
  /** `waiting`: nobody has taken it yet. `in_work`: somebody writes or reads it. */
  state: z.enum(['waiting', 'in_work', 'ready']),
  /** With a signed `PlanReport` as its certificate. Null until it is ready. */
  evidence: EvidenceSchema.nullable(),
  /** The text of the issue has changed since the plan was written. Left out until there is a plan. */
  outdated: z.boolean().optional(),
});
export type PlanAnswer = z.infer<typeof PlanAnswerSchema>;

/**
 * What only the maintainers of a project may know, unread before read: remarks about code that is merged already, and
 * objections that nobody else reads. Only an account that may approve work in the project gets an answer.
 */
export const PrivateNotesSchema = z.object({
  notes: z
    .array(
      z.object({
        /** The issue, the goal or the pull request that it is about. */
        number: z.int().positive(),
        /** The part of a large piece of work whose review it comes from. */
        part: z.int().positive().nullable(),
        /** False for a remark next to an approval. */
        objects: z.boolean(),
        at: z.int(),
        /** Null when nobody with a say in the project has read it before. */
        read_at: z.int().nullable(),
        /** Words of a stranger or of their agent. */
        said: z.array(z.string().max(4000)).max(100),
      }),
    )
    .max(200),
  /** Unread notes that did not fit. They come once these are read. */
  more: z.int().min(0),
  /**
   * For a project with a list of people (`volunteers.only`, with the trusted reviewers): how many are on it, and how
   * many of them have asked for work there by its name in the last four weeks. No names. Null when everybody may help.
   */
  people: z
    .object({ listed: z.int().min(0), joined: z.int().min(0) })
    .nullable()
    .default(null),
  /**
   * Names in the policy that do not count. `none`: there is no such account. `another`: it is not the account that had
   * this name when we first read it there. To let that one in, take the name out, and put it back a day later.
   */
  names: readable(z.object({ login: OwnerSchema, account: z.enum(['none', 'another']) }), 300).default([]),
});
export type PrivateNotes = z.infer<typeof PrivateNotesSchema>;
