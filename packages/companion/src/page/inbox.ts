import { PRODUCT, type RepoRef, repoKey } from '@invitedhands/protocol';
import { projectHere } from '../commands/inbox.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { ANSWER_AGAIN } from '../maintainer/cra.ts';
import {
  CHECK_ONE,
  GROUPS,
  hasReport,
  INBOX_NOTE,
  type Inbox,
  isForNamed,
  LOOK,
  NAMED_CHECK,
  namedCheck,
  openNote,
  PRIVATE_NOTES,
  readInbox,
  SAID_BY,
} from '../maintainer/inbox.ts';
import { ADD, aboutListing, boardFor, listed, register } from '../maintainer/listing.ts';
import { FINISH, finishCommand } from '../maintainer/open-checks.ts';
import { lastLook, type OwnLook } from '../maintainer/own-look.ts';
import { ON_PAGE, previewLines, readPreview, theRealThing } from '../maintainer/preview.ts';
import { ANSWER, answerCommand, STEP_IN } from '../maintainer/went-back.ts';
import { repoArgument } from '../repositories.ts';
import type { Place } from './app.ts';
import { answerOld, oldView } from './cra.ts';
import type { Fields } from './fields.ts';
import { type Html, html, prose, type Shell } from './html.ts';
import { letOwnAi, toOwnAi } from './own-buttons.ts';
import { button, form, outside, shell } from './views.ts';
import { watchNote } from './watch.ts';

export const isInboxView = (view: string): boolean =>
  ['inbox', 'inbox-add', 'inbox-old', 'inbox-preview'].includes(view);

/** Which list a form belongs to, because another tab can still show the one of another project or board. */
const idOf = ({ repo, board }: { repo: RepoRef; board: string }): string => `${repoKey(repo)} ${board}`;

/** What waits for a maintainer, with links to GitHub. Merging and closing stay there. */
export class InboxPage {
  readonly #ctx: Context;
  #asked: { repo: RepoRef; board: string } | null = null;
  /** What this computer saw before the project was put on the list. That changes nothing at GitHub. */
  #before: { of: string; look: OwnLook } | null = null;
  /** The issue whose preview the person opened. */
  #reading: number | null = null;

  constructor(ctx: Context) {
    this.#ctx = ctx;
  }

