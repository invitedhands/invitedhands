import { z } from 'zod';
import { digestOf } from './canonical.ts';
import { CommitSchema, OwnerSchema, RepoNameSchema } from './primitives.ts';
import { TEXT_PROBLEMS } from './shown.ts';

/** What GitHub says right now about a repository and an issue. Produced by a GitHub reader; consumed by pure rules. */

const login = z.string().max(100);
const instant = z.int().min(0);

export const RepoSnapshotSchema = z.strictObject({
  owner: OwnerSchema,
  name: RepoNameSchema,
  is_public: z.boolean(),
  is_archived: z.boolean(),
  is_disabled: z.boolean(),
  is_fork: z.boolean(),
  /** False when pull requests are disabled or limited to collaborators. */
  accepts_outside_pull_requests: z.boolean(),
  default_branch: z.string().min(1).max(250),
  head: CommitSchema,
  /** SPDX id GitHub detected, `NOASSERTION` for an unrecognised licence, or null when there is none. */
  license_spdx: z.string().max(100).nullable(),
  /** Left out when unknown. */
  topics: z.array(z.string().max(100)).max(100).optional(),
  policy_text: z.string().nullable(),
});

const IssueSnapshotSchema = z.strictObject({
  number: z.int().positive(),
  state: z.enum(['open', 'closed']),
  locked: z.boolean(),
  title: z.string(),
  body: z.string(),
  /** What GitHub displays, see `readShown`. Left out by sources that only know the Markdown. */
  shown: z
    .strictObject({
      ...{ text: z.string(), criteria: z.array(z.string()) },
      ...{ problem: z.string().min(1).nullable(), problem_code: z.enum(TEXT_PROBLEMS).nullable() },
    })
    .optional(),
  author: login.nullable(),
  /** True only when the author owns the repository. Members and collaborators may lack the right to label. */
  author_trusted: z.boolean(),
  /** What GitHub calls the author in this project. Left out when unknown. */
  author_kind: z.enum(['member', 'outside', 'bot']).optional(),
  /** Only for pull requests. Left out when unknown. */
  is_draft: z.boolean().optional(),
  /** Left out when unknown. */
  created_at: instant.optional(),
  assignees: z.array(login),
  /** Who wrote under it that they want to do it themselves, see `claimsOf`. Left out when unknown. */
  claimed: z.array(z.strictObject({ login, since: instant })).optional(),
  labels: z.array(z.string()),
  /**
   * The event that put each current label in place. `actor` is null when a bot, an app or an agent applied it,
   * because automation cannot consent. A label with no known event is left out.
   */
  label_events: z.array(
    z.strictObject({
      label: z.string(),
      actor: login.nullable(),
      /** GitHub's number for the account behind `actor`. Left out when unknown. */
      actor_id: z.int().positive().nullable().optional(),
      at: instant,
    }),
  ),
  /** Latest title change or body edit, or null when never edited. */
  edited_at: instant.nullable(),
  edited_by: login.nullable(),
  /** Open pull requests that reference or would close this issue. */
  competing_pull_requests: z.array(
    z.strictObject({ number: z.int().positive(), author: login.nullable(), head: z.string() }),
  ),
  /** Issues that have to be finished first and are still open. Left out when unknown. */
  open_blockers: z.int().min(0).optional(),
  /** GitHub calls them sub-issues. Left out when unknown. */
  parts: z.strictObject({ total: z.int().min(0), completed: z.int().min(0) }).optional(),
  /** The issue in the same repository that this one is a part of. Null when there is none, left out when unknown. */
  part_of: z.int().positive().nullable().optional(),
  /** All parts of that issue, this one included. */
  goal_parts: z.strictObject({ total: z.int().min(0), completed: z.int().min(0) }).optional(),
  /** True when a page limit was hit, so some of the facts above may be incomplete. */
  truncated: z.boolean(),
});

export type RepoSnapshot = z.infer<typeof RepoSnapshotSchema>;
export type IssueSnapshot = z.infer<typeof IssueSnapshotSchema>;

/** Binds an approval to the words that were approved. */
export function issueContentDigest(issue: Pick<IssueSnapshot, 'title' | 'body'>): Promise<string> {
  return digestOf({ title: issue.title.normalize('NFC'), body: issue.body.normalize('NFC') });
}
