import { type Claim, LONGEST_CLAIM_MS, say, sentenceOf } from '@invitedhands/protocol';
import { LIMITS } from '../limits.ts';
import { type Db, insert, update } from './db.ts';
import { cancel, taskById } from './tasks.ts';

/** People go first: whoever writes under an issue that they want to do it themselves keeps volunteers away. */

/** The check that fails when a person wants to do the issue themselves. */
const PEOPLE_FIRST = 'people_first';

/**
 * What people wrote under this issue, as it is now. Returns those that count: whoever wants more issues of a project
 * than they can do keeps the oldest ones, or one comment under each would keep all volunteers away.
 */
export function noteSpokenFor(
  db: Db,
  repo: string,
  number: number,
  comments: Claim[],
  deviceId: string,
): Claim[] {
  return db.tx((now) => {
    const own = db.one<{ login: string }>('SELECT login FROM devices WHERE device_id = ?', deviceId)?.login;
    forgetSpokenFor(db, repo, number);
    const first = [...comments].sort((a, b) => a.since - b.since).slice(0, LIMITS.spokenFor.perIssue);
    for (const { login, since } of first)
      insert(db, 'spoken_for', { repo, number, login: login.toLowerCase(), since });
    const older = `SELECT COUNT(*) AS n FROM spoken_for WHERE repo = ?1 AND login = ?2
      AND number IN (SELECT value FROM json_each((SELECT issues FROM repositories WHERE key = ?1)))
      AND since > ?3 AND (since < ?4 OR since = ?4 AND number < ?5)`;
    return first.filter(
      ({ login, since }) =>
        login.toLowerCase() !== own?.toLowerCase() &&
        db.one<{ n: number }>(older, repo, login.toLowerCase(), now - LONGEST_CLAIM_MS, since, number)!.n <
          LIMITS.spokenFor.perPerson,
    );
  });
}

export const forgetSpokenFor = (db: Db, repo: string, number: number): unknown =>
  db.sql.exec('DELETE FROM spoken_for WHERE repo = ? AND number = ?', repo, number);

/**
 * Ends a draft because a person wants the issue. Anybody can write such a comment and take it away again, so a person
 * ends one draft in all projects together, and an issue loses one, for as long as a comment can count. After that the
 * draft goes on, and a comment only keeps new ones away. `people`: whoever wants it, the first one first.
 */
export function giveWay(db: Db, taskId: string, version: number, people: string[]): boolean {
  return db.tx((now) => {
    const task = taskById(db, taskId);
    if (task?.version !== version || task.state !== 'implementing') return false;
    const from = now - LONGEST_CLAIM_MS;
    const lost = 'SELECT 1 FROM gave_way WHERE repo = ? AND number = ? AND at > ?';
    if (db.one(lost, task.repo, task.issue, from)) return false;
    const before = 'SELECT 1 FROM gave_way WHERE person = ? AND at > ? LIMIT 1';
    const person = people.find((one) => !db.one(before, one, from));
    if (person === undefined) return false;
    insert(
      db,
      'gave_way',
      { repo: task.repo, number: task.issue, person, at: now },
      update('repo, number', 'person', 'at'),
    );
    const detail = sentenceOf(say('person_goes_first'));
    cancel(db, task, [{ id: PEOPLE_FIRST, status: 'fail', detail }], now);
    return true;
  });
}

/** Whether the job of this person ended because somebody wanted the issue. */
export const wentToPerson = (db: Db, task: string, owner: string): boolean =>
  db.one(
    `SELECT 1 FROM tasks t JOIN documents d ON d.task_id = t.id
     WHERE t.id = ? AND t.state = 'cancelled' AND t.implementer_owner = ?
       AND json_extract(d.checks, '$[0].id') = '${PEOPLE_FIRST}'`,
    task,
    owner,
  ) !== null;
