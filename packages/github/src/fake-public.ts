import type { IssueSnapshot } from '@invitedhands/protocol';
import type { FakeGitHub } from './fake.ts';

/** What GitHub tells everybody without a login, from the facts of the stand-in that the board reads. For tests and the local demo. */

/** By `owner/name`: of which project it is a copy. */
export type Parents = { get(name: string): { parent: string } | undefined };

export interface Said {
  issue: number;
  login: string;
  text: string;
  at: number;
  /** The maintainer has hidden it. */
  hidden?: boolean;
}

/** `said`: the comments under all issues. */
export function publicGitHub(
  github: FakeGitHub,
  path: string,
  { copies, said = [] }: { copies?: Parents; said?: Said[] } = {},
): [number, unknown] {
  const [place = '', query] = path.split('?');
  const [, , owner, name, part, number, more] = place.split('/');
  if (github.outage) return [503, {}];
  // Everybody has the same number here.
  if (path.startsWith('/users/')) return [200, { login: owner, id: 4711 }];
  const copy = part === undefined ? copies?.get(`${owner}/${name}`) : undefined;
  if (copy) return [200, { name, fork: true, parent: { full_name: copy.parent } }];
  const repo = github.repos.get(`${owner}/${name}`.toLowerCase());
  if (!repo) return [404, {}];
  if (part === undefined)
    return [
      200,
      {
        ...{ name: repo.name, owner: { login: repo.owner }, private: !repo.is_public },
        ...{ archived: repo.is_archived, disabled: repo.is_disabled, fork: repo.is_fork },
        default_branch: repo.default_branch,
        pull_request_creation_policy: repo.accepts_outside_pull_requests ? 'all' : 'collaborators_only',
      },
    ];
  if (part === 'contents') {
    const wanted = place.split('/').slice(5).join('/');
    const text = repo.files[wanted];
    return text === undefined
      ? inFolder(Object.keys(repo.files), wanted)
      : [200, { encoding: 'base64', content: Buffer.from(text).toString('base64') }];
  }
  if (part === 'issues' && number === undefined) {
    const label = new URLSearchParams(query).get('labels');
    const found = github
      .issuesOf(repo)
      .filter(({ issue: { labels, state } }) => state === 'open' && labels.includes(label ?? ''));
    return [200, found.map((one) => shown(one, said))];
  }
  if (part === 'compare') {
    const known = number === `${repo.head}...${repo.default_branch}`;
    return known ? [200, { status: 'identical' }] : [200, { status: 'diverged' }];
  }
  if (part === 'pulls') {
    const [login, ref] = (new URLSearchParams(query).get('head') ?? '').split(':');
    const found = [...repo.pulls.values()].filter(
      (pull) => pull.head_owner === login && pull.head_ref === ref,
    );
    const facts = new Map(github.issuesOf(repo).map(({ issue }) => [issue.number, issue]));
    return [
      200,
      found.map((pull) => ({
        ...{ number: pull.number, title: facts.get(pull.number)?.title ?? '' },
        body: facts.get(pull.number)?.body ?? null,
        head: {
          ...{ ref, sha: pull.head_commit, user: { login } },
          repo: { full_name: `${login}/${repo.name}` },
        },
        base: { ref: pull.base_ref },
      })),
    ];
  }
  const one = github.issuesOf(repo).find(({ issue }) => issue.number === Number(number));
  if (part !== 'issues' || !one) return [404, {}];
  const { issue } = one;
  if (more === 'events')
    return [
      200,
      issue.label_events.map((event) => ({
        ...{ event: 'labeled', created_at: at(event.at), label: { name: event.label } },
        ...{ actor: user(event.actor), performed_via_github_app: null },
      })),
    ];
  if (more === 'comments')
    return [
      200,
      said
        .filter((one) => one.issue === issue.number)
        .map(({ login, text, at: when, hidden }) => ({
          ...{ user: user(login), created_at: at(when), body: text },
          minimized: hidden ? { reason: 'outdated' } : null,
        })),
    ];
  return [200, shown(one, said)];
}

/** What stands in a folder. The one at the top is there also without a file. */
function inFolder(files: readonly string[], folder: string): [number, unknown] {
  const start = folder === '' ? '' : `${folder}/`;
  const names = new Map(
    files
      .filter((file) => file.startsWith(start))
      .map((file) => file.slice(start.length).split('/'))
      .map(([name = '', ...more]) => [name, more.length > 0 ? 'dir' : 'file']),
  );
  if (names.size === 0 && folder !== '') return [404, {}];
  return [200, [...names].map(([name, type]) => ({ name, type }))];
}

const user = (login: string | null) => login && { login, type: 'User' };
const at = (ms: number | undefined): string => new Date(ms ?? 0).toISOString();
const shown = ({ issue, is_pull }: { issue: IssueSnapshot; is_pull: boolean }, said: readonly Said[]) => ({
  ...(is_pull ? { pull_request: {}, draft: issue.is_draft ?? false } : {}),
  ...{ number: issue.number, state: issue.state, locked: issue.locked, title: issue.title },
  ...{ body: issue.body, user: user(issue.author), author_association: 'NONE' },
  ...{ created_at: at(issue.created_at), assignees: issue.assignees.map((login) => ({ login })) },
  labels: issue.labels.map((label) => ({ name: label })),
  updated_at: at(Math.max(issue.created_at ?? 0, ...issue.label_events.map((event) => event.at))),
  comments: said.filter((one) => one.issue === issue.number).length,
});
