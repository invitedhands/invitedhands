import { POLICY_PATH, type Policy, PRODUCT, type RepoRef } from '@invitedhands/protocol';
import { z } from 'zod';
import { type Gh, throughGh } from '../github-login.ts';
import { type BoundedResponse, HttpProblem, parseJson } from '../http.ts';
import { API_VERSION, type GitHubAccess, GitHubRefusal, type Made } from './issue-tracker.ts';
import { approvalLabel, kindFor } from './labels.ts';
import type { PlanIssue } from './plan-editor.ts';

/**
 * The login that the program `gh` holds, for the issues of one split and nothing else. That login may do nearly
 * everything, and a label that it puts on counts as the maintainer's yes. So every request is looked at here before
 * `gh` starts, whatever the rest of this program thinks it is doing.
 */

const RULES = `/contents/${POLICY_PATH}`;
const READS = /^(?:\/issues(?:\/[1-9]\d*(?:\/(?:sub_issues|dependencies\/blocked_by))?)?|\/labels\/[^/]+)?$/;
const BLOCKED = /^\/issues\/([1-9]\d*)\/dependencies\/blocked_by$/;

const NewIssue = z.strictObject({
  title: z.string(),
  body: z.string(),
  labels: z.array(z.string()).length(1).optional(),
});
const NewLabel = z.strictObject({ name: z.string(), description: z.string(), color: z.string() });
const NewPart = z.strictObject({ sub_issue_id: z.int() });
const NewBlocker = z.strictObject({ issue_id: z.int() });
const AccountSchema = z.object({ login: z.string() });
const MadeSchema = z.object({ number: z.int().positive(), id: z.int().positive(), user: AccountSchema });

const refuse = (why: string, status = 0): never => {
  throw new GitHubRefusal(status, why);
};

function parsed<T>(schema: z.ZodType<T>, text: string | null): T | null {
  try {
    return schema.safeParse(parseJson(text ?? '')).data ?? null;
  } catch {
    return null;
  }
}

interface Split {
  repo: RepoRef;
  parent: number;
  policy: Policy;
  issues: readonly PlanIssue[];
}

export class GhGate implements GitHubAccess {
  readonly by_token = false;
  readonly #gh: Gh;
  readonly #split: Split;
  readonly #project: string;
  /** Every issue of the plan leaves this list when it exists, so none is created twice and no other one at all. */
  #todo: PlanIssue[];
  /** The id of each issue of this split by its number. */
  readonly #made = new Map<number, number>();
  /** The account that the person said yes to. Before that nothing can be changed. */
  #login: string | null = null;
  /** What was just about to happen when GitHub said once more whose login this is. */
  readonly #sameAccount = new Set<'issue' | 'other'>();
  /** Why nothing more is sent at all. */
  #over: string | null = null;

  constructor(gh: Gh, split: Split) {
    this.#gh = gh;
    this.#split = split;
    this.#project = `/repos/${split.repo.owner}/${split.repo.name}`;
    this.#todo = [...split.issues];
  }

  agreed(login: string): void {
    this.#login = login;
  }

