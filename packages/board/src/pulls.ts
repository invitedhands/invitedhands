import { type GitHubReader, type PullReading, type PullWanted, UpstreamError } from '@invitedhands/github';
import { assessContents, pullRequestProblems } from '@invitedhands/interop';
import {
  type Changeset,
  checkRequested,
  type GateCheck,
  issueContentDigest,
  type Policy,
  type Reason,
  type RepoRef,
  repoKey,
  sentencesOf,
  sha256,
  staticChecks,
  type TaskEnvelope,
  URI,
  untestable,
} from '@invitedhands/protocol';
import { namedIn, neededProfile, whoAsked } from './assignment.ts';
import { changesetText, outlineText } from './changeset.ts';
import { LARGEST_PULL_KIB } from './config.ts';
import type { OwnPolicy, Project, Projects } from './consent.ts';
import { ODD_TITLE, ownChecksOf, taskOf } from './envelope.ts';
import { reasonsOf } from './refused.ts';
import { listText } from './results.ts';
import { approvalOf, type NewPullCheck, type PullOption, type PullRefusal, personKey } from './rows.ts';

/**
 * Pull requests that exist already and wait for an independent check: which of them can be checked, and whether that
 * is still wanted. Everything is about one commit. Who makes the pull request can push at any moment.
 */

const PUSHED: Reason = {
  code: 'changed_after_label',
  message: 'it was changed after the label was put on, so somebody has to put the label on again',
};

/** Such a check happens once for each pull request, see `PullOption.standing`. */
const BY_POLICY = 'policy';
const NOT_ITS_TURN: Reason = {
  code: 'not_asked_for',
  message:
    'nobody who may do so put the label on, and without it other pull requests of the project come first',
};
const JUST_CHANGED: Reason = {
  code: 'just_changed',
  message: 'it was changed a short time ago, so it has to wait',
};
const PROJECT_MOVED: Reason = {
  code: 'project_moved',
  message: 'the repository was renamed, moved or deleted',
};
const GONE: Reason = { code: 'gone', message: 'the pull request does not exist' };
const NOT_SHOWN: Reason = { code: 'not_shown', message: 'GitHub could not show it when we last looked' };
const UNTESTABLE: Reason = {
  code: 'pull_request_untestable',
  message: 'it changes code, and the policy names no way to test code',
};
const namesOnly = ({ merge_base, files }: PullReading): Changeset => ({
  schema: URI.candidate,
  baseline_commit: merge_base,
  files: files.map(({ path }) => ({ path, op: 'modify', before: null, after: null, hunks: [] })),
});

/** Known before any content is read. The larger version of a file decides, because both have to be compared. */
const filesSize = (files: PullReading['files']): number =>
  files.reduce((sum, { before, after }) => sum + Math.max(before?.size ?? 0, after?.size ?? 0), 0);

/** An approval of this pull request that can still be used. */
interface Asked {
  approval: string;
  epoch: number;
  /** Otherwise the policy asks for it, see `PullOption.standing`. */
  labelled: boolean;
  /** Since when volunteers could take it. Nobody may have asked for work for days, and then nobody has read it. */
  since: number;
}

/** Whether somebody asks for a check of it now. Null when nothing happened since the label was used up. */
function askedFor(
  { known, standing }: PullOption,
  { repo, snapshot, head_commit }: PullReading,
  policy: Policy,
): Asked | Omit<PullRefusal, 'repo' | 'number' | 'title'> | null {
  const request = checkRequested(repo, snapshot, policy);
  // Without a label the same commit is not read again, or it would be in the way of the next one every hour.
  if (!request.wanted) {
    const seen = standing?.head_commit === head_commit ? head_commit : null;
    return { reasons: request.reasons, used: null, seen };
  }
  const labelled = request.by === 'label';
  if (!labelled && standing?.head_commit !== head_commit)
    return { reasons: [standing ? JUST_CHANGED : NOT_ITS_TURN], used: null, seen: null };
  const approval = labelled ? String(request.approved_at) : BY_POLICY;
  const { epoch, isNew, isUsedUp } = approvalOf(known, approval);
  if (isUsedUp) return null;
  if (!isNew && known?.head_commit !== head_commit)
    return { reasons: [PUSHED], used: { approval, epoch, head_commit }, seen: null };
  return { approval, epoch, labelled, since: labelled ? request.approved_at : standing!.since };
}

