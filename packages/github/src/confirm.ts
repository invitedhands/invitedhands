import {
  andList,
  type CountedAttestation,
  type Evidence,
  isNewerAttestation,
  madeWithoutWords,
  OwnerSchema,
  objection,
  reviewedAndLast,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { decideAgain, namedRecipes, type OpenedStatement, openEvidence } from './evidence.ts';
import { type AskedPull, ownProblems } from './own-people.ts';
import { GistSchema, isProof, textOfGist } from './proof.ts';

/**
 * Asks GitHub who signed, and not the board that handed out the work. The board cannot write there, so it cannot make
 * up an account. What stays: nobody can show that two accounts belong to two people.
 */

/** Null when GitHub says that there is no such thing. Anything else that is no answer has to throw. */
type AskGitHub = (path: string) => Promise<unknown>;

export interface Confirmation {
  /**
   * `misfit`: something in the evidence contradicts what GitHub shows, or the release rules. `unconfirmed`: too little
   * of it can be confirmed. `objections`: somebody objected, and the text says whether GitHub shows who.
   */
  result: 'confirmed' | 'unconfirmed' | 'misfit' | 'objections';
  problems: string[];
  /** One line for the maintainer. Null when there is nothing that can be said for certain. */
  signers: string | null;
  /** How the AI reviewers worked, by their own programs. Nobody can check it, so the line says that. */
  reported: string | null;
  /** The number of the account that wrote the change, when GitHub confirms it. */
  author: number | null;
  /** The name of that account now, and when it finished the change, by its own clock. */
  writer?: { login: string | null; finished_at: number; account?: number };
  /** The numbers of the accounts that did the checks, as far as GitHub confirms them. */
  checked_by?: number[];
  /** Whether somebody ran the tests, by the signed statements and not by the word of the board. */
  tested: boolean;
  /**
   * Who did checks for their own project because no volunteer came, by the numbers of the accounts. `all`: volunteers did
   * no check at all.
   */
  own: { accounts: number[]; all: boolean };
  /** Somebody did a check whom the project had named for it. They are no strangers. */
  chosen?: true;
  /** Somebody who is not of the project, and whom it did not name, did the correctness or the security review. */
  outside?: true;
  /** One account of the project did a review and the last look, see `reviewedAndLast`. A sentence for the summary. */
  twice?: string;
  /** Replaces our usual sentence for this result. */
  summary?: string;
}

export const NONE_OWN: Confirmation['own'] = { accounts: [], all: false };
/** Everybody who checked and is no volunteer, for a sentence. Null when volunteers did all of it. */
export function notVolunteers({ own, chosen }: Pick<Confirmation, 'own' | 'chosen'>): string | null {
  if (own.accounts.length > 0) return `the project itself${chosen ? ' with people whom it named' : ''}`;
  return chosen ? 'people whom the project named' : null;
}
const OWN_UNCLEAR =
  'Not confirmed. Somebody who is said to belong to this project did checks of this change, and GitHub does not show that they could. Read the change yourself.';

type Found =
  | { state: 'confirmed'; login: string; since: number }
  /** The proof or the account is not there any more, or never was. Nobody can tell the two apart. */
  | { state: 'gone' }
  /** The evidence names no proof that could be looked up. */
  | { state: 'unproven' }
  | { state: 'misfit' };
interface Signed {
  statement: OpenedStatement;
  found: Found;
}

const AccountSchema = z.object({
  id: z.int(),
  login: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/),
  created_at: z.iso.datetime(),
});

async function lookUp(
  { item, predicate, by }: OpenedStatement,
  board: string,
  ask: AskGitHub,
): Promise<Found> {
  const { proof } = item;
  // Without the number in the signed part, the board could put this work under another account that names this key.
  if (!proof || predicate.account === undefined) return { state: 'unproven' };
  if (predicate.account !== proof.account) return { state: 'misfit' };
  // By its number and its exact version. A name can belong to somebody else by now, and a text can be changed.
  const [text, person] = await Promise.all([
    ask(`/gists/${proof.gist}/${proof.version}`),
    ask(`/user/${proof.account}`),
  ]);
  if (text === null || person === null) return { state: 'gone' };
  const gist = GistSchema.parse(text);
  const account = AccountSchema.parse(person);
  const fits =
    gist.owner?.id === proof.account &&
    account.id === proof.account &&
    isProof(textOfGist(gist), by.device_id, board);
  return fits
    ? { state: 'confirmed', login: account.login, since: new Date(account.created_at).getUTCFullYear() }
    : { state: 'misfit' };
}

