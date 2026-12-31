import {
  checkEligibility,
  checkRequested,
  type IssueSnapshot,
  issueContentDigest,
  issueText,
  planRequested,
  type RepoSnapshot,
  repoKey,
  type TaskEnvelope,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { eventsOf, IssueSchema, RepositorySchema, toIssue } from '../github-issue.ts';
import { readPublic, repoPath, Unanswered } from '../github-public.ts';

/**
 * Compares a job with the project at GitHub before an assistant gets it. Otherwise a service that was taken over could
 * give every computer any order in the name of a real project. It asks without a login, so this also works for people
 * who only review.
 */

const CompareSchema = z.object({ status: z.enum(['diverged', 'ahead', 'behind', 'identical']) });

function approved(task: TaskEnvelope, repo: RepoSnapshot, issue: IssueSnapshot): boolean {
  if (task.type === 'pull_request') return checkRequested(repo, issue, task.policy).wanted;
  if (task.type === 'plan') return planRequested(repo, issue, task.policy).wanted;
  const now = checkEligibility(repo, issue, task.policy);
  return now.eligible && now.type === task.type && same(now.acceptance, task.acceptance_criteria);
}

/** The words count, and not where a line ends. */
const words = (text: string): string => text.normalize('NFC').replace(/\s+/g, ' ').trim();
const same = (one: string[], other: string[]): boolean =>
  one.length === other.length && one.every((text, index) => words(text) === words(other[index]!));

export type Difference = {
  /** Finishes "It was given back, because ...". */
  why: string;
  /** False when GitHub could not be asked. */
  differs: boolean;
};

const differs = (why: string): Difference => ({ why, differs: true });

/** Null when the job is what stands in the project. The settings are compared with its files by the job itself. */
export async function whyNotAtGitHub(fetcher: typeof fetch, task: TaskEnvelope): Promise<Difference | null> {
  const { repository, baseline, untrusted } = task;
  const root = repoPath(repository);
  const at = `${root}/issues/${task.issue.number}`;
  const line = `${encodeURIComponent(baseline.commit)}...${encodeURIComponent(baseline.branch)}`;
  try {
    const project = await readPublic(fetcher, root, RepositorySchema);
    const issue = await readPublic(fetcher, at, IssueSchema);
    const events = await eventsOf(fetcher, at);
    if (!project || !issue || !events) return differs('the project or its issue is not at GitHub');
    const { data: facts } = project;
    if (repoKey({ owner: facts.owner.login, name: facts.name }) !== repoKey(repository))
      return differs('the project has another name at GitHub');
    if ((issue.data.pull_request !== undefined) !== (task.type === 'pull_request'))
      return differs('it is about something else at GitHub');
    const snapshot = toIssue(issue.data, events);
    const text = [snapshot.title, issueText(snapshot)];
    if (
      (await issueContentDigest(snapshot)) !== task.issue.content_digest ||
      !same(text, [untrusted.title, untrusted.body])
    )
      return differs('its text is not the one that stands in the project');
    const repo: RepoSnapshot = {
      ...{ owner: repository.owner, name: repository.name, is_public: !facts.private },
      ...{ is_archived: facts.archived, is_disabled: facts.disabled, is_fork: facts.fork },
      // Read again before a pull request is opened.
      accepts_outside_pull_requests: true,
      ...{
        default_branch: facts.default_branch,
        head: baseline.commit,
        license_spdx: null,
        policy_text: null,
      },
    };
    if (!approved(task, repo, snapshot)) return differs('the project does not ask for this');
    if (task.type !== 'pull_request' && facts.default_branch !== baseline.branch)
      return differs('it starts from another branch than the project');
    // GitHub also gives out the commits of copies under the name of the project. The second page has no files.
    const place = await readPublic(fetcher, `${root}/compare/${line}?per_page=1&page=2`, CompareSchema);
    return ['ahead', 'identical'].includes(place?.data.status ?? '')
      ? null
      : differs('it starts from a commit that is not in the project');
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    return { why: 'GitHub could not be asked whether the project wants it', differs: false };
  }
}
