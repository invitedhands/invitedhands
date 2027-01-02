import type { BranchPull, PullSnapshot } from '@invitedhands/github';
import {
  ApiError,
  assistantName,
  type Changeset,
  canonicalJson,
  type Evidence,
  endsInReport,
  evidenceUrl,
  forVolunteers,
  type GateCheck,
  type GateResult,
  madeWithoutWords,
  needsPerson,
  type Policy,
  type Predicate,
  type ReleaseRequest,
  ReleaseRequestSchema,
  randomToken,
  releaseBranch,
  renderPullRequest,
  SubmittedRequestSchema,
  say,
  sentencesOf,
  signRelease,
  type TaskEnvelope,
  type TaskStatus,
  type TaskType,
  URI,
  type WorkType,
} from '@invitedhands/protocol';
import { type OpenIssue, type Project, sentencesToConfirm } from '../consent.ts';
import { wholeCanCome } from '../goals.ts';
import { LIMITS } from '../limits.ts';
import { listText } from '../results.ts';
import { type Caller, type Material, personKey } from '../rows.ts';
import { type Board, describe, failures, parse, RawJson } from './board.ts';
import { openedBy, unreadableCheck } from './certifying.ts';
import { attemptOf } from './claiming.ts';
import { type Judgement, judge, lookAgain, recheck } from './deciding.ts';
import { readStates } from './projects.ts';
import { hasSay } from './reading.ts';
import { finishedLeaf } from './recording.ts';

/** Permission to open a pull request, and what became of it. */

/** For one part of a goal: whether no other part is left that brings the last look. */
async function isNoPartLeft(
  board: Board,
  repo: string,
  { part, issue, repository }: TaskEnvelope,
): Promise<boolean> {
  if (!part || part.last) return false;
  const known = await board.store.goal(repo, part.goal);
  const place = known && { goal: part.goal, issue: issue.number, known };
  return !place || !(await wholeCanCome(board.options.reader, repository, place));
}

export async function release(board: Board, caller: Caller, taskId: string, body: unknown): Promise<RawJson> {
  const request = parse(
    ReleaseRequestSchema,
    body,
    'A person has to confirm that they read the change, can explain it and will answer the maintainer. ',
  );
  if (board.config.simulated) throw new ApiError('forbidden', say('only_simulated'));
  const plan = await board.store.prepareRelease(caller, taskId);
  if (plan.kind === 'authorized') return authorization(plan.envelope, plan.changeset);
  const { material, opener } = plan;
  const task = JSON.parse(material.envelope) as TaskEnvelope;
  const weekly_cap = weeklyCap(task.policy);
  const max_open = openLimit(task.policy);
  if (weekly_cap === null || max_open === null) throw new ApiError('forbidden', say('preview_only'));
  if (material.task.simulated === 1) throw new ApiError('forbidden', say('only_simulated'));
  await lookForOpenOnes(board, plan, max_open);
  const ready = await requireWanted(board, caller, material, task);
  if (opener && needsPerson(task.policy, ready.asked)) {
    await board.store.askToConfirm(taskId, ready.asked);
    throw new ApiError('forbidden', say('only_writer_sends'));
  }
  const certified = await openedBy(board.config.key, plan.evidence!, opener);
  if (!certified) {
    // The same reviews decide once more, and the new evidence gets a certificate with the present key.
    if (await board.store.decideAgain(taskId, material.task.version))
      await board.quietly('recheck', () => recheck(board, taskId));
    throw new ApiError('conflict', say('changed_meanwhile'));
  }
  const signed = await requireConfirmed(board, material.task, task.policy, ready.asked, request);
  const { title, grant, envelope } = await permissionFor(board, caller, material, task, {
    ...ready,
    ...signed,
    opener: opener?.login ?? null,
    published: JSON.parse(plan.evidence!) as Evidence,
  });
  const stored = await board.store.authorizeRelease(caller, {
    task: { id: taskId, version: material.task.version },
    grant: { ...grant, envelope },
    limits: { weekly_cap, max_open, others: ready.others },
    title: listText(title),
    evidence: {
      leaf: await finishedLeaf(board, material.task.evidence_digest!),
      body: certified.body,
    },
  });
  return authorization(stored, material.changeset!);
}

