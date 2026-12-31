import { POLICY_PATH, type Policy } from '@invitedhands/protocol';
import { CliError, EXIT } from '../errors.ts';
import type { Person } from '../flow/person.ts';
import type { Gh } from '../github-login.ts';
import { checkPolicyText } from '../policy/check.ts';
import { acquireLock, Busy, type Lock } from '../state/lock.ts';
import { plural, safe } from '../terminal.ts';
import { GhGate } from './gh-gate.ts';
import {
  type GitHubAccess,
  GitHubRefusal,
  IssueTracker,
  Stopped,
  type TrackedIssue,
  Unclear,
} from './issue-tracker.ts';
import { approvalLabel, kindFor, kindLabel, LABEL_SAYS } from './labels.ts';
import { PersonalToken, TokenAccess } from './personal-token.ts';
import type { PlanEditor, PlanIssue } from './plan-editor.ts';
import { otherApprovals } from './same-policy.ts';
import type { OpenSplit, Posting, SplitStore } from './split-store.ts';

/**
 * Creates the issues of one split with the maintainer's own login, after their yes to exactly this plan. It can stop at
 * any point: the next run finds what exists and creates only the rest. It never approves anything. The label that does
 * is put on by a person on GitHub, because otherwise software could approve what an assistant wrote.
 */

export interface PostedPart {
  number: number;
  title: string;
  /** The maintainer does this one. */
  own: boolean;
}

export type PostOutcome =
  | { kind: 'declined' }
  | { kind: 'stopped'; why: string; exist: PostedPart[] }
  | {
      kind: 'posted';
      login: string;
      parts: PostedPart[];
      /** Somebody changed these on GitHub after they were created. */
      changed: PostedPart[];
      /** The label with the kind of work that the project does not have on these parts. */
      without_kind: { part: PostedPart; label: string }[];
      /** On our clock: from then on a label by the same person counts. */
      labels_count_from: number;
    };

interface PostOptions {
  editor: PlanEditor;
  split: Omit<OpenSplit, 'saved_at'>;
  store: SplitStore;
  policy: Policy;
  login: PersonalToken | Gh;
  lock: string;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** GitHub: a label by the author counts only two minutes after the issue was opened. See `eligibility.ts`. */
const LABEL_MS = 2 * 60_000 + 5_000;
/** A new issue may be missing from the list for a moment. */
const LIST_LAG_MS = 60_000;
/** GitHub only tells full seconds. */
const CLOCK_MS = 5_000;
const MOST_PARTS = 100;
const WRITE_S = 1.6;
const READ_S = 0.4;

const sameText = (a: string, b: string): boolean =>
  a.replaceAll('\r\n', '\n').trimEnd() === b.replaceAll('\r\n', '\n').trimEnd();
const isUnchanged = (issue: TrackedIssue, { title, body }: PlanIssue): boolean =>
  issue.title.trim() === title.trim() && sameText(issue.body, body);

class PostingRun {
  readonly #person: Person;
  readonly #options: PostOptions;
  readonly #access: GitHubAccess;
  readonly #tracker: IssueTracker;
  readonly #issues: PlanIssue[];
  readonly #name: string;
  readonly #stop = new AbortController();
  #posting: Posting | null;

  constructor(person: Person, options: PostOptions) {
    this.#person = person;
    this.#options = options;
    this.#issues = options.editor.issues;
    this.#posting = options.split.posting;
    const { login, policy, split } = options;
    const { repository: repo, parent } = split;
    this.#name = `${repo.owner}/${repo.name}`;
    this.#access =
      login instanceof PersonalToken
        ? new TokenAccess(login, options.fetch)
        : new GhGate(login, { repo, parent, policy, issues: this.#issues });
    this.#tracker = new IssueTracker({
      repo,
      access: this.#access,
      now: options.now,
      sleep: (ms) => this.#sleep(ms),
      before_write: () => this.#goOn(),
      tell: (line) => person.tell(line),
    });
  }

  #goOn(): void {
    if (this.#stop.signal.aborted) throw new Stopped('you stopped it');
  }

