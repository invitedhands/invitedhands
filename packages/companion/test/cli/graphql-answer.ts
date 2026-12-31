import type { FakeGitHub } from '@invitedhands/github/fake';

/** Headings, lists and paragraphs are all that the issues of our tests have. */
const asPage = (text: string): string =>
  text
    .split('\n\n')
    .map((part) => {
      const [, heading] = /^## (.+)$/.exec(part) ?? [];
      if (heading) return `<h2>${heading}</h2>`;
      if (!part.startsWith('- ')) return `<p>${part}</p>`;
      return `<ul>${part.replace(/^- (.+)\n?/gm, '<li>$1</li>')}</ul>`;
    })
    .join('');

/** The same facts as the reader of the board, in the shape in which GitHub sends them to the program `gh`. */
export async function asGitHubSends(
  github: FakeGitHub,
  variables: Record<string, string | number>,
): Promise<unknown> {
  const named = (letter: string): [string, string][] =>
    Object.entries(variables).flatMap(([key, value]) =>
      new RegExp(`^${letter}\\d+$`).test(key) ? [[key, String(value)]] : [],
    );
  const [texts, blobs] = [named('t'), named('b')];
  const reading = await github.read({
    ...{ owner: String(variables.owner), name: String(variables.name) },
    ...(variables.issue === undefined ? {} : { issue: Number(variables.issue) }),
    ...{ text_files: texts.map(([, file]) => file), blob_paths: blobs.map(([, file]) => file) },
  });
  if (!reading) return null;
  const { repo, issue } = reading;
  const file = (text: string | null | undefined): unknown =>
    text == null
      ? null
      : {
          ...{ oid: 'f'.repeat(40), type: 'blob', mode: 0o100644 },
          object: { __typename: 'Blob', byteSize: text.length, isBinary: false, isTruncated: false, text },
        };
  const user = (login: string | null): unknown => login && { __typename: 'User', login };
  const at = (ms: number): string => new Date(ms).toISOString();
  const none = { totalCount: 0, nodes: [] };
  const page = { pageInfo: { hasPreviousPage: false } };
  return {
    ...{ databaseId: 1, name: repo.name, visibility: 'PUBLIC' },
    ...{ isArchived: repo.is_archived, isDisabled: false },
    ...{ isLocked: false, isFork: false, hasPullRequestsEnabled: true },
    pullRequestCreationPolicy: repo.accepts_outside_pull_requests ? 'ALL' : 'COLLABORATORS_ONLY',
    ...{ owner: { login: repo.owner }, licenseInfo: { spdxId: 'MIT' }, repositoryTopics: { nodes: [] } },
    defaultBranchRef: {
      name: repo.default_branch,
      target: {
        ...{ __typename: 'Commit', oid: repo.head, policy: file(repo.policy_text) },
        ...Object.fromEntries(texts.map(([key, path]) => [key, file(reading.text_files[path])])),
        ...Object.fromEntries(
          blobs.map(([key, path]) => {
            const oid = reading.blobs[path];
            return [key, oid ? { oid, type: 'blob', mode: 0o100644 } : null];
          }),
        ),
      },
    },
    issue: issue && {
      ...{ number: issue.number, state: issue.state.toUpperCase(), locked: false, title: issue.title },
      ...{ body: issue.body, bodyHTML: asPage(issue.body) },
      ...{ authorAssociation: 'NONE', createdAt: at(issue.created_at ?? 0), lastEditedAt: null },
      ...{ author: user(issue.author), editor: null, assignedActors: none },
      labels: { totalCount: issue.labels.length, nodes: issue.labels.map((name) => ({ name })) },
      labelEvents: {
        ...page,
        nodes: issue.label_events.map((event) => ({
          ...{ __typename: 'LabeledEvent', createdAt: at(event.at), label: { name: event.label } },
          ...{ actor: user(event.actor), intent: null },
        })),
      },
      ...{ renames: { nodes: [] }, transfers: { nodes: [] }, parent: null, closing: none },
      ...{ issueDependenciesSummary: { blockedBy: 0 }, subIssuesSummary: { total: 0, completed: 0 } },
      mentions: { ...page, nodes: [] },
    },
  };
}
