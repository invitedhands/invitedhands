import { repoKey } from '@invitedhands/protocol';
import type { Found } from '../finding.ts';
import { LIMITS } from '../limits.ts';
import { readSwitches } from './caller.ts';
import { type Db, setting } from './db.ts';

/** Which projects were looked for at GitHub, see `finding.ts`. */

type Kind = 'issue' | 'pull_request';
/** The slow search through all of them: how far it has come, by the time at which something was opened. */
interface Walk {
  from: number;
  isForOldest: boolean;
  /** What `isForOldest` was at the beginning. */
  began: boolean;
}
interface Finding {
  at: number;
  turn: number;
  walks: Record<Kind, Walk>;
}
const START: Walk = { from: 0, isForOldest: true, began: true };
const NOTHING: Finding = { at: 0, turn: 0, walks: { issue: START, pull_request: START } };
const TURNS = [
  { kind: 'issue', isNew: true },
  { kind: 'issue', isNew: false },
  { kind: 'pull_request', isNew: true },
  { kind: 'pull_request', isNew: false },
] as const;

const read = (db: Db): Finding => {
  const found = db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'finding'`);
  return found ? (JSON.parse(found.value) as Finding) : NOTHING;
};
const write = (db: Db, finding: Finding): void => setting(db, 'finding', JSON.stringify(finding));

/**
 * The next search. What was changed last comes in turn with a walk through all of them, because anybody can fill the
 * first page for ever. Null while it is too early, or nobody works anyway.
 */
export function nextSearch(db: Db): { kind: Kind; from: number | null; isForOldest: boolean } | null {
  return db.tx((now) => {
    const finding = read(db);
    if (now - finding.at < LIMITS.finding.againMs || !readSwitches(db).work) return null;
    const { kind, isNew } = TURNS[finding.turn % TURNS.length]!;
    write(db, { ...finding, at: now, turn: finding.turn + 1 });
    const { from, isForOldest } = finding.walks[kind];
    if (!isNew) return { kind, from, isForOldest };
    return { kind, from: null, isForOldest: Math.floor(finding.turn / TURNS.length) % 2 === 0 };
  });
}

/** Each page has the other turn when the walk comes by again, however many pages there are. */
function goOn({ isForOldest, began }: Walk, next: number | null): Walk {
  return next === null
    ? { from: 0, isForOldest: !began, began: !began }
    : { from: next, isForOldest: !isForOldest, began };
}

/** Those that nobody has looked at lately. `next`: where the walk goes on, null when it was at its end. */
export function notKnownYet(
  db: Db,
  found: Found[],
  walk: { kind: Kind; next: number | null } | null,
): Found[] {
  return db.tx((now) => {
    if (walk) {
      const finding = read(db);
      const walks = { ...finding.walks, [walk.kind]: goOn(finding.walks[walk.kind], walk.next) };
      write(db, { ...finding, walks });
    }
    const keys = JSON.stringify(found.map(repoKey));
    const known = new Set(
      db
        .all<{ key: string }>(
          `SELECT key FROM repositories WHERE key IN (SELECT value FROM json_each(?1))
           UNION ALL SELECT key || ' ' || policy FROM looked_for
             WHERE until > ?2 AND key IN (SELECT value FROM json_each(?1))`,
          keys,
          now,
        )
        .map(({ key }) => key),
    );
    const often = new Set(
      db
        .all<{ owner: string }>(
          'SELECT owner FROM looked_for WHERE until > ? GROUP BY owner HAVING SUM(looks) >= ?',
          now,
          LIMITS.finding.perOwner,
        )
        .map(({ owner }) => owner),
    );
    // A maintainer who has repaired the file in the meantime does not wait for the end of the week.
    const isKnown = (one: Found): boolean =>
      [repoKey(one), `${repoKey(one)} ${one.policy}`].some((key) => known.has(key));
    return found.filter((one) => !isKnown(one) && !often.has(one.owner.toLowerCase()));
  });
}

/** Noted before the look, so that a project at which the look breaks off does not take the place of others for ever. */
export function lookedFor(db: Db, { owner, name, policy }: Found): void {
  const now = db.clock();
  db.sql.exec(
    `INSERT INTO looked_for (key, owner, policy, looks, until) VALUES (?1, ?2, ?3, 1, ?4)
     ON CONFLICT (key) DO UPDATE SET policy = excluded.policy, until = excluded.until,
       looks = CASE WHEN until > ?5 THEN looks + 1 ELSE 1 END`,
    repoKey({ owner, name }),
    owner.toLowerCase(),
    policy,
    now + LIMITS.finding.forgetMs,
    now,
  );
}

/** GitHub did not answer, so the project does not have to wait a week for that. */
export function couldNotLook(db: Db, found: Found): void {
  db.sql.exec(
    'UPDATE looked_for SET until = ? WHERE key = ?',
    db.clock() + LIMITS.finding.failedMs,
    repoKey(found),
  );
}
