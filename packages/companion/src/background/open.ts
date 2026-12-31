import { setTimeout as wait } from 'node:timers/promises';
import {
  type Changeset,
  checkFreshness,
  issueContentDigest,
  needsPerson,
  type Policy,
  PRODUCT,
  parsePolicy,
  type RepoRef,
  repoKey,
  type TaskEnvelope,
  type TaskStatus,
} from '@invitedhands/protocol';
import { z } from 'zod';
import type { BoardClient } from '../client.ts';
import type { Config } from '../config.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import {
  type Candidate,
  type Enrolled,
  isReady,
  otherWriters,
  preview,
  sendToCopy,
} from '../flow/release.ts';
import { saidYes } from '../flow/setup.ts';
import { whyStopped } from '../flow/stop.ts';
import {
  type Expected,
  type OpenedPull,
  RefusedThere,
  type SignedIn,
  saysTheSame,
  signedIn,
  wrongAccount,
} from '../github-login.ts';
import { noreply } from '../github-public.ts';
import { type HistoryEntry, isOwnChange } from '../state/history.ts';
import type { SentFor } from '../state/sent.ts';
import { safe } from '../terminal.ts';
import { COMMAND } from './entry.ts';
import type { System } from './timer.ts';

/**
 * Opens one pull request in the name of the person, without them. It is a program of its own that no assistant
 * controls. It is told only which change, and takes nothing from the job that made it: the change and its reviews come
 * from the service and are checked here, and what the project wants is read at GitHub. Anything that differs ends it.
 */

/** More would be noise for a project, and a mistake would be seen late. */
export const MOST_A_DAY = 3;
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
/** Of those that somebody else wrote. */
const MOST_KEPT = 500;

/** It is about this change or its project. This computer can go on with another one. */
export class OnlyThisOne extends CliError {}
export const refuse = (why: string): never => {
  throw new OnlyThisOne(EXIT.blocked, why);
};
/** It is about this computer, its login or its copy, so the next change would fare no better. */
export const notFromHere = (why: string): never => {
  throw new CliError(EXIT.blocked, why);
};

/** A program of its own, so that nothing of a job is in its memory. It gets no word that an AI wrote. Returns why not. */
export async function startOpening(
  system: System,
  digest: string,
): Promise<{ why: string; only_this: boolean }> {
  const step = { file: system.node, args: [system.script, COMMAND, digest], minutes: 15 };
  const { code, out } = await system.run(step);
  if (code === 0 || out.trim() === '')
    return { why: 'The program for it ended without a word.', only_this: false };
  return { why: safe(out.trim(), 350), only_this: code === EXIT.blocked };
}

export const isWrittenHere = (ctx: Context, digest: string): boolean =>
  ctx.history.read().entries.some((entry) => isOwnChange(entry) && entry.candidate === digest);

/** Only what this very computer wrote. The service cannot name anything else. */
function ownChange(ctx: Context, board: string, digest: string): HistoryEntry {
  const own = ctx.history
    .read()
    .entries.find((entry) => isOwnChange(entry) && entry.candidate === digest && entry.board === board);
  return own ?? notFromHere(NOT_OURS);
}
export const NOT_OURS = 'This computer has not written this change.';

export const allowsOpening = (config: Config): boolean =>
  saidYes(config) && config.consent.github_login !== null && !config.paused;

function stillAllowed(ctx: Context): void {
  const stopped = whyStopped(ctx, true);
  if (stopped !== null) notFromHere(`It was not opened, because ${stopped}.`);
}

/**
 * The service counts too, but one that was taken over could let every computer open its change in one project at the
 * same time. Two computers in the same second may both pass.
 */
