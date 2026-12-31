import { unlinkSync } from 'node:fs';
import path from 'node:path';
import { PLATFORM_LIMITS, POLICY_PATH, PRODUCT, type RepoRef, repoKey } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import type { Folder } from '../discovery/folder.ts';
import { repositoryOf } from '../discovery/scan.ts';
import {
  CRA_ISSUES,
  type CraHelp,
  type FoundNeed,
  fileLink,
  forManufacturer,
  NEEDS,
  needs,
  OFFERED_ISSUES,
  privateReports,
  RULES_NOTE,
  rulesProblem,
  rulesText,
  type Support,
  securityLinks,
  securityText,
  supportText,
} from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import { checkPolicyText } from '../policy/check.ts';
import type { LawAnswers } from '../state/notices.ts';
import { dayInWords, monthInWords, safe } from '../terminal.ts';
import {
  answerForCompanies,
  askAgain,
  type LicenceFound,
  lastWords,
  neededTitle,
  notesAbove,
  REPORT_AT,
  type Result,
  resultOf,
  type Source,
} from './cra-words.ts';
import { type PublicFacts, privateReportsOpen, publicFacts } from './on-github.ts';
import { IssueRequest } from './request.ts';
import { type PageName, pageThere, writeNewPage } from './save.ts';
import { onGitHub } from './words.ts';

/**
 * Help with the Cyber Resilience Act of the EU: two or three questions, what the law most likely asks, and what is
 * missing. Fixed words and ordinary code, no AI. Three limits: we never say that a project complies or that a person has
 * no duty, the answers stay on this computer, and no text asks anybody to describe a hole that is still open.
 */

export { LAW_IN_SHORT as OFFER } from './words.ts';

interface ShownResult extends Result {
  /** Without the sources, which are links. */
  from: string;
}

const FIRST = 4;
const COUNT = ['None is', 'One is', 'Two are', 'Three are', 'All four are'];

const showSome = ({ length }: FoundNeed[], one: string, more: string): string =>
  length === 1 ? `Show the one that ${one}` : `Show ${length} that ${more}`;

export interface PointGroup {
  title: string;
  points: FoundNeed[];
  /** Shown only when somebody asks for more. */
  behind: boolean;
}

/** What to do about one of the pages. */
interface PageText {
  page: PageName;
  /** A page that is there already. Then the person copies what they like. */
  there: string | null;
}
export type SupportChoice = Support | { kind: 'own'; text: string };

const MOST_TEXT = 64 * 1024;
const RULES: PageName = 'SECURITY-RULES';
const SECURITY: PageName = 'SECURITY';
const FILES = ['', '', 'two', 'three'];
/** How a month is kept, such as `2031-06`. */
const monthKey = (year: number, month: number): string => `${year}-${String(month).padStart(2, '0')}`;

export const VOLUNTEERS_CAN = 'Nothing starts until you add your label to the issue at GitHub.';
export { RULES_NOTE };

/**
 * The finished workflow for those who sell. Nobody is offered it before the security review has tried to break it, because
 * its list can still leave something out without saying so.
 */
export const OFFERS_WORKFLOW: boolean = false;

export class LawHelp {
  readonly repo: RepoRef;
  readonly folder: Folder;
  readonly facts: PublicFacts;
  /** Their policy makes contributing a condition of the licence. */
  readonly condition: boolean;
  /** What was written since it began. */
  readonly saved: string[] = [];
  readonly #ctx: Context;
  #points: FoundNeed[] | null = null;

  private constructor(ctx: Context, folder: Folder, repo: RepoRef, facts: PublicFacts, condition: boolean) {
    this.#ctx = ctx;
    this.folder = folder;
    this.repo = repo;
    this.facts = facts;
    this.condition = condition;
  }

  static async begin(ctx: Context, folder: Folder): Promise<LawHelp> {
    const repo = repositoryOf(folder);
    if (!repo)
      throw new CliError(
        EXIT.problem,
        `${folder.root} is not connected to a project at GitHub yet, and this help needs its name there.`,
        'Put it on GitHub first, or name another folder.',
        [
          `If your project is somewhere else, the answers are in a table here: ${PRODUCT.home}/blob/main/docs/guides/cra.md`,
        ],
      );
    const facts = await publicFacts(ctx.deps.fetch, repo);
    return new LawHelp(ctx, folder, repo, facts, await hasCondition(folder));
  }

  get name(): string {
    return `${this.repo.owner}/${this.repo.name}`;
  }

