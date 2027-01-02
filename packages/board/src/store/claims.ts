import { ApiError, type ClaimRequest, isSaid, repoKey, type Said, say } from '@invitedhands/protocol';
import { randomIndex } from '../assignment.ts';
import { DAY, GITHUB_REQUESTS, LIMITS } from '../limits.ts';
import {
  accountOf,
  type Caller,
  type ClaimPlan,
  type DeviceRow,
  knownIssue,
  type ParticipationRow,
  type RepoRow,
} from '../rows.ts';
import type { Pool } from '../sample.ts';
import { askersOf, givenBackBy } from './askers.ts';
import { callerOf, countUpstream, requireWork, spendForClaim } from './caller.ts';
import { type Db, repoRow } from './db.ts';
import { planNamedVersion, planVersion, type Writes } from './going-back.ts';
import { claimLimit, workOf } from './grants.ts';
import { whyKeptOut, whyNotWriting } from './kept-out.ts';
import { isKnown, isTheirs, writesAlready } from './known.ts';
import { isClosedTo } from './named.ts';
import { implementationOptions, offerIn, pullOptions, pullsToFinish, repositoryRows } from './offers.ts';
import { planOwn } from './own-checks.ts';
import { retryAfter, staleRepositories } from './projects.ts';
import { inPool, planReview, reviewsOpenTo } from './reviews.ts';
import {
  askerOfProject,
  declinedToday,
  idsOf,
  isAbandoned,
  isForOthers,
  type Offer,
  type Search,
  TAKEN,
} from './rules.ts';
import { issueRow, leasesOf, taskById, tasksOf } from './tasks.ts';

/** What somebody who asks for work gets. Nothing is handed out here, see `grants.ts`. */

/**
 * Decides what to offer, without promising it. Writes only when a deadline has passed, or to note that a project has
 * nothing to offer. `looked`: this claim has read pull requests already and does not get more of them. `except`: tasks
 * whose next version or review turned out to be nothing for this person.
 */
export function planClaim(
  db: Db,
  caller: Caller,
  request: ClaimRequest,
  looked = false,
  except: readonly string[] = [],
): ClaimPlan {
  return db.tx((now) => {
    const device = callerOf(db, caller, now);
    requireWork(db);
    const { leases, history } = leasesOf(db, device.owner, now);
    const own = leases.find((lease) => lease.device_id === device.device_id);
    // The answer to an earlier claim may have been lost. The device gets its own lease back, not a second one.
    if (own && !request.finish?.look && request.roles.includes(own.role)) {
      const task = taskById(db, own.task_id)!;
      return { kind: 'work', work: workOf(db, task, own) };
    }
    const given = givenBackBy(db, history);
    const known = isKnown(db, device.owner);
    const { finish } = request;
    const limited = claimLimit(device, leases, history, { given: given.size, known, own: !!finish }, now);
    if (limited) return limited;
    if (finish) return planFinish(db, device, request, finish, looked, now);

    const keys = request.repositories.map(repoKey);
    const away = whyKeptOut(db, device, keys, now);
    if (away) return { kind: 'none', reasons: [away], retry_after_s: DAY / 1000, stale: false };
    if (keys.length > 0 && noteJoined(db, device, keys, now)) spendForClaim(db, caller);
    const reasons: Said[] = [];
    const implementer = request.roles.includes('implementer');
    const enough = enoughFrom(given, now);
    const tasks = idsOf(history.map((past) => past.task_id));
    const writes = !known && implementer && writesAlready(db, device.owner, tasks);
    const who = { keys, person: device, enough, known, now };
    const writer: Writes = { ...who, history, busy: writes, plans: request.plans === true };
    const left = implementer ? whyNotWriting(db, device, keys, now) : null;
    if (left && request.issue !== undefined)
      return { kind: 'none', reasons: [left], retry_after_s: DAY / 1000, stale: false };
    if (request.issue !== undefined) return planNamed(db, who, request.issue, writer);
    if (left) reasons.push(left);
    else if (writes && !repositoryRows(db, keys).some((row) => isTheirs(db, row, device)))
      reasons.push(say('waits_for_its_reviews'));
    return planAny(db, request, who, { history, looked, reasons, writer, except });
  });
}

