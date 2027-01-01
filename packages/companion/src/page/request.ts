import { projectHere } from '../commands/inbox.ts';
import type { Context } from '../context.ts';
import { privateReports } from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import { listed, register, whereToList } from '../maintainer/listing.ts';
import { ASK_LOOK, lookAtNew } from '../maintainer/own-look.ts';
import { projectFolder } from '../maintainer/project.ts';
import { IssueRequest, isKind } from '../maintainer/request.ts';
import { labelsPage } from '../maintainer/words.ts';
import { repoArgument } from '../repositories.ts';
import type { Place } from './app.ts';
import type { Fields } from './fields.ts';
import { type Html, html, type Shell } from './html.ts';
import { listingView } from './inbox.ts';
import { letOwnAi } from './own-buttons.ts';
import { Talk } from './talk.ts';
import { button, form, linked, outside, radio, shell } from './views.ts';

export const isRequestView = (view: string): boolean => /^ask(?:-[a-z]+)?$/.test(view);

const TITLE = 'Ask for something';
/** Their forms are about one request, and an older tab can still show another one. */
const ABOUT_ONE = ['ask-edit', 'ask-part', 'ask-look', 'ask-list'];

/** For the person's own AI. They have read these words, and see them once more before anything starts. */
const asSentence = ({ wish: { title, what, why, criteria } }: IssueRequest): string =>
  [
    ...[title, '', what, ...(why ? ['', why] : [])],
    ...(criteria.length > 0
      ? ['', 'What must be true at the end:', ...criteria.map((one) => `- ${one}`)]
      : []),
  ].join('\n');

/** The same as the command `ask`, with one form instead of questions. It ends with a link to GitHub's own form. */
export class RequestPage {
  readonly #ctx: Context;
  #request: IssueRequest | null = null;
  /** Another number for each request. */
  #number = 0;
  /** The person or their assistant wrote the parts. */
  #written = false;
  readonly #talk: Talk;
  /** Where the project of this request is missing from the list. Undefined until somebody looked. */
  #missingAt: string | null | undefined;

  constructor(ctx: Context) {
    this.#ctx = ctx;
    this.#talk = new Talk(ctx, 'ask');
  }

  /** One that is written already. The person reads and changes it here like their own. */
  open(request: IssueRequest): void {
    this.#request = request;
    this.#number++;
    this.#written = true;
    this.#missingAt = undefined;
  }

  async stop(why: string): Promise<void> {
    await this.#talk.stop(why);
  }