  async #sleep(ms: number): Promise<void> {
    this.#goOn();
    const { signal } = this.#stop;
    const stopped = Promise.withResolvers<void>();
    signal.addEventListener('abort', () => stopped.resolve(), { once: true });
    await Promise.race([this.#options.sleep(ms), stopped.promise]);
    this.#goOn();
  }

  get #exist(): PostedPart[] {
    return this.#issues.flatMap(({ part, title }) => {
      const known = this.#posting?.issues[part.id];
      return known ? [{ number: known.number, title, own: part.by === 'maintainer' }] : [];
    });
  }

  /** Written down before and after every step, so that a crash loses nothing. */
  #save(change: Partial<Posting>): void {
    this.#posting = { ...this.#posting!, ...change };
    this.#options.store.save({ ...this.#options.split, posting: this.#posting });
  }

  async run(): Promise<PostOutcome> {
    const stopListening = this.#person.onStop(() => this.#stop.abort());
    try {
      const login = await this.#agree();
      if (login === null) return { kind: 'declined' };
      await this.#create(login);
      await this.#connect();
      return await this.#readBack(login);
    } catch (error) {
      const why = whyStopped(error);
      if (why === null) throw error;
      // Nothing was sent, so the plan may be changed again.
      if (this.#posting && this.#exist.length === 0 && this.#posting.trying === null) {
        this.#posting = null;
        this.#options.store.save({ ...this.#options.split, posting: null });
      }
      return { kind: 'stopped', why, exist: this.#exist };
    } finally {
      stopListening();
      this.#access.drop();
    }
  }

  // ---------------------------------------------------------------- before the first change

  /**
   * Whether anything means a yes on GitHub that we do not know of here. Asked before the question, so that nobody
   * agrees in vain, and once more after it, because the answer can take an hour.
   */
  async #checkPolicy(): Promise<void> {
    const text = await this.#tracker.policy();
    const refuse = (why: string): never => {
      throw new GitHubRefusal(0, why);
    };
    if (text === null)
      return refuse(
        `Your policy is not on GitHub yet, on the main branch of ${this.#name}: ${POLICY_PATH}. Volunteers read it there, and it says what counts as your approval. Commit and push it first.`,
      );
    const checked = await checkPolicyText(text);
    if (!checked.ok)
      return refuse(
        `The policy of ${this.#name} on GitHub has a mistake, so it does not say what counts as your approval. Commit and push the one in this folder first.`,
      );
    const kinds = this.#issues.flatMap(({ part }) => (part.by === 'volunteer' ? [part.type] : []));
    const other = otherApprovals(this.#options.policy, checked.policy, kinds);
    if (other.length > 0)
      refuse(
        `The policy on GitHub is not the one in this folder, so an issue could count as approved without you. ${other.join('. ')}. Commit and push your policy, or get the one from GitHub.`,
      );
    const { eligible_issues: numbers } = checked.policy.tasks;
    if (numbers.length === 0) return;
    const last = await this.#tracker.lastNumber();
    const free = numbers.find((number) => number > last);
    if (free !== undefined)
      refuse(
        `Your policy approves #${free} by its number, and there is no #${free} yet. One of these issues could get that number and count as approved. Take it out of ${POLICY_PATH} first.`,
      );
  }

  /** Reads what the login leads to, and asks. Null means no. */
  async #agree(): Promise<string | null> {
    const { split, editor } = this.#options;
    const digest = await editor.digest();
    this.#person.tell('Asking GitHub about your project. Nothing is changed yet.');
    const login = await this.#tracker.login();
    const repository = await this.#tracker.repository();
    const refuse = (why: string): never => {
      throw new GitHubRefusal(0, why);
    };
    if (repository.full_name.toLowerCase() !== this.#name.toLowerCase())
      refuse(
        `The project has another name at GitHub now, and not ${this.#name}. Correct the address of your copy first.`,
      );
    if (repository.archived) refuse(`${this.#name} is archived, so nothing can be created there.`);
    if (!repository.has_issues)
      refuse(`Issues are turned off in ${this.#name}. You can turn them on in its settings.`);
    if (repository.permissions && !repository.permissions.triage && !repository.permissions.push)
      refuse(`The account ${login} may not organise issues in ${this.#name}.`);
    const whole = await this.#tracker.issue(split.parent);
    if (whole.is_pull_request) refuse(`#${split.parent} is a pull request. Only an issue can have parts.`);
    if (whole.state !== 'open') refuse(`#${split.parent} is closed. Open it again first.`);
    if (this.#exist.length < this.#issues.length) await this.#checkPolicy();

    if (this.#posting) {
      if (this.#posting.digest !== digest)
        refuse(
          'A part of another version of this plan was posted already, so this one cannot go on from there.',
        );
      if (this.#posting.login.toLowerCase() !== login.toLowerCase())
        refuse(
          `This was begun by ${this.#posting.login}, and this is the login of ${login}. Use the same account.`,
        );
      for (const issue of this.#issues) {
        const made = this.#posting.issues[issue.part.id];
        if (made) this.#access.exists(issue, made);
      }
    }
    const there = (await this.#tracker.parts(split.parent)).filter(
      ({ id }) => !Object.values(this.#posting?.issues ?? {}).some((known) => known.id === id),
    );
    if (there.length + this.#issues.length > MOST_PARTS)
      refuse(`GitHub allows ${MOST_PARTS} parts for one issue, and #${split.parent} would have more.`);

    const answer = await this.#person.choose({
      facts: [
        '',
        ...(this.#posting
          ? [
              `You already agreed to these ${this.#issues.length} issues, and ${this.#exist.length} of them exist. This creates the rest and connects them.`,
            ]
          : [
              `This creates ${plural(this.#issues.length, 'issue')} in ${this.#name}, under the name of ${login}, exactly as you read them:`,
              ...this.#issues.map(({ title }, index) => `  ${index + 1}. ${title}`),
              ...(there.length > 0
                ? [
                    `#${split.parent} has ${plural(there.length, 'other part')} already, such as #${there[0]!.number}. They stay as they are.`,
                  ]
                : []),
            ]),
        'Nobody starts with them yet. You approve them afterwards on GitHub.',
        ...(this.#access.by_token
          ? []
          : [
              `The login of "gh" may do more than this. It is used for these ${plural(this.#issues.length, 'issue')} in ${this.#name} and the labels that they need, and for nothing else.`,
            ]),
        `It takes about ${plural(this.#minutes(), 'minute')}, because GitHub wants a pause between two changes.`,
        '',
      ],
      ask: this.#posting ? 'Go on?' : `Create ${plural(this.#issues.length, 'issue')} as ${login}?`,
      choices: [
        { value: 'yes', label: this.#posting ? 'Yes, go on' : 'Yes, create them' },
        { value: 'no', label: 'No' },
      ],
    });
    if (answer !== 'yes') return null;
    this.#goOn();
    this.#access.agreed(login);
    if (!this.#posting) {
      this.#posting = { digest, login, trying: null, issues: {} };
      this.#save({});
    }
    return login;
  }

  #minutes(): number {
    const links = this.#issues.reduce((sum, { part }) => sum + part.after.length, 0);
    const missing = this.#issues.length - this.#exist.length;
    const waiting = this.#issues.filter(({ part }) => part.after.length > 0).length;
    const seconds = (2 * missing + links + 3) * WRITE_S + (this.#issues.length + 2 * waiting + 6) * READ_S;
    return Math.max(1, Math.ceil(seconds / 60));
  }

  // ---------------------------------------------------------------- the changes

  async #create(login: string): Promise<void> {
    await this.#findLost(login);
    const missing = this.#issues.filter(({ part }) => !this.#posting!.issues[part.id]);
    if (missing.length === 0) return;
    await this.#checkPolicy();
    const { policy } = this.#options;
    const wanted = new Map<string, string>([[approvalLabel(policy), LABEL_SAYS]]);
    for (const issue of missing) {
      const kind = kindFor(policy, issue.part);
      if (kind !== null && !wanted.has(kind)) wanted.set(kind, 'Kind of work');
    }
    for (const [name, text] of wanted)
      if (await this.#tracker.ensureLabel(name, text))
        this.#person.tell(`Your project has the label "${safe(name, 60)}" now. It is on nothing yet.`);
    for (const issue of missing) {
      const { id } = issue.part;
      this.#goOn();
      this.#save({ trying: { part: id, at: this.#tracker.now() } });
      let made: TrackedIssue;
      try {
        made = await this.#tracker.create(issue.title, issue.body, kindFor(policy, issue.part));
      } catch (error) {
        // A clear no, or never sent. Only an unclear answer has to be looked up later.
        if (!(error instanceof Unclear)) this.#save({ trying: null });
        throw error;
      }
      this.#keep(id, made);
      this.#person.tell(`Created #${made.number}: ${issue.title}`);
    }
  }

  #keep(id: string, { number, id: at_github, created_at }: TrackedIssue): void {
    this.#save({
      trying: null,
      issues: { ...this.#posting!.issues, [id]: { number, id: at_github, created_at } },
    });
  }

  /** An issue whose answer never arrived may exist all the same. */
  async #findLost(login: string): Promise<void> {
    const { trying, issues } = this.#posting!;
    if (!trying) return;
    const early = trying.at + LIST_LAG_MS - this.#tracker.now();
    if (early > 0) {
      this.#person.tell('Waiting a moment, to be sure what GitHub did the last time.');
      await this.#sleep(early);
    }
    const lost = this.#issues.find(({ part }) => part.id === trying.part);
    const known = new Set(Object.values(issues).map(({ id }) => id));
    // The time leaves out older issues with the same title. The text is compared at the end, with all the others.
    const since = await this.#tracker.openedBy(login, trying.at - CLOCK_MS);
    const found = since.find((issue) => issue.title.trim() === lost?.title && !known.has(issue.id));
    if (!found) return this.#save({ trying: null });
    this.#keep(trying.part, found);
    this.#access.exists(lost!, found);
    this.#person.tell(`#${found.number} exists already: ${lost!.title}`);
  }

  /** Makes them parts of the whole and sets the order. What is there already is left alone. */
  async #connect(): Promise<void> {
    const { parent } = this.#options.split;
    const { issues } = this.#posting!;
    const parts = new Set((await this.#tracker.parts(parent)).map(({ id }) => id));
    for (const { part } of this.#issues) {
      const { id } = issues[part.id]!;
      if (!parts.has(id)) await this.#tracker.addPart(parent, id);
    }
    this.#person.tell(`All of them are parts of #${parent}.`);
    let links = 0;
    for (const { part } of this.#issues) {
      if (part.after.length === 0) continue;
      const { number } = issues[part.id]!;
      const there = new Set((await this.#tracker.blockers(number)).map(({ id }) => id));
      for (const earlier of part.after) {
        const { id } = issues[earlier]!;
        if (!there.has(id)) await this.#tracker.addBlocker(number, id);
        links++;
      }
    }
    if (links > 0) this.#person.tell('GitHub knows the order now.');
  }

  // ---------------------------------------------------------------- after the changes

  /** Looks at everything again as it is on GitHub. A wrong structure is an error, a changed text is for the person. */
  async #readBack(login: string): Promise<PostOutcome> {
    const { split, store, policy } = this.#options;
    const { issues } = this.#posting!;
    this.#person.tell('Reading everything back.');
    const parts = new Set((await this.#tracker.parts(split.parent)).map(({ id }) => id));
    const changed: PostedPart[] = [];
    const without_kind: { part: PostedPart; label: string }[] = [];
    for (const wanted of this.#issues) {
      const { part, title } = wanted;
      const { number, id } = issues[part.id]!;
      const posted: PostedPart = { number, title, own: part.by === 'maintainer' };
      const blockers =
        part.after.length === 0 ? [] : (await this.#tracker.blockers(number)).map((blocker) => blocker.id);
      if (!parts.has(id) || part.after.some((earlier) => !blockers.includes(issues[earlier]!.id)))
        throw new GitHubRefusal(0, `GitHub does not show #${number} in its place yet.`);
      const issue = await this.#tracker.issue(number);
      if (issue.id !== id || issue.state !== 'open' || !isUnchanged(issue, wanted)) changed.push(posted);
      const kind = part.by === 'volunteer' ? kindLabel(policy, part.type) : null;
      if (kind !== null && !issue.labels.some((label) => label.toLowerCase() === kind.toLowerCase()))
        without_kind.push({ part: posted, label: kind });
    }
    const last = Math.max(...Object.values(issues).map(({ created_at }) => created_at));
    const owner = split.repository.owner.toLowerCase() === login.toLowerCase();
    const ahead = this.#tracker.now() - this.#options.now();
    store.remove(split.repository, split.parent);
    return {
      kind: 'posted',
      ...{ login, parts: this.#exist, changed, without_kind },
      labels_count_from: owner ? 0 : last + LABEL_MS - ahead,
    };
  }
}

/** Null when it is no expected end. */
function whyStopped(error: unknown): string | null {
  if (error instanceof Stopped) return 'You stopped it.';
  if (error instanceof GitHubRefusal) return error.message;
  if (error instanceof Unclear)
    return `It is not clear whether GitHub did the last step: ${error.message}. The next run looks before it does anything.`;
  return null;
}

export async function postPlan(person: Person, options: PostOptions): Promise<PostOutcome> {
  if (options.editor.problems.length > 0)
    throw new CliError(EXIT.usage, 'This plan cannot be carried out yet. Nothing was created.');
  let lock: Lock;
  try {
    lock = acquireLock(options.lock, 500);
  } catch (error) {
    if (!(error instanceof Busy)) throw error;
    throw new CliError(
      EXIT.problem,
      'Another window of this program is creating issues right now. Wait for it.',
    );
  }
  try {
    // Another window may have posted something since this plan was opened.
    const { repository, parent } = options.split;
    const posting = options.store.find(repository, parent)?.posting ?? null;
    return await new PostingRun(person, { ...options, split: { ...options.split, posting } }).run();
  } finally {
    lock.release();
    if (options.login instanceof PersonalToken) options.login.drop();
  }
}
