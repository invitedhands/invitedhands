import { z } from 'zod';
import { hidesProse, hidesText } from './text.ts';

/** Shared by every artefact. Kept apart so the pull request checker does not pull in the policy parser. */

export const DigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
/** What Git calls a commit, and the content of a file. */
const gitId = z.string().regex(/^[0-9a-f]{40}$/);
export const CommitSchema = gitId;
export const BlobIdSchema = gitId;
/** One line of the public record. */
export const RecordRefSchema = z.strictObject({ number: z.int().positive(), digest: DigestSchema });
export type RecordRef = z.infer<typeof RecordRefSchema>;
/** Something that the board itself signed. What it may say stands in `record.ts`, where it is opened. */
export const BoardEnvelopeSchema = z.strictObject({
  payloadType: z.string().max(100),
  payload: z.string().max(4000),
  signatures: z.array(z.strictObject({ keyid: z.string().max(60), sig: z.string().max(100) })).length(1),
});
/** As long as a computer can keep it. */
export const TaskIdSchema = z.string().max(200);
export const DeviceIdSchema = z.string().regex(/^dev_[0-9a-f]{40}$/);

/** Names that end up in addresses and in Git commands, so nothing but GitHub's own alphabet is let in. */
export const OwnerSchema = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/);
export const RepoNameSchema = z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/);
export const RepoRefSchema = z.strictObject({ owner: OwnerSchema, name: RepoNameSchema });
export type RepoRef = z.infer<typeof RepoRefSchema>;
export function repoKey(repo: { owner: string; name: string }): string {
  return `${repo.owner}/${repo.name}`.toLowerCase();
}
/** GitHub's own number for a project. It never changes, and a name can go to somebody else. */
export const ProjectNumberSchema = z.int().positive();

/** One line that can be printed anywhere: no controls, line breaks or invisible characters. */
export const plainLine = (max: number) =>
  z
    .string()
    .max(max)
    .refine((text) => text.isWellFormed() && !/[\t\r]/.test(text) && !hidesText(text), {
      message: 'must be one line without control or invisible characters',
    });

/** Several lines in a maintainer's own words. */
export const prose = (max: number) =>
  z
    .string()
    .max(max)
    .refine((text) => text.isWellFormed() && !hidesProse(text), {
      message: 'must be text without control or invisible characters',
    });
