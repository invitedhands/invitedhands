import { releaseBranch } from '@invitedhands/protocol';
import type { BoardClient } from '../client.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { noreply, publicAccount, publicCopy, publicPull, Unanswered } from '../github-public.ts';
import { nameInRow } from '../repositories.ts';
import type { HistoryEntry } from '../state/history.ts';
import { safe } from '../terminal.ts';
import type { Person, Question } from './person.ts';
import { type Candidate, type Enrolled, NOT_SENT, otherWriters, type Signed, sendToCopy } from './release.ts';
import type { Author, SignOff } from './signing.ts';
import { whyStopped } from './stop.ts';

/**
 * A finished change on a computer that may not open pull requests itself. One question, then it is in the copy of the
 * person, and one click at GitHub is left. Afterwards this program finds the pull request without being told.
 */

/** Where the person presses "Create pull request". `paste` is the text, when it did not fit into the address. */
export interface LastClick {
  page: string;
  paste: string | null;
}

/** Next to the address of that page. */
export const LAST_CLICK = [
  'It is in your own copy now. One click is left: open the page at GitHub and press "Create pull request".',
  'Take away the tick at "Allow edits by maintainers" there, if there is one: GitHub sets it by itself, and whoever has the account of a maintainer could change what runs in your copy with it.',
  'You do not have to come back here. This program finds the pull request by itself.',
];

const MOST_LOOKS = 5;
const NEVER = { value: 'never', label: 'No, and nobody else should open it' } as const;

const ownEntry = (ctx: Context, { status, evidence }: Candidate): HistoryEntry | null =>
  ctx.history
    .read()
    .entries.find(
      ({ task_id, candidate, role }) =>
        task_id === status.task_id && candidate === evidence.candidate_digest && role === 'implementer',
    ) ?? null;

/**
 * Null when the person said no. `details`: the change, for somebody who has not seen it yet. `signed`: what they said for
 * a project that wants a person, and null for one that does not.
 */
export async function handOver(
  ctx: Context,
  person: Person,
  client: BoardClient,
  identity: Enrolled,
  shown: Candidate,
  { details, signed = null }: { details?: Question['details']; signed?: Signed | null } = {},
): Promise<LastClick | null> {
  const entry = ownEntry(ctx, shown);
  const before = entry && ctx.sent.find('pull_request', entry);
  if (before?.page) return { page: before.page, paste: null };

  const copy = await askForCopy(ctx, person, identity.enrolled, shown, signed, details);
  if (copy === null) return null;
  if (typeof copy !== 'string') {
    await client.notSent(shown.status.task_id);
    person.tell('Nobody else will open it. You still can, as long as it fits to the project.');
    return null;
  }
  const author = signed?.author ?? (await hiddenAddress(ctx, identity.enrolled.login));
  person.tell('', 'Sending it to your copy ...');
  const { text, compare_url, paste_body } = await sendToCopy(ctx, client, identity, shown, {
    ...{ copy, author, signed },
    stillAllowed: () => {
      const stopped = whyStopped(ctx, false);
      if (stopped !== null) throw new CliError(EXIT.blocked, `It ended, because ${stopped}. ${NOT_SENT}`);
    },
  });
  if (entry)
    ctx.sent.save(entry, {
      ...{ kind: 'pull_request', text: `${text.title}\n\n${text.body}`, page: compare_url },
    });
  return { page: compare_url, paste: paste_body ? text.body : null };
}

/** The one that GitHub gives everybody, so that no address of the person becomes public. */
async function hiddenAddress(ctx: Context, login: string): Promise<Author> {
  const account = await fromGitHub(() => publicAccount(ctx.deps.fetch, login));
  if (!account) throw new CliError(EXIT.network, `GitHub does not know your account. ${NOT_SENT}`);
  return { name: account.login, email: noreply(account) };
}

async function fromGitHub<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    throw new CliError(EXIT.network, `GitHub does not answer now. Please try again later. ${NOT_SENT}`);
  }
}

const asSigned = ({ name, email }: Author, signOff: SignOff): string[] => [
  `The commit carries ${safe(name, 200)} <${safe(email, 200)}>, and everybody can read that.`,
  `A line "Signed-off-by" with it: ${signOff === 'dco' ? 'yes' : 'no'}.`,
];

const MOST_NAMES = 3;
/** GitHub looks only at whoever opens it, see `keepTheQuestion`. Nothing when they wrote all of it. */
function partsOfOthers(writers: readonly string[]): string[] {
  if (writers.length === 0) return [];
  const more = writers.length - MOST_NAMES;
  const names = [...writers.slice(0, MOST_NAMES), ...(more > 0 ? [`${more} more`] : [])];
  return [`${new Intl.ListFormat('en').format(names)} wrote a part of it. ${UNASKED}`];
}
const UNASKED = 'If you belong to this project, GitHub may run it there without asking anybody first.';

