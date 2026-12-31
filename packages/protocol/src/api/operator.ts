import { z } from 'zod';
import { DeviceIdSchema, DigestSchema, OwnerSchema, RepoRefSchema } from '../primitives.ts';

/** Board HTTP API, version 1. What the board says about itself, and what whoever runs it can do. */

export const InfoSchema = z.object({
  protocol: z.int(),
  board_key: z.string(),
  accepting_work: z.boolean(),
  releases_enabled: z.boolean(),
  simulated: z.boolean(),
  approved_recipes: z.array(DigestSchema),
});
export type Info = z.infer<typeof InfoSchema>;

export const AdminRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('kill_switch'), work: z.boolean(), releases: z.boolean() }),
  /** Revokes all devices of the account and keeps it from connecting again. */
  z.strictObject({ action: z.literal('revoke_owner'), login: OwnerSchema }),
  /** Lets a blocked account connect again, with a new device. Old devices stay revoked. */
  z.strictObject({ action: z.literal('unblock_owner'), login: OwnerSchema }),
  z.strictObject({ action: z.literal('revoke_device'), device_id: DeviceIdSchema }),
  z.strictObject({ action: z.literal('block_repository'), repository: RepoRefSchema, blocked: z.boolean() }),
  z.strictObject({ action: z.literal('metrics') }),
  /**
   * Sets the whole database back. `to`: a time, or `undo` for where the last one began. `blind`: also when nobody can
   * read any more who left since then, or whether the public record has its newest line.
   */
  z.strictObject({
    action: z.literal('go_back'),
    to: z.union([z.iso.datetime(), z.literal('undo')]),
    blind: z.boolean().optional(),
  }),
  /** Projects whose work was given back with a reason, and those that are stopped. */
  z.strictObject({ action: z.literal('projects_to_look_at') }),
]);
export type AdminRequest = z.infer<typeof AdminRequestSchema>;

export const ProjectsToLookAtSchema = z.object({
  /** The stopped ones first. The numbers count reports by different owners since `since`. */
  projects: z
    .array(
      z.object({
        repository: RepoRefSchema,
        stopped: z.boolean(),
        refused: z.int().min(0),
        suspicious: z.int().min(0),
        given_back: z.int().min(0),
        since: z.int(),
      }),
    )
    .max(100),
});
export type ProjectsToLookAt = z.infer<typeof ProjectsToLookAtSchema>;