/** What was opened with a permission of ours but never reported, and what the maintainer closed a minute ago. */
async function lookForOpenOnes(
  board: Board,
  { material, unconfirmed, open }: { material: Material; unconfirmed: string[]; open: number[] },
  maxOpen: number,
): Promise<void> {
  const own = await findPullRequest(board, material);
  if (own)
    throw new ApiError(
      'conflict',
      own.state === 'open' ? say('pull_request_open', { number: own.number }) : say('not_ready_to_send'),
    );
  for (const id of unconfirmed) {
    const other = await board.store.material(id);
    if (other) await findPullRequest(board, other);
  }
  // A person is waiting for the answer.
  if (open.length >= maxOpen) await readStates(board, material.repository, open);
}

interface Ready {
  changeset: Changeset;
  gate: GateResult;
  opened: Judgement['opened'];
  /** What whoever made the change says about it. */
  own: Predicate;
  /** What the project asks the person who submits to confirm. */
  asked: string[];
  /** When this person sent their other changes to the project. Null when no rule of the project asks about that. */
  others: number[] | null;
}

/**
 * Whether everybody who did checks for the project still has a say there. Weeks can lie in between, a project can move to
 * another account, and whoever got rights for a day must not decide after that. Whom the
 * policy itself names needs no other say, and it was compared already.
 */
async function whoFinishedIt(
  board: Board,
  { task, repository, attestations, project_id }: Material,
): Promise<GateCheck[]> {
  const named = new Set(
    [task.trusted, task.security_by].flatMap((list) => (list === null ? [] : (JSON.parse(list) as string[]))),
  );
  const people = new Map(
    attestations
      .filter(({ assigned, fills, by }) => assigned === 'own' && fills && !named.has(by.owner))
      .map(({ person, by }) => [person, by.owner]),
  );
  for (const [owner, login] of people)
    if (!(await hasSay(board, { by: { owner, login }, about: [task.issue], project_id }, repository)))
      return [
        {
          id: 'own_people_current',
          status: 'fail',
          detail: `the account ${login}, which did checks for this project, has no say in it any more`,
        },
      ];
  return [];
}

/** Whether the change may go out right now: the project still wants it, and the gate still says yes. */
async function requireWanted(
  board: Board,
  caller: Caller,
  material: Material,
  task: TaskEnvelope,
): Promise<Ready> {
  const { checks: freshness, now } = await lookAgain(board, material, true);
  const { changeset, gate, opened, unreadable } = await judge(board, material);
  const checks = [...gate.checks, ...freshness];
  // Those that were unreadable before are not in the evidence either. A new one is part of what was decided.
  const lost = unreadable.filter((item) => item.fills && !item.by.revoked);
  if (lost.length > 0) checks.push(unreadableCheck(lost, 'fail'));
  checks.push(...(await whoFinishedIt(board, material)));
  if (failures(checks).length > 0 || gate.decision !== 'qualified') {
    await board.store.cancelTask(material.task.id, material.task.version, checks);
    throw new ApiError('conflict', say('wanted_no_more'), describe(checks));
  }
  if (gate.simulated) throw new ApiError('forbidden', say('only_simulated'));

  const own = opened.find((item) => item.assigned_role === 'implementer')!.predicate;
  const attempt = attemptOf(board, 'release', caller.device_id, {
    repo: material.task.repo,
    task: material.task.id,
    type: task.type as TaskType,
    provider: own.agent.provider,
    paths: changeset.files.map((file) => file.path),
  });
  let others: number[] | null = null;
  const contributor = async () => {
    const facts = await attempt.contributor();
    others = facts.pull_requests;
    return facts;
  };
  const { reasons, personal } = await board.projects.obstacles(now as OpenIssue, { ...attempt, contributor });
  if (reasons.length > 0)
    throw new ApiError(
      'conflict',
      personal ? forVolunteers(reasons) : say('in_the_way_now'),
      sentencesOf(reasons).join(' '),
    );
  return { changeset, gate, opened, own, asked: confirmations(now, material.task.type), others };
}

