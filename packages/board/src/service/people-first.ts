import type { Claim, IssueSnapshot, Policy } from '@invitedhands/protocol';
import { type OpenIssue, type Project, wantedAs } from '../consent.ts';
import { MINUTE } from '../limits.ts';
import { type Material, personKey } from '../rows.ts';
import type { Board } from './board.ts';

/** People go first: whoever writes under an issue that they want to do it themselves keeps volunteers away. */

/**
 * The comments that keep volunteers away: from after the label, and for at most two issues of each person. `device`: of
 * whoever has the job or asks for it. Their own comment says nothing against them.
 */
export async function spokenFor(
  board: Board,
  repo: string,
  project: Project,
  issue: IssueSnapshot,
  policy: Policy,
  device: string,
): Promise<Claim[]> {
  const free = wantedAs(project, { ...issue, claimed: [] }, policy);
  if (!issue.claimed?.length || 'reasons' in free || free.type === 'plan') return [];
  const after = issue.claimed.filter(({ since }) => since >= (free.approved_at ?? 0));
  return after.length === 0 ? [] : board.store.noteSpokenFor(repo, issue.number, after, device);
}

/**
 * People go first, also when an assistant has begun already. Once a change was handed in it goes on, because then it
 * would be wasted.
 */
export async function goesToPerson(board: Board, { task }: Material, project: OpenIssue): Promise<boolean> {
  if (task.state !== 'implementing' || task.revision > 0 || task.type === 'plan') return false;
  const { issue, consent } = project;
  const comments = await spokenFor(
    board,
    task.repo,
    project,
    issue,
    consent.policy,
    task.implementer_device!,
  );
  // Older ones did not count when the job began. Comments can be ten minutes old when we read them.
  const fresh = comments.filter(({ since }) => since > task.created_at - 10 * MINUTE);
  if (fresh.length === 0) return false;
  // By number, because a name can be changed after each time.
  const accounts = await board.options.reader.readAccounts(fresh.map(({ login }) => login));
  const people = accounts.map(({ login, id }) => personKey(login, id));
  return board.store.giveWay(task.id, task.version, people);
}