  exists(issue: PlanIssue, { number, id }: Made): void {
    if (!this.#todo.includes(issue)) refuse('An issue of this split was found twice. Nothing was sent.');
    this.#todo = this.#todo.filter((other) => other !== issue);
    this.#made.set(number, id);
  }

  drop(): void {
    this.#login = null;
    this.#todo = [];
  }

  async send(method: 'GET' | 'POST', path: string, body: string | null): Promise<BoundedResponse> {
    if (this.#over !== null) return refuse(this.#over);
    const { origin, pathname, search } = new URL(path, 'https://api.github.com');
    const below = pathname.startsWith(`${this.#project}/`) || pathname === this.#project;
    const rest = below ? pathname.slice(this.#project.length) : null;
    // `gh` puts names from the current folder in the place of {owner} and :owner, and takes :// for a whole address.
    const exact =
      origin === 'https://api.github.com' && `${pathname}${search}` === path && !/[{}:]/.test(path);
    if (method === 'GET' && exact && body === null) {
      if (path === '/user' || (rest !== null && (READS.test(rest) || rest === RULES)))
        return this.#ask('GET', path, null);
    } else if (method === 'POST' && exact && search === '' && rest !== null && this.#login !== null) {
      if (rest === '/issues') return this.#create(path, body);
      const wanted = this.#around(rest, body);
      if (wanted) {
        await this.#requireAccount('other');
        return this.#ask('POST', path, JSON.stringify(wanted));
      }
    }
    return refuse(
      `${PRODUCT.name} does not use your login for this, so it was not sent: ${method} ${path.slice(0, 200)}`,
    );
  }

  /**
   * What has to be around the issues: labels that lie on nothing, and the places of the issues that this split made.
   * Returns what was read, because only that is sent. A text with two meanings could be read in another way elsewhere.
   */
  #around(rest: string, body: string | null): object | null {
    const ids = [...this.#made.values()];
    if (rest === '/labels') {
      const label = parsed(NewLabel, body);
      const { policy, issues } = this.#split;
      const names = [approvalLabel(policy), ...issues.map(({ part }) => kindFor(policy, part))];
      return label && names.includes(label.name) ? label : null;
    }
    if (rest === `/issues/${this.#split.parent}/sub_issues`) {
      const part = parsed(NewPart, body);
      return part && ids.includes(part.sub_issue_id) ? part : null;
    }
    const [, number] = BLOCKED.exec(rest) ?? [];
    const blocker = this.#made.has(Number(number)) ? parsed(NewBlocker, body) : null;
    return blocker && ids.includes(blocker.issue_id) ? blocker : null;
  }

  /** Only one that the person has read, word for word, and only once. */
  async #create(path: string, body: string | null): Promise<BoundedResponse> {
    const wanted = parsed(NewIssue, body);
    const issue = this.#todo.find(({ title, body }) => title === wanted?.title && body === wanted.body);
    if (!issue || !wanted) return refuse('This issue is not in the plan that you read. It was not sent.');
    const [label] = wanted.labels ?? [];
    if (label !== undefined && label !== kindFor(this.#split.policy, issue.part))
      return refuse('An issue may only get a label for the kind of work. It was not sent.');
    this.#todo = this.#todo.filter((other) => other !== issue);
    await this.#requireAccount('issue').catch((error: unknown) => {
      this.#todo.push(issue);
      throw error;
    });
    // The connections come after the issues, so they ask once more, whatever was asked for the labels before.
    this.#sameAccount.delete('other');
    const answer = await this.#ask('POST', path, JSON.stringify(wanted));
    // After a clear no it may be sent once more. After anything unclear only the next run may, because it looks first.
    if (answer.status >= 300 && answer.status < 500) this.#todo.push(issue);
    const made = answer.status < 300 ? parsed(MadeSchema, answer.text) : null;
    if (made) {
      this.#made.set(made.number, made.id);
      if (!this.#isMine(made.user.login))
        this.#over = `The program "gh" was signed in with another account in the middle of this. #${made.number} was created under that name, and nothing after it. To go on, sign in as ${this.#login} again.`;
    }
    return answer;
  }

  #isMine(login: string): boolean {
    return login.toLowerCase() === this.#login?.toLowerCase();
  }

  /** Somebody can sign in with another account while the question is on the screen. */
  async #requireAccount(before: 'issue' | 'other'): Promise<void> {
    const seen = this.#sameAccount;
    if (seen.has(before)) return;
    const { status, text } = await this.#ask('GET', '/user', null);
    const now = status === 200 ? parsed(AccountSchema, text)?.login : undefined;
    if (now === undefined)
      return refuse('GitHub did not say once more whose login this is, so nothing was sent.');
    if (!this.#isMine(now))
      return refuse(
        'The program "gh" is signed in with another account now, and not with the one that you said yes to. Nothing was sent with it.',
      );
    seen.add(before);
  }

  async #ask(method: string, path: string, body: string | null): Promise<BoundedResponse> {
    const answer = await throughGh(this.#gh, method, path, body, API_VERSION);
    if (answer === 'not_signed_in') return refuse(this.why(401), 401);
    // It also ends without an answer when it has waited too long, and then nobody knows what GitHub did.
    if (answer === null) throw new HttpProblem('unreachable', 'the program "gh" gave no answer from GitHub');
    return answer;
  }

  /** Never what GitHub wrote. Only the number, in our own words. */
  why(status: number): string {
    if (status === 401)
      return 'The program "gh" is not signed in at GitHub. Sign in there first with "gh auth login", or choose the way with a token.';
    if (status === 403 || status === 404)
      return `The login of "gh" may not do that in this project, or GitHub cannot find it (${status}).`;
    if (status === 410) return 'Issues are turned off in this project.';
    return `GitHub refused that (${status}).`;
  }
}
