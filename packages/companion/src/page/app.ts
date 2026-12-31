import { BoardError } from '../client.ts';
import { checkLines, checkLink, knownTrust } from '../commands/check.ts';
import type { Context } from '../context.ts';
import { CliError } from '../errors.ts';
import { StateError } from '../state/files.ts';
import { stopLooking } from '../watch/here.ts';
import { CraPage, isCraView } from './cra.ts';
import { Fields } from './fields.ts';
import type { Shell } from './html.ts';
import { InboxPage, isInboxView } from './inbox.ts';
import type { OwnPage } from './own.ts';
import { isOwnView } from './own-buttons.ts';
import { isProjectView, ProjectPage } from './project.ts';
import { isRequestView, RequestPage } from './request.ts';
import { isSplitView, SplitPage } from './split.ts';
import { type Checking, check } from './views.ts';
import { isWatchView, WatchPage } from './watch.ts';

/**
 * What the page shows and what its buttons do. It is only for people with a project of their own: whoever helps others
 * uses their assistant or the commands. Everything arrives here only after the checks in `server.ts`.
 */

export interface Place {
  base: string;
  /** Hidden value of every form. */
  form: string;
  /** What the forms of this page are about, so that an older tab cannot change something else. */
  about?: string;
}

export class PageApp {
  readonly #ctx: Context;
  readonly #byPerson: boolean;
  readonly project: ProjectPage;
  readonly split: SplitPage;
  readonly #inbox: InboxPage;
  readonly #requests: RequestPage;
  readonly #cra: CraPage;
  readonly #watch: WatchPage;
  /** Null until somebody opens it. */
  own: OwnPage | null = null;
  #notice: string[] = [];
  #checking: Checking = { link: '', board: '', key: '' };

  constructor(ctx: Context, byPerson: boolean) {
    this.#ctx = ctx;
    this.#byPerson = byPerson;
    this.project = new ProjectPage(ctx, (folder, notice) =>
      this.#cra.press('cra-folder', new Fields({ folder }), notice),
    );
    this.split = new SplitPage(ctx, byPerson);
    this.#inbox = new InboxPage(ctx);
    this.#requests = new RequestPage(ctx);
    this.#cra = new CraPage(ctx, (request) => this.#requests.open(request));
    this.#watch = new WatchPage(ctx);
  }

  /** Loaded late, so that every command starts as fast as before. Null while it is switched off. */
  async #ownPage(view: string): Promise<OwnPage | null> {
    if (!this.#ctx.deps.own || !isOwnView(view)) return null;
    const { OwnPage } = await import('./own.ts');
    this.own ??= new OwnPage(this.#ctx, this.#byPerson);
    return this.own;
  }

  async stop(): Promise<void> {
    const why = 'the page was closed';
    const stopped = [this.project, this.#requests, this.split, this.own].map((page) => page?.stop(why));
    await Promise.all([...stopped, stopLooking(this.#ctx)]);
  }

  /** Null when there is no such page. */
  async show(address: string, place: Place): Promise<Shell | null> {
    const view = address || 'my-project';
    const notice = this.#notice;
    this.#notice = [];
    if (isProjectView(view)) return this.project.show(view, place, notice);
    if (isRequestView(view)) return this.#requests.show(view, place, notice);
    if (isSplitView(view)) return this.split.show(view, place, notice);
    if (isCraView(view)) return this.#cra.show(view, place, notice);
    if (isWatchView(view)) return this.#watch.show(view, place, notice);
    const own = await this.#ownPage(view);
    if (own) return own.show(view, place, notice);
    if (view === 'inbox-preview') {
      const shown = await this.#inbox.preview(place, notice).catch((error: unknown) => {
        const lines = explain(error);
        if (!lines) throw error;
        notice.push(...lines);
        return null;
      });
      if (shown) return shown;
    }
    if (view === 'inbox' || view === 'inbox-preview') return this.#showInbox(place, notice);
    if (view === 'check') return check(place, notice, await this.#knownBoard(), this.#checking);
    return null;
  }

  /** A list that cannot be read leaves the form, so that a wrong name can be corrected. */
  async #showInbox(place: Place, notice: string[]): Promise<Shell> {
    try {
      return await this.#inbox.show(place, notice);
    } catch (error) {
      const lines = explain(error);
      if (!lines) throw error;
      return this.#inbox.show(place, [...notice, ...lines], false);
    }
  }

  /** Null when the person has to name it, together with its key. */
  async #knownBoard(): Promise<string | null> {
    return (await knownTrust(this.#ctx))[0]?.board ?? null;
  }

  /** Returns the page to show next, or `close`. A problem is shown there and changes nothing else. */
  async act(view: string, fields: Fields): Promise<string> {
    try {
      return await this.#press(view, fields);
    } catch (error) {
      const lines = explain(error);
      if (!lines) throw error;
      this.#notice.push(...lines);
      if (isProjectView(view)) return this.project.back(view);
      if (isRequestView(view)) return 'ask';
      if (isSplitView(view)) return 'split';
      if (isCraView(view)) return 'cra';
      if (isWatchView(view)) return 'watch';
      if (isOwnView(view)) return 'do';
      if (isInboxView(view)) return 'inbox';
      return view === 'check' ? view : '';
    }
  }

  async #press(view: string, fields: Fields): Promise<string> {
    if (isProjectView(view)) return this.project.press(view, fields, this.#notice);
    if (isRequestView(view)) return this.#requests.press(view, fields, this.#notice);
    if (isSplitView(view)) return this.split.press(view, fields, this.#notice);
    if (isCraView(view)) return this.#cra.press(view, fields, this.#notice);
    if (isWatchView(view)) return this.#watch.press(view, fields, this.#notice);
    const own = await this.#ownPage(view);
    if (own) return own.press(view, fields, this.#notice);
    if (isInboxView(view)) return this.#inbox.press(view, fields, this.#notice);
    if (view === 'check') {
      const field = (name: string): string => (fields.get(name) ?? '').trim();
      this.#checking = { link: field('link'), board: field('board'), key: field('key') };
      this.#notice.push(...(await this.#check(this.#checking)));
      return 'check';
    }
    return view === 'close' ? 'close' : '';
  }

  async #check({ link, board, key }: Checking): Promise<string[]> {
    return checkLines(await checkLink(this.#ctx, link, board || null, key ? [key] : []));
  }
}

/** Null when the error is not one that a person can do something about. */
function explain(error: unknown): string[] | null {
  if (error instanceof CliError) return [error.message, ...error.words];
  return error instanceof BoardError || error instanceof StateError ? [error.message] : null;
}
