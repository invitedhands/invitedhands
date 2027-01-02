import {
  type IssueSnapshot,
  ProjectNumberSchema,
  type RepoRef,
  RepoRefSchema,
  type RepoSnapshot,
  RepoSnapshotSchema,
  readShown,
} from '@invitedhands/protocol';
import { z } from 'zod';

/**
 * What the readers ask GitHub for and how they understand the answer, shared by issues and pull requests, so that the
 * same rules decide for both who counts as a person. Not part of the public interface of this package.
 */

/** A question to GitHub's GraphQL interface. */
export interface Query {
  query: string;
  variables: Record<string, unknown>;
}

/** What each question about one project declares. */
export const OF_PROJECT = ['$owner: String!', '$name: String!'];

/**
 * The same question once for each value: `p0: pullRequest(number: $p0)`, `p1: …`. The values travel as variables, because
 * strangers chose many of them. The answers have the same names.
 */
export function numbered(
  letter: string,
  type: string,
  values: readonly unknown[],
  field: (variable: string) => string,
): { declared: string[]; fields: string[]; variables: Record<string, unknown> } {
  const names = values.map((_, index) => `${letter}${index}`);
  return {
    declared: names.map((name) => `$${name}: ${type}`),
    fields: names.map((name) => `${name}: ${field(`$${name}`)}`),
    variables: Object.fromEntries(names.map((name, index) => [name, values[index]])),
  };
}

/** What GitHub says about the parts of a question that it did not answer. */
export const PartErrors = z
  .array(z.object({ type: z.string().optional(), path: z.array(z.unknown()).optional() }))
  .optional();

/** Names with any character that could end the qualifier of a search and begin another one do not exist on GitHub. */
export const isPossibleRepo = ({ owner, name }: RepoRef): boolean =>
  RepoRefSchema.safeParse({ owner, name }).success;

const ACTOR = '__typename login';

export const TEXT_FILE = `fragment TextFile on TreeEntry {
    oid type mode object { __typename ... on Blob { byteSize isBinary isTruncated text } }
  }`;

/** The repository and its policy. `files` are further entries at the head of the default branch. */
export const repositoryFields = (files: readonly string[] = []): string => `
      databaseId name visibility isArchived isDisabled isLocked isFork hasPullRequestsEnabled pullRequestCreationPolicy
      owner { login ... on User { databaseId } ... on Organization { databaseId } }
      licenseInfo { spdxId }
      repositoryTopics(first: 20) { nodes { topic { name } } }
      defaultBranchRef { name target { __typename oid ... on Commit { policy: file(path: $policy) { ...TextFile } ${files.join(' ')} } } }`;

/**
 * Text, labels, people and edits. The same words are valid for an issue and for a pull request. `text`: also what
 * stands below the title, which can be long.
 */
export const discussionFields = (text = true): string => `
      number locked title ${text ? 'body bodyHTML' : ''} authorAssociation createdAt lastEditedAt
      author { ${ACTOR} }
      editor { ${ACTOR} }
      assignedActors(first: 10) { totalCount nodes { __typename ... on User { login } ... on Bot { login } } }
      labels(first: 50) { totalCount nodes { name } }
      labelEvents: timelineItems(last: 100, itemTypes: [LABELED_EVENT, UNLABELED_EVENT]) {
        pageInfo { hasPreviousPage }
        nodes {
          __typename
          ... on LabeledEvent {
            createdAt label { name } actor { ${ACTOR} ... on User { databaseId } } intent { intentId }
          }
          ... on UnlabeledEvent { createdAt label { name } }
        }
      }
      renames: timelineItems(last: 1, itemTypes: [RENAMED_TITLE_EVENT]) {
        nodes { __typename ... on RenamedTitleEvent { createdAt actor { ${ACTOR} } } }
      }
      transfers: timelineItems(last: 1, itemTypes: [TRANSFERRED_EVENT]) { nodes { __typename } }`;

