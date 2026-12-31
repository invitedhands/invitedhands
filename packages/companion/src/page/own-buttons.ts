import { PRODUCT, type RepoRef } from '@invitedhands/protocol';
import type { Place } from './app.ts';
import { type Html, html } from './html.ts';
import { button, form } from './views.ts';

/** What other pages show of a maintainer's own AI. Its page is loaded only when somebody opens it. */

export const isOwnView = (view: string): boolean => /^do(?:-[a-z]+)?$/.test(view);
export const DO_IT = 'Let your own AI do it';

/** Next to an issue, or to a request that is written already. It starts nothing before one more question. */
export const letOwnAi = (place: Place, repo: RepoRef, what: string): Html =>
  form(place, 'do-start', button(DO_IT), { repository: `${repo.owner}/${repo.name}`, what });

/** From the list of what waits, where a maintainer looks first. */
export const toOwnAi = (place: Place): Html =>
  html`<p><a href="${place.base}do">${DO_IT}</a>: it works through your issues, and ${PRODUCT.name} asks nobody else.</p>`;