/** The name of the copy that the person agreed to. Null: not now. */
async function askForCopy(
  ctx: Context,
  person: Person,
  { login, account }: Enrolled['enrolled'],
  shown: Candidate,
  signed: Signed | null,
  details?: Question['details'],
): Promise<string | typeof NEVER | null> {
  const { status, title, evidence, person: only_they } = shown;
  const { repository } = status;
  const by_others = partsOfOthers(otherWriters(shown, login));
  const project = `${repository.owner}/${repository.name}`;
  // Nobody can sign for what somebody else wrote.
  const later = only_they
    ? []
    : [
        `If you do not, somebody else may open it after a day. Then it says that ${login} wrote it, and who opened it.`,
      ];
  const never = only_they ? [] : [NEVER];
  for (let looks = 0; looks < MOST_LOOKS; looks++) {
    const copy = await fromGitHub(() => publicCopy(ctx.deps.fetch, repository, login, account));
    if (copy !== null) {
      const answer = await person.choose({
        facts: [
          `Your change for ${project} is ready: "${title}"`,
          `It goes to your own copy first, ${login}/${copy}, and that is public. Then you press one button at GitHub.`,
          'Git uses your own GitHub login for this and may ask you for it. This program does not see it.',
          'If GitHub Actions are switched on in your copy, the project’s own programs run there with it.',
          ...by_others,
          ...(signed ? asSigned(signed.author, evidence.task.policy.submission.sign_off) : []),
          ...later,
        ],
        brief: [
          // Both have to stand on the first page of a form, whatever the names are.
          by_others.length > 0
            ? `It goes to your public copy, where the project’s own programs run with it if GitHub Actions are on. Somebody else wrote a part of it. ${UNASKED}`
            : `Your change goes to your public copy ${nameInRow({ owner: login, name: copy })}. If GitHub Actions are on there, the project’s own programs run with it. Then one click at GitHub is left.${only_they ? '' : ' Or others may open it after a day.'}`,
        ],
        ...(details ? { details } : {}),
        ask: 'Send it to your copy?',
        choices: [{ value: 'send', label: 'Yes, send it' }, { value: 'no', label: 'Not now' }, ...never],
      });
      return answer === 'send' ? copy : answer === 'never' ? NEVER : null;
    }
    const answer = await person.choose({
      facts: [
        `Your change for ${project} is ready. It goes to your own copy of the project at GitHub first, and ${login} has none yet.`,
        ...later,
      ],
      link: { address: `https://github.com/${project}/fork`, label: 'Make a copy at GitHub' },
      ask: 'Have you made your copy at GitHub?',
      choices: [{ value: 'made', label: 'Yes, go on' }, { value: 'no', label: 'Not now' }, ...never],
    });
    if (answer === 'never') return NEVER;
    if (answer !== 'made') return null;
  }
  person.tell(
    `There is no public copy of ${project} in the account ${login} that is called ${repository.name}.`,
  );
  return null;
}

/** The branch that the page for the last click compares with. */
function baseOf(page: string | null): string | undefined {
  try {
    // `/<owner>/<name>/compare/<base>...<head>`, and a project can have the name `compare` itself.
    const [, , , what, ...rest] = new URL(page ?? '').pathname.split('/');
    const named = what === 'compare' ? /^(.+?)\.\.\./.exec(rest.join('/'))?.[1] : undefined;
    return named === undefined ? undefined : decodeURIComponent(named);
  } catch {
    return undefined;
  }
}

/**
 * Looks whether the person has pressed the button meanwhile, and tells the board. Returns the number, or null.
 * Nobody has to come back for that.
 */
export async function findOpened(
  ctx: Context,
  client: BoardClient,
  { login, account }: { login: string; account?: number | undefined },
  entry: HistoryEntry,
): Promise<number | null> {
  const sent = ctx.sent.find('pull_request', entry);
  if (!sent || entry.candidate === null) return null;
  if (sent.reported) return sent.number;
  let number = sent.number;
  if (number === null) {
    try {
      const branch = releaseBranch(entry.issue, entry.candidate);
      number = await publicPull(ctx.deps.fetch, entry, login, branch, {
        base: baseOf(sent.page),
        title: sent.text.split('\n', 1)[0],
        account,
      });
    } catch (error) {
      if (!(error instanceof Unanswered)) throw error;
    }
    if (number === null) return null;
    ctx.sent.save(entry, { ...sent, number });
  }
  await client.submitted(entry.task_id, number);
  ctx.sent.save(entry, { ...sent, number, reported: true });
  return number;
}
