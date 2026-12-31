import { isCompleteCode, PRODUCT, verificationCodes } from '@invitedhands/protocol';
import { z } from 'zod';
import type { Context } from '../context.ts';
import { readPublic, repoPath, Unanswered } from '../github-public.ts';
import { type HistoryEntry, pullRequestLink } from '../state/history.ts';
import type { Notices } from '../state/notices.ts';

/**
 * After an objection this computer looks at GitHub itself, once a day, whether exactly that change was uploaded all the
 * same. Whoever hands out the work could refuse an objection or hide it, and can neither see nor stop this look.
 */

const DAY = 24 * 60 * 60 * 1000;
const FOR_DAYS = 90;
const MOST_PROJECTS = 10;
const MOST_PAGES = 4;
/** GitHub's clock and ours differ a little, and a change can be uploaded while the objection is being sent. */
const ROOM = DAY;

type Found = Notices['objections'][string];

interface PassedOver {
  digest: string;
  link: string;
  /** Uploaded as it was, and the pull request does not say that somebody objected. */
  hidden: boolean;
  /** The person has seen it, so one line is enough. */
  seen: boolean;
  lines: string[];
  /** For the maintainers. The person posts it, or not. */
  comment: string | null;
}

/** Objections of the last 90 days, newest first, also those that the service did not take. */
function objections(ctx: Context): HistoryEntry[] {
  const since = ctx.deps.now() - FOR_DAYS * DAY;
  return ctx.history
    .read()
    .entries.filter(
      ({ objected, at, candidate, simulated, plan, checked_commit }) =>
        objected && at > since && candidate !== null && !simulated && !plan && checked_commit === undefined,
    )
    .reverse();
}

const PullsSchema = z.array(
  z.object({
    number: z.int().positive(),
    body: z.string().nullable(),
    created_at: z.iso.datetime(),
  }),
);
type Pulls = z.infer<typeof PullsSchema>;

/** The pull requests of one project since then, newest first. */
async function pullsSince(ctx: Context, repo: HistoryEntry, since: number): Promise<Pulls> {
  const pulls: Pulls = [];
  for (let page = 1; page <= MOST_PAGES; page++) {
    const query = new URLSearchParams({ state: 'all', sort: 'created', direction: 'desc', per_page: '50' });
    const found = await readPublic(
      ctx.deps.fetch,
      `${repoPath(repo)}/pulls?${query}&page=${page}`,
      PullsSchema,
    );
    const fresh = (found?.data ?? []).filter(({ created_at }) => Date.parse(created_at) >= since);
    pulls.push(...fresh);
    if (!found?.more || fresh.length < found.data.length) break;
  }
  return pulls;
}

/** The line that a pull request gets when an objection does not count any more, see `setAside` in the protocol. */
const SAYS_SO = /^- (?:One objection was|\d{1,3} objections were|At least one objection was) set aside\b/m;

/** Only the code decides. Everything else in a description was written by somebody else, so nothing of it is kept. */
function findIn(pulls: Pulls, { candidate, issue }: HistoryEntry): Omit<Found, 'at' | 'seen'> | null {
  let changed: Omit<Found, 'at' | 'seen'> | null = null;
  for (const { number, body } of pulls) {
    const codes = verificationCodes(body ?? '');
    if (codes.includes(candidate!)) return { number, how: SAYS_SO.test(body ?? '') ? 'said' : 'hidden' };
    if (codes.some(isCompleteCode) && new RegExp(`\\bCloses #${issue}\\b`).test(body ?? ''))
      changed ??= { number, how: 'changed' };
  }
  return changed;
}