/** Each text and each account is asked for once, however many statements name it, and only a few at a time. */
async function lookUpAll(
  opened: readonly OpenedStatement[],
  board: string,
  ask: AskGitHub,
): Promise<Signed[]> {
  const answers = new Map<string, Promise<unknown>>();
  const once: AskGitHub = (path) => {
    const answer = answers.get(path) ?? ask(path);
    answers.set(path, answer);
    return answer;
  };
  const signed: Signed[] = [];
  for (let start = 0; start < opened.length; start += AT_ONCE) {
    const some = opened.slice(start, start + AT_ONCE).map(async (statement): Promise<Signed> => {
      return { statement, found: await lookUp(statement, board, once) };
    });
    signed.push(...(await Promise.all(some)));
  }
  return signed;
}

/** A name from the evidence. The board wrote it, so it is shown only when it can be a name. */
const named = (owner: string): string =>
  /^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner) ? `\`${owner}\`` : 'an account';
const nameOf = ({ statement, found }: Signed): string =>
  found.state === 'confirmed' ? `\`${found.login}\`` : named(statement.item.owner);
const withAge = (one: Signed): string =>
  one.found.state === 'confirmed' ? `${nameOf(one)} (since ${one.found.since})` : nameOf(one);

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count: number): string => NUMBERS[count] ?? String(count);
const accounts = (count: number): string => `${inWords(count)} ${count === 1 ? 'account' : 'accounts'}`;

const HERE = 'Checked at GitHub, not with us:';

function lineAbout(people: readonly Signed[], did: string): string {
  const sure = people.filter(({ found }) => found.state === 'confirmed');
  const left = people.filter(({ found }) => found.state !== 'confirmed');
  if (left.length === 0) {
    const several =
      sure.length > 1 ? ` Nobody can show that they are ${inWords(sure.length)} different people.` : '';
    return `${HERE} ${accounts(sure.length)} ${did} exactly this change. ${andList(sure.map(withAge))}.${several}`;
  }
  const known = sure.length === 0 ? '' : ` ${andList(sure.map(withAge))}.`;
  const proof = left.length === 1 ? 'The proof' : 'The proofs';
  return `${HERE} ${sure.length} of ${people.length} accounts confirmed.${known} ${proof} of ${andList(left.map(nameOf))} ${left.length === 1 ? 'is' : 'are'} not there any more, which happens when somebody leaves.`;
}

type Gate = NonNullable<ReturnType<typeof decideAgain>>;
type Reviewer = Gate['reviewers'][number];
const CHOSEN = { security: 'The security review', final: 'The last check' } as const;
/** The same people as in the pull request. If they wrote the change too, they count as the project itself. */
const isChosen = ({ own, named: by_name, role }: Reviewer): boolean => !own && (by_name || role === 'final');
/** Running the tests is no look at the change. The board has the same rule for who may open it for somebody else. */
const isOutside = ({ own, named: by_name, role }: Reviewer): boolean =>
  !own && !by_name && (role === 'correctness' || role === 'security');
const aboutChosen = (reviewers: readonly Reviewer[]): string =>
  (['security', 'final'] as const)
    .map((role) => {
      const theirs = reviewers.filter((one) => one.role === role && isChosen(one));
      const names = [...new Set(theirs.map(({ owner }) => owner))].map(named);
      return names.length === 0
        ? ''
        : ` ${CHOSEN[role]} was made for ${andList(names)}, whom the project named for it.`;
    })
    .join('');

/** Nothing about reviews that say nothing about it, because older programs do not count. */
function howTheyWorked(reviews: readonly Signed[]): string | null {
  const counted = reviews.flatMap(({ statement: { predicate } }) =>
    predicate.performed_by === 'agent' &&
    predicate.activity &&
    !['implementer', 'test_run'].includes(predicate.role)
      ? [predicate.activity]
      : [],
  );
  if (counted.length === 0) return null;
  const one = counted.length === 1;
  const all = one ? 'it was' : counted.length === 2 ? 'both were' : 'all were';
  const whole = counted.every(({ shown }) => shown.parts === shown.of);
  const opened = counted.map(({ files_opened }) => files_opened).toSorted((a, b) => a - b);
  return `Reported by their own ${one ? 'program' : 'programs'}: ${counted.length} AI ${one ? 'review' : 'reviews'}, ${whole ? all : one ? 'it was not' : 'not all were'} shown the whole job, and ${one ? 'it' : 'they'} opened ${andList(opened.map(String))} other ${one && opened[0] === 1 ? 'file' : 'files'}.`;
}

