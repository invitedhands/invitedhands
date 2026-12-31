import { ReviewAnswerSchema } from '@invitedhands/interop/assistant';
import { ChangesetSchema } from '@invitedhands/protocol';
import { z } from 'zod';
import type { ChangeAnswer, PlanAnswer } from '../contracts.ts';

/** What comes back when an assistant has handed in an answer. Checked once more, because others write adapters too. */

export { ReviewAnswerSchema };

const text = (max: number): z.ZodString => z.string().max(max);

export const ChangeAnswerSchema = z.strictObject({
  summary: text(1200),
  give_up_reason: text(600).nullable(),
  changeset: ChangesetSchema.nullable(),
}) satisfies z.ZodType<ChangeAnswer>;

/** Only the frame. What is wrong inside a plan is said in words. */
export const PlanAnswerSchema = z.strictObject({
  plan: z.unknown(),
  give_up_reason: text(600).nullable(),
}) satisfies z.ZodType<PlanAnswer>;
