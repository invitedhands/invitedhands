import { DigestSchema, OwnerSchema, ProjectNumberSchema, RepoRefSchema, ROLES } from '@invitedhands/protocol';
import { z } from 'zod';

/** Local preferences. They stay on this device; the board never receives this file. */

/** The number tells the project that the person chose from another one that has its name now, see `names.ts`. */
const NamedSchema = RepoRefSchema.extend({
  number: ProjectNumberSchema.optional(),
  taken: z.literal(true).optional(),
});

export const ConfigSchema = z.strictObject({
  version: z.literal(1),
  board: z.url({ protocol: /^https?$/ }).nullable(),
  login: OwnerSchema.nullable(),
  /** Roles the supporter agreed to. Empty until onboarding finishes. */
  roles: z.array(z.enum(ROLES)).default([]),
  /** Whether this person also wants to suggest how large work can be split. */
  write_plans: z.boolean().default(false),
  adapter: z
    .string()
    .max(60)
    .nullable()
    .default(null)
    // Work without an assistant went before the first release. Whoever tried it is asked for an assistant again.
    .transform((name) => (name === 'manual' ? null : name)),
  /** Everything is stopped until the person says "resume". */
  paused: z.boolean().default(false),
  projects: z
    .array(NamedSchema.extend({ reason: z.enum(['manual', 'dependency', 'git_remote']) }))
    .max(200)
    .default([]),
  /** Licence conditions the person read and accepted. Accepting never raises the budget or starts anything. */
  commitments: z
    .array(
      NamedSchema.extend({
        contributions_per_month: z.int().min(1).max(20),
        /** Digest of the condition as shown, so that changed terms need a new decision. */
        condition_digest: DigestSchema,
        accepted_at: z.int(),
      }),
    )
    .max(200)
    .default([]),
  ignored_projects: z.array(z.string().max(140)).max(1000).default([]),
  budget: z
    .strictObject({
      /** Hard, locally enforced ceilings. */
      max_jobs_per_week: z.int().min(0).max(50).default(2),
      max_minutes_per_job: z.int().min(1).max(120).default(20),
      max_turns_per_job: z.int().min(1).max(200).default(40),
      /** Passed to agents that support it. An estimate made by the agent, not a billing limit. */
      max_estimated_usd_per_job: z.number().positive().max(100).nullable().default(2),
    })
    .prefault({}),
  /** Jobs that start by themselves. Off unless the person said yes to it, see also `consent.unattended`. */
  schedule: z.object({ enabled: z.boolean().default(false) }).prefault({}),
  /**
   * "Wherever help is needed", for jobs that the person sees first. Those of `projects` come first. Null as long as nobody
   * answered that question: then no chosen project means any.
   */
  wherever: z.boolean().nullable().default(null),
  /** A yes of its own. Without it, a job that starts by itself comes only from `projects`. */
  any_project: z.boolean().default(false),
  /** Whether what was downloaded for tests stays here for the next job. */
  keep_images: z.boolean().default(false),
  /** Whether finished changes are shown in the chat, where the assistant reads them. Otherwise only the person does. */
  read_in_chat: z.boolean().default(false),
  consent: z
    .strictObject({
      /** When the person confirmed each item, or null. */
      network: z.int().nullable().default(null),
      agent_use: z.int().nullable().default(null),
      attribution: z.int().nullable().default(null),
      unattended: z.int().nullable().default(null),
      /** Opening finished pull requests with the GitHub login that is on this computer already. We never see it. */
      github_login: z.int().nullable().default(null),
      /** Opening finished changes that somebody else wrote. A yes of its own, next to the one for the login. */
      open_for_others: z.int().nullable().optional(),
      /** Checks in their own projects, on top of the jobs a week. The short yes of the setup does not name them. */
      own_checks: z.int().nullable().optional(),
      /** Whether a plan paid for the jobs when the person said yes to `unattended`. Another way to pay is another question. */
      with_plan: z.boolean().nullable().optional(),
    })
    .prefault({}),
});
export type Config = z.infer<typeof ConfigSchema>;