export class PullRequests {
  readonly #reader: GitHubReader;
  readonly #projects: Projects;
  /** Nobody proves an account in simulated mode, so there people are known by login only. */
  readonly #simulated: boolean;
  readonly #now: () => number;
  readonly #maxKib: number;

  constructor(
    reader: GitHubReader,
    projects: Projects,
    config: { simulated: boolean; max_pull_kib?: number },
    now: () => number = Date.now,
  ) {
    this.#now = now;
    this.#reader = reader;
    this.#projects = projects;
    this.#simulated = config.simulated;
    this.#maxKib = config.max_pull_kib ?? LARGEST_PULL_KIB;
  }

  personOf({ login, id }: { login: string; id: number | null }): string {
    return personKey(login, this.#simulated ? null : id);
  }

  /**
   * Reads the pull request as it is right now and turns it into a task for reviewers, or says why not. `result` is null
   * when nothing happened since the label was used up. `requests`: how many it took at GitHub.
   */
  async assess(option: PullOption): Promise<{ result: NewPullCheck | PullRefusal | null; requests: number }> {
    const { repo: key, owner, name, number } = option;
    let title: string | null = null;
    // Reading the project was the first.
    let requests = 1;
    const refuse = (reasons: Reason[], more: Partial<PullRefusal> = {}) => ({
      result: { repo: key, number, title, reasons, used: null, seen: null, ...more },
      requests,
    });
    const project = await this.#projects.read({ owner, name });
    if (!project || repoKey(project.repo) !== key) return refuse([PROJECT_MOVED]);
    if (!project.own.ok) return refuse(project.own.reasons);
    const { policy } = project.own;

    const read = async (wanted?: PullWanted) => {
      const reading = await this.#reader.readPullRequest({ owner, name, number }, wanted);
      requests += reading?.requests ?? 1;
      return reading;
    };
    // From here on a failure concerns this pull request, so it must not stop other work in the project.
    try {
      const facts = await read();
      if (!facts) return refuse([GONE]);
      title = listText(facts.snapshot.title);
      const asked = askedFor(option, facts, policy);
      if (!asked) return { result: null, requests };
      if ('reasons' in asked) return refuse(asked.reasons, asked);
      const { head_commit } = facts;
      // A label is used up by the answer.
      const cannot = (reasons: Reason[]) =>
        refuse(
          reasons,
          asked.labelled
            ? { used: { approval: asked.approval, epoch: asked.epoch, head_commit } }
            : { seen: head_commit },
        );

      const obstacles = this.#obstacles(facts, policy);
      if (obstacles.length > 0) return cannot(obstacles);
      // The same reading as above with the files filled in, so nothing has to be checked twice.
      const found = await assessContents((await read({ contents: true, earlier: facts })) ?? facts);
      if (!found.checkable) return cannot(reasonsOf(found.problems));
      const result = await this.#checkOf(
        option,
        { ...project, own: project.own },
        facts,
        asked,
        found.changeset,
      );
      return result ? { result, requests } : cannot([ODD_TITLE]);
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      requests += error.requests ?? 1;
      return refuse([NOT_SHOWN]);
    }
  }

  /** What can be known before any content is read. */
  #obstacles(facts: PullReading, policy: Policy): Reason[] {
    const problems = pullRequestProblems(facts);
    if (problems.length > 0) return reasonsOf(problems);
    // The gate could only object, and that would say nothing about the change. The names of the files are enough.
    if (untestable(policy, namesOnly(facts))) return [UNTESTABLE];
    const kib = Math.ceil(filesSize(facts.files) / 1024);
    if (kib <= this.#maxKib) return [];
    const message = `it is too large: its changed files have ${kib} KiB together, and this server reads up to ${this.#maxKib} KiB. Its author can split it into smaller pull requests`;
    return [{ code: 'pull_request_too_large', message }];
  }

