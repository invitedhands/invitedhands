import { asksForWatch } from '@invitedhands/protocol';
import { DAY } from './signs.ts';

/**
 * Whether a project is watched. Switching it off takes 14 days, and nobody has to count them: GitHub's public list of
 * pushes has its own time, which nobody can give an old date. Our board has no part in this.
 */

export const DAYS_TO_END = 14;
/** Others hear of it later than the maintainers, so that a mistake that is corrected at once frightens nobody. */
const QUIET_MS = DAY;

/** What GitHub says at this moment. Null stands for no answer, and that never counts as switched off. */
export interface Look {
  now: number;
  /** `gone`: GitHub says that there is no such project. */
  project: { id: number; owner: string; name: string } | 'gone' | null;
  /** The policy file on the main branch. */
  file: PolicyFile | null;
  /** The pushes to the main branch in the last 14 days. Left out until `watchState` asks for them. */
  pushes?: { list: Push[]; complete: boolean } | null;
  /** Whether something was pushed since the last look. */
  pushed?: boolean;
  /** The policy file as it was at the commits that `watchState` asked for. */
  older?: ReadonlyMap<string, PolicyFile | null>;
}
/** `text` is null when there is no such file. */
export interface PolicyFile {
  text: string | null;
}
export interface Push {
  /** The commit of the branch before this push. */
  before: string;
  at: number;
}

/** What this computer keeps for each project. */
export interface Remembered {
  id: number;
  owner: string;
  name: string;
  /** When this computer last saw the line itself. */
  seen_on: number | null;
  /** GitHub's time of the newest push that was read. Those before it say nothing new. */
  read_to: number;
  /** Oldest first. The last one says how it is now. */
  changes: Change[];
  /** Since when there is no such project any more, or another one under its name. */
  lost: { since: number; why: 'gone' | 'another' } | null;
}
interface Change {
  at: number;
  on: boolean;
}

export type WatchState =
  /** `stricter`: one sign of any kind is an alarm, because it was switched off a short time ago. */
  | { state: 'on'; stricter: boolean; unrest: Unrest | null }
  /** `tell`: whether people who are no maintainers hear of it already. */
  | { state: 'ending'; until: number; tell: boolean; unrest: Unrest }
  | { state: 'lost'; why: 'gone' | 'another'; until: number }
  /** It was watched, and the 14 days are over. The person is asked once whether to go on. */
  | { state: 'ended' }
  | { state: 'off' }
  /** GitHub did not answer, and this computer remembers nothing. */
  | { state: 'unknown' };

/** One notice for each project and not one for each time, because nobody reads the tenth. */
export interface Unrest {
  times: number;
  since: number;
}

export type Answer =
  /** Ask GitHub for the pushes, or for the file at these commits, and call again. */
  | { ask: 'pushes' | string[] }
  | { state: WatchState; remember: Remembered | null; moved: { new_owner: boolean } | null };

export function watchState(look: Look, before: Remembered | null): Answer {
  const { now, project, file } = look;
  const unchanged = (): Answer => ({
    state: before ? judge(before, now) : { state: 'unknown' },
    remember: before,
    moved: null,
  });
  if (project === null) return unchanged();
  if (project === 'gone' || (before && project.id !== before.id)) {
    if (!before) return unchanged();
    const why = project === 'gone' ? 'gone' : 'another';
    const remember = { ...before, lost: { since: before.lost?.since ?? now, why } as const };
    return { state: judge(remember, now), remember, moved: null };
  }
  if (file === null) return unchanged();
  const { id, owner, name } = project;
  const known: Remembered = {
    ...(before ?? { seen_on: null, read_to: 0, changes: [] }),
    ...{ id, owner, name, lost: null },
  };
  const on = asksForWatch(file.text);
  const found = on ? switchedOn(known, now) : switchedOff(known, look);
  if (found === null) return unchanged();
  if ('ask' in found) return found;
  const differs = (a: string, b: string): boolean => a.toLowerCase() !== b.toLowerCase();
  const moved =
    before && (differs(before.owner, owner) || differs(before.name, name))
      ? { new_owner: differs(before.owner, owner) }
      : null;
  return { state: judge(found, now), remember: found, moved };
}

const isOn = ({ changes }: Remembered): boolean => changes.at(-1)?.on ?? false;

function switchedOn(known: Remembered, now: number): Remembered {
  const changes = isOn(known) ? known.changes : [...known.changes, { at: now, on: true }];
  return { ...known, seen_on: now, changes: recent(changes) };
}

type Ask = { ask: 'pushes' | string[] };

