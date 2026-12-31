import { type PlanPart, POLICY_PATH, PRODUCT, repoKey, TASK_TYPES } from '@invitedhands/protocol';
import { BoardError } from '../client.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import type { Gh } from '../github-login.ts';
import {
  ABOUT_GH,
  afterForms,
  afterPosting,
  MOST_BY_HAND,
  partForm,
  partsList,
  WHY_TOKEN,
  WITH_GH,
  wholeIssue,
} from '../maintainer/approve.ts';
import { boardFor } from '../maintainer/listing.ts';
import {
  ABOUT_TOKEN,
  newTokenLink,
  PersonalToken,
  TOKEN_LIST,
  TOKEN_VARIABLE,
  tokenSteps,
} from '../maintainer/personal-token.ts';
import type { PartFields, PlanEditor, PlanIssue } from '../maintainer/plan-editor.ts';
import type { PostedPart, PostOutcome } from '../maintainer/post-plan.ts';
import { projectFolder } from '../maintainer/project.ts';
import { isKind, KINDS } from '../maintainer/request.ts';
import {
  BY,
  FEWER,
  OBJECTIONS,
  PLANS_LINE,
  SplitWork,
  STATE_TEXT,
  waitingNote,
  whyNoPlan,
} from '../maintainer/split.ts';
import { usableAgents } from '../maintainer/suggest.ts';
import { issueArgument } from '../repositories.ts';
import { plural } from '../terminal.ts';
import type { Place } from './app.ts';
import { knowsCallers } from './caller.ts';
import type { Fields } from './fields.ts';
import { type Html, html, prose, type Shell } from './html.ts';
import { Talk } from './talk.ts';
import { button, form, outside, radio, shell } from './views.ts';

export const isSplitView = (view: string): boolean => /^split(?:-[a-z]+)?$/.test(view);
/** Their forms hold whole texts. */
export const LONG_SPLIT_FORMS = ['split-edit', 'split-add', 'split-whole'];

const { bin } = PRODUCT;
/** Which plan a form belongs to, because another tab can still show the one of another issue. */
const idOf = ({ repo, parent }: SplitWork): string => `${repoKey(repo)}#${parent}`;
/** Everything a maintainer does with a plan before its parts are on GitHub: read, change, and create the issues. */
export class SplitPage {
  readonly #ctx: Context;
  /** The page was started by a command of the person and not by an assistant. */
  readonly #byPerson: boolean;
  #work: SplitWork | null = null;
  #state: 'waiting' | 'in_work' | null = null;
  readonly #talk: Talk;
  #outcome: PostOutcome | null = null;
  #byToken = false;
  /** The plan that the person read before they went on. After any change it is another one, and they read it again. */
  #read: string | null = null;

  constructor(ctx: Context, byPerson: boolean) {
    this.#ctx = ctx;
    this.#byPerson = byPerson;
    this.#talk = new Talk(ctx, 'split');
  }

  open(work: SplitWork): void {
    this.#work = work;
    this.#outcome = null;
    this.#read = null;
  }

  /** Reading a plan takes time, although nothing would be lost. */
  get busy(): boolean {
    return this.#work?.editor != null || this.#talk.running;
  }

  async stop(why: string): Promise<void> {
    await this.#talk.stop(why);
  }

  // ---------------------------------------------------------------- what the page shows

