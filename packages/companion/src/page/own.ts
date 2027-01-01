import { type RepoRef, repoKey } from '@invitedhands/protocol';
import { projectHere } from '../commands/inbox.ts';
import { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import type { Person, Question } from '../flow/person.ts';
import { begin } from '../maintainer/own-begin.ts';
import { isOver, type OwnEntry, stateOf } from '../maintainer/own-store.ts';
import { stateLine } from '../maintainer/own-words.ts';
import { OwnWork } from '../maintainer/own-work.ts';
import { requestsIn } from '../maintainer/what-to-do.ts';
import { repoArgument } from '../repositories.ts';
import type { Place } from './app.ts';
import { knowsCallers } from './caller.ts';
import type { Fields } from './fields.ts';
import { type Html, html, prose, type Shell } from './html.ts';
import { DO_IT } from './own-buttons.ts';
import { Talk } from './talk.ts';
import { button, form, shell } from './views.ts';

/** Reading a change takes longer than answering a question. */
const READING_MS = 60 * 60 * 1000;

const anotherProject = (): CliError =>
  new CliError(EXIT.usage, 'That button was for another project. Nothing was changed.');

/** The same as the command `do`: what the person wants, one question before the start, and one for each change. */
export class OwnPage {
  readonly #ctx: Context;
  readonly #talk: Talk;
  #own: OwnWork | null = null;

  /** `byPerson`: the page was started by a command of the person and not by an assistant. */
  constructor(ctx: Context, byPerson: boolean) {
    // The login of `gh` is used only where it is certain who started the page and who is calling, as for large work.
    const { gh: _login, ...without } = ctx.deps;
    this.#ctx = byPerson && knowsCallers(ctx.deps.platform) ? ctx : new Context(without);
    this.#talk = new Talk(this.#ctx, 'do', READING_MS);
  }

  /** The page may stay open longer: an AI works, or a person reads. */
  get busy(): boolean {
    return this.#talk.running;
  }

  async stop(why: string): Promise<void> {
    await this.#talk.stop(why);
  }

  show(view: string, place: Place, notice: string[]): Shell | null {
    if (view !== 'do') return null;
    const shown = this.#talk.show(place, notice, ask);
    if (shown) return shown;
    return shell(place, DO_IT, notice, [
      this.#own && this.#listView(place, this.#own),
      this.#startView(place),
    ]);
  }

  #startView(place: Place): Html {
    const here = this.#own?.repository ?? projectHere(this.#ctx);
    return html`<section><p>Your AI writes a change on this computer and reads it with fresh eyes. You read it, and after your yes it becomes a pull request in your own project. There is no limit of ours, and nobody else checks the work.</p>${form(
      place,
      'do-start',
      html`<label class="field">Your project on GitHub<input name="repository" required placeholder="owner/name" autocomplete="off" value="${here ? `${here.owner}/${here.name}` : ''}"></label>
<label class="field">What should it do? The number of an issue, several numbers, or one sentence.<textarea name="what" rows="3" required maxlength="4000"></textarea></label>
${button('Continue. Nothing starts before one more question')}`,
    )}</section>`;
  }

  #listView(place: Place, own: OwnWork): Html | null {
    const jobs = own.store.jobs(own.repository).slice(0, 30);
    if (jobs.length === 0) return null;
    const waiting = own.store.waiting(own.repository);
    const look = (entry: OwnEntry): Html | null =>
      isOver(entry) || stateOf(entry) === 'goes_on' ? null : button('Look at it', 'id', entry.id);
    const mine = { ...place, about: repoKey(own.repository) };
    return html`<section><h2>${own.name}</h2>${form(
      mine,
      'do-look',
      html`<ul>${jobs.map((entry) => html`<li>${stateLine(entry)} ${look(entry)}</li>`)}</ul>`,
    )}${waiting.length > 0 ? form(mine, 'do-go', [button('Go on with what waits', 'then', 'on'), button('Throw away what waits', 'then', 'away')]) : null}</section>`;
  }

  async press(view: string, fields: Fields, notice: string[]): Promise<string> {
    if (view === 'do-start' && this.busy) notice.push('Your AI is working already. Nothing new was started.');
    if (await this.#talk.press(view, fields, notice)) return 'do';
    if (view === 'do-start') {
      const own = new OwnWork(this.#ctx, repoArgument(fields.text('repository') || undefined));
      const requests = requestsIn(fields.text('what'));
      this.#own = own;
      this.#start(async (person) => own.work(person, await begin(own, person, requests)));
    }
    if (view === 'do-look') {
      const own = this.#shown(fields);
      const id = fields.text('id');
      const entry = own.store.job(id);
      if (entry) {
        this.#same(own, entry.job.repository);
        this.#start((person) => own.look(person, id));
      }
    }
    if (view !== 'do-go') return 'do';
    const own = this.#shown(fields);
    const waiting = own.store.waiting(own.repository);
    if (fields.text('then') === 'away') for (const entry of waiting) own.store.drop(entry);
    if (fields.text('then') === 'on') this.#start((person) => own.work(person, waiting));
    return 'do';
  }

  /** The project of the list, if the button comes from that list. Another window can still show an older one. */
  #shown(fields: Fields): OwnWork {
    const own = this.#own;
    if (!own || fields.get('for') !== repoKey(own.repository)) throw anotherProject();
    return own;
  }

  #same(own: OwnWork, repository: RepoRef): void {
    if (repoKey(own.repository) !== repoKey(repository)) throw anotherProject();
  }

  #start(work: (person: Person) => Promise<unknown>): void {
    this.#talk.start(async (person) => {
      await work(person);
      return [];
    });
  }
}

/** A change keeps its form: its lines stand in front of everything else that is shown, one below the other. */
function lines(all: readonly string[]): Html[] {
  const shown: Html[] = [];
  let code: string[] = [];
  const end = (): void => {
    if (code.length > 0) shown.push(html`<pre>${code.join('\n')}</pre>`);
    code = [];
  };
  for (const line of all.flatMap((one) => one.split('\n'))) {
    // Lines of a change have one more sign in front, so none of them can look like the words of a reader.
    if (/^ {4}(?!\|)/.test(line)) code.push(line.slice(4));
    else {
      end();
      shown.push(...prose([line]));
    }
  }
  end();
  return shown;
}

const ask = (
  place: Place,
  notice: string[],
  id: string,
  { facts, ask: asked, choices, details }: Question,
  view: string,
): Shell =>
  shell(place, 'Your answer is needed', notice, [
    html`<section>${lines(facts)}${details ? html`<details><summary>${details.label}</summary>${lines([details.text])}</details>` : null}<p><strong>${asked}</strong></p>${form(
      place,
      view,
      choices.map(({ value, label }) => button(label, 'answer', value)),
      { question: id },
    )}</section>`,
  ]);
