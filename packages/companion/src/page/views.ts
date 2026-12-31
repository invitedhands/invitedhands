import type { Question } from '../flow/person.ts';
import type { Choice } from '../terminal.ts';
import type { Place } from './app.ts';
import { type Html, html, prose, type Shell } from './html.ts';

/** What each page looks like. Plain forms and buttons, so everything works without a script and with a keyboard. */

const REFRESH_S = 3;

export const form = (
  place: Place,
  to: string,
  inside: Html | Html[],
  hidden: Record<string, string> = {},
): Html =>
  html`<form method="post" action="${place.base}${to}"><input type="hidden" name="form" value="${place.form}">${Object.entries({ ...(place.about === undefined ? {} : { for: place.about }), ...hidden }).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}${inside}</form>`;
export const button = (label: string, name = '', value = ''): Html =>
  name ? html`<button name="${name}" value="${value}">${label}</button>` : html`<button>${label}</button>`;
/**
 * One of our sentences, in which only the address that this program built can be clicked. A sentence can also name a label
 * or a title, and nothing that somebody else wrote may become a link.
 */
export const linked = (text: string, address: string | null): (Html | string)[] =>
  address === null || !text.includes(address)
    ? [text]
    : text
        .split(address)
        .flatMap((part, index) => (index === 0 ? [part] : [outside(address, address), part]));
/** A link that leaves this page. It tells the other side nothing about where it came from. */
export const outside = (address: string, label: string): Html =>
  html`<a href="${address}" target="_blank" rel="noopener noreferrer">${label}</a>`;
const buttons = (choices: Choice<string>[]): Html[] =>
  choices.map((choice) => button(choice.label, 'answer', choice.value));
const noticeBox = (lines: string[]): Html | null =>
  lines.length === 0 ? null : html`<section class="notice" role="status">${prose(lines)}</section>`;

export const shell = (place: Place, title: string, notice: string[], body: (Html | null)[]): Shell => ({
  title,
  base: place.base,
  body: html`${[noticeBox(notice), ...body]}${form(place, 'close', button('Close this page'))}`,
});

export const folderForm = (place: Place, to: string, cwd: string): Html =>
  form(
    place,
    to,
    html`<label class="field">Folder of your project on this computer<input name="folder" required value="${cwd}"></label>${button('Continue')}`,
  );

export const radio = (name: string, value: string, label: string, checked: boolean): Html =>
  html`<label class="choice"><input type="radio" name="${name}" value="${value}" required${checked ? html` checked` : null}> ${label}</label>`;

// ---------------------------------------------------------------- questions and work that goes on

export function question(place: Place, notice: string[], id: string, asked: Question, to: string): Shell {
  const { facts, brief, link, ask, choices, details } = asked;
  return shell(place, 'Your answer is needed', notice, [
    html`<section>${prose(brief ?? facts)}${
      brief ? html`<details><summary>All details and limits</summary>${prose(facts)}</details>` : null
    }${link ? html`<p>${outside(link.address, link.label)}</p>` : null}${details ? html`<details><summary>${details.label}</summary><pre>${details.text}</pre></details>` : null}<p><strong>${ask}</strong></p>${form(place, to, buttons(choices), { question: id })}</section>`,
  ]);
}

export function working(
  place: Place,
  notice: string[],
  said: string[],
  { stop, stay }: { stop: string; stay: string },
): Shell {
  return {
    ...shell(place, 'Working', notice, [
      html`<section role="status">${prose(said.slice(-30))}<p class="hint">This page updates by itself. Keep it open.</p>${form(place, stop, button('Stop'))}</section>`,
    ]),
    refresh: { seconds: REFRESH_S, to: place.base + stay },
  };
}

// ---------------------------------------------------------------- checking a pull request

export interface Checking {
  link: string;
  board: string;
  key: string;
}

/** `typed` comes back after a check, because the next pull request usually has the same board. */
export function check(place: Place, notice: string[], board: string | null, typed: Checking): Shell {
  const trust = board
    ? html`<p class="hint">Asks the board at ${board}. That is the server that hands out the work and signs what was verified.</p>`
    : html`<label class="field">Address of the board<input name="board" type="url" required placeholder="https://" value="${typed.board}"></label>
<label class="field">Its public key<input name="key" required maxlength="44" autocomplete="off" value="${typed.key}"></label><p class="hint">The noticeboard hands out the work and signs what was verified. The people who run it publish both. Take them from a source you trust, never from the pull request.</p>`;
  return shell(place, 'Check a pull request', notice, [
    html`<section><p>Compares a pull request with what was verified, and shows what others found if a maintainer asked for a check. "Genuine" means unchanged since it was verified. "Checked" means nobody objected to exactly this commit. Neither means free of mistakes.</p>${form(
      place,
      'check',
      html`<label class="field">Link to the pull request<input name="link" type="url" required placeholder="https://github.com/owner/name/pull/123" value="${typed.link}"></label>${trust}${button('Check')}`,
    )}<p class="hint">Always start a check here, in the terminal or in the GitHub Action. A false pull request can link to a false checker.</p></section>`,
  ]);
}