/** Null when GitHub was asked and gave no answer. */
function switchedOff(known: Remembered, { now, pushes, pushed, older }: Look): Remembered | Ask | null {
  // Also when it is off already: between two looks, somebody can put the line back and take it out again. Then the 14
  // days begin again. A project that this computer only knows without the watch can have had it since the last look.
  if (known.changes.length > 0 && !known.changes.some(({ on }) => on) && !pushed) return known;
  if (pushes === undefined) return { ask: 'pushes' };
  if (pushes === null) return null;
  // Before that day the list cannot say anything new, and whoever wants to end the watch could have prepared it.
  const since = Math.max(now - DAYS_TO_END * DAY, known.seen_on ?? 0, known.read_to);
  const recentPushes = pushes.list.filter(({ at }) => at > since && at <= now);
  const found = changesIn(recentPushes, older ?? new Map());
  if (found === null || 'ask' in found) return found;
  const last = known.changes.at(-1)?.at ?? -1;
  const changes = [...known.changes, ...found.filter(({ at }) => at > last)];
  if (changes.at(-1)?.on !== false) {
    // The list knows of no such push, but this computer saw the line in these days. Then the 14 days begin now.
    const sawIt = known.seen_on !== null && (known.seen_on > now - DAYS_TO_END * DAY || !pushes.complete);
    changes.push({ at: sawIt ? now : LONG_AGO, on: false });
  }
  const read_to = recentPushes.reduce((newest, { at }) => Math.max(newest, at), known.read_to);
  return { ...known, read_to, changes: recent(changes) };
}
const LONG_AGO = 0;

/** As many commits are looked at in the first go. Each one after that doubles it, up to the most. */
const READ_FIRST = 30;
const MOST_READ = 300;

/**
 * When the line came and went, from the state before each push. What it is now, nobody has to ask: it is missing. The
 * newest push comes first, one after the other, until the line was there. Whoever skips some can be fooled: somebody
 * takes the line out and puts it back often enough, so that only the pushes without it are read.
 */
function changesIn(
  pushes: readonly Push[],
  older: ReadonlyMap<string, PolicyFile | null>,
): Change[] | Ask | null {
  const list = [...pushes].sort((a, b) => b.at - a.at);
  const readable = list.slice(0, MOST_READ);
  const states = new Map<string, boolean>();
  const wasOn = ({ before }: Push): boolean => {
    const on = states.get(before) ?? asksForWatch(older.get(before)?.text ?? null);
    states.set(before, on);
    return on;
  };
  const ask = (some: readonly Push[]): Ask | null => {
    const missing = some.map(({ before }) => before).filter((commit) => !older.has(commit));
    return missing.length > 0 ? { ask: [...new Set(missing)] } : null;
  };
  let read: Push[] = [];
  while (read.length < readable.length && !read.some(wasOn)) {
    read = readable.slice(0, read.length * 2 || READ_FIRST);
    const question = ask(read);
    if (question) return question;
    if (read.some(({ before }) => older.get(before) === null)) return null;
  }
  const changes = read.flatMap((push, index): Change[] => {
    const on = index > 0 && wasOn(read[index - 1]!);
    return wasOn(push) === on ? [] : [{ at: push.at, on }];
  });
  const oldest = read.at(-1);
  if (oldest && wasOn(oldest)) changes.push({ at: LONG_AGO, on: true });
  const [notRead, first] = [list[MOST_READ], list.at(-1)];
  if (changes.length === 0 && notRead && first) {
    const question = ask([first]);
    if (question) return question;
    if (older.get(first.before) === null) return null;
    // It was there, and nobody knows until when. So the latest moment counts, and the watch ends too late, not too soon.
    if (wasOn(first)) changes.push({ at: notRead.at, on: false }, { at: LONG_AGO, on: true });
  }
  return changes.reverse();
}

const MOST_CHANGES = 50;
/** The oldest ones go first. The first change of all says since when it was on, and matters to nobody. */
const recent = (changes: Change[]): Change[] => changes.slice(-MOST_CHANGES);

function judge({ changes, lost }: Remembered, now: number): WatchState {
  const usual = judgeChanges(changes, now);
  if (!lost || usual.state === 'off' || usual.state === 'ended') return usual;
  const until = lost.since + DAYS_TO_END * DAY;
  if (now >= until) return { state: 'ended' };
  // Being gone for some hours can be a mistake of GitHub.
  return lost.why === 'gone' && now - lost.since < DAY ? usual : { state: 'lost', why: lost.why, until };
}

function judgeChanges(changes: readonly Change[], now: number): WatchState {
  const last = changes.at(-1);
  if (!last || !changes.some(({ on }) => on)) return { state: 'off' };
  const until = last.at + DAYS_TO_END * DAY;
  const unrest = now < until ? unrestIn(changes) : null;
  if (last.on) return { state: 'on', stricter: unrest !== null, unrest };
  return unrest
    ? { state: 'ending', until, tell: now - unrest.since >= QUIET_MS, unrest }
    : { state: 'ended' };
}

/** How often it was switched off, counting back until 14 quiet days. */
function unrestIn(changes: readonly Change[]): Unrest | null {
  let from = changes.length - 1;
  while (from > 0 && changes[from]!.at - changes[from - 1]!.at < DAYS_TO_END * DAY) from--;
  const offs = changes.slice(from).filter(({ on }) => !on);
  return offs.length > 0 ? { times: offs.length, since: offs[0]!.at } : null;
}