/**
 * What volunteers left open. When nobody asked for work since the label was put on a pull request, nobody has read it, and
 * there is nothing to hand out yet. So it is read now, as for a volunteer, and whether it is their turn is asked after that.
 */
function planFinish(
  db: Db,
  device: DeviceRow,
  request: ClaimRequest,
  finish: NonNullable<ClaimRequest['finish']>,
  looked: boolean,
  now: number,
): ClaimPlan {
  const plan = planOwn(db, device, request, finish, now);
  if (plan.kind !== 'none') return finish.look ? { ...NOTHING, reasons: [], stale: false } : plan;
  const keys = request.repositories.map(repoKey);
  const stale = staleRepositories(db, keys, false, now, 1).length > 0;
  const { options, full } = looked
    ? { options: [], full: false }
    : pullsToFinish(db, device, keys, finish.issue, now);
  if (options.length === 0) return { ...plan, ...(full && { reasons: [say('project_full')] }), stale };
  requireRoomToRead(db, device, now);
  return { kind: 'check', options, stale };
}

const NOTHING = { kind: 'none', retry_after_s: LIMITS.retryAfterS } as const;

/** Counted for each pull request when it is read. */
function requireRoomToRead(db: Db, { owner }: DeviceRow, now: number): void {
  if (!db.upstream.fits(owner, now, GITHUB_REQUESTS.new_pull_request))
    throw new ApiError('rate_limited', say('wait_ten_minutes'));
}

/** Whose projects this person gave back so often today that others go first. */
function enoughFrom(given: ReturnType<typeof givenBackBy>, now: number): Set<string> {
  const often = [...given].filter(
    ([, rows]) => rows.filter((row) => row.ended_at! > now - DAY).length >= LIMITS.givenBackThere,
  );
  return new Set(often.map(([who]) => who));
}

/**
 * Reviews first, then pull requests to look at, then the next versions of changes that went back, then new work.
 * `reasons`: what is known already for the case of nothing.
 */
function planAny(
  db: Db,
  request: ClaimRequest,
  who: Omit<Search, 'pool'> & { person: DeviceRow },
  {
    history,
    looked,
    reasons,
    writer,
    except,
  }: {
    history: ParticipationRow[];
    looked: boolean;
    reasons: Said[];
    writer: Writes;
    except: readonly string[];
  },
): ClaimPlan {
  const { keys, person: device, now } = who;
  const implementer =
    request.roles.includes('implementer') &&
    !request.named &&
    !reasons.some((reason) => isSaid(reason, 'waits_for_its_reviews', 'left_in_review'));
  const stale = staleRepositories(db, keys, implementer, now, 1).length > 0;
  const retry_after_s = retryAfter(db, keys, request, now);
  const offers = new Map<string, Offer>();
  const offerOf = (row: RepoRow): Offer => {
    const offer = offers.get(row.key) ?? offerIn(db, row, now);
    offers.set(row.key, offer);
    return offer;
  };
  const wantsReviews = request.roles.some((role) => role !== 'implementer');
  const declined = declinedToday(history, now);
  const mayReview = wantsReviews && declined < LIMITS.declinesPerDay;
  if (wantsReviews && !mayReview) reasons.push(say('too_many_given_back'));
  const reviews = mayReview ? reviewsOpenTo(db, request, who, history, except) : null;
  const pools: Pool[] =
    keys.length > 0 || randomIndex(LIMITS.newProjects.oneIn) === 0 ? ['all'] : ['settled', 'new'];
  let said: Said[] = [];
  for (const pool of pools) {
    said = [];
    const search: Search = { ...who, pool };
    // Finished work that waits for a reviewer is worth more than new work, so reviews come first.
    if (reviews) {
      const review = planReview(db, device, inPool(reviews, pool), history, now);
      if (review) return review;
      const pulls = looked || request.named ? [] : pullOptions(db, search, request, offerOf);
      if (pulls.length > 0) {
        requireRoomToRead(db, device, now);
        return { kind: 'check', options: pulls, stale };
      }
    }
    if (!implementer) continue;
    // In any project, because all of this has begun already.
    const next = planVersion(db, writer, request, search, new Set(except));
    if (next.plan) return next.plan;
    const { options, full, absent } = implementationOptions(db, search, history, request, offerOf);
    if (options.length > 0) {
      countUpstream(db, device.owner, now);
      return { kind: 'implement', options, retry_after_s, stale };
    }
    // Whoever named the project can do something about it. Otherwise there are other projects.
    if (keys.length > 0 && full) said.push(say('project_full'));
    if (keys.length > 0 && (absent || next.absent)) said.push(say('person_has_to_sign'));
  }
  const all = [...reasons, ...said];
  if (all.length === 0) all.push(whyNothing(db, who));
  // Somebody else could have been drawn for what waits, and tomorrow it can be them.
  if (reviews?.by_lot && !request.named) all.push(say('in_the_draw'));
  return { kind: 'none', reasons: all, retry_after_s, stale };
}