async function requireConfirmed(
  board: Board,
  { id }: Material['task'],
  policy: Policy,
  asked: string[],
  { sponsor, confirmed }: ReleaseRequest,
): Promise<{ sponsor: ReleaseRequest['sponsor'] }> {
  const person = needsPerson(policy, asked);
  if (person && !sponsor) throw new ApiError('unprocessable', say('needs_a_person'));
  if (asked.some((sentence) => !confirmed.includes(sentence))) {
    await board.store.askToConfirm(id, asked);
    throw new ApiError('unprocessable', say('needs_more_confirmations'));
  }
  // Nobody can check whether a person said this. So the maintainer reads it only where the project asked for it.
  return { sponsor: person ? sponsor : null };
}

/** The signed permission, with the text of the pull request in it. */
async function permissionFor(
  board: Board,
  caller: Caller,
  material: Material,
  task: TaskEnvelope,
  {
    changeset,
    gate,
    opened,
    own,
    asked,
    sponsor,
    opener,
    published,
  }: Ready & {
    sponsor: ReleaseRequest['sponsor'];
    opener: string | null;
    /** What everybody can read. The program that sends the pull request makes its own text from the same. */
    published: Evidence;
  },
) {
  const tested = opened.find(
    ({ assigned_role, predicate }) => assigned_role === 'test_run' && predicate.verdict === 'pass',
  );
  const candidate = material.task.candidate_digest!;
  const evidence = material.task.evidence_digest!;
  const { earlier, freshness } = published;
  const no_part_left = await isNoPartLeft(board, material.task.repo, task);
  const { title, body } = renderPullRequest({
    ...(earlier && { earlier }),
    // Only of the statements that everybody can read. The program of whoever sends it has no others.
    without_words: await madeWithoutWords(
      opened.filter(({ aside, hidden, by }) => !aside && !hidden && !by.revoked),
      earlier?.said,
    ),
    task,
    changeset,
    gate,
    no_part_left,
    implementer_summary: own.summary,
    author: { owner: material.implementer_login!, agent: own.agent },
    ...(opener !== null && { opener }),
    candidate_digest: candidate,
    test_run: tested?.predicate.test_run ?? null,
    evidence_url: evidenceUrl(board.config.origin, candidate, task.repository),
    evidence_digest: evidence,
    freshness,
    sponsored: sponsor !== null,
    confirmed: asked,
  });
  const issued = board.now();
  const grant = {
    branch: releaseBranch(task.issue.number, candidate),
    base_branch: task.baseline.branch,
    issued_at: issued,
    expires_at: issued + LIMITS.releaseValidMs,
  };
  const envelope = await signRelease(board.config.key, {
    schema: URI.release,
    authorization_id: `rel_${randomToken()}`,
    ...grant,
    repository: { owner: task.repository.owner, name: task.repository.name },
    issue: task.issue.number,
    baseline_commit: task.baseline.commit,
    task_digest: material.task.task_digest,
    candidate_digest: candidate,
    evidence_digest: evidence,
    submitter_device: caller.device_id,
    submitter_login: opener ?? material.implementer_login!,
    assistant: assistantName(own.agent),
    sponsor,
    title,
    body,
    no_part_left,
    sign_off: task.policy.submission.sign_off,
  });
  return { title, grant, envelope: canonicalJson(envelope) };
}