const WHY: Record<Exclude<Found['state'], 'confirmed'>, (name: string) => string> = {
  gone: (name) => `the proof of ${name} is not at GitHub, or not any more`,
  unproven: (name) => `there is no proof that ${name} signed`,
  misfit: (name) => `what GitHub shows does not fit to the review of ${name}`,
};
const reasons = (signed: readonly Signed[]): string[] => [
  ...new Set(
    signed.flatMap((one) => (one.found.state === 'confirmed' ? [] : [WHY[one.found.state](nameOf(one))])),
  ),
];

/**
 * With the name of today, because every rule that names accounts means the ones that have the name now. Without a
 * proof there is no name at all: the stand-in holds a colon, which no login and no name in a policy can. It goes by the
 * signed account number, so that one account with two computers stays one, and by the computer where there is none.
 */
const asCounted = ({ statement, found }: Signed): CountedAttestation => ({
  ...statement,
  by:
    found.state === 'confirmed'
      ? { ...statement.by, owner: found.login.toLowerCase() }
      : found.state === 'gone'
        ? { ...statement.by, owner: `gone:${statement.item.proof?.account ?? statement.by.device_id}` }
        : statement.by,
});

const isImplementer = ({ statement }: Signed): boolean => statement.assigned_role === 'implementer';
/** Running the tests is no review. */
const isReview = ({ statement }: Signed): boolean =>
  statement.assigned_role !== 'implementer' && statement.assigned_role !== 'test_run';

/**
 * A stand-in name would make one account look like two: a review without proof by an account that is confirmed with
 * another one, or a review by the account of the writer while one of the two has no proof.
 */
function countsTwice(one: Signed, all: readonly Signed[]): boolean {
  if (isImplementer(one)) return false;
  const account = one.statement.item.proof?.account;
  return all.some(
    (other) =>
      other.statement.item.proof?.account === account &&
      ((one.found.state === 'gone' && other.found.state === 'confirmed') ||
        (isImplementer(other) && (one.found.state === 'gone' || other.found.state === 'gone'))),
  );
}

/** One entry for each account, however often it signed. */
const onePerAccount = (signed: readonly Signed[]): Signed[] => [
  ...new Map(signed.map((one) => [asCounted(one).by.owner, one])).values(),
];

/** The evidence is signed, but in a form that did not exist yet when this program was made. */
export class NewerForm extends Error {}

/** Otherwise a check that nobody updated would call every new review a forgery. */
async function refuseNewer({ attestations }: Evidence): Promise<void> {
  for (const { envelope, public_key } of attestations)
    if (await isNewerAttestation(envelope, public_key)) throw new NewerForm();
}

/** One key under two names is one computer, whatever the texts at GitHub say. */
function sharedKeys(opened: readonly OpenedStatement[]): string[] {
  const owners = new Map<string, number | undefined>();
  const shared = opened.some(({ by, item }) => {
    const before = owners.get(by.device_id);
    const known = owners.has(by.device_id);
    owners.set(by.device_id, item.proof?.account);
    return known && before !== item.proof?.account;
  });
  return shared ? ['one computer signed for two accounts'] : [];
}

export interface ConfirmOptions {
  /** The address of the board that the maintainer chose. Each proof names it. */
  board: string;
  /**
   * Whether a proof that is gone still counts. Somebody who leaves must not turn finished changes red. But a proof that
   * never existed looks the same, so it never counts while the maintainer still has to decide, however long that takes.
   */
  gone_counts: boolean;
  /**
   * When the pull request was opened, by GitHub's time, or now for one that was there before. Until then the days have to
   * be over after which a project may check a change itself.
   */
  until: number;
  ask: AskGitHub;
  /** What GitHub shows about the pull request. Left out where there is none. */
  pull?: AskedPull | undefined;
  /**
   * The setups that the board approved, from its signed certificate. Left out where there is none: then the setups that
   * the statements name are taken as given.
   */
  recipes?: readonly string[] | undefined;
}

/** As many as the board shows in a preview. A real change has a handful, and GitHub counts every request. */
const MOST_STATEMENTS = 32;
/** How many statements are looked up at the same time, with up to two requests each. */
const AT_ONCE = 4;

const NOTHING = { signers: null, reported: null, author: null, tested: false, own: NONE_OWN };

