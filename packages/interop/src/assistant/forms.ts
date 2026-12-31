import { FindingSchema, NextStepSchema, PLATFORM_LIMITS, PlanSchema } from '@invitedhands/protocol';
import { z } from 'zod';
import { WORDS } from './words.ts';

/** What an assistant may hand in. The same forms are shown to it and used to check what comes back. */

const text = (max: number): z.ZodString => z.string().max(max);

/** Those of the maintainer, and those that we add. An attestation holds as many. */
const MAX_STATEMENTS = 40;

export const ReviewAnswerSchema = z.strictObject({
  verdict: z.enum(['pass', 'fail', 'inconclusive']),
  issue_reproduced: z.enum(['yes', 'no', 'not_applicable', 'not_attempted']),
  findings: z
    .array(FindingSchema.extend({ already_there: z.boolean().optional().describe(WORDS.already_there) }))
    .max(PLATFORM_LIMITS.maxFindings),
  checklist: z
    .array(
      z.strictObject({
        number: z.int().min(1).max(MAX_STATEMENTS),
        holds: z.enum(['yes', 'no', 'not_applicable']),
        note: text(300),
      }),
    )
    .max(MAX_STATEMENTS),
  earlier: z
    .array(
      z.strictObject({
        number: z.int().min(1).max(MAX_STATEMENTS),
        state: z.enum(['solved', 'not_solved', 'was_none']),
        note: text(300),
      }),
    )
    .max(MAX_STATEMENTS)
    .optional()
    .describe(WORDS.earlier),
  next_step: z
    .strictObject({
      step: NextStepSchema.shape.step,
      why: NextStepSchema.shape.why.optional(),
      reason: text(300),
    })
    .optional()
    .describe(WORDS.next_step),
  summary: text(1200),
});
export type ReviewAnswer = z.infer<typeof ReviewAnswerSchema>;

/** One of `edits`, `text` and `remove`. Said in words and not in the form, because not every app understands that. */
const FileSchema = z.strictObject({
  path: text(240),
  edits: z
    .array(
      z.strictObject({ old: text(PLATFORM_LIMITS.fileBytes).min(1), new: text(PLATFORM_LIMITS.fileBytes) }),
    )
    .min(1)
    .max(200)
    .optional(),
  text: text(PLATFORM_LIMITS.fileBytes).optional(),
  remove: z.literal(true).optional(),
});
export type FileAnswer = z.infer<typeof FileSchema>;

export const ChangeAnswerSchema = z.strictObject({
  summary: text(1200),
  give_up_reason: text(600).nullable(),
  files: z.array(FileSchema).max(PLATFORM_LIMITS.maxFiles),
  finished: z.boolean().default(true).describe(WORDS.finished),
});
export type ChangeAnswer = z.infer<typeof ChangeAnswerSchema>;

/** Only the frame. What is wrong inside of a plan is said by its place, so that the assistant can correct it. */
export const PlanAnswerSchema = z.strictObject({
  plan: z.unknown(),
  give_up_reason: text(600).nullable().default(null),
});
export type PlanAnswer = z.infer<typeof PlanAnswerSchema>;

/** What the assistant is told instead of the frame. */
export const PlanForm = z.strictObject({
  plan: PlanSchema.omit({ schema: true }).nullable(),
  give_up_reason: text(600).nullable(),
});

export const jsonForm = (schema: z.ZodType): Record<string, unknown> => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: 'input' });
  return rest;
};