  async show(view: string, place: Place, notice: string[]): Promise<Shell | null> {
    if (view !== 'ask') return null;
    const shown = this.#talk.show(place, notice);
    if (shown) return shown;
    const request = this.#request;
    if (!request) return this.#startView(place, notice);
    if (this.#missingAt === undefined && this.#written && request.missing.length === 0)
      this.#missingAt = request.mustBeListed ? await whereToList(this.#ctx, request.repo) : null;
    return this.#draftView(place, notice, request);
  }

  #startView(place: Place, notice: string[]): Shell {
    const here = projectHere(this.#ctx);
    return shell(place, TITLE, notice, [
      html`<section><p>Say what you want in your project, such as a new feature. The result is an issue, which is a page on GitHub that describes one problem or wish. Nothing appears there before you create it yourself in GitHub's own form.</p>${form(
        place,
        'ask-start',
        html`<label class="field">Your project on GitHub<input name="repository" required placeholder="owner/name" autocomplete="off" value="${here ? `${here.owner}/${here.name}` : ''}"></label>
<label class="field">What do you want? One sentence is enough.<textarea name="sentence" rows="3" required maxlength="2000"></textarea></label>
${button('Continue. My AI writes it down, and I check it', 'way', 'ai')}${button('Continue. I write it myself', 'way', 'hand')}`,
      )}</section>`,
    ]);
  }

  #draftView(place: Place, notice: string[], request: IssueRequest): Shell {
    const { wish, missing, warnings, tooBig, parts, link, steps, body, kinds } = request;
    const ready = this.#written && missing.length === 0;
    const mine = { ...place, about: String(this.#number) };
    const field = (label: string, name: string, value: string, rows: number, hint = ''): Html =>
      html`<label class="field">${label}${hint ? html`<span class="hint"> ${hint}</span>` : null}<textarea name="${name}" rows="${rows}">${value}</textarea></label>`;
    return shell(place, ready ? 'Your request is ready' : 'Write it down', notice, [
      tooBig
        ? html`<section class="ask"><p>${tooBig}</p>${
            parts.length > 0
              ? html`<p>Asking for one part at a time brings you more, because each one can be checked.</p>`
              : null
          }</section>`
        : null,
      parts.length > 0
        ? html`<section><h2>${tooBig ? 'Ask for one part' : 'The other parts'}</h2>${form(
            mine,
            'ask-part',
            parts.map((part, index) => html`<p>${button(part.title, 'part', String(index))}</p>`),
          )}</section>`
        : null,
      ...(this.#written ? [...missing, ...warnings] : []).map(
        (line) => html`<section class="ask"><p>${linked(line, privateReports(request.repo))}</p></section>`,
      ),
      ready && this.#missingAt ? listingView(mine, 'ask-list', request.repo, this.#missingAt) : null,
      ready
        ? html`<section><h2>${wish.title}</h2><pre>${body}</pre>${
            link.paste ? html`<p>This is too long for a link. Copy the text above first.</p>` : null
          }<p><strong>${outside(link.url, link.paste ? "Open GitHub's form" : "Open GitHub's form with this text")}</strong></p><p>What you do there:</p><ol>${steps.map((step) => html`<li>${linked(step, labelsPage(request.repo))}</li>`)}</ol><p>${ASK_LOOK}</p>${form(mine, 'ask-look', button('Look now'))}${
            this.#ctx.deps.own
              ? html`<p>Or without an issue and without anybody else, now and on this computer:</p>${letOwnAi(place, request.repo, asSentence(request))}`
              : null
          }</section>`
        : null,
      html`<section>${ready ? html`<h2>Change it</h2>` : null}${form(
        mine,
        'ask-edit',
        html`<label class="field">Title<input name="title" required maxlength="256" autocomplete="off" value="${wish.title}"></label>
${field('What do you want?', 'what', wish.what, 4)}
${this.#written ? field('Why do you want it?', 'why', wish.why, 2, 'You can leave it empty.') : null}
${field('What must be true at the end?', 'criteria', wish.criteria.join('\n'), 5, 'One statement in each line, such as: The list can be sorted by date. Somebody checks each one.')}
${kinds.length === 1 && kinds[0]!.value === wish.kind ? html`<input type="hidden" name="kind" value="${wish.kind}">` : html`<fieldset><legend>What is it about?</legend>${kinds.map(({ value, label }) => radio('kind', value, label, wish.kind === value))}</fieldset>`}
${button(ready ? 'Use my changes' : 'Continue')}`,
      )}</section>`,
      form(place, 'ask-again', button('Start again')),
    ]);
  }

  async press(view: string, fields: Fields, notice: string[]): Promise<string> {
    if (await this.#talk.press(view, fields, notice)) return 'ask';
    if (view === 'ask-again') {
      this.#request = null;
      this.#written = false;
      return 'ask';
    }
    if (view === 'ask-start') {
      const request = await IssueRequest.begin(
        repoArgument(fields.text('repository') || undefined),
        projectFolder(this.#ctx.deps.cwd, undefined),
      );
      request.start(fields.text('sentence'));
      this.#request = request;
      this.#number++;
      this.#written = false;
      this.#missingAt = undefined;
      if (request.note) notice.push(request.note);
      if (fields.text('way') === 'ai') await this.#write(request, notice);
      return 'ask';
    }
    const request = this.#request;
    if (ABOUT_ONE.includes(view) && (!request || fields.get('for') !== String(this.#number)))
      throw new CliError(EXIT.usage, 'That button was for another request. Nothing was changed.');
    if (!request) return 'ask';
    if (view === 'ask-list' && this.#missingAt) {
      notice.push(listed(await register(this.#ctx, request.repo, this.#missingAt)));
      this.#missingAt = null;
    }
    if (view === 'ask-look') {
      notice.push(...(await lookAtNew(this.#ctx, request.repo, request.wish.title)).lines);
    }
    if (view === 'ask-part') {
      request.use(Number(fields.text('part') || -1));
      this.#number++;
    }
    if (view === 'ask-edit') {
      const kind = fields.text('kind');
      if (!isKind(kind)) throw new CliError(EXIT.usage, 'Please say what it is about. Nothing was changed.');
      this.#written = true;
      const criteria = fields.text('criteria').split('\n');
      request.edit({
        title: fields.text('title'),
        what: fields.text('what'),
        why: fields.text('why'),
        criteria,
        kind,
      });
    }
    return 'ask';
  }

  #write(request: IssueRequest, notice: string[]): Promise<void> {
    const byHand = 'You can write it yourself.';
    return this.#talk.startAssistant(
      notice,
      {
        which: 'Which one should write it down?',
        done: 'Your AI wrote it down. Read it before you use it.',
        without: byHand,
        none: byHand,
      },
      async (person, adapter) => {
        const outcome = await request.askAssistant(person, adapter);
        this.#written = outcome === 'suggested';
        return outcome;
      },
    );
  }
}