export async function confirmSigners(
  evidence: Evidence,
  { board, gone_counts, until, ask, recipes, pull }: ConfirmOptions,
): Promise<Confirmation> {
  if (evidence.attestations.length > MOST_STATEMENTS) {
    const problems = [`there are more than ${MOST_STATEMENTS} statements, too many to look up`];
    return { result: 'unconfirmed', problems, ...NOTHING };
  }
  await refuseNewer(evidence);
  const { problems, opened } = await openEvidence(evidence);
  problems.push(...sharedKeys(opened));
  if (problems.length > 0) return { result: 'misfit', problems, ...NOTHING };
  const signed = await lookUpAll(opened, board, ask);
  const wrong = reasons(signed.filter(({ found }) => found.state === 'misfit'));
  if (wrong.length > 0) return { result: 'misfit', problems: wrong, ...NOTHING };
  if (evidence.gate.decision !== 'qualified') return aboutObjections(signed);

  // An account that never existed looks like one that left. So one of them at most stands in for a reviewer, and with
  // more of them none does.
  const left = new Set(
    signed.filter((one) => one.found.state === 'gone' && isReview(one)).map((one) => asCounted(one).by.owner),
  );
  const counts = (one: Signed): boolean =>
    (one.found.state === 'confirmed' ||
      (gone_counts && one.found.state === 'gone' && !(left.size > 1 && left.has(asCounted(one).by.owner)))) &&
    !countsTwice(one, signed);
  const counted = signed.filter(counts);
  // A merged change keeps its result when somebody leaves, but not when GitHub confirms nobody at all, or no reviewer.
  const confirmed = counted.filter(({ found }) => found.state === 'confirmed');
  if (confirmed.length === 0 || (gone_counts && signed.some(isReview) && !confirmed.some(isReview)))
    return { result: 'unconfirmed', problems: reasons(signed), ...NOTHING };
  // Only the board knows which setups it approved, and a wrong one is no invented person.
  const gate = decideAgain(evidence, counted.map(asCounted), recipes ?? namedRecipes(opened));
  if (gate?.decision !== 'qualified' || gate.simulated)
    // A proof that is gone takes away the name that a rule may ask for.
    return notQualified(gate, reasons(signed.filter((one) => !counts(one) || one.found.state === 'gone')));
  const reviewers = asTheBoardSays(evidence, gate.reviewers, counted);
  const signers = underSignedNames(reviewers, counted);
  const checks = signers.filter(({ own }) => own);
  const unclear = await ownProblems(
    evidence,
    { checks, reviewers: signers, late: checks.some(isLate) },
    until,
    ask,
    pull,
  );
  if (unclear.length > 0)
    return { result: 'unconfirmed', problems: unclear, summary: OWN_UNCLEAR, ...NOTHING };
  return whoDidIt(evidence, { ...gate, reviewers }, { signed, counted });
}

/**
 * Without its proof, a check that the board calls the project's own stays one. Its word can take trust away here, and
 * never adds any.
 */
function asTheBoardSays(
  { task }: Evidence,
  reviewers: Gate['reviewers'],
  counted: readonly Signed[],
): Gate['reviewers'] {
  const people = new Set(task.own_checks?.people.map((name) => name.toLowerCase()));
  const theirs = new Set(
    counted
      .filter(
        ({ statement, found }) => found.state === 'gone' && people.has(statement.item.owner.toLowerCase()),
      )
      .map((one) => asCounted(one).by.owner),
  );
  // The last check is made for the project by whom it named, see `isChosen`.
  return reviewers.map((one) =>
    one.role !== 'final' && theirs.has(one.owner) ? { ...one, own: true as const } : one,
  );
}

/**
 * For the rules that go by name, an account without its proof has the name under which it signed. The stand-in would
 * match none of them, neither the project's own people nor whoever asked for the work.
 */
function underSignedNames(reviewers: Gate['reviewers'], counted: readonly Signed[]): Gate['reviewers'] {
  const names = new Map(
    counted.flatMap((one) =>
      one.found.state === 'gone' && OwnerSchema.safeParse(one.statement.item.owner).success
        ? [[asCounted(one).by.owner, one.statement.item.owner.toLowerCase()] as const]
        : [],
    ),
  );
  return reviewers.map((one) => ({ ...one, owner: names.get(one.owner) ?? one.owner }));
}

/** Somebody objected. It says who only when GitHub confirms every one of them. */
function aboutObjections(signed: readonly Signed[]): Confirmation {
  const against = signed.filter(({ statement }) => objection(statement.predicate) !== null);
  const all = against.length > 0 && against.every(({ found }) => found.state === 'confirmed');
  if (!all) return { result: 'objections', problems: reasons(against), ...NOTHING };
  return {
    ...{ result: 'objections', problems: [], ...NOTHING },
    ...{ signers: lineAbout(onePerAccount(against), 'objected to'), reported: howTheyWorked(against) },
  };
}