  async show(view: string, start: Place, notice: string[]): Promise<Shell | null> {
    if (view !== 'split') return null;
    const place = this.#work ? { ...start, about: idOf(this.#work) } : start;
    const shown = this.#talk.show(place, notice);
    if (shown) return shown;
    const work = this.#work;
    if (!work) return this.#startView(place, notice);
    if (this.#outcome && this.#outcome.kind !== 'declined')
      return this.#outcomeView(place, notice, work, this.#outcome);
    return { ...(await this.#stepView(place, notice, work)), stays: 'an hour' };
  }

  /** Whether the person has read this plan as it is now, and nothing of it is on GitHub yet. */
  async #wasRead({ editor, begun }: SplitWork): Promise<boolean> {
    return !!editor && !begun && editor.problems.length === 0 && this.#read === (await editor.digest());
  }

  /** One decision on each page: the plan, and then the way in which the issues are created. */
  async #stepView(place: Place, notice: string[], work: SplitWork): Promise<Shell> {
    const { editor } = work;
    if (!editor) return this.#emptyView(place, notice, work);
    if (!(await this.#wasRead(work))) return this.#planView(place, notice, work, editor);
    return shell(place, `Create the issues for #${work.parent} of ${work.name}`, notice, [
      await this.#createView(place, work, editor),
      html`<section>${form(place, 'split-back', button('Back to the plan'))}</section>`,
    ]);
  }

  #startView(place: Place, notice: string[]): Shell {
    return shell(place, 'Split large work into parts', notice, [
      html`<section><p>Large work needs a plan first: which parts, in which order, and what is decided already. Volunteers or your own AI suggest it, and you decide about every part. Describe the whole in one issue, and give its number here.</p>${form(
        place,
        'split-start',
        html`<label class="field">Number of the issue in the project where you started this page<input name="issue" required inputmode="numeric" pattern="#?[0-9]+" maxlength="10" placeholder="40" autocomplete="off"></label>${button('Continue')}`,
      )}</section>`,
    ]);
  }

  async #emptyView(place: Place, notice: string[], work: SplitWork): Promise<Shell> {
    const { agents, problems } = await usableAgents(this.#ctx);
    const asked = this.#state;
    return shell(place, `Split #${work.parent} of ${work.name}`, notice, [
      asked ? html`<section class="ask"><p>${STATE_TEXT[asked]}</p></section>` : null,
      html`<section><h2>My own AI suggests a plan now</h2><p>It reads a copy of your project and uses your own plan. You see the limits before it starts.</p>${
        agents.length > 0
          ? form(
              place,
              'split-assistant',
              agents.map(({ id, display_name }) => button(`Ask ${display_name}`, 'agent', id)),
            )
          : html`<p class="hint">No AI assistant on this computer can do that from here.</p>${problems.map((line) => html`<p class="hint">${line}</p>`)}`
      }</section>`,
      asked
        ? null
        : html`<section><h2>Volunteers suggest a plan</h2><p>One of them writes it with their own AI, and two others read it. Nobody starts with the work itself. ${FEWER}</p>${
            work.planLabel === null
              ? html`<p>Your policy has to allow plans first. This line would be added to ${POLICY_PATH}:</p><pre>${PLANS_LINE}</pre>${form(place, 'split-allow', button('Add this line'))}`
              : html`<ol><li>Commit and push ${POLICY_PATH} if you have changed it, because volunteers read it on GitHub.</li><li>Open ${outside(wholeIssue(work.repo, work.parent), `#${work.parent}`)} and put the label <strong>${work.planLabel}</strong> on it.</li><li>Look here again later.</li></ol>`
          }</section>`,
      html`<section>${form(place, 'split-look', button('Look whether volunteers have a plan'))}${form(place, 'split-other', button('Another issue'))}</section>`,
    ]);
  }

  async #planView(place: Place, notice: string[], work: SplitWork, editor: PlanEditor): Promise<Shell> {
    const { plan, issues, problems, parts } = editor;
    const { begun } = work;
    const decided = issues.filter(({ part }) => part.decisions.length > 0);
    return shell(place, `The plan for #${work.parent} of ${work.name}`, notice, [
      work.objections.length > 0
        ? html`<section class="ask"><h2>Objections</h2><p>${OBJECTIONS}</p>${prose(work.objections.map((text) => `  | ${text}`))}</section>`
        : null,
      ...problems.map(
        (line) => html`<section class="ask"><p class="problem">This does not work yet: ${line}</p></section>`,
      ),
      html`<section><h2>The whole</h2><p><strong>${plan.goal}</strong></p><p>${plan.summary}</p>${work.about.map((line) => html`<p class="hint">${line}</p>`)}${
        begun
          ? html`<p class="ask">Some of these issues exist already, so the plan stays as it is.</p>`
          : html`<details><summary>Change this text</summary>${form(
              place,
              'split-whole',
              html`${area('The whole in one sentence. Every issue repeats it.', 'goal', plan.goal, 2)}${area('For you only', 'summary', plan.summary, 4)}${button('Use my changes')}`,
            )}</details>`
      }</section>`,
      decided.length > 0
        ? html`<section class="ask"><h2>Already decided. Read this first</h2><p>Reviewers will read this as your own words, and nobody will ask you about it again.</p>${decided.map(({ title, part }) => html`<p><strong>${title}</strong></p><ul>${part.decisions.map((text) => html`<li>${text}</li>`)}</ul>`)}</section>`
        : null,
      html`<section><h2>The parts</h2><p>These are ${plural(issues.length, 'issue')}, exactly as they would be created.</p></section>`,
      ...issues.map((issue, index) => partView(place, issue, index, parts, begun)),
      begun
        ? null
        : html`<section><details><summary>Add a part</summary>${form(place, 'split-add', [partFields(null, parts), button('Add it')])}</details></section>`,
      problems.length > 0
        ? html`<section><h2>Go on</h2><p>First change what does not work yet. It is at the top.</p></section>`
        : begun
          ? await this.#createView(place, work, editor)
          : html`<section><h2>Go on</h2><p>Have you read every part? Next you create the issues. Nothing is created yet.</p>${form(place, 'split-read', button('The plan is right. Continue'), { digest: await editor.digest() })}</section>`,
      html`<section>${form(place, 'split-other', button('Another issue. This plan stays saved'))}${form(place, 'split-forget', button(begun ? 'Throw this plan away. What exists on GitHub stays' : 'Throw this plan away'))}</section>`,
    ]);
  }

  async #createView(place: Place, work: SplitWork, editor: PlanEditor): Promise<Html> {
    const { issues } = editor;
    const count = plural(issues.length, 'issue');
    const many = issues.length > MOST_BY_HAND;
    const digest = await editor.digest();
    const first = many || this.#gh !== null;
    const together = html`<section><h2>${work.begun ? 'Create the rest' : `Create all ${count} at once`}${first && !work.begun ? ' (recommended)' : ''}</h2>${many ? html`<p>${WHY_TOKEN}</p>` : null}${this.#togetherView(place, work, digest)}</section>`;
    if (work.begun) return together;
    const steps = afterForms(issues, work.parent, work.policy);
    const forms = html`<section><h2>Create them one by one${first ? '' : ' (recommended)'}</h2><p>GitHub's own form opens with the text of each part. This needs no token.</p><ol>${issues.map(
      (issue) => {
        const { title, link, body } = partForm(work.repo, issue);
        return html`<li>${outside(link, title)}${body === null ? null : html`<details><summary>Too long for a link. Copy this text into the form</summary><pre>${body}</pre></details>`}</li>`;
      },
    )}</ol><p>Then:</p><ol>${steps.map((step) => html`<li>${step}</li>`)}</ol></section>`;
    const note = waitingNote(work.policy);
    return html`<section><p>There are two ways. Choose one.</p>${note ? html`<p class="hint">${note}</p>` : null}</section>${first ? [together, forms] : [forms, together]}`;
  }

