import {
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Policy,
  PRODUCT,
  planIssues,
  type RepoRef,
  repoKey,
} from '@invitedhands/protocol';
import type { BoardError } from '../client.ts';
import type { Context } from '../context.ts';
import type { AgentAdapter } from '../contracts.ts';
import type { Folder } from '../discovery/folder.ts';
import { repositoryOf } from '../discovery/scan.ts';
import { CliError, EXIT } from '../errors.ts';
import type { Person } from '../flow/person.ts';
import type { Gh } from '../github-login.ts';
import { checkPolicyText } from '../policy/check.ts';
import { aboutAmount } from '../policy/describe.ts';
import { plural, safe } from '../terminal.ts';
import { copyProject, forAssistant } from './copy.ts';
import type { PersonalToken } from './personal-token.ts';
import { type Goal, PLAN_SIZES, planAnswerForm, planFromAnswer, planPrompt, readGoal } from './plan-draft.ts';
import { PlanEditor } from './plan-editor.ts';
import { type PlanState, planFromVolunteers, type SuggestedPlan } from './plan-source.ts';
import { type PostOutcome, postPlan } from './post-plan.ts';
import { currentFile, writePolicy } from './save.ts';
import { type OpenSplit, SplitStore } from './split-store.ts';
import { askToRead, readWith, type Suggested } from './suggest.ts';

/**
 * Large work on its way from one issue to approved parts. The terminal and the page share it. What the maintainer has
 * changed is kept on this computer, so nothing is lost when the window closes.
 */

const { bin } = PRODUCT;

// ---------------------------------------------------------------- the same words at a terminal and on the page

export const OBJECTIONS = 'Somebody who read this plan objects. Their words, or those of their AI:';
export const STATE_TEXT: Record<'waiting' | 'in_work', string> = {
  waiting: 'Volunteers are asked for a plan already. Nobody has taken it yet.',
  in_work: 'Volunteers are working on a plan right now.',
};
export const FEWER =
  'Reading a whole project takes more of their allowance than a small job, so fewer people can do this, and it may take a while.';
export const BY = {
  volunteer: 'A volunteer does it.',
  maintainer: 'You do it, because volunteers may not change the files.',
} as const;
/** Decided once, in the policy. Null while nothing is sent, because nothing waits on GitHub then. */
export const waitingNote = (policy: Policy): string | null =>
  policy.submission.mode === 'preview'
    ? null
    : `${aboutAmount(policy)} Your policy says so. To change it: ${bin} policy init`;
/** Lets volunteers suggest a plan. */
export const PLANS_LINE = 'plans: {}';

/** 410: volunteers were asked, and there is nothing to show. The service says why, and nothing went wrong. */
export const whyNoPlan = ({ status, message }: BoardError): string[] =>
  status === 410
    ? ['Volunteers were asked for a plan, and there is none to show.', message]
    : ['Volunteers could not be asked.', message];

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function policyOf(folder: Folder): Promise<Policy> {
  const file = folder.read(POLICY_PATH, PLATFORM_LIMITS.policyBytes);
  const checked = file.ok ? await checkPolicyText(file.text) : null;
  if (checked?.ok) return checked.policy;
  throw new CliError(
    EXIT.problem,
    file.ok
      ? `The policy of your project has a mistake: ${POLICY_PATH}. Nobody can start work with it.`
      : `Your project has no policy yet: ${POLICY_PATH}. It says what volunteers may do, so it comes first.`,
    file.ok ? `To see it: ${bin} policy check` : `To create it: ${bin} policy init`,
  );
}

export class SplitWork {
  readonly repo: RepoRef;
  /** The issue that says what the whole is for. */
  readonly parent: number;
  readonly folder: Folder;
  policy: Policy;
  editor: PlanEditor | null = null;
  about: string[] = [];
  objections: string[] = [];
  #goal: Goal | null = null;
  readonly #ctx: Context;
  readonly #store: SplitStore;

  private constructor(ctx: Context, folder: Folder, repo: RepoRef, parent: number, policy: Policy) {
    this.#ctx = ctx;
    this.#store = new SplitStore(ctx.paths, ctx.deps.now);
    this.folder = folder;
    this.repo = repo;
    this.parent = parent;
    this.policy = policy;
    const saved = this.#store.find(repo, parent);
    if (saved) this.#open(saved);
  }

  /** Works in the folder of the project, because the rules for every part stand in its policy. */
  static async begin(
    ctx: Context,
    folder: Folder,
    wanted: RepoRef | null,
    parent: number,
  ): Promise<SplitWork> {
    const here = repositoryOf(folder);
    if (!here || (wanted && repoKey(wanted) !== repoKey(here)))
      throw new CliError(
        EXIT.usage,
        `${folder.root} is not a copy of ${wanted ? `${wanted.owner}/${wanted.name}` : 'a project on GitHub'}.`,
        'Go to the folder of your project first.',
      );
    return new SplitWork(ctx, folder, here, parent, await policyOf(folder));
  }

  get name(): string {
    return `${this.repo.owner}/${this.repo.name}`;
  }

  /** Some issues may exist already, so the plan can only be finished as it is. */
  get begun(): boolean {
    return Boolean(this.#store.find(this.repo, this.parent)?.posting);
  }

  #open(saved: Pick<OpenSplit, 'plan' | 'origin' | 'about' | 'objections' | 'changed'>): void {
    const { plan, origin, about, objections, changed } = saved;
    this.editor = new PlanEditor(plan, { origin, parent: this.parent, policy: this.policy });
    this.editor.changed = changed;
    this.about = about;
    this.objections = objections;
  }