async function checkLimits(
  github: SignedIn,
  repo: RepoRef,
  { max_open_pull_requests: open, max_pull_requests_per_week: weekly }: Policy['submission'],
  now: number,
): Promise<void> {
  if ((await github.countOurs(repo, { open: true, since: 0 }, open)) >= open)
    refuse(
      `The project has as many open pull requests from ${PRODUCT.name} as it allows. It is tried again tomorrow.`,
    );
  if ((await github.countOurs(repo, { open: false, since: now - WEEK }, weekly)) >= weekly)
    refuse(
      `The project got as many pull requests from ${PRODUCT.name} this week as it allows. It is tried again tomorrow.`,
    );
}

/** The same rules that the service has, on what GitHub says to us. */
async function checkProject(
  github: SignedIn,
  task: TaskEnvelope,
  changeset: Changeset,
  now: number,
): Promise<void> {
  const { asPolicyResult, repositoryFiles, resolveConsent } = await import('@invitedhands/interop');
  const files = repositoryFiles();
  const reading = await (await github.reader()).read({
    ...task.repository,
    issue: task.issue.number,
    text_files: files,
    blob_paths: changeset.files.map(({ path }) => path),
  });
  if (!reading?.issue) return refuse('The project or its issue is not there any more.');
  const { repo, issue, text_files, blobs } = reading;
  const consent = await resolveConsent(text_files, repo, await parsePolicy(repo.policy_text));
  const policy = asPolicyResult(consent);
  if (!policy.ok) return refuse('The project does not allow this any more.');
  // The sentences for a person can come from other files than the one that the service names.
  const asked = consent.status === 'authorized' ? consent.conditions : [];
  if (needsPerson(policy.policy, []) || asked.some(({ kind }) => kind === 'sponsor_confirms'))
    return refuse(
      'The project wants a person to sign or to confirm something, so you have to open it yourself.',
    );
  const problem = checkFreshness({
    ...{ task, changeset, repo, issue, policy, head_blobs: blobs },
    issue_digest: await issueContentDigest(issue),
    own_pull_request: null,
    for_release: true,
  }).find(({ status }) => status !== 'pass');
  if (problem)
    refuse('The project or its issue changed after the change was made, so it does not fit any more.');
  await checkLimits(github, task.repository, policy.policy.submission, now);
}

/**
 * GitHub can ask a project before it runs the programs of a pull request from outside. It looks only at whoever opened
 * it. So this person's name must not be the way around that question for anybody who wrote a part of the change. In the
 * strictest setting nobody of the project or its organization is asked about, and everybody else always is. So whoever
 * belongs there opens nothing by itself that somebody else wrote a part of, whoever that is. By hand they still can.
 */
async function keepTheQuestion(
  github: SignedIn,
  { repository: repo }: TaskEnvelope,
  { login, writers, for_others }: { login: string; writers: string[]; for_others: boolean },
): Promise<void> {
  if (writers.length === 0) return;
  const wrote = for_others ? 'somebody else wrote this' : 'somebody else wrote a part of this';
  const without = `With your name on it, GitHub would run it there without asking the project first.${for_others ? '' : ' You can still open it yourself.'}`;
  const belongs = await github.belongsTo(repo);
  if (belongs === null)
    notFromHere(
      `GitHub did not say whether you belong to the organization of the project, and ${wrote}.${for_others ? '' : ' You can still open it yourself.'} This gives the login of "gh" the right to see that: gh auth refresh --scopes read:org`,
    );
  if (belongs)
    refuse(`You have rights in this project or belong to its organization, and ${wrote}. ${without}`);
  if (!(await github.isKnownIn(repo, login))) return;
  for (const writer of writers)
    if (!(await github.isKnownIn(repo, writer)))
      refuse(`You are known in this project, and not everybody who wrote this is. ${without}`);
}

const ComparisonSchema = z.object({
  total_commits: z.int(),
  commits: z.array(z.object({ sha: z.string(), parents: z.array(z.object({ sha: z.string() })) })),
  files: z.array(
    z.object({
      filename: z.string(),
      status: z.string(),
      sha: z.string().nullable(),
      previous_filename: z.string().optional(),
    }),
  ),
});

