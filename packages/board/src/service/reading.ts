import { UpstreamError } from '@invitedhands/github';
import {
  ApiError,
  type Evidence,
  evidenceUrl,
  type Info,
  issueContentDigest,
  openAttestation,
  PROTOCOL_VERSION,
  type Preview,
  type RepoRef,
  type ResultList,
  readSignatureInput,
  repoKey,
  say,
} from '@invitedhands/protocol';
import { LIMITS } from '../limits.ts';
import { Memo } from '../memo.ts';
import { mayApprove } from '../merged.ts';
import {
  cursorOf,
  fullHour,
  listText,
  notesIn,
  placeOf,
  RANKS,
  RESULTS,
  type ResultPage,
} from '../results.ts';
import type { Asker, Caller } from '../rows.ts';
import type { PrivateAnswer } from '../store/lists.ts';
import { authenticate } from './asking.ts';
import { type Board, RawJson, type SignedRequest } from './board.ts';
import type { PrivateNote } from './handing-in.ts';
import { readStates, refreshStale } from './projects.ts';

/** What everybody may read, and what only a maintainer may. */

export async function info(board: Board): Promise<Info> {
  const { work, releases } = await board.store.switches();
  return {
    protocol: PROTOCOL_VERSION,
    board_key: board.config.key.publicKey,
    accepting_work: work,
    releases_enabled: releases && !board.config.simulated,
    simulated: board.config.simulated,
    approved_recipes: [...board.config.approved_recipes],
  };
}

export async function repositories(board: Board): Promise<RawJson> {
  return new RawJson(await board.store.repositoryList());
}

/**
 * `?repository=owner/name` picks the result for that repository. Signed by the device that made the change, the
 * request is answered even where the public gets no answer.
 */
export async function evidence(board: Board, candidate: string, request: SignedRequest): Promise<RawJson> {
  const signed = readSignatureInput(request.headers) !== null;
  const reader = signed ? (await authenticate(board, request)).device_id : null;
  const repo = request.url.searchParams.get('repository')?.toLowerCase() ?? null;
  const found = await board.store.evidence(candidate, repo, reader);
  if (!found) throw new ApiError('not_found', say('no_such_result'));
  if ('withdrawn' in found) throw new ApiError('gone', found.withdrawn, found.why);
  return new RawJson(found.body);
}

/** The report about one commit of a pull request. */
export async function report(
  board: Board,
  ref: RepoRef & { number: number; commit: string },
): Promise<RawJson> {
  const found = await board.store.report(repoKey(ref), ref.number, ref.commit);
  if ('body' in found) return new RawJson(found.body);
  if ('withdrawn' in found) throw new ApiError('gone', found.withdrawn, found.why);
  throw new ApiError('not_found', found.none);
}

/** What volunteers suggest for splitting an issue, or how far they are. */
export async function plan(board: Board, { issue, ...ref }: RepoRef & { issue: number }): Promise<RawJson> {
  const key = repoKey(ref);
  let found = await board.store.planFor(key, issue, true);
  // The label may be newer than our list, and the maintainer who put it on is asking.
  if ('none' in found && found.look) {
    await board.quietly('plan', () => refreshStale(board, { repositories: [ref], roles: ['implementer'] }));
    found = await board.store.planFor(key, issue, false);
  }
  if ('none' in found) throw new ApiError('not_found', say('plan_not_wanted'));
  if ('withdrawn' in found) throw new ApiError('gone', found.withdrawn, found.why);
  if ('state' in found) return new RawJson(`{"state":"${found.state}","evidence":null}`);
  const outdated = found.compare ? await isOutdated(board, ref, issue, found) : found.outdated;
  return new RawJson(`{"state":"ready","evidence":${found.body},"outdated":${outdated}}`);
}

/** Whether the issue says something else now than when the plan was written. Without GitHub: as we last knew. */
async function isOutdated(
  board: Board,
  ref: RepoRef,
  issue: number,
  { written_for, outdated }: { written_for: string; outdated: boolean },
): Promise<boolean> {
  let now = outdated;
  await board.quietly('plan', async () => {
    const found = await board.options.reader.read({ owner: ref.owner, name: ref.name, issue });
    now = !found?.issue || (await issueContentDigest(found.issue)) !== written_for;
    await board.store.notePlan(repoKey(ref), issue, { written_for, outdated: now });
  });
  return now;
}

/**
 * What reviewers left for the maintainer alone, for somebody who has a say in that project (see `merged.ts`), the newest
 * first, and how many of the people on its list have added it. With more than fit, the oldest unread ones, and how many
 * are left: whoever asks again gets those.
 */
export async function privateNotes(
  board: Board,
  caller: Caller,
  ref: RepoRef,
): Promise<Pick<PrivateAnswer, 'people' | 'names' | 'more'> & { notes: PrivateNote[] }> {
  const asked = await board.store.privateNotes(caller, repoKey(ref));
  if (!asked || !(await hasSay(board, asked, ref))) throw new ApiError('not_found', say('nothing_for_you'));
  await board.store.noteRead(repoKey(ref), asked.found);
  return {
    people: asked.people,
    names: asked.names,
    more: asked.more,
    notes: asked.found.map(({ goal, part, objects, at, read_at, said }) => ({
      number: goal,
      part: part === goal ? null : part,
      objects: objects === 1,
      at,
      read_at,
      said: JSON.parse(said),
    })),
  };
}

