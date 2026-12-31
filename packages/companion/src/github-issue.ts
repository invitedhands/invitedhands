import { type IssueSnapshot, readShown } from '@invitedhands/protocol';
import { z } from 'zod';
import { readPublic, Unanswered } from './github-public.ts';

/** An issue as GitHub shows it to everybody, in the form that the rules of the protocol judge. */

/** Milliseconds. */
export const GitHubTime = z.string().transform((text, ctx) => {
  const value = Date.parse(text);
  if (Number.isNaN(value)) ctx.addIssue({ code: 'custom', message: 'invalid time' });
  return value;
});
const PersonSchema = z.object({ login: z.string(), type: z.string() }).nullable();
export const RepositorySchema = z.object({
  ...{ name: z.string(), owner: z.object({ login: z.string() }), private: z.boolean() },
  ...{ archived: z.boolean(), disabled: z.boolean(), fork: z.boolean(), default_branch: z.string() },
  has_pull_requests: z.boolean().optional(),
  pull_request_creation_policy: z.string().optional(),
  /** Of a copy: the project itself. */
  parent: z.object({ full_name: z.string() }).nullish(),
});
export const IssueSchema = z.object({
  ...{ number: z.int(), state: z.enum(['open', 'closed']), locked: z.boolean(), title: z.string() },
  ...{ body: z.string().nullable(), body_html: z.string().nullish(), user: PersonSchema },
  ...{ author_association: z.string(), created_at: GitHubTime, draft: z.boolean().optional() },
  assignees: z.array(z.object({ login: z.string() })),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  pull_request: z.unknown().optional(),
  comments: z.int().optional(),
  updated_at: z.string().optional(),
});
export type Events = z.infer<typeof EventsSchema>;
const EventsSchema = z.array(
  z.object({
    ...{ event: z.string(), created_at: GitHubTime, actor: PersonSchema.optional() },
    label: z.object({ name: z.string().nullable() }).optional(),
    performed_via_github_app: z.unknown().optional(),
  }),
);
/** The same reading of label events as the service has: the last one of each label that is there now. */
function labelEvents(events: Events, labels: string[]): IssueSnapshot['label_events'] {
  const last = new Map<string, IssueSnapshot['label_events'][number]>();
  for (const { event, label, actor, created_at: at, performed_via_github_app: app } of events) {
    const name = label?.name;
    if (!name) continue;
    if (event === 'unlabeled') last.delete(name.toLowerCase());
    if (event !== 'labeled') continue;
    const person = actor?.type === 'User' && app == null;
    last.set(name.toLowerCase(), { label: name, actor: person ? actor.login : null, at });
  }
  const now = new Set(labels.map((name) => name.toLowerCase()));
  return [...last].flatMap(([name, event]) => (now.has(name) ? [event] : []));
}

/** Every comment that mentions somebody is an event as well, so a page is full before many labels were seen. */
const MOST_PAGES = 5;

export async function eventsOf(fetcher: typeof fetch, at: string): Promise<Events | null> {
  const all: Events = [];
  for (let page = 1; page <= MOST_PAGES; page++) {
    const found = await readPublic(fetcher, `${at}/events?per_page=100&page=${page}`, EventsSchema);
    if (!found) return null;
    all.push(...found.data);
    if (!found.more) return all;
  }
  // Nobody can tell from here, which is no reason to distrust the service.
  throw new TooLong();
}
export class TooLong extends Unanswered {}

const MEMBERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export function toIssue(issue: z.infer<typeof IssueSchema>, events: Events): IssueSnapshot {
  const body = (issue.body ?? '').replaceAll('\r\n', '\n');
  const labels = issue.labels.map((label) => (typeof label === 'string' ? label : label.name));
  return {
    ...{ number: issue.number, state: issue.state, locked: issue.locked, title: issue.title, body },
    ...(issue.body_html ? { shown: readShown(issue.body_html, body) } : {}),
    author: issue.user?.login ?? null,
    author_trusted: issue.author_association === 'OWNER',
    author_kind:
      issue.user?.type === 'Bot' ? 'bot' : MEMBERS.has(issue.author_association) ? 'member' : 'outside',
    ...(issue.draft === undefined ? {} : { is_draft: issue.draft }),
    created_at: issue.created_at,
    assignees: issue.assignees.map(({ login }) => login),
    labels,
    label_events: labelEvents(events, labels),
    // Nobody can ask for these two without a login. They are read again before a pull request is opened.
    ...{ edited_at: null, edited_by: null, competing_pull_requests: [] },
    truncated: events.some(({ event }) => event === 'transferred'),
  };
}
