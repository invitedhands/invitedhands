import { CliError, EXIT } from '../errors.ts';
import type { Fields } from './fields.ts';
import { type Html, html } from './html.ts';

/** A month and a year, with nothing chosen beforehand, because it is a promise. */

const NAMES = Array.from({ length: 12 }, (_, month) =>
  new Date(Date.UTC(2026, month)).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }),
);

export interface Month {
  month: number;
  year: number;
}

/** `typed`: what the person had chosen, when the form is shown again. */
export function monthFields(now: number, typed: Fields | null = null): Html {
  const [month, year] = [typed?.get('month'), typed?.get('year')];
  const first = new Date(now).getFullYear();
  return html`<label class="field">Month<select name="month"><option value="">Choose one</option>${NAMES.map((name, index) => html`<option value="${index + 1}"${String(index + 1) === month ? html` selected` : null}>${name}</option>`)}</select></label><label class="field">Year<input type="number" name="year" min="${first}" max="${first + 30}" value="${year ?? ''}"></label>`;
}

export function monthFrom(fields: Fields): Month {
  const [month, year] = [fields.get('month') ?? '', fields.get('year') ?? ''];
  if (/^(?:[1-9]|1[0-2])$/.test(month) && /^\d{4}$/.test(year))
    return { month: Number(month), year: Number(year) };
  throw new CliError(EXIT.usage, 'Please choose a month and a year. Nothing was saved.');
}