/**
 * Anybody can open a pull request from a branch in a copy, into any branch. So one that is there already counts only
 * when it goes where ours would go, says what ours would say and holds exactly the verified change. The commit of an earlier attempt is not
 * written down here and its time is in its number, so GitHub is asked what it holds.
 */
async function requireOurs(
  github: SignedIn,
  pull: OpenedPull,
  { repository, baseline }: TaskEnvelope,
  { baseline_commit, files }: Changeset,
  login: string,
  expected: Expected,
): Promise<void> {
  const { number, head, base } = pull;
  const not = (why: string): never =>
    refuse(
      `Pull request #${number} has the branch of this change, but ${why}. Please look at it and close it.`,
    );
  if (base.ref !== baseline.branch || base.repo.full_name.toLowerCase() !== repoKey(repository))
    not('it does not go into the branch that this change is for');
  if (head.repo?.full_name.split('/')[0]?.toLowerCase() !== login.toLowerCase())
    not('it does not come from your copy');
  if (!saysTheSame(pull, expected)) not('its title or text is not what this computer would send');
  const path = `repos/${repository.owner}/${repository.name}/compare/${baseline_commit}...${head.sha}`;
  const found = ComparisonSchema.safeParse(await github.ask(path)).data;
  if (!found) return not('GitHub did not say what it holds');
  const [commit] = found.commits;
  const onTop =
    found.total_commits === 1 &&
    commit?.sha === head.sha &&
    commit.parents.length === 1 &&
    commit.parents[0]!.sha === baseline_commit;
  // GitHub can call a file that is gone and a new one like it one that was renamed.
  const held = found.files.flatMap(({ filename, status, sha, previous_filename }) => [
    `${status === 'removed' ? null : sha} ${filename}`,
    ...(status === 'renamed' ? [`null ${previous_filename}`] : []),
  ]);
  const verified = files.map(({ path, after }) => `${after} ${path}`);
  if (!onTop || held.sort().join('\0') !== verified.sort().join('\0'))
    not('it holds another commit than this computer would send');
}

/** Opens a change that this computer wrote, or throws with the reason. */
export async function openChange(ctx: Context, digest: string): Promise<void> {
  const config = ctx.requireConfig();
  if (!allowsOpening(config)) notFromHere('You have not allowed this program to open pull requests.');
  const identity = await ctx.requireIdentity(config);
  const own = ownChange(ctx, identity.board, digest);
  if (ctx.sent.find('pull_request', own)?.number) return;
  const client = ctx.client(identity.board, identity);
  const status = await client.task(own.task_id);
  // The service can have found the pull request before this computer wrote down that it opened it.
  if ((!isReady(status) && status.pull_request === null) || status.simulated)
    refuse('This change is not ready.');
  if (status.candidate_digest !== digest) refuse('This is not the change that this computer wrote.');
  if (repoKey(status.repository) !== repoKey(own) || status.issue !== own.issue)
    refuse('The service names another project for this change.');
  await openReady(ctx, { client, identity, status, job: own });
}

interface Ready {
  client: BoardClient;
  identity: Enrolled;
  status: TaskStatus;
  job: SentFor;
  /** Only for a change that somebody else wrote: what GitHub has to say before that. Throws when it is not enough. */
  others?: (github: SignedIn, shown: Candidate) => Promise<void>;
}

/** The same steps, whoever wrote the change. */
export async function openReady(ctx: Context, ready: Ready): Promise<void> {
  const { client, status, others } = ready;
  const turn = { may_exist: false };
  try {
    await openNow(ctx, ready, turn);
  } catch (error) {
    const refused = error instanceof RefusedThere;
    // A no of the project counts for everybody. Otherwise somebody else would open it, and that would be a way around it.
    // And with the change of somebody else, the next one can have it at once.
    if (refused || (others && !turn.may_exist)) await client.notSent(status.task_id).catch(() => undefined);
    if (refused)
      refuse(
        others
          ? error.message
          : `${error.message} The project may not want it, so nobody else is asked to open it. You still can.`,
      );
    throw error;
  }
}

