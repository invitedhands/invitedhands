import { ProjectNumberSchema, type RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { actor, numbered, OF_PROJECT, type Query, time } from './parts.ts';
import { type ApprovalFacts, UpstreamError } from './reader.ts';

/**
 * What GitHub shows everybody about who has a say in a project. With account numbers, because a login that was given up
 * can be registered again by a stranger.
 */

/** Forms and templates attach their labels within seconds, for whoever opens the issue. */
const TEMPLATE_MS = 2 * 60_000;
const PERSON = '__typename login ... on User { databaseId }';
const EVENTS = `createdAt
      author { __typename login }
      labelEvents: timelineItems(last: 100, itemTypes: [LABELED_EVENT]) {
        pageInfo { hasPreviousPage }
        nodes { __typename ... on LabeledEvent { createdAt label { name } actor { ${PERSON} } intent { intentId } } }
      }`;
/** The same for both, because their numbers come from one row. */
const LABELLED = `
  fragment Labelled on IssueOrPullRequest {
    ... on Issue { ${EVENTS} }
    ... on PullRequest { ${EVENTS} }
  }`;

export function buildApproversQuery(
  { owner, name }: RepoRef,
  { issues, login }: { issues: number[]; login: string },
): Query {
  const asked = numbered(
    'i',
    'Int!',
    issues,
    (number) => `issueOrPullRequest(number: ${number}) { ...Labelled }`,
  );
  return {
    query: `query Approvers(${[...OF_PROJECT, '$login: String!', ...asked.declared].join(', ')}) {
    repository(owner: $owner, name: $name, followRenames: false) {
      databaseId
      owner { ${PERSON} }
      assignableUsers(query: $login, first: 100) { nodes { __typename login databaseId } }
      ${asked.fields.join('\n      ')}
    }
  }${issues.length === 0 ? '' : LABELLED}`,
    variables: { owner, name, login, ...asked.variables },
  };
}

const Person = actor.unwrap().extend({ databaseId: z.int().nullish() });
const Labelled = z
  .object({
    createdAt: time,
    author: actor,
    labelEvents: z.object({
      pageInfo: z.object({ hasPreviousPage: z.boolean() }),
      nodes: z.array(
        z.object({
          __typename: z.literal('LabeledEvent'),
          createdAt: time,
          label: z.object({ name: z.string() }),
          actor: Person.nullable(),
          intent: z.unknown().optional(),
        }),
      ),
    }),
  })
  .nullable();
const ApproversNode = z
  .object({
    databaseId: ProjectNumberSchema,
    owner: Person,
    assignableUsers: z.object({ nodes: z.array(Person) }),
  })
  .catchall(Labelled);

/** `asked`: so many issues were in the query. */
export function toApprovalFacts(repository: unknown, asked: number): ApprovalFacts {
  const parsed = ApproversNode.safeParse(repository);
  if (!parsed.success) throw new UpstreamError('GitHub answered in an unexpected shape');
  const { databaseId, owner, assignableUsers, ...found } = parsed.data;
  const issues = Object.values(found);
  if (issues.length !== asked) throw new UpstreamError('GitHub left out an issue');
  // An organization is no person, and neither is a bot. Without its number, an account could be anybody.
  const person = (node: z.infer<typeof Person> | null): { login: string; id: number }[] =>
    node?.__typename === 'User' && node.databaseId != null
      ? [{ login: node.login, id: node.databaseId }]
      : [];
  return {
    project_id: databaseId,
    owner: person(owner)[0] ?? null,
    assignable: assignableUsers.nodes.flatMap(person),
    labelled_truncated: issues.some((issue) => issue?.labelEvents.pageInfo.hasPreviousPage === true),
    labelled: issues.flatMap((issue) =>
      (issue?.labelEvents.nodes ?? []).flatMap((event) => {
        const by_template =
          event.actor?.login.toLowerCase() === issue!.author?.login.toLowerCase() &&
          event.createdAt < issue!.createdAt + TEMPLATE_MS;
        const by_agent = event.intent !== null && event.intent !== undefined;
        return by_template || by_agent
          ? []
          : person(event.actor).map((by) => ({ label: event.label.name, by }));
      }),
    ),
  };
}
