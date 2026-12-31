import type { RepoRef } from '@invitedhands/protocol';
import { removeEntry, watchByItself, watchOnlyWhenAsked } from '../background/switch.ts';
import { Timer } from '../background/timer.ts';
import type { Context } from '../context.ts';
import { repositoryOf } from '../discovery/scan.ts';
import { projectFolder } from '../maintainer/project.ts';
import { nameInRow, repoArgument } from '../repositories.ts';
import { StateError } from '../state/files.ts';
import { isOn, lookMeanwhile, looksByItself, shownHere, watchStore } from '../watch/here.ts';
import { type Item, idOf, itemsOf, packagesText, stepsFor, toAvoid } from '../watch/lines.ts';
import { noteIfHere } from '../watch/mine.ts';
import type { Shown } from '../watch/show.ts';
import { isTimerFree, TIMER_LOOKS } from '../watch/talk.ts';
import type { Place } from './app.ts';
import type { Fields } from './fields.ts';
import { coded, type Html, html, prose, type Shell } from './html.ts';
import { button, form, outside, shell } from './views.ts';

/** The watch for a maintainer: what looked unusual in their own projects, "Was this you?", and what to do if not. */

export const isWatchView = (view: string): boolean =>
  ['watch', 'watch-answer', 'watch-add', 'watch-end', 'watch-timer', 'emergency'].includes(view);

const mineOf = (ctx: Context): Shown[] => shownHere(ctx).filter(({ maintainer }) => maintainer);

const TITLE = 'What looked unusual';
const emergencyLink = ({ base }: Place): Html =>
  html`<a href="${base}emergency">Somebody else has my account. What now?</a>`;

const REFRESH_S = 5;

export class WatchPage {
  readonly #ctx: Context;
  /** What the steps are about, after somebody said that it was not them. */
  #taken: Item | null = null;

  constructor(ctx: Context) {
    this.#ctx = ctx;
  }