  async show(place: Place, notice: string[], look = true): Promise<Shell> {
    const here = projectHere(this.#ctx);
    const known = await boardFor(this.#ctx, null);
    // Coming to this page is the question, when everything is known.
    if (!this.#asked && here && known && look) this.#asked = { repo: here, board: known };
    const asked = this.#asked;
    const before = asked && this.#before?.of === repoKey(asked.repo) ? this.#before.look : null;
    const inbox = asked && look ? await readInbox(this.#ctx, asked.repo, asked.board, before) : null;
    this.#before = null;
    const project = asked?.repo ?? here;
    const field = project ? `${project.owner}/${project.name}` : '';
    const bound: Place = asked ? { ...place, about: idOf(asked) } : place;
    return shell(place, 'What waits for me', notice, [
      watchNote(this.#ctx, place, asked?.repo ?? null),
      inbox && asked && listView(place, bound, inbox, this.#ctx.deps.own ? asked.repo : null),
      inbox && this.#ctx.deps.own ? html`<section>${toOwnAi(place)}</section>` : null,
      asked && oldView(this.#ctx, bound, 'inbox-old', asked.repo),
      asked && inbox?.to_register ? listingView(bound, 'inbox-add', asked.repo, asked.board) : null,
      html`<section>${inbox ? null : html`<p>One list: the pull requests that volunteers made or checked, and what you asked for and nobody can start on, with the reason. A pull request is a finished change that somebody offers you.</p>`}${form(
        place,
        'inbox',
        html`<label class="field">Your project on GitHub<input name="repository" required placeholder="owner/name" autocomplete="off" value="${field}"></label>${
          known
            ? null
            : html`<label class="field">Address of the board<input name="board" type="url" required placeholder="https://" value="${asked?.board ?? ''}"></label>`
        }${button(inbox ? 'Look again' : 'Show the list')}`,
      )}<p class="hint">${known ? null : `The noticeboard hands out the work.${this.#ctx.usualBoard ? '' : ' There is no public one yet, so somebody has to give you an address.'} `}Needs no account, and changes nothing on GitHub.</p></section>`,
    ]);
  }

  /** One finished change in full. Null when none was chosen, for example after a restart. */
  async preview(place: Place, notice: string[]): Promise<Shell | null> {
    if (!this.#asked || this.#reading === null) return null;
    const { repo, board } = this.#asked;
    const found = await readPreview(this.#ctx, repo, this.#reading, board);
    return shell(place, 'A preview', notice, [
      html`<section>${prose(previewLines(found, repo, ON_PAGE))}<p><a href="${place.base}inbox">Back to the list</a></p></section>`,
    ]);
  }

  async press(view: string, fields: Fields, notice: string[]): Promise<string> {
    // The first form names its project itself.
    if (view !== 'inbox' && this.#asked && fields.get('for') !== idOf(this.#asked))
      throw new CliError(EXIT.usage, 'That button was for another project. Nothing was changed.');
    if (view === 'inbox-old') {
      if (!this.#asked || answerOld(this.#ctx, this.#asked.repo, fields, notice)) return 'inbox';
      const here = projectHere(this.#ctx);
      if (here && repoKey(here) === repoKey(this.#asked.repo)) return 'cra';
      notice.push(ANSWER_AGAIN);
      return 'inbox';
    }
    if (view === 'inbox-add') {
      if (this.#asked) {
        const { repo, board } = this.#asked;
        notice.push(listed(await register(this.#ctx, repo, board)));
        const seen = lastLook(this.#ctx, repo);
        this.#before = seen && { of: repoKey(repo), look: seen };
      }
      return 'inbox';
    }
    if (view === 'inbox-preview') {
      const issue = Number(fields.get('issue'));
      this.#reading = Number.isSafeInteger(issue) && issue > 0 ? issue : null;
      return view;
    }
    const field = (name: string): string => (fields.get(name) ?? '').trim();
    const last = this.#asked;
    this.#asked = null;
    const board = await boardFor(this.#ctx, field('board') || null);
    const repo = repoArgument(field('repository') || undefined);
    // What was seen or opened belongs to the list that it came from.
    if (!last || last.board !== board || repoKey(last.repo) !== repoKey(repo)) {
      this.#before = null;
      this.#reading = null;
    }
    if (board) this.#asked = { repo, board };
    return 'inbox';
  }
}

/** The offer to add a project. The person sees where its name goes before they press. */
export const listingView = (place: Place, view: string, repo: RepoRef, board: string): Html =>
  html`<section class="ask">${aboutListing(repo, board).map((line) => html`<p>${line}</p>`)}${form(place, view, button(ADD))}</section>`;

/** `own`: the project, when the person's own AI can do an issue. */
function listView(place: Place, bound: Place, inbox: Inbox, own: RepoRef | null): Html {
  const isOpen = (name: string, link: string): boolean =>
    (name === 'needs_you' || name === 'waiting' || name === 'open') && link.includes('/issues/');

  return html`<section><p><strong>${inbox.summary}</strong></p>${inbox.limit ? html`<p>${inbox.limit}</p>` : null}${inbox.about_project.map((line) => html`<p>${line}</p>`)}</section>${inbox.goals.map(
    ({ text }) =>
      html`<section class="ask"><p>${text}</p><p>To read it, type this in a terminal:</p><pre>${PRODUCT.bin} inbox ${inbox.repository}</pre></section>`,
  )}${GROUPS.map(({ name, title }) =>
    inbox[name].length === 0
      ? null
      : html`<section><h2>${title}</h2><ul>${inbox[name].map(
          ({ number, link, title, text, reason, said_by, notes, box }) =>
            html`<li>${outside(link, `#${number}`)}, ${text}${title ? html`<br><q>${title}</q>` : null}${reason ? html`<br><span class="hint">${SAID_BY[said_by]}</span>${prose([`  | ${reason}`])}` : null}${notes.length > 0 ? html`<br><span class="hint">${LOOK}</span>${prose(notes.map((note) => `  | ${note}`))}` : null}${box ? html`<br><span class="hint">${box.heading}</span>${prose(box.lines.map((line) => `  | ${line}`))}` : null}${hasReport(name) ? form(place, 'check', button('Read the report'), { link, board: inbox.board }) : null}${name === 'preview' ? form(bound, 'inbox-preview', button('Read it', 'issue', String(number))) : null}${own && isOpen(name, link) ? letOwnAi(place, own, String(number)) : null}</li>`,
        )}</ul>${name === 'preview' ? html`<p>${theRealThing(ON_PAGE)}</p>` : null}${name === 'open' && openNote(inbox.open) ? html`<p>${openNote(inbox.open)}</p>` : null}${isForNamed(name) ? html`<p>${NAMED_CHECK}</p><pre>${namedCheck(name, inbox.repository)}</pre>` : null}${name === 'asks_you' ? html`<p>${ANSWER}</p><pre>${inbox[name].map(({ number }) => answerCommand(inbox.repository, number)).join('\n')}</pre>` : null}${name === 'went_back' ? html`<p>${STEP_IN}</p><pre>${answerCommand(inbox.repository, '<issue>')}</pre>` : null}${name === 'yours' ? html`<p>${FINISH}</p><pre>${inbox[name].map(({ number }) => finishCommand(inbox.repository, number)).join('\n')}</pre>` : null}</section>`,
  )}${inbox.more ? html`<p>There are more. These are the first ones.</p>` : null}${inbox.not_listed ? html`<p>${inbox.not_listed}</p>` : null}${
    GROUPS.some(({ name }) => inbox[name].length > 0) ? html`<p class="hint">${INBOX_NOTE}</p>` : null
  }<p class="hint">${CHECK_ONE} <a href="${place.base}check">Check a pull request</a></p><p class="hint">${PRIVATE_NOTES} This page does not show them. Type this in a terminal:</p><pre>${PRODUCT.bin} inbox ${inbox.repository}</pre>`;
}