/** `lost`: why some of those who signed do not count. Without them, the rules can come to another answer. */
function notQualified(gate: Gate | null, lost: string[]): Confirmation {
  if (lost.length > 0) return { result: 'unconfirmed', problems: lost, ...NOTHING };
  const open = (gate?.checks ?? []).filter(({ status }) => status === 'fail' || status === 'missing');
  const why = gate?.simulated ? 'some of it is a simulation' : 'the release rules do not allow it';
  return { result: 'misfit', problems: [why, ...open.map(({ detail }) => detail)], ...NOTHING };
}

/** Whoever got a check before the project may finish them itself had to wait for nothing. */
const isLate = ({ early }: Reviewer): boolean => !early;

function aboutOwn(reviewers: readonly Reviewer[]): string {
  const checks = reviewers.filter(({ own }) => own);
  if (checks.length === 0) return '';
  const people = [...new Set(checks.map(({ owner }) => owner))].map(named);
  const late = checks.some(isLate) ? ' That no volunteer took them is only known from us.' : '';
  return ` ${checks.length} of ${reviewers.length} checks were made by the project itself, for ${andList(people)}, so they are no independent reviews.${late}`;
}

/**
 * The statement of whoever wrote the change. One that counts goes first, and among those one that GitHub confirms. Where
 * none counts, as when the writer has left, a proof that is gone says more than no proof.
 */
function writerOf(signed: readonly Signed[], counted: readonly Signed[]): Signed | undefined {
  const written = counted.filter(isImplementer);
  const others = signed.filter(isImplementer);
  return (
    written.find(({ found }) => found.state === 'confirmed') ??
    written[0] ??
    others.find(({ found }) => found.state === 'gone') ??
    others[0]
  );
}

/** All that can be said for certain, once the rules allow the change with the people whom GitHub confirms. */
async function whoDidIt(
  evidence: Evidence,
  { reviewers, checks }: Gate,
  { signed, counted }: { signed: readonly Signed[]; counted: readonly Signed[] },
): Promise<Confirmation> {
  const checked = new Set(reviewers.map(({ owner }) => owner));
  const itself = new Set(reviewers.filter(({ own }) => own).map(({ owner }) => owner));
  const people = onePerAccount(
    counted.filter(
      (one) => one.statement.assigned_role !== 'implementer' && checked.has(asCounted(one).by.owner),
    ),
  );
  const wrote = writerOf(signed, counted);
  const author = wrote?.found.state === 'confirmed' ? wrote : undefined;
  // The number counts only where the writer signed it, which `lookUp` has compared with the proof.
  const account = wrote?.found.state === 'unproven' ? undefined : wrote?.statement.item.proof?.account;
  const without = await madeWithoutWords(
    counted.map(({ statement }) => statement),
    evidence.earlier?.said,
  );
  const twice = reviewedAndLast(reviewers, named);
  return {
    result: 'confirmed',
    problems: [],
    signers: `${lineAbout(people, 'signed for')}${aboutChosen(reviewers)}${aboutOwn(reviewers)}${without === null ? '' : ` ${without}`}`,
    own: {
      accounts: people.flatMap((one) =>
        itself.has(asCounted(one).by.owner) ? (one.statement.item.proof?.account ?? []) : [],
      ),
      all: reviewers.every((one) => one.own || isChosen(one)),
    },
    ...(reviewers.some(isChosen) && { chosen: true as const }),
    ...(reviewers.some(isOutside) && { outside: true as const }),
    ...(twice !== null && { twice: ` ${twice.charAt(0).toUpperCase()}${twice.slice(1)}.` }),
    reported: howTheyWorked(people),
    author: author?.statement.item.proof?.account ?? null,
    ...(wrote && {
      writer: {
        login: wrote.found.state === 'confirmed' ? wrote.found.login : null,
        finished_at: wrote.statement.predicate.finished_at,
        ...(account !== undefined && { account }),
      },
    }),
    checked_by: people.flatMap(({ found, statement }) =>
      found.state === 'confirmed' ? (statement.item.proof?.account ?? []) : [],
    ),
    // This check exists only when somebody else has run them.
    tested: checks.some(({ id, status }) => id === 'test_results' && status === 'pass'),
  };
}