  /** The login of `gh`, where a person started the page and we know who is calling. */
  get #gh(): Gh | null {
    const { gh, platform } = this.#ctx.deps;
    return (this.#byPerson && knowsCallers(platform) && gh) || null;
  }

  /** A login is only used, and a secret only typed, where it is certain who started the page and who is calling. */
  #togetherView(place: Place, work: SplitWork, digest: string): Html {
    const command = `${bin} split ${work.parent}`;
    if (!this.#byPerson)
      return html`<p>Your assistant opened this page, so it never asks for a token and never uses your login. Close it, open a terminal in the folder of your project and type:</p><pre>${command}</pre><p>The plan is saved, with everything that you changed.</p>`;
    if (!knowsCallers(this.#ctx.deps.platform))
      return html`<p>On this system this works only in the terminal, because the page cannot tell who is calling. Close this page and go on there. If the terminal is closed too, type this in the folder of your project:</p><pre>${command}</pre><p>The plan is saved, with everything that you changed.</p>`;
    const known = this.#ctx.deps.env[TOKEN_VARIABLE]?.startsWith('github_pat_') ?? false;
    const token = html`<p>${ABOUT_TOKEN}</p><ol><li>${outside(newTokenLink(work.repo), "GitHub's form")}. ${tokenSteps(work.repo)[0]!}</li>${tokenSteps(
      work.repo,
    )
      .slice(1)
      .map((step) => html`<li>${step}</li>`)}</ol>${form(
      place,
      'split-create',
      html`<label class="field">Paste it here.${known ? ` Leave this empty to use the one in ${TOKEN_VARIABLE}.` : ''} Do not let your browser save it.<input type="password" name="token" autocomplete="off" spellcheck="false" maxlength="400"${known ? null : html` required`}></label>${button('Continue. Nothing is created before one more yes')}`,
      { digest },
    )}`;
    if (!this.#gh) return token;
    const way = form(
      place,
      'split-create',
      button(`Continue ${WITH_GH}. Nothing is created before one more yes`),
      { digest, way: 'gh' },
    );
    return html`<p>${ABOUT_GH}</p>${way}<details><summary>With a token instead, which may do less than your login</summary>${token}</details>`;
  }

  #outcomeView(
    place: Place,
    notice: string[],
    work: SplitWork,
    outcome: Exclude<PostOutcome, { kind: 'declined' }>,
  ): Shell {
    const list = (parts: readonly PostedPart[]): Html =>
      html`<ul>${parts.map(({ number, title }) => html`<li>${outside(wholeIssue(work.repo, number), `#${number}`)} ${title}</li>`)}</ul>`;
    const go = form(place, 'split-done', button('Continue'));
    if (outcome.kind === 'stopped')
      return shell(place, 'Not finished yet', notice, [
        html`<section class="ask"><p>${outcome.why}</p></section>`,
        html`<section>${outcome.exist.length > 0 ? html`<p>These issues exist already:</p>${list(outcome.exist)}<p>The next try creates only what is missing.</p>` : html`<p>No issue was created.</p>`}${this.#byToken ? html`<p>The token is forgotten here. You can use it again for the rest, or ${outside(TOKEN_LIST, 'delete it at GitHub')}.</p>` : null}${go}</section>`,
      ]);
    return shell(place, 'The issues exist. One step is left', notice, [
      html`<section class="ask"><h2>Approve the parts</h2><p>Nobody starts before you do this.</p><p><strong>${outside(partsList(work.repo, work.parent), 'Open the list of all parts on GitHub')}</strong></p><ol>${afterPosting(outcome, work.policy, this.#ctx.deps.now()).map((step) => html`<li>${step}</li>`)}</ol><p class="hint">If the list is empty, the parts also stand in ${outside(wholeIssue(work.repo, work.parent), `#${work.parent}`)}.</p></section>`,
      html`<section><p>Created:</p>${list(outcome.parts)}</section>`,
      html`<section>${this.#byToken ? html`<p>The token is forgotten here. ${outside(TOKEN_LIST, 'Delete it at GitHub now')}.</p>` : null}${go}</section>`,
    ]);
  }

  // ---------------------------------------------------------------- what its buttons do

  async press(view: string, fields: Fields, notice: string[]): Promise<string> {
    // The first button names its issue itself.
    if (view !== 'split-start' && this.#work && fields.get('for') !== idOf(this.#work))
      throw new CliError(EXIT.usage, 'That button was for another issue. Nothing was changed.');
    if (await this.#talk.press(view, fields, notice)) return 'split';
    if (view === 'split-start') {
      const folder = projectFolder(this.#ctx.deps.cwd, undefined);
      const work = await SplitWork.begin(
        this.#ctx,
        folder,
        null,
        issueArgument(fields.text('issue'), 'split 40'),
      );
      const title = work.editor ? null : await work.findIssue();
      this.open(work);
      if (title !== null) notice.push(`#${work.parent}: ${title}`);
      if (!work.editor) await this.#look(work, notice, false);
      return 'split';
    }
    if (view === 'split-other') {
      this.#work = null;
      this.#outcome = null;
      return 'split';
    }
    const work = this.#work;
    if (!work) return 'split';
    switch (view) {
      case 'split-look':
        await this.#look(work, notice, true);
        break;
      case 'split-allow':
        notice.push(`Changed: ${await work.allowPlans()}. Commit and push it.`);
        break;
      case 'split-assistant':
        await this.#askAssistant(work, fields.text('agent'));
        break;
      case 'split-whole':
        work.change((plan) => plan.editWhole({ goal: fields.text('goal'), summary: fields.text('summary') }));
        break;
      case 'split-edit': {
        const id = fields.text('part');
        work.change((plan) => plan.edit(id, fieldsFrom(fields), fields.getAll('after')));
        break;
      }
      case 'split-add':
        work.change((plan) => void plan.add(fieldsFrom(fields), fields.getAll('after')));
        break;
      case 'split-move':
        work.change((plan) => plan.move(fields.text('part'), fields.text('to') === 'earlier' ? -1 : 1));
        break;
      case 'split-drop':
        work.change((plan) => plan.drop(fields.text('part')));
        break;
      case 'split-read':
        if (fields.text('digest') === (await work.editor?.digest())) this.#read = fields.text('digest');
        else notice.push('The plan has changed since. Read it again.');
        break;
      case 'split-back':
        this.#read = null;
        break;
      case 'split-create':
        await this.#create(work, fields);
        fields.delete('token');
        break;
      case 'split-done':
        this.#outcome = null;
        if (!work.editor) this.#work = null;
        break;
      case 'split-forget':
        work.forget();
        this.#work = null;
        notice.push('The plan is gone from this computer.');
    }
    return 'split';
  }

  /** A board that does not answer keeps nobody from going on with their own AI. */
  async #look(work: SplitWork, notice: string[], say: boolean): Promise<void> {
    this.#state = null;
    const board = await boardFor(this.#ctx, null);
    if (board === null) {
      if (say)
        notice.push(
          `It is not known which board to ask. Name it in your terminal: ${bin} split ${work.parent} --board <url>`,
        );
      return;
    }
    try {
      const { kind } = await work.lookForPlan(board, null);
      if (kind === 'waiting' || kind === 'in_work') this.#state = kind;
      if (kind === 'nobody' && say) notice.push('Volunteers were not asked for a plan yet.');
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      notice.push(...whyNoPlan(error));
    }
  }

  async #askAssistant(work: SplitWork, id: string): Promise<void> {
    const adapter = (await usableAgents(this.#ctx)).agents.find((agent) => agent.id === id);
    if (!adapter)
      throw new CliError(EXIT.usage, 'That assistant cannot be used any more. Nothing was started.');
    this.#talk.start(async (person, said) => {
      const outcome = await work.askAssistant(person, adapter);
      if (outcome === 'suggested') return ['Your AI suggested a plan. Read every part before you use it.'];
      return outcome === 'declined' ? ['Nothing was started.'] : said.slice(-6);
    });
  }

  async #create(work: SplitWork, fields: Fields): Promise<void> {
    if (!this.#byPerson || !knowsCallers(this.#ctx.deps.platform))
      throw new CliError(
        EXIT.blocked,
        'This page never takes a token and never uses your login. Nothing was created.',
      );
    // The yes is for exactly what was on the screen when the person went on.
    const read = fields.text('digest') === (await work.editor?.digest());
    if (!read || (!work.begun && !(await this.#wasRead(work))))
      throw new CliError(EXIT.usage, 'The plan has changed since. Read it again. Nothing was created.');
    const gh = fields.text('way') === 'gh' ? this.#gh : null;
    const login =
      gh ?? PersonalToken.read(fields.text('token') || (this.#ctx.deps.env[TOKEN_VARIABLE] ?? ''));
    this.#byToken = gh === null;
    this.#outcome = null;
    this.#talk.start(async (person) => {
      const outcome = await work.post(person, login);
      this.#outcome = outcome;
      if (outcome.kind !== 'declined') return [];
      return gh
        ? ['Nothing was created.']
        : ['Nothing was created. The token is forgotten here.', `You can delete it at GitHub: ${TOKEN_LIST}`];
    });
  }
}

// ---------------------------------------------------------------- pieces

const area = (label: string, name: string, value: string, rows: number): Html =>
  html`<label class="field">${label}<textarea name="${name}" rows="${rows}">${value}</textarea></label>`;

/** Exactly the text of the issue. Only the frame around the decisions is ours. */
function bodyView(body: string): Html {
  const start = body.indexOf('## Already decided');
  if (start < 0) return html`<pre>${body}</pre>`;
  const end = body.indexOf('\n## ', start);
  return html`<pre>${body.slice(0, start)}<strong class="decided">${body.slice(start, end)}</strong>${body.slice(end)}</pre>`;
}

function partView(
  place: Place,
  { part, title, body }: PlanIssue,
  index: number,
  parts: readonly PlanPart[],
  fixed: boolean,
): Html {
  const hidden = { part: part.id };
  const names = new Map(parts.map(({ id, title }) => [id, title]));
  const waits = part.after.map((id) => `"${names.get(id)}"`);
  return html`<section><h2>${index + 1}. ${title}</h2><p class="hint">${BY[part.by]} ${waits.length > 0 ? `It starts when ${waits.join(' and ')} ${waits.length === 1 ? 'is' : 'are'} finished.` : 'It can start at once.'}</p>${bodyView(body)}${
    fixed
      ? null
      : html`${form(place, 'split-move', [button('Earlier', 'to', 'earlier'), button('Later', 'to', 'later')], hidden)}${form(place, 'split-drop', button('Leave this part out'), hidden)}<details><summary>Change this part</summary>${form(place, 'split-edit', [partFields(part, parts), button('Use my changes')], hidden)}</details>`
  }</section>`;
}

function partFields(part: PlanPart | null, parts: readonly PlanPart[]): Html {
  const others = part ? parts.filter((item) => item !== part) : parts.slice(0, -1);
  const lines = (items: readonly string[] | undefined): string => (items ?? []).join('\n');
  return html`<label class="field">Title<input name="title" required maxlength="120" autocomplete="off" value="${part?.title ?? ''}"></label>
${area('What should be different afterwards, and why', 'goal', part?.goal ?? '', 3)}
${area('What is already decided. One in each line', 'decisions', lines(part?.decisions), 3)}
${area('What must be true at the end. One in each line, and somebody checks each one', 'acceptance_criteria', lines(part?.acceptance_criteria), 4)}
${area('Files that it probably changes. One in each line', 'touches', lines(part?.touches), 3)}
<fieldset><legend>What is it about?</legend>${KINDS.filter(({ value }) => TASK_TYPES.includes(value)).map(({ value, label }) => radio('type', value, label, part?.type === value))}</fieldset>
<fieldset><legend>Who does it?</legend>${radio('by', 'volunteer', 'A volunteer', (part?.by ?? 'volunteer') === 'volunteer')}${radio('by', 'maintainer', 'I do it myself', part?.by === 'maintainer')}</fieldset>
<fieldset><legend>What has to be finished before it?</legend>${others.map(({ id, title }) => html`<label class="choice"><input type="checkbox" name="after" value="${id}"${part?.after.includes(id) ? html` checked` : null}> ${title}</label>`)}</fieldset>`;
}

function fieldsFrom(fields: Fields): PartFields {
  const type = fields.text('type');
  const by = fields.text('by');
  if (!isKind(type) || (by !== 'volunteer' && by !== 'maintainer'))
    throw new CliError(EXIT.usage, 'Please say what it is about and who does it. Nothing was changed.');
  return {
    ...{ title: fields.text('title'), goal: fields.text('goal'), type, by },
    decisions: fields.text('decisions').split('\n'),
    acceptance_criteria: fields.text('acceptance_criteria').split('\n'),
    touches: fields.text('touches').split('\n'),
  };
}