  show(view: string, place: Place, notice: string[]): Shell | null {
    if (!isOn(this.#ctx)) return null;
    if (view === 'emergency') return this.#steps(place, notice);
    try {
      return this.#list(place, notice);
    } catch (error) {
      if (!(error instanceof StateError)) throw error;
      return shell(place, TITLE, [...notice, error.message], [html`<p>${emergencyLink(place)}</p>`]);
    }
  }

  #list(place: Place, notice: string[]): Shell {
    const looks = lookMeanwhile(this.#ctx);
    const mine = mineOf(this.#ctx);
    const page = shell(place, TITLE, notice, [
      looks
        ? html`<section role="status"><p>This computer looks at GitHub and npm now. That can take some minutes, and this page updates by itself.</p></section>`
        : null,
      ...mine.map((one) => projectView(place, one)),
      // Typing into a page that loads again by itself would not work.
      looks ? null : this.#addView(place, mine.length === 0),
      looks || mine.length === 0 ? null : this.#timerView(place),
      html`<p>${emergencyLink(place)}</p>`,
    ]);
    return looks ? { ...page, refresh: { seconds: REFRESH_S, to: `${place.base}watch` } } : page;
  }

  #addView(place: Place, isFirst: boolean): Html {
    const here = repositoryOf(projectFolder(this.#ctx.deps.cwd, undefined));
    const name = isFirst && here ? `${here.owner}/${here.name}` : '';
    return html`<section>${isFirst ? html`<p>This computer can look at the new versions of your packages at npm, and warn you when one looks unusual, because somebody may have taken over your account. It uses public data and no AI.</p>` : null}${form(place, 'watch-add', html`<label class="field">${isFirst ? 'Your project on GitHub' : 'Another project of yours'}<input name="repository" required placeholder="owner/name" autocomplete="off" value="${name}"></label>${button('Watch it')}`)}</section>`;
  }

  /** A yes of its own, which has nothing to do with jobs. */
  #timerView(place: Place): Html | null {
    if (!isTimerFree(this.#ctx)) return null;
    if (looksByItself(this.#ctx))
      return html`<section><p>This computer looks once an hour by itself.</p>${form(place, 'watch-timer', button('Look only when I come here', 'answer', 'no'))}</section>`;
    const { where } = new Timer(this.#ctx);
    return html`<section><p>This computer looks when you come here. It can also do that by itself. ${TIMER_LOOKS}</p>${form(place, 'watch-timer', button('Look once an hour by itself', 'answer', 'yes'))}<p class="hint">Adds one entry to ${where}. It goes away when you watch nothing any more, or when you take this back.</p></section>`;
  }

  #steps(place: Place, notice: string[]): Shell {
    const mine = this.#taken ? [] : this.#onlyMine();
    const repo = (this.#taken ?? mine[0])?.project ?? null;
    const steps = stepsFor(this.#ctx, repo, this.#taken);
    return shell(place, 'Somebody else has my account', notice, [
      html`<p>Do this now, in this order. Better on another device, because this one may show you something false.</p>`,
      ...steps.map(
        ({ title, lines, commands, links }, index) =>
          html`<section><h2>${`${index + 1}. ${title}`}</h2>${lines.map((line) => html`<p>${coded(line)}</p>`)}${commands.length > 0 ? html`<pre>${commands.join('\n')}</pre>` : null}${links.length > 0 ? html`<ul>${links.map(({ label, address }) => html`<li>${outside(address, label)}</li>`)}</ul>` : null}</section>`,
      ),
    ]);
  }

  /** The only project of the person, so that the links lead to it. Empty when nobody can know which one it is. */
  #onlyMine(): Shown[] {
    try {
      const mine = mineOf(this.#ctx);
      return mine.length === 1 ? mine : [];
    } catch {
      // The steps matter more than the names in them.
      return [];
    }
  }

  async press(view: string, fields: Fields, notice: string[]): Promise<string> {
    if (!isOn(this.#ctx)) return '';
    const store = watchStore(this.#ctx);
    if (view === 'watch-add') {
      const repo = repoArgument(fields.get('repository') ?? undefined);
      store.maintain(repo);
      store.choose(repo);
      return 'watch';
    }
    if (view === 'watch-timer') {
      if (fields.get('answer') === 'no') await watchOnlyWhenAsked(this.#ctx);
      else if (fields.get('answer') === 'yes' && isTimerFree(this.#ctx)) {
        const problem = await watchByItself(this.#ctx, 'open');
        if (problem) notice.push(`This computer cannot look by itself. ${problem}`);
      }
      return 'watch';
    }
    const about = mineOf(this.#ctx).find(({ project }) => nameOf(project) === fields.get('repository'));
    if (!about) return 'watch';
    const { project } = about;
    if (view === 'watch-end') {
      store.leave(project);
      await removeEntry(this.#ctx);
      notice.push(`${nameInRow(project)} is not watched for you any more.`);
      return 'watch';
    }
    // Only what is on the screen now can be answered.
    const item = itemsOf([about]).find((one) => idOf(one) === fields.get('about'));
    const answer = fields.get('answer');
    if (!item || (answer !== 'yes' && answer !== 'no')) return 'watch';
    if (item.kind === 'go_on') store.goOn(project, answer === 'yes');
    else if (item.ask && answer === 'no') {
      this.#taken = item;
      return 'emergency';
    } else if (item.version && item.ask) {
      store.thatWasMe(project, item.version);
      notice.push(...toAvoid(item));
    } else if (item.ask)
      notice.push('Good. The notice stays until its time is over, so that nobody can hide it.');
    return 'watch';
  }
}

const nameOf = ({ owner, name }: RepoRef): string => `${owner}/${name}`;

function projectView(place: Place, shown: Shown): Html {
  const { project, state } = shown;
  const items = itemsOf([shown]);
  const packages = packagesText(shown);
  const quiet = state === 'on' && items.length === 0;
  return html`<section><h2>${nameOf(project)}</h2>${items.map((item) => itemView(place, project, item))}${quiet ? html`<p>Nothing unusual in the last seven days.</p>` : null}${packages ? html`<p class="hint">${packages.flatMap((line) => [...coded(line), ' '])}</p>` : null}${form(place, 'watch-end', button('This is not my project any more'), { repository: nameOf(project) })}</section>`;
}

function itemView(place: Place, project: RepoRef, item: Item): Html {
  const { kind, warns, lines, link, ask } = item;
  const [first, ...rest] = lines;
  const answers =
    ask || kind === 'go_on'
      ? form(
          place,
          'watch-answer',
          [
            ask ? html`<p><strong>Was this you?</strong> If not, every hour counts.</p>` : html``,
            button(ask ? 'Yes, that was me' : 'Yes, go on', 'answer', 'yes'),
            button('No', 'answer', 'no'),
          ],
          { repository: nameOf(project), about: idOf(item) },
        )
      : null;
  return html`<div class="${warns ? 'item open' : 'item'}"><p>${warns ? html`<strong>${coded(first ?? '')}</strong>` : coded(first ?? '')}</p>${rest.map((line) => html`<p>${coded(line)}</p>`)}${link ? html`<p>${outside(link, 'Look at it')}</p>` : null}${answers}</div>`;
}

/** Above the list of what waits for a maintainer. Null while the watch is switched off. */
export function watchNote(ctx: Context, place: Place, repo: RepoRef | null): Html | null {
  if (!isOn(ctx)) return null;
  const more = html`<a href="${place.base}watch">What looked unusual in new versions</a>`;
  try {
    noteIfHere(ctx, repo);
    lookMeanwhile(ctx);
    const warnings = itemsOf(mineOf(ctx)).filter(({ warns }) => warns);
    if (warnings.length === 0) return html`<p class="hint">${more}</p>`;
    return html`<section class="ask">${warnings.map(({ lines }) => html`<p><strong>${coded(lines[0] ?? '')}</strong></p>`)}<p><a href="${place.base}watch">Read it, and say whether it was you</a></p></section>`;
  } catch (error) {
    if (!(error instanceof StateError)) throw error;
    return html`<section class="ask">${prose([error.message])}</section>`;
  }
}