  #entry(editor: PlanEditor): Omit<OpenSplit, 'saved_at'> {
    const { plan, origin, changed } = editor;
    const { repo, parent, about, objections } = this;
    const posting = this.#store.find(repo, parent)?.posting ?? null;
    return { repository: repo, parent, origin, plan, changed, about, objections, posting };
  }

  /** Every change of the plan goes through here, so that it is saved and never touches one that is being posted. */
  change(edit: (editor: PlanEditor) => void): void {
    const { editor } = this;
    if (!editor) throw new CliError(EXIT.usage, 'There is no plan yet.');
    if (this.begun)
      throw new CliError(
        EXIT.usage,
        'Some parts exist on GitHub already, so this plan can only be finished as it is. You can still change every issue there.',
      );
    edit(editor);
    this.#store.save(this.#entry(editor));
  }

  use(suggested: SuggestedPlan, origin: OpenSplit['origin']): void {
    this.#open({ ...suggested, origin, changed: false });
    this.#store.save(this.#entry(this.editor!));
  }

  /** Forgets the plan on this computer. What exists on GitHub stays there. */
  forget(): void {
    this.#store.remove(this.repo, this.parent);
    this.editor = null;
    this.about = [];
    this.objections = [];
  }

  // ---------------------------------------------------------------- where a plan comes from

  async #readGoal(): Promise<Goal> {
    this.#goal ??= await readGoal(this.#ctx.deps.fetch, this.repo, this.parent);
    return this.#goal;
  }

  /**
   * The title of the issue, before anybody answers a question about it. A wrong number stops the person here. When GitHub
   * does not answer, they can still ask volunteers, so then it is only null.
   */
  async findIssue(): Promise<string | null> {
    try {
      return safe((await this.#readGoal()).title, 200);
    } catch (error) {
      if (error instanceof CliError && error.exit === EXIT.network) return null;
      throw error;
    }
  }

  async lookForPlan(board: string, key: string | null): Promise<PlanState> {
    const found = await planFromVolunteers(this.#ctx, {
      ...{ repo: this.repo, issue: this.parent, board, key },
    });
    if (found.kind === 'ready') {
      if (planIssues(found.suggested.plan, { parent: this.parent, by_volunteers: true }) === null)
        throw new CliError(EXIT.problem, 'The suggested parts wait for each other, so they cannot be used.');
      this.use(found.suggested, 'volunteers');
    }
    return found;
  }

  /** Starts only after a yes to exactly this run. `failed` was already explained to the person. */
  async askAssistant(person: Person, adapter: AgentAdapter): Promise<Suggested> {
    const goal = await this.#readGoal();
    const copy = await copyProject(this.folder, forAssistant);
    const size = await askToRead(person, adapter, PLAN_SIZES, {
      what: `read your project and suggest how to split #${this.parent}, "${safe(goal.title, 120)}"`,
      project: this.folder.root,
      copy,
      no: 'No, do not start it',
    });
    if (size === null) return 'declined';
    const result = await readWith(person, adapter, size, {
      doing: 'is reading your project and splitting the work',
      project: copy.project,
      prompt: planPrompt(goal, this.policy),
      output_schema: planAnswerForm(),
    });
    if (result === null) return 'failed';
    const plan = planFromAnswer(result.structured);
    if (Array.isArray(plan)) {
      person.tell(`${adapter.display_name} finished, but its answer is no plan that can be used:`);
      for (const line of plan) person.tell(`  | ${safe(line, 300)}`);
      return 'failed';
    }
    this.use(
      {
        plan,
        about: [`Suggested by ${adapter.display_name} on this computer. Nobody else has read it.`],
        objections: [],
      },
      'assistant',
    );
    return 'suggested';
  }

  // ---------------------------------------------------------------- asking volunteers

  /** The label with which a person asks volunteers for a plan. Null while the policy does not allow it. */
  get planLabel(): string | null {
    return this.policy.plans?.eligible_labels[0] ?? null;
  }

  /** Adds that one line and leaves the rest of the file as it is, with its comments. After a yes. Returns its place. */
  async allowPlans(): Promise<string> {
    const before = currentFile(this.folder) ?? '';
    const newline = before.includes('\r\n') ? '\r\n' : '\n';
    const after = `${before.trimEnd()}${newline}${PLANS_LINE}${newline}`;
    if (!(await checkPolicyText(after)).ok)
      throw new CliError(
        EXIT.problem,
        `The line "${PLANS_LINE}" does not fit at the end of ${POLICY_PATH}. Nothing was changed.`,
        `Add it yourself, or choose it here: ${bin} policy init`,
      );
    const file = writePolicy(this.folder, after, before);
    this.policy = await policyOf(this.folder);
    return file;
  }

  // ---------------------------------------------------------------- creating the issues

  /** `login`: a token, which is dropped at the end whatever happens, or the program `gh`. */
  async post(person: Person, login: PersonalToken | Gh): Promise<PostOutcome> {
    const { editor } = this;
    if (!editor) throw new CliError(EXIT.usage, 'There is no plan yet.');
    const { paths, deps } = this.#ctx;
    const sleep = deps.sleep ?? wait;
    const outcome = await postPlan(person, {
      ...{ editor, split: this.#entry(editor), store: this.#store, policy: this.policy, login },
      ...{ lock: paths.splitLock, fetch: deps.fetch, now: deps.now, sleep },
    });
    if (outcome.kind !== 'posted') return outcome;
    this.forget();
    const left = outcome.labels_count_from - deps.now();
    if (left <= 0) return outcome;
    person.tell(
      `Everything is there. The list opens in ${plural(Math.ceil(left / 1000), 'second')}: a label from the first two minutes does not count, because templates put labels on for anybody.`,
    );
    const stopped = Promise.withResolvers<void>();
    const stopListening = person.onStop(() => stopped.resolve());
    await Promise.race([sleep(left), stopped.promise]).finally(stopListening);
    return outcome;
  }
}