  get #stored() {
    return this.#ctx.notices.load().eu_law[repoKey(this.repo)];
  }

  /** What the person said, now or another day. */
  get answers(): LawAnswers | null {
    return this.#stored?.answers ?? null;
  }

  /**
   * What is chosen beforehand. The first question is about money, so only the person's own file or answer can fill it.
   * Many hobby groups are an "organisation" at GitHub, which says nothing about the law.
   */
  get suggested(): { pays: LawAnswers['pays'] | null; who: LawAnswers['who'] | null } {
    const { answers } = this;
    const { organisation } = this.facts;
    return {
      pays: answers?.pays ?? (this.condition ? 'licence' : null),
      who: answers?.who ?? (organisation === false ? 'people' : null),
    };
  }

  keep(answers: LawAnswers): void {
    remember(this.#ctx, this.repo, answers);
    // Whoever answers again may have added a licence.
    this.#points = null;
  }

  get result(): ShownResult {
    const { answers } = this;
    if (!answers) throw new CliError(EXIT.usage, 'Please answer the questions first.');
    const at = dayInWords(this.#stored?.at ?? this.#now);
    const { condition } = this;
    const result = resultOf(answers, { condition, licence: this.#licence, now: this.#now });
    return { ...result, from: `From your answers of ${at}.` };
  }

  get #now(): number {
    return this.#ctx.deps.now();
  }

  get #licence(): LicenceFound {
    const state = this.#all.find(({ need }) => need === 'licence')?.state;
    return state === 'there' ? 'known' : state === 'missing' ? 'none' : 'unknown';
  }

  // ---------------------------------------------------------------- what is there and what is missing

  get #list(): 'free' | 'steward' | 'seller' {
    const { role } = this.result;
    return role === 'unclear' ? 'free' : role;
  }

  get #all(): FoundNeed[] {
    this.#points ??= needs(this.folder, this.facts);
    return this.#points;
  }

  get points(): FoundNeed[] {
    const list = this.#list;
    const points = this.#all.filter(({ need }) => NEEDS[need].for[list] !== 'skip');
    return list === 'seller' ? points.map(forManufacturer) : points;
  }

  get listTitle(): string {
    if (this.#list !== 'free') return 'What is there, and what is missing';
    const there = this.points.slice(0, FIRST).filter(({ state }) => state === 'there').length;
    return `Four things help companies most. ${COUNT[there]} there.`;
  }

  get listNotes(): string[] {
    return notesAbove(this.result.role, this.hasPaidVersion, this.#now);
  }

  /** Where they report an attack. Only for those who have to do it today. */
  get reportAt(): Source | null {
    return this.#list === 'seller' ? REPORT_AT : null;
  }

  get groups(): PointGroup[] {
    const { points } = this;
    const list = this.#list;
    if (list === 'free')
      return [
        { title: '', points: points.slice(0, FIRST), behind: false },
        { title: `Show ${points.length - FIRST} more`, points: points.slice(FIRST), behind: true },
      ];
    const which = (matters: 'needed' | 'useful'): FoundNeed[] =>
      points.filter(({ need, state }) => state !== 'there' && NEEDS[need].for[list] === matters);
    const useful = which('useful');
    const there = points.filter(({ state }) => state === 'there');
    return [
      { title: neededTitle(this.#now), points: which('needed'), behind: false },
      { title: showSome(useful, 'helps as well', 'help as well'), points: useful, behind: true },
      { title: showSome(there, 'is there', 'are there'), points: there, behind: true },
    ];
  }

  #state(need: FoundNeed['need']): FoundNeed | undefined {
    return this.points.find((point) => point.need === need);
  }

  /** `SECURITY.md` is right, and only the form at GitHub does not open. */
  get #onlySwitch(): boolean {
    const found = this.#state('private_reports');
    if (found?.state !== 'missing' || found.source === null || this.facts.private_reports !== false)
      return false;
    const open = needs(this.folder, { ...this.facts, private_reports: true });
    return open.some(({ need, state }) => need === 'private_reports' && state === 'there');
  }

  /** The two short pages that we have words for and that do not say it yet. */
  get texts(): PageText[] {
    const wanted: PageName[] = [];
    if (this.#state('private_reports')?.state !== 'there' && !this.#onlySwitch) wanted.push('SECURITY');
    if (this.#state('repairs')?.state !== 'there') wanted.push('SUPPORT');
    return wanted.map((page) => ({ page, there: pageThere(this.folder, page) }));
  }

  /** The written rules, which only an organisation or a seller needs. Null when they are there. */
  get rules(): PageText | null {
    const found = this.#list === 'free' ? undefined : this.#state('security_rules');
    if (!found || found.state === 'there') return null;
    return { page: RULES, there: found.source?.path ?? pageThere(this.folder, RULES) };
  }

  /** The button that leads to the texts, or to the switch. Null when nothing of that is left. */
  get fix(): string | null {
    const { texts } = this;
    const states = texts.map(
      ({ page }) => this.#state(page === 'SECURITY' ? 'private_reports' : 'repairs')?.state,
    );
    const missing = states.filter((state) => state === 'missing').length + (this.#onlySwitch ? 1 : 0);
    if (missing === 0) return texts.length > 0 || this.rules ? 'Show me words for it' : null;
    // In a long list nobody would know which ones "both" are.
    if (this.#list !== 'free' && texts.length > 0) return 'Write the first pages';
    return missing === 2 ? 'Fix both' : 'Fix it';
  }

  // ---------------------------------------------------------------- the texts

  /** Whoever has the duties of a manufacturer has to name a month and a year. */
  get mustNameDate(): boolean {
    return this.#list === 'seller';
  }

  /** `support`: a `SUPPORT.md` is saved in the same step, so the page can lead to it. */
  security(support: boolean): string {
    const links = securityLinks(this.repo, this.#all);
    return securityText(this.repo, support ? { ...links, repairs: this.#supportLink } : links);
  }

  get #supportLink(): string {
    return fileLink(this.repo, 'SUPPORT.md');
  }

  /** What the name in the promise is for. */
  get askProduct(): string {
    return this.hasPaidVersion
      ? 'Name of the version that people pay for'
      : 'Name of what this promise is for, such as the name of your project';
  }

  /** Then the person has to say whether there is a free one as well. */
  get hasPaidVersion(): boolean {
    return this.answers?.pays === 'some';
  }

  /** Words to copy into a `SUPPORT.md` that is there already. */
  get promise(): string {
    if (!this.mustNameDate) return this.support({ kind: 'newest' }).trim();
    const name = this.hasPaidVersion ? 'Name of the version that people pay for' : 'Name';
    return `# Support\n\n**(${name}):** security fixes at least until (month, year).`;
  }

  support(choice: Support): string {
    const made = supportText(choice, new Date(this.#now));
    if ('text' in made) return made.text;
    throw new CliError(EXIT.usage, `${made.problem} Nothing was saved.`);
  }

  /** `null` leaves a page out. Both are looked at before one is written. */
  save(security: string | null, support: SupportChoice | null): string[] {
    const wanted: [PageName, string][] = [];
    if (support?.kind === 'own' && support.text.trim() !== '') wanted.push(['SUPPORT', support.text]);
    if (support && support.kind !== 'own') wanted.push(['SUPPORT', this.support(support)]);
    if (support?.kind === 'newest' && this.mustNameDate)
      throw new CliError(EXIT.usage, 'You have to name a month and a year. Nothing was saved.');
    if (security !== null) wanted.unshift(['SECURITY', this.#withoutDeadLink(security, wanted.length > 0)]);
    const written = this.#write(wanted);
    if (support?.kind === 'until' && written.includes('SUPPORT.md'))
      this.#until(monthKey(support.year, support.month));
    return written;
  }

  /** The person writes the other page later, or never, and our own line about it would lead nowhere. */
  #withoutDeadLink(text: string, support: boolean): string {
    if (support || pageThere(this.folder, 'SUPPORT') !== null) return text;
    return text
      .split('\n')
      .filter((line) => !(line.startsWith('- **') && line.endsWith(` ${this.#supportLink}`)))
      .join('\n');
  }

  get rulesText(): string {
    return rulesText(this.repo, new Date(this.#now));
  }

  saveRules(text: string): string[] {
    const problem = rulesProblem(text);
    if (problem) throw new CliError(EXIT.usage, `${problem} Nothing was saved.`);
    return this.#write([[RULES, text]]);
  }

  #write(wanted: [PageName, string][]): string[] {
    for (const [page, text] of wanted) {
      if (text.trim() === '')
        throw new CliError(EXIT.usage, `The text for ${page}.md is empty. Nothing was saved.`);
      if (Buffer.byteLength(text) > MOST_TEXT)
        throw new CliError(EXIT.usage, `The text for ${page}.md is too long. Nothing was saved.`);
      const there = pageThere(this.folder, page);
      if (there !== null)
        throw new CliError(
          EXIT.problem,
          `${there} exists already, and this program never replaces it. Nothing was saved.`,
        );
    }
    // All or none: what this call made goes away again when a later page cannot be written.
    const written: string[] = [];
    try {
      for (const [page, text] of wanted) written.push(writeNewPage(this.folder, page, text));
    } catch (error) {
      for (const name of written) unlinkSync(path.join(this.folder.root, name));
      throw error;
    }
    this.saved.push(...written);
    this.#points = null;
    return written;
  }

  #until(month: string): void {
    this.#ctx.notices.update(({ eu_law }) => {
      const mine = eu_law[repoKey(this.repo)];
      if (mine) mine.repairs_until = month;
    });
  }

  // ---------------------------------------------------------------- the switch, the end and the issues

  /** The pages that lead to the form at GitHub. */
  get #leadToForm(): string[] {
    const form = privateReports(this.repo);
    const pages = [SECURITY, RULES].flatMap((page) => {
      const there = pageThere(this.folder, page);
      const read = there === null ? null : this.folder.read(there, MOST_TEXT * 4);
      return read?.ok && read.text.includes(form) ? [there!] : [];
    });
    const other = this.#onlySwitch ? [this.#state('private_reports')!.source!.path] : [];
    return [...new Set([...other, ...pages])];
  }

  /** Their pages lead to a form that does not open, as far as anybody can see from here. */
  get switchLeft(): boolean {
    return this.facts.private_reports !== true && this.#leadToForm.length > 0;
  }

  get switchPage(): string {
    return onGitHub(this.repo, 'settings/security_analysis');
  }

  /** Asks GitHub again. Null when it does not answer. */
  async lookAtSwitch(): Promise<boolean | null> {
    const open = await privateReportsOpen(this.#ctx.deps.fetch, this.repo);
    if (open !== null) this.facts.private_reports = open;
    this.#points = null;
    return open;
  }

  /** What to do with the new files, and what to tell companies. */
  get end(): {
    publish: { text: string; paste: string[] } | null;
    link: string | null;
    /** The form in their pages does not open, so nobody may be sent there. */
    blocked: { text: string; address: string } | null;
    after: string;
  } {
    const closed = this.facts.private_reports === false ? this.#leadToForm : [];
    const saved = this.saved.filter((name) => !closed.includes(name));
    const until = this.#stored?.repairs_until ?? null;
    return {
      publish:
        saved.length === 0
          ? null
          : {
              text: `Put ${saved.length === 1 ? 'the file' : `the ${FILES[saved.length]} files`} on GitHub: Commit, then Push. In a terminal, paste these lines:`,
              paste: [
                `git add ${saved.join(' ')}`,
                `git commit -m "Say how holes are reported and fixed"`,
                'git push',
              ],
            },
      link: closed.length > 0 ? null : this.#security,
      blocked: closed.length > 0 ? { text: this.#closedForm(closed), address: this.switchPage } : null,
      after: lastWords(
        {
          ...{ role: this.result.role, who: this.answers!.who, licence: this.#licence, until },
          ...{ saved: this.saved.length > 0, open: closed.length > 0 },
        },
        this.#now,
      ),
    };
  }

  /** Nothing was saved and nothing is open, so the last screen would only say what the result said. */
  get endSaysNothingNew(): boolean {
    const { publish, link, blocked } = this.end;
    const promised = this.#stored?.repairs_until ?? null;
    return this.#list === 'free' && !(publish || link || blocked || promised || this.issues.length > 0);
  }

  /** What they saved now can wait, and what was there before may be public already. */
  #closedForm(closed: readonly string[]): string {
    const names = (some: readonly string[]): string =>
      some.map((name) => `\`${safe(name, 200)}\``).join(' and ');
    const held = closed.filter((name) => this.saved.includes(name));
    const before = closed.filter((name) => !this.saved.includes(name));
    if (before.length === 0)
      return `Do not put ${names(held)} on GitHub yet. ${held.length > 1 ? 'Their' : 'Its'} form opens only after you press that switch:`;
    const first = held.length > 0 ? `, before you put ${names(held)} on GitHub` : '';
    return `The form in your ${names(before)} does not open. Press Enable next to "Private vulnerability reporting" here${first}:`;
  }

  /** What companies read about the security of the project. Null without a `SECURITY.md`. */
  get #security(): string | null {
    return pageThere(this.folder, 'SECURITY') === null ? null : onGitHub(this.repo, 'security');
  }

  /** For somebody who gets a form from a company. Null for those who have duties of their own, or may have some. */
  get answer(): string | null {
    if (this.result.role !== 'free') return null;
    return answerForCompanies(this.end.link, this.#now);
  }

  /** Our file is in their project. */
  get invitesVolunteers(): boolean {
    return this.folder.read(POLICY_PATH, PLATFORM_LIMITS.policyBytes).ok;
  }

  /**
   * What volunteers can do, because it needs somebody who reads the code. Nothing for a project that does not invite
   * them: most people come here only because of the law.
   */
  get issues(): CraHelp[] {
    if (!this.invitesVolunteers) return [];
    return OFFERED_ISSUES.filter((which) =>
      this.points.some(({ need, state }) => need === which && state !== 'there'),
    );
  }

  /** Nothing is sent. It is the same request as one that the person writes, and they read it before it is one. */
  async request(which: CraHelp): Promise<IssueRequest> {
    const request = await IssueRequest.begin(this.repo, this.folder);
    request.edit(CRA_ISSUES[which]);
    return request;
  }
}

/** One that cannot be read counts as one that asks for it, when it says so anywhere. */
async function hasCondition(folder: Folder): Promise<boolean> {
  const file = folder.read(POLICY_PATH, PLATFORM_LIMITS.policyBytes);
  if (!file.ok) return false;
  const checked = await checkPolicyText(file.text);
  return checked.ok
    ? checked.policy.invitation?.mode === 'license_condition'
    : /^[^#\n]*license_condition/m.test(file.text);
}

// ---------------------------------------------------------------- what is remembered

function remember(ctx: Context, repo: RepoRef, answers: LawAnswers | null): void {
  ctx.notices.update(({ eu_law }) => {
    const key = repoKey(repo);
    eu_law[key] = { at: ctx.deps.now(), answers, repairs_until: eu_law[key]?.repairs_until ?? null };
  });
}

/** Said once at the end of the setup. A no is final, and so is an answer. */
export function offerFor(ctx: Context, folder: Folder): RepoRef | null {
  const repo = repositoryOf(folder);
  return repo && !ctx.notices.load().eu_law[repoKey(repo)] ? repo : null;
}
/** After "No, thanks", and when an old answer is not true any more. The help then begins with the questions. */
export const forgetAnswers = (ctx: Context, repo: RepoRef): void => remember(ctx, repo, null);
export const DECLINED = `Fine. Nobody brings it up again. If you change your mind: ${PRODUCT.bin} cra`;

const SOON_MS = 60 * 24 * 60 * 60 * 1000;

export const ANSWER_AGAIN = `Then answer the questions again, in the folder of the project: ${PRODUCT.bin} cra`;

/**
 * What gets old without anybody noticing. A question at the start of this help and in the maintainer's own list, never a
 * message to anybody.
 */
export function gettingOld(ctx: Context, repo: RepoRef): { about: 'answers' | 'date'; text: string } | null {
  const mine = ctx.notices.load().eu_law[repoKey(repo)];
  const now = ctx.deps.now();
  if (!mine) return null;
  const text = mine.answers && askAgain(mine.answers, mine.at, dayInWords(mine.at), now);
  if (text) return { about: 'answers', text };
  if (mine.repairs_until === null || Date.parse(`${mine.repairs_until}-01`) - now > SOON_MS) return null;
  return {
    about: 'date',
    text: `Your SUPPORT.md promises fixes until ${monthInWords(mine.repairs_until)}. Which month does it name now?`,
  };
}

/** All of the old answers are still right. */
export function stillRight(ctx: Context, repo: RepoRef): void {
  ctx.notices.update(({ eu_law }) => {
    const mine = eu_law[repoKey(repo)];
    if (mine) mine.at = ctx.deps.now();
  });
}

/** The month that stands in the file now. Null: there is none any more. Says what is wrong with it, or null. */
export function newMonth(
  ctx: Context,
  repo: RepoRef,
  wanted: { month: number; year: number } | null,
): string | null {
  const month = wanted && monthKey(wanted.year, wanted.month);
  if (month !== null && !(Date.parse(`${month}-01`) - ctx.deps.now() > SOON_MS))
    return 'This month is over, or it is soon. Write a later one into the file first.';
  ctx.notices.update(({ eu_law }) => {
    const mine = eu_law[repoKey(repo)];
    if (mine) mine.repairs_until = month;
  });
  return null;
}