/** The pull request, or what is wrong with it when it is not the one that was authorised. */
async function authorisedPull(
  board: Board,
  material: Material,
  number: number,
): Promise<PullSnapshot | string> {
  const reading = await board.options.reader.read({ ...material.repository, pull_request: number });
  const pull = reading?.pull_request;
  const { release } = material;
  if (!pull || !release) return 'does not exist in this repository';
  if (pull.state !== 'open') return `is ${pull.state}`;
  if (pull.base_ref !== release.base_branch) return `does not target ${release.base_branch}`;
  if (pull.head_ref !== release.branch) return `does not come from the branch ${release.branch}`;
  if (pull.head_owner?.toLowerCase() !== material.released_to)
    return 'does not come from the fork of the account that got the permission';
  return pull;
}

/**
 * Looks for a pull request that was opened with a permission of ours but never reported, and records it. It can be from
 * whoever could open one for this change when it was made, see `couldHaveOpened`. A closed one counts, too: that is an answer of the project, and then
 * nobody opens it again. Not so when whoever opened it for the writer closed it, see `endsOnlyTheirTurn`. When GitHub
 * does not answer this throws, and nobody gets a permission.
 */
export async function findPullRequest(
  board: Board,
  { release, task, repository, openings }: Material,
): Promise<Pick<BranchPull, 'number' | 'state'> | null> {
  if (!release || release.submitted_at !== null) return null;
  // Anybody can give a branch this name once the evidence is public.
  const theirs = (await board.options.reader.pullRequestsFrom(repository, release.branch))?.filter(
    (pull) =>
      pull.account !== null &&
      pull.base_ref === release.base_branch &&
      couldHaveOpened({ task, release, openings }, personKey('', pull.account), pull.created_at),
  );
  const open = theirs?.find(({ state }) => state === 'open');
  for (const pull of open ? [open] : (theirs ?? [])) {
    if (pull.closed_by_opener && (await board.store.closedByOpener(task.id, pull.account!))) continue;
    if (!(await board.store.foundPullRequest(task.id, pull))) return null;
    if (pull.state !== 'open') await readStates(board, repository, [pull.number]);
    return pull;
  }
  return null;
}

/**
 * The writer always could. Somebody else while the permission is theirs and their turn was not given up, and otherwise
 * only when the pull request was made during their turn.
 */
function couldHaveOpened(
  { task, release, openings }: Pick<Material, 'task' | 'release' | 'openings'>,
  owner: string,
  created_at: number,
): boolean {
  if (owner === task.implementer_owner) return true;
  const turns = openings.filter((one) => one.owner === owner);
  const gaveUp = turns.some((one) => one.closed_at !== null || one.returned === 1);
  if (release?.owner === owner && task.only_writer !== 1 && !gaveUp) return true;
  return turns.some(
    ({ at, until, closed_at }) =>
      at <= created_at && created_at <= until && (closed_at === null || created_at <= closed_at),
  );
}

export async function submitted(
  board: Board,
  caller: Caller,
  taskId: string,
  body: unknown,
): Promise<TaskStatus> {
  const number = parse(SubmittedRequestSchema, body).pull_request;
  const known = await board.store.prepareSubmission(caller, taskId, number);
  if ('task_id' in known) return known;
  const pull = await authorisedPull(board, known, number);
  if (typeof pull === 'string')
    throw new ApiError('unprocessable', say('not_the_pull_request', { number }), `It ${pull}.`);
  return board.store.confirmPullRequest(caller, taskId, pull);
}

export function weeklyCap({ submission }: Policy): number | null {
  return submission.mode === 'preview' ? null : submission.max_pull_requests_per_week;
}

/** Null where nothing is ever submitted, so that nothing can wait for the maintainer either. */
export function openLimit({ submission }: Policy): number | null {
  return submission.mode === 'preview' ? null : submission.max_open_pull_requests;
}

function authorization(envelope: string, changeset: string): RawJson {
  return new RawJson(`{"authorization":${envelope},"changeset":${changeset}}`);
}

/** What the project asks the person who submits to confirm, as its files are right now. */
export const confirmations = (project: Project | null, type: WorkType): string[] =>
  project?.consent.status === 'authorized' && !endsInReport(type)
    ? sentencesToConfirm(project.consent, type)
    : [];