  /** Null when its title or the name of a branch is nothing that we can show. */
  async #checkOf(
    { repo, number }: PullOption,
    { own, ...project }: Pick<Project, 'repo' | 'project_id'> & { own: Extract<OwnPolicy, { ok: true }> },
    { snapshot, head_commit, base_ref, merge_base, author }: PullReading,
    { approval, epoch, labelled, since }: Asked,
    changeset: Changeset,
  ): Promise<NewPullCheck | null> {
    const { policy } = own;
    const { quality, checks } = policy;
    const asker = labelled ? whoAsked(snapshot, checks!.eligible_labels) : null;
    const asked_by = asker?.login ?? null;
    const open_since = Math.min(since, this.#now());
    const { own_checks, own_from } = ownChecksOf(policy, project.repo.owner, asked_by, open_since);
    const task = await taskOf(project, own, snapshot, await issueContentDigest(snapshot), {
      epoch,
      type: 'pull_request',
      baseline: { branch: base_ref, commit: merge_base },
      pull_request: { head_commit, author: author?.login ?? null },
      // The author of the pull request may have written such a list, so it stays part of the text.
      acceptance_criteria: [],
      own_checks,
    });
    if (!task) return null;
    const text = changesetText(changeset);
    return {
      repo,
      issue: number,
      epoch,
      approval,
      max_per_week: labelled ? null : checks!.max_per_week,
      open_since,
      head_commit,
      title: listText(snapshot.title),
      author: author?.login.toLowerCase() ?? null,
      author_owner: author && this.personOf(author),
      ...task,
      reviews: quality.independent_reviews,
      overlap: quality.allow_reviewer_test_overlap,
      ...namedIn(policy),
      by_licence: policy.invitation.condition !== undefined,
      asked_by,
      asked_by_account: asker?.account ?? null,
      own_from,
      profile: neededProfile(policy),
      max_active: checks!.max_active,
      candidate: { digest: await sha256(text), changeset: text, outline: outlineText(changeset) },
      static_checks: staticChecks(policy, 'pull_request', changeset),
    };
  }

  /** Whether the check is still wanted, for exactly this commit. Reads no more than it needs to say no. */
  async freshness(
    task: TaskEnvelope,
    repository: RepoRef,
  ): Promise<{ checks: GateCheck[]; now: Project | null }> {
    const { number } = task.issue;
    const gone: GateCheck = {
      id: 'upstream_readable',
      status: 'missing',
      detail: 'could not read the current state of the pull request',
    };
    const project = await this.#projects.read({ ...repository, pull_request: number });
    const pull = project?.pull_request;
    if (!project || !pull) return { checks: [gone], now: null };
    const checks: GateCheck[] = [];
    const add = (id: string, ok: boolean, good: string, bad: string): boolean => {
      checks.push({ id, status: ok ? 'pass' : 'fail', detail: ok ? good : bad });
      return ok;
    };
    const head = task.pull_request!.head_commit;
    const { own } = project;
    const same = [
      add(
        'policy_current',
        own.ok && own.digest === task.policy_digest,
        'unchanged',
        own.ok ? 'the project changed its policy' : sentencesOf(own.reasons).join('; '),
      ),
      add(
        'same_branch',
        pull.base_ref === task.baseline.branch,
        'same target branch',
        `the target branch is ${pull.base_ref} now`,
      ),
      pull.head_commit === head ||
        add('same_commit', false, '', `the newest commit is ${pull.head_commit} now`),
    ];
    if (!own.ok || same.includes(false)) return { checks, now: project };

    const facts = await this.#reader.readPullRequest(
      { ...repository, number },
      { contents: false, brief: true },
    );
    if (!facts) return { checks: [gone], now: null };
    add(
      'same_commit',
      facts.head_commit === head &&
        facts.merge_base === task.baseline.commit &&
        facts.base_ref === task.baseline.branch,
      head,
      'the pull request has other commits or another target branch now',
    );
    // The check is about the commit. Its author can write another description or make it a draft at any time, and would
    // end the check like that as soon as an objection is coming.
    const begun = { ...facts.snapshot, title: '', body: '', is_draft: false };
    const request = checkRequested(facts.repo, begun, own.policy);
    add(
      'consent_current',
      request.wanted,
      'open, and the maintainer still asks for a check',
      request.wanted ? '' : sentencesOf(request.reasons).join('; '),
    );
    return { checks, now: project };
  }
}