export const actor = z.object({ __typename: z.string(), login: z.string() }).nullable();
export const time = z.string().transform((text, ctx) => {
  const value = Date.parse(text);
  if (Number.isNaN(value)) ctx.addIssue({ code: 'custom', message: 'invalid time' });
  return value;
});
/** What became of a pull request, in our words. */
export const pullState = z
  .enum(['OPEN', 'CLOSED', 'MERGED'])
  .transform((state) => (({ OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' }) as const)[state]);
export const entry = z.object({ oid: z.string(), type: z.string(), mode: z.int() });
export const textEntry = entry
  .extend({
    object: z
      .object({
        __typename: z.string(),
        byteSize: z.int().optional(),
        isBinary: z.boolean().nullish(),
        isTruncated: z.boolean().optional(),
        text: z.string().nullish(),
      })
      .nullable(),
  })
  .nullable();
export const DiscussionNode = z.object({
  number: z.int(),
  locked: z.boolean(),
  title: z.string(),
  body: z.string(),
  bodyHTML: z.string(),
  authorAssociation: z.string(),
  createdAt: time,
  lastEditedAt: time.nullable(),
  author: actor,
  editor: actor,
  assignedActors: z.object({
    totalCount: z.int(),
    nodes: z.array(z.object({ __typename: z.string(), login: z.string().optional() }).nullable()),
  }),
  labels: z.object({ totalCount: z.int(), nodes: z.array(z.object({ name: z.string() })) }),
  labelEvents: z.object({
    pageInfo: z.object({ hasPreviousPage: z.boolean() }),
    nodes: z.array(
      z.object({
        __typename: z.enum(['LabeledEvent', 'UnlabeledEvent']),
        createdAt: time,
        label: z.object({ name: z.string() }),
        actor: actor.unwrap().extend({ databaseId: z.int().nullish() }).nullable().optional(),
        intent: z.unknown().optional(),
      }),
    ),
  }),
  renames: z.object({ nodes: z.array(z.object({ createdAt: time, actor })) }),
  transfers: z.object({ nodes: z.array(z.unknown()) }),
});

export const RepositoryNode = z.object({
  databaseId: ProjectNumberSchema,
  name: z.string(),
  visibility: z.string(),
  isArchived: z.boolean(),
  isDisabled: z.boolean(),
  isLocked: z.boolean(),
  isFork: z.boolean(),
  hasPullRequestsEnabled: z.boolean(),
  pullRequestCreationPolicy: z.string().nullable(),
  owner: z.object({ login: z.string(), databaseId: z.int().nullish() }),
  licenseInfo: z.object({ spdxId: z.string().nullable() }).nullable(),
  repositoryTopics: z.object({ nodes: z.array(z.object({ topic: z.object({ name: z.string() }) })) }),
  defaultBranchRef: z.object({
    name: z.string(),
    target: z.looseObject({ __typename: z.literal('Commit'), oid: z.string(), policy: textEntry }),
  }),
});

/** Regular files only: a symlink's text is a path, and following it would read something nobody named. */
export const isRegular = (value: { type: string; mode: number }): boolean =>
  value.type === 'blob' && (value.mode === 0o100644 || value.mode === 0o100755);

export function textOf(value: z.infer<typeof textEntry>): string | null {
  if (!value) return null;
  const blob = value.object;
  if (!isRegular(value) || !blob || blob.isBinary || blob.isTruncated || typeof blob.text !== 'string') {
    // Present but unreadable must not look like absent, because absence can mean "no objection".
    return '\u0000unreadable';
  }
  return blob.text;
}

export function toRepository(node: z.infer<typeof RepositoryNode>): RepoSnapshot {
  return RepoSnapshotSchema.parse({
    owner: node.owner.login,
    name: node.name,
    is_public: node.visibility === 'PUBLIC',
    is_archived: node.isArchived,
    is_disabled: node.isDisabled || node.isLocked,
    is_fork: node.isFork,
    accepts_outside_pull_requests:
      node.hasPullRequestsEnabled && (node.pullRequestCreationPolicy ?? 'ALL') === 'ALL',
    default_branch: node.defaultBranchRef.name,
    head: node.defaultBranchRef.target.oid,
    license_spdx: node.licenseInfo?.spdxId ?? null,
    topics: node.repositoryTopics.nodes.map((entry) => entry.topic.name),
    policy_text: textOf(node.defaultBranchRef.target.policy),
  });
}

export const MEMBER: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/**
 * GitHub tells members with a hidden membership apart only for other members. Everybody else sees them as
 * CONTRIBUTOR. They count as `outside` here, which only means that their pull request gets checked.
 */
export function authorKind({
  author,
  authorAssociation,
}: Pick<z.infer<typeof DiscussionNode>, 'author' | 'authorAssociation'>): IssueSnapshot['author_kind'] {
  if (author === null) return undefined;
  if (author.__typename !== 'User') return 'bot';
  return MEMBER.has(authorAssociation) ? 'member' : 'outside';
}

type Discussion = Omit<IssueSnapshot, 'state' | 'competing_pull_requests'>;

export function toDiscussion(node: z.infer<typeof DiscussionNode>): Discussion {
  const current = new Map(node.labels.nodes.map((label) => [label.name.toLowerCase(), label.name]));
  const events = new Map<string, IssueSnapshot['label_events'][number]>();
  for (const event of node.labelEvents.nodes) {
    const key = event.label.name.toLowerCase();
    if (event.__typename === 'UnlabeledEvent') {
      events.delete(key);
      continue;
    }
    const person =
      event.actor?.__typename === 'User' && (event.intent === null || event.intent === undefined);
    events.set(key, {
      label: event.label.name,
      actor: person ? event.actor!.login : null,
      ...(person && event.actor!.databaseId && { actor_id: event.actor!.databaseId }),
      at: event.createdAt,
    });
  }
  const author_kind = authorKind(node);
  const rename = node.renames.nodes[0];
  const renamedLast = rename !== undefined && rename.createdAt > (node.lastEditedAt ?? 0);
  return {
    number: node.number,
    locked: node.locked,
    title: node.title,
    body: node.body.replaceAll('\r\n', '\n'),
    shown: readShown(node.bodyHTML, node.body),
    author: node.author?.login ?? null,
    author_trusted: node.authorAssociation === 'OWNER',
    ...(author_kind ? { author_kind } : {}),
    created_at: node.createdAt,
    assignees: Array.from(
      { length: Math.max(node.assignedActors.totalCount, node.assignedActors.nodes.length) },
      (_, index) => node.assignedActors.nodes[index]?.login ?? 'unknown',
    ),
    labels: node.labels.nodes.map((label) => label.name),
    label_events: [...events.entries()].filter(([key]) => current.has(key)).map(([, event]) => event),
    edited_at: renamedLast ? rename.createdAt : node.lastEditedAt,
    edited_by: renamedLast ? (rename.actor?.login ?? null) : (node.editor?.login ?? null),
    truncated:
      node.labelEvents.pageInfo.hasPreviousPage ||
      node.labels.totalCount > node.labels.nodes.length ||
      // Label events from before a transfer were decided under another repository's permissions.
      node.transfers.nodes.length > 0,
  };
}