/** Whether GitHub shows today that this person has a say in the project, see `mayApprove`. */
export async function hasSay(
  board: Board,
  { by: { owner: person, login }, about, project_id }: Asker,
  { owner, name }: RepoRef,
): Promise<boolean> {
  const issues = about.slice(0, LIMITS.issuesForSay);
  const [project, facts] = await Promise.all([
    board.projects.read({ owner, name }),
    board.options.reader.approvalFacts({ owner, name }, { issues, login }),
  ]);
  // It has to be the project that the notes are about, and not another one that has its name today.
  if (!project || !facts || [project, facts].some((found) => found.project_id !== project_id)) return false;
  const { own } = project;
  const policy = own.ok ? own.policy : null;
  const isThem = (account: { login: string; id: number }): boolean =>
    board.pulls.personOf(account) === person;
  if (mayApprove(isThem, policy, facts)) return true;
  // A label of theirs could be among the events that were not read. That is no "no".
  if (facts.labelled_truncated && policy?.tasks.approvers.length === 0 && facts.assignable.some(isThem))
    throw new UpstreamError('GitHub shows only the newest labels, so it is not known who has a say here');
  return false;
}

/** Everything in one project that waits for its maintainer, compared with GitHub now and then. */
export async function results(
  board: Board,
  ref: RepoRef,
  cursor: string | null,
): Promise<ResultList & Pick<ResultPage, 'left_out'>> {
  const after = cursor === null ? null : placeOf(cursor);
  const key = repoKey(ref);
  let page = await board.store.results(key, after, true);
  const ask = page?.ask ?? [];
  if (ask.length > 0) {
    await board.quietly('results', () => readStates(board, ref, ask));
    page = await board.store.results(key, after, false);
  }
  if (!page) throw new ApiError('not_found', say('project_not_listed'));
  const {
    repository,
    open_pull_requests,
    entries,
    about_goals,
    went_back,
    under_way,
    open_checks,
    refused,
    previews,
    left_out,
    more_open,
    next,
  } = page;
  const { origin } = board.config;
  return {
    repository,
    open_pull_requests,
    about_goals,
    went_back,
    under_way,
    open_checks,
    refused,
    left_out,
    more_open,
    previews: previews.map(({ issue, title, notes, at }) => ({
      issue,
      title,
      notes,
      decided_at: fullHour(at),
      preview_url: `${origin}/v1/repos/${repository.owner}/${repository.name}/previews/${issue}`,
    })),
    results: entries.map((entry) => ({
      pull_request: entry.number,
      title: entry.title,
      kind: entry.kind,
      result: RESULTS[entry.rank]!,
      head_commit: entry.head_commit,
      reason: entry.reason,
      notes: entry.notes,
      tests_run: entry.tests_run,
      evidence_url: entry.candidate
        ? evidenceUrl(origin, entry.candidate, repository)
        : entry.rank === RANKS.in_progress
          ? null
          : `${origin}/v1/checks/${repository.owner}/${repository.name}/${entry.number}/${entry.head_commit}`,
      decided_at: entry.rank === RANKS.in_progress ? null : entry.at,
    })),
    next: next && cursorOf(next),
  };
}

/**
 * Anybody may ask for a preview, and each statement in it costs a signature check. So few are kept, because each can be
 * large, and each only as long as the stored evidence is still the same text.
 */
const PREVIEWS_KEPT = 16;
/** Far more than a change collects. Whatever is stored, one request never checks more signatures. */
const STATEMENTS_SHOWN = 32;
const previews = new WeakMap<Board, Memo<{ body: string; shown: Promise<Preview> }>>();

/**
 * What volunteers made for a project that only wants previews. Nobody asked its author whether it may be sent, so this
 * leaves out who worked on it, and everything with which it could pass for a change that was sent.
 */
export async function preview(
  board: Board,
  { issue, ...ref }: RepoRef & { issue: number },
): Promise<Preview> {
  const key = repoKey(ref);
  const body = await board.store.preview(key, issue);
  if (body === null) throw new ApiError('not_found', say('no_such_result'));
  const kept = previews.get(board) ?? new Memo(PREVIEWS_KEPT);
  previews.set(board, kept);
  const at = `${key}#${issue}`;
  const found = kept.get(at);
  if (found?.body === body) return found.shown;
  // Kept before it is finished, so that requests that come at the same time do the work once.
  const shown = previewOf(issue, body);
  kept.set(at, { body, shown });
  return shown;
}

async function previewOf(issue: number, body: string): Promise<Preview> {
  const { task, changeset, gate, freshness, attestations, decided_at } = JSON.parse(body) as Evidence;
  const opened = await Promise.all(
    attestations
      .slice(0, STATEMENTS_SHOWN)
      .map(({ envelope, public_key }) => openAttestation(envelope, public_key)),
  );
  return {
    schema: 'urn:invitedhands:preview:v1',
    issue,
    title: listText(task.untrusted.title),
    changeset,
    decided_at,
    repository: { owner: task.repository.owner, name: task.repository.name },
    statements: opened.flatMap((statement) => {
      if (!statement) return [];
      const { role, verdict, summary, findings } = statement.predicate;
      return [{ role, verdict, summary, findings }];
    }),
    // The others passed, and one of them says who the author is.
    notes: notesIn([...gate.checks, ...freshness]),
  };
}