function whyNothing(db: Db, { keys, person, enough }: Omit<Search, 'pool'>): Said {
  if (keys.length > 0 && repositoryRows(db, keys).some((row) => isClosedTo(db, row, person)))
    return say('not_on_their_list');
  const rests = [...askersOf(db, keys).values()].some((who) => enough.has(who));
  return say(rests ? 'enough_from_there' : 'nothing_waiting');
}

/**
 * For the maintainer who has a list of people, see `peopleOf`. At most one row a day for each project. Returns whether
 * anything was written.
 */
function noteJoined(db: Db, device: DeviceRow, keys: string[], now: number): boolean {
  const { owner, login } = device;
  const written = db.sql.exec(
    `INSERT INTO joined (repo, owner, at) SELECT key, ?1, ?2 FROM repositories
     WHERE key IN (SELECT value FROM json_each(?3))
       AND EXISTS (SELECT 1 FROM json_each(summary, '$.only') WHERE value = ?4)
       AND NOT EXISTS (SELECT 1 FROM named_lists n CROSS JOIN json_each(n.people) p
         WHERE n.repo = key AND p.key = ?4 AND p.value ->> 0 IS NOT COALESCE(?6, p.value ->> 0))
     ON CONFLICT (repo, owner) DO UPDATE SET at = excluded.at WHERE at <= excluded.at - ?5
     RETURNING repo`,
    owner,
    now,
    idsOf(keys),
    login.toLowerCase(),
    DAY,
    accountOf(device),
  );
  return written.length > 0;
}

function planNamed(
  db: Db,
  { keys, person: device, enough, known, now }: Omit<Search, 'pool'> & { person: DeviceRow },
  issue: number,
  writer: Writes,
): ClaimPlan {
  const key = keys[0]!;
  const none = (reason: Said): ClaimPlan => ({
    kind: 'none',
    reasons: [reason],
    retry_after_s: LIMITS.retryAfterS,
    stale: false,
  });
  const repo = repoRow(db, key);
  if (!repo || repo.blocked === 1) return none(say('project_not_listed'));
  if (isClosedTo(db, repo, device)) return none(say('not_on_their_list'));
  if (enough.has(askerOfProject(repo))) return none(say('enough_from_there'));
  if (repo.quiet_until > now) return none(say('github_unreadable'));
  const task = tasksOf(db, key, now).find((open) => open.issue === issue);
  if (task?.state === 'changes_requested') {
    const plan = planNamedVersion(db, writer, task);
    return 'why' in plan ? none(plan.why) : plan;
  }
  const mayHave = known || isTheirs(db, repo, device);
  if (writer.busy && !mayHave) return none(say('waits_for_its_reviews'));
  if (task && !isAbandoned(task)) return none(TAKEN);
  const row = issueRow(db, key, issue);
  if (row && !mayHave && isForOthers(row, now)) return none(TAKEN);
  countUpstream(db, device.owner, now);
  const { owner, name, asked_by, asked_by_account } = repo;
  return {
    kind: 'implement',
    options: [{ repo: key, owner, name, issue, asked_by, asked_by_account, known: knownIssue(row) }],
    retry_after_s: LIMITS.retryAfterS,
    stale: false,
  };
}