/** At most once a day, whoever asks. What GitHub does not answer is looked at again the next day. */
export async function lookAfterObjections(ctx: Context): Promise<void> {
  const now = ctx.deps.now();
  const { objections_looked_at: before, objections: known } = ctx.notices.load();
  if (before !== null && now >= before && now - before < DAY) return;
  const all = objections(ctx);
  const open = all.filter(({ candidate }) => ['changed', undefined].includes(known[candidate!]?.how));
  if (open.length === 0) return;
  ctx.notices.update((notices) => {
    notices.objections_looked_at = now;
    const kept = new Set(all.map(({ candidate }) => candidate));
    for (const digest of Object.keys(notices.objections))
      if (!kept.has(digest)) delete notices.objections[digest];
  });
  const projects = Map.groupBy(open, ({ owner, name }) => `${owner}/${name}`.toLowerCase());
  for (const entries of [...projects.values()].slice(0, MOST_PROJECTS)) {
    const since = Math.min(...entries.map(({ at }) => at)) - ROOM;
    const pulls = await pullsSince(ctx, entries[0]!, since).catch((error: unknown) => {
      if (error instanceof Unanswered) return null;
      throw error;
    });
    for (const entry of pulls === null ? [] : entries) {
      const found = findIn(pulls!, entry);
      if (!found || known[entry.candidate!]?.number === found.number) continue;
      ctx.notices.update((notices) => {
        notices.objections[entry.candidate!] = { at: now, seen: false, ...found };
      });
    }
  }
}

const commentFor = (digest: string): string =>
  [
    `I reviewed a change for this project with ${PRODUCT.name}, and I objected to it. This pull request names the code of exactly that change, ${digest}, and does not say that anybody objected.`,
    'Please look closely before you merge it. If it is merged already, please look at it again.',
    'I do not write here what the objection was about, because everybody can read this. If you tell me how to reach you in private, I will.',
  ].join('\n\n');

function describe(entry: HistoryEntry, { number, how, seen }: Found): PassedOver {
  const link = pullRequestLink(entry, number);
  const digest = entry.candidate!;
  const hidden = how === 'hidden';
  const about = `${entry.owner}/${entry.name} #${entry.issue}`;
  const who =
    entry.outcome === 'uploaded'
      ? `You objected to a change for ${about}`
      : `Your AI objected to a change for ${about}, and the objection could not be sent`;
  const then = {
    hidden:
      'Exactly this change was uploaded all the same, and the pull request does not say that anybody objected.',
    said: 'It was uploaded all the same. The pull request says that an objection was set aside, so the maintainers know.',
    changed: 'A changed version was uploaded. That is the normal way.',
  }[how];
  return {
    ...{ digest, link, hidden, seen },
    lines: [`${who}. ${then}`],
    comment: hidden ? commentFor(digest) : null,
  };
}

/** What was found so far. Asks nobody. */
export function passedOver(ctx: Context): PassedOver[] {
  const { objections: known } = ctx.notices.load();
  return [...new Map(objections(ctx).map((entry) => [entry.candidate!, entry])).values()].flatMap((entry) => {
    const found = known[entry.candidate!];
    return found ? [describe(entry, found)] : [];
  });
}

/** For the terminal. In full until a person has read it, and afterwards in one line. */
export function toldInTerminal(ctx: Context): string[] {
  const found = passedOver(ctx);
  const fresh = found.filter(({ hidden, seen }) => hidden && !seen);
  if (ctx.attended && fresh.length > 0)
    markSeen(
      ctx,
      fresh.map(({ digest }) => digest),
    );
  return found.flatMap(({ lines, link, comment, seen }) => [
    '',
    ...lines,
    `  ${link}`,
    ...(comment && !seen
      ? [
          `  ${ABOUT_COMMENT} Copy it into the pull request:`,
          '',
          ...comment.split('\n').map((line) => (line ? `    ${line}` : '')),
        ]
      : []),
  ]);
}

const ABOUT_COMMENT =
  'You can tell the maintainers. This text says that there was an objection, and not what it was about. We send nothing.';

const markSeen = (ctx: Context, digests: readonly string[]): void =>
  ctx.notices.update((notices) => {
    for (const digest of digests) if (notices.objections[digest]) notices.objections[digest].seen = true;
  });