async function openNow(
  ctx: Context,
  { client, identity, status, job, others }: Ready,
  turn: { may_exist: boolean },
): Promise<void> {
  const { login } = identity.enrolled;
  const now = ctx.deps.now();
  const is_open = status.pull_request !== null;
  if (!is_open && ctx.sent.openedSince(now - DAY) >= MOST_A_DAY)
    notFromHere('Enough pull requests were opened today.');
  const shown = await preview(client, identity, status, { for_others: others !== undefined });
  const { task, changeset } = shown.evidence;
  if (shown.person)
    refuse('The project wants a person to sign or to confirm something, so you have to open it yourself.');
  if (task.policy.submission.mode !== 'verified_only' || shown.report.gate!.simulated)
    refuse('The project only wants previews.');

  const github = signedIn(ctx);
  const account = await github.account();
  const another = wrongAccount(account, login);
  if (another) notFromHere(another);
  const expected = {
    base: task.baseline.branch,
    title: shown.title,
    bodies: [shown.body, shown.body_when_last],
  };
  const before = await github.pullOf(task.repository, login, shown.branch, expected);
  // Opened by us, and then the computer was switched off.
  if (before) {
    turn.may_exist = true;
    await requireOurs(github, before, task, changeset, login, expected);
    const said = { ...shown, body: before.body ?? '' };
    return finish(ctx, { github, client }, job, before, said, before.head.sha);
  }
  if (is_open) refuse('Somebody else opened its pull request.');

  await keepTheQuestion(github, task, {
    ...{ login, writers: otherWriters(shown, login), for_others: others !== undefined },
  });
  await others?.(github, shown);
  await checkProject(github, task, changeset, now);
  const { sleep = wait } = ctx.deps;
  const copy = await github.copyOf(task.repository, login, now, sleep);
  const barred = await github.whyNoPush(copy);
  if (barred) notFromHere(`It was not opened, because ${barred}`);

  const { release, text, commit } = await sendToCopy(ctx, client, identity, shown, {
    ...{ copy: copy.name, signed: null, ask: false as const },
    author: { name: account.login, email: noreply(account) },
    stillAllowed: () => stillAllowed(ctx),
  });
  stillAllowed(ctx);
  turn.may_exist = true;
  const opened = await github.openPull(task.repository, login, copy.name, {
    ...text,
    ...{ base: release.base_branch, branch: release.branch },
  });
  await finish(ctx, { github, client }, job, opened, { ...shown, ...text }, commit);
}

/** From here on it is public, so nothing that goes wrong may hide it. */
async function finish(
  ctx: Context,
  { github, client }: { github: SignedIn; client: BoardClient },
  own: SentFor,
  pull: OpenedPull,
  { title, body, status, evidence, written_by }: Candidate,
  commit: string,
): Promise<void> {
  const sent = { kind: 'pull_request' as const, text: `${title}\n\n${body}`, number: pull.number };
  const other = pull.head.sha !== commit;
  const notes = other ? ['It holds another commit than the one of this computer. Please close it.'] : [];
  ctx.sent.save(own, { ...sent, notes });
  if (written_by !== null) {
    const { repository, issue, task_id } = status;
    const { owner, name } = repository;
    const one = {
      ...{ at: ctx.deps.now(), board: own.board, owner, name, issue, task_id, written_by },
      ...{ candidate: evidence.candidate_digest, number: pull.number },
    };
    ctx.notices.update(({ for_others }) => {
      for_others.opened = [...for_others.opened.filter((other) => other.task_id !== task_id), one].slice(
        -MOST_KEPT,
      );
    });
  }
  if (!(await github.silence(pull)))
    notes.push('GitHub did not accept that comments on it send you no mail, so it may write to you.');
  ctx.sent.save(own, { ...sent, notes });
  if (other)
    notFromHere('GitHub opened the pull request with another commit. Please look at it and close it.');
  await client.submitted(status.task_id, pull.number);
  ctx.sent.save(own, { ...sent, notes, reported: true });
}
