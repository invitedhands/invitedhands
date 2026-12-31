import { isDeepStrictEqual } from 'node:util';
import { PRODUCT } from '@invitedhands/protocol/basics';
import { boundedFetch, parseJson } from '../http.ts';
import {
  type KnownVersions,
  nextVersion,
  type PublisherKeys,
  readLines,
  toKeep,
  VERSIONS_FILE,
  VersionListSchema,
} from './lines.ts';
import { type MakeDeps, makeVersion, NotTaken } from './make.ts';
import type { ProgramPlace } from './place.ts';
import type { Seen, SeenStore } from './seen.ts';

/**
 * New versions of this program, without a click and without having to trust whoever publishes them. A version is taken
 * only when it is signed, comes from our public source, is made here with the same result, and was known for a week.
 * Whatever is missing, the old version stays, and one sentence says why.
 *
 * A hole is not repaired faster. A signed line ends the version that has it, and every computer obeys that at once,
 * because it only makes less.
 */

export interface UpdateDeps extends MakeDeps {
  now: () => number;
  keys: PublisherKeys;
  /** The version that this process runs. */
  running: string;
  store: SeenStore;
  /** The board that this computer uses. It gives out the same list, so that nobody hides an end at one place only. */
  board?: string | null;
  /** Starts it once, before it counts. */
  startsWell: (folder: string, version: string) => Promise<boolean>;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** For this long a person reads that a new version works, also when they look only once a week. */
const GOOD_NEWS = 7 * DAY;
/** Somebody who holds back the list also holds back that a version has ended. */
const SILENCE = { said_after: 3 * DAY, rests_after: 30 * DAY };

/** Also when the clock was ahead then. */
const isOver = (at: number | null, now: number, time: number): boolean =>
  at === null || at > now || now - at >= time;

/**
 * Asks GitHub at most once an hour, and the board once a day, or when GitHub is silent. Without an answer, what was
 * known stays, and the time since then counts.
 */
export async function readList(deps: UpdateDeps): Promise<{ seen: Seen; known: KnownVersions }> {
  const now = deps.now();
  const before = deps.store.load(now);
  const isRecent = !isOver(before.asked_at, now, HOUR);
  const given = isRecent ? null : await fetchList(deps).catch(() => null);
  // A list without one signed line is silence. Or whoever empties it would hide for ever that a version has ended.
  const answer = given && (await readLines(given.lines, deps.keys)).valid.length > 0 ? given : null;
  const board = isRecent || (answer && !isOver(before.board_at, now, DAY)) ? null : deps.board;
  const more = board ? await listAt(deps.fetch, new URL('/v1/versions', board)).catch(() => null) : null;
  const heard = [...(answer?.lines ?? []), ...(more?.lines ?? [])];
  for (let from = before; ; ) {
    const { lines } = from;
    const known = await readLines([...lines, ...heard], deps.keys);
    if (isRecent) return { seen: from, known };
    let isWritten = false;
    const seen = deps.store.update(now, (kept) => {
      // Another process heard something in the meantime, perhaps an end. Then both are put together first.
      if (!isDeepStrictEqual(kept.lines, lines)) return;
      kept.asked_at = now;
      if (more) kept.board_at = now;
      kept.since = Math.min(kept.since, now);
      if (answer) kept.heard = { at: answer.at, here: now };
      keepLines(kept, known, deps.running, answer?.at ?? Infinity);
      isWritten = true;
    });
    if (isWritten) return { seen, known };
    from = seen;
  }
}

/** `now`: what time it is, as only GitHub may say it. */
function keepLines(kept: Seen, known: KnownVersions, running: string, now: number): void {
  const { kept: counts, is_full } = toKeep(known, running);
  const [seenBefore, notTaken] = [kept.first_seen, kept.not_taken];
  Object.assign(kept, {
    is_full,
    lines: counts.map(({ envelope }) => envelope),
    first_seen: {},
    not_taken: {},
  });
  for (const { id, names } of counts) {
    if (names === null) continue;
    const at = Math.min(seenBefore[id]?.at ?? Infinity, now);
    const version = names === 'something newer' ? null : names.version;
    if (at < Infinity) kept.first_seen[id] = { at, version };
    if (notTaken[id]) kept.not_taken[id] = notTaken[id];
  }
}

/** `at`: when GitHub gave this answer, by its own clock. */
export async function fetchList({
  fetch,
  project,
}: Pick<UpdateDeps, 'fetch' | 'project'>): Promise<{ lines: unknown[]; at: number }> {
  const place = `/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.name)}/HEAD/${VERSIONS_FILE}`;
  const { lines, at } = await listAt(fetch, new URL(place, 'https://raw.githubusercontent.com'));
  if (!(at > 0)) throw new Error('the answer says no time');
  return { lines, at };
}

/** The list as one of the two gives it out. */
export async function listAt(fetcher: typeof fetch, url: URL): Promise<{ lines: unknown[]; at: number }> {
  const { status, headers, text } = await boundedFetch(
    fetcher,
    url,
    { method: 'GET', headers: { 'user-agent': PRODUCT.slug } },
    { timeoutMs: 20_000, maxBytes: 8 * 1024 * 1024 },
  );
  if (status !== 200) throw new Error('the list was not given out');
  return { lines: VersionListSchema.parse(parseJson(text)).lines, at: Date.parse(headers.get('date') ?? '') };
}

/** For how long nobody told this computer anything. When its clock was ahead at that moment, GitHub's time counts. */
const silentFor = ({ heard, since }: Seen, now: number): number =>
  now - (heard === null ? since : heard.here <= now ? heard.here : heard.at);

/** Why no volunteer work may start with this version, or null. Warnings about other programs go on all the same. */
export function whyItRests(
  { seen, known }: { seen: Seen; known: KnownVersions },
  running: string,
  now: number,
): string | null {
  if (known.ended.has(running))
    return `Version ${running} of this program must not work any more. Whoever publishes it has ended it, most likely because of a hole. Nothing starts until a newer version is here.`;
  if (known.has_newer_form && nextVersion(known, running, () => 0, now).kind === 'none')
    return `This version of the program is too old to understand the new ones. Please install it again: ${PRODUCT.home}`;
  if (silentFor(seen, now) > SILENCE.rests_after)
    return 'This computer has not heard for 30 days whether this version may still work, so nothing starts. It asks GitHub each hour.';
  return null;
}

/** For the person, also when nothing is wrong. Null when there is nothing to say. */
export function aboutUpdates(
  { seen, known }: { seen: Seen; known: KnownVersions },
  now: number,
): string | null {
  const [cheated] = known.twice;
  if (cheated)
    return `Two different versions were signed with the number ${cheated}. That must never happen, so neither is taken. Please look at ${PRODUCT.home}`;
  if (seen.is_full)
    return `There are more signed lines about versions than there can ever be. This computer keeps the ones that it knew before. Please look at ${PRODUCT.home}`;
  if (silentFor(seen, now) > SILENCE.said_after)
    return 'This computer has not heard for three days whether there is a newer version. It goes on asking.';
  return seen.said;
}

const dateOf = (at: number): string =>
  new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Takes the newest version that can be made here. Only while the lock for work is held, because it also removes old
 * ones. Returns whether a new version is in place. This process goes on with the old one until it ends.
 */
export async function takeNewVersion(
  deps: UpdateDeps,
  place: ProgramPlace,
  { seen, known }: { seen: Seen; known: KnownVersions },
): Promise<boolean> {
  const here = deps.now();
  const { current } = place;
  // The days are counted in the time of GitHub, and it never says that more of them are over than there were.
  const now = seen.heard?.at;
  if (!current || now === undefined) return false;
  const say = (said: string | null, change: (kept: Seen) => void = () => undefined): void => {
    deps.store.update(here, (kept) => {
      kept.said = said?.slice(0, 600) ?? null;
      kept.said_until = null;
      change(kept);
    });
  };
  const signed = known.versions.get(current.version)?.commit;
  if (signed) place.rememberCommit(signed);
  const before = signed ?? current.commit;
  const idOf = (version: string): string => known.ids.get(version)!;
  const firstSeen = (version: string): number | null => seen.first_seen[idOf(version)]?.at ?? null;
  const next = nextVersion(known, current.version, firstSeen, now);
  if (next.kind === 'none') {
    if (seen.said && !isNews(seen, here)) say(null);
    return false;
  }
  if (next.kind === 'waits') {
    say(`Version ${next.version} is there. This computer takes it by itself on ${dateOf(next.until)}.`);
    return false;
  }
  if (seen.tried_at !== null && seen.tried_at <= here && here - seen.tried_at < DAY) return false;
  deps.store.update(here, (kept) => {
    kept.tried_at = here;
  });
  let said: string | null = null;
  for (const line of next.lines) {
    const { version } = line;
    const earlier = seen.not_taken[idOf(version)];
    if (earlier?.by === current.version && earlier.node === deps.node) {
      said ??= notTaken(version, earlier.why);
      continue;
    }
    try {
      if (!before) throw new NotTaken('nobody signed the version that is here now', false);
      const made = await makeVersion(deps, line, before, now - (firstSeen(version) ?? now));
      let starts = true;
      const isGood = async (folder: string): Promise<boolean> => {
        starts = await deps.startsWell(folder, version);
        return starts;
      };
      const counts = await place.put(made, { commit: line.commit, isGood });
      if (!starts) throw new NotTaken('it did not start on this computer', false);
      place.tidy();
      if (!counts) {
        say(null);
        return false;
      }
      say(
        `Version ${version} was made here from the public source on ${dateOf(here)}, and works since then.`,
        (kept) => {
          kept.said_until = here + GOOD_NEWS;
        },
      );
      return true;
    } catch (error) {
      const for_good = error instanceof NotTaken && error.for_good;
      const why = error instanceof NotTaken ? error.message : 'GitHub or npm did not answer as usual';
      // The version before the newest may bring what is missing to make the newest.
      said ??= notTaken(version, why);
      if (for_good)
        deps.store.update(here, (kept) => {
          kept.not_taken[idOf(version)] = { by: current.version, node: deps.node, why: why.slice(0, 400) };
        });
    }
  }
  say(said);
  return false;
}

/** Not when the clock was far ahead as it was said, because then it would never end. */
const isNews = ({ said_until }: Seen, now: number): boolean =>
  said_until !== null && now < said_until && said_until - now <= GOOD_NEWS;

const notTaken = (version: string, why: string): string =>
  `Version ${version} was not taken: ${why}. The old one stays.`;
