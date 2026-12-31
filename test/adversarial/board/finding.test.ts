import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RepoEntry } from '@invitedhands/protocol';
import { DAY, MINUTE, policyText, START, World } from '../../../packages/board/test/world.ts';
import { FOUND_PAGE, toFoundPage } from '../../../packages/github/src/find-projects.ts';

/** Somebody wants real projects not to be found by their label. GitHub and all projects are made up. */

/** `pages` full of labelled issues. On each page, one project is real, and 99 were made yesterday. */
async function search(pages: number): Promise<{ w: World; real: string[] }> {
  const w = await World.create({ find_projects: true });
  const real: string[] = [];
  for (let at = 0; at < pages * FOUND_PAGE; at++) {
    const isReal = at % FOUND_PAGE === 50;
    const ref = { owner: `${isReal ? 'real' : 'made-up'}-${at}`, name: 'r' };
    if (isReal) real.push(`${ref.owner}/r`);
    w.addRepo(ref, policyText());
    w.github.repo(ref).owner_since = START - (isReal ? 2000 * DAY : DAY);
    w.addIssue(1, { created_at: START - 30 * DAY + at * MINUTE }, ref);
  }
  return { w, real };
}
async function found(w: World): Promise<string[]> {
  const { body } = await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories');
  return body.repositories.map(({ owner, name }) => `${owner}/${name}`);
}
/** How many of the real ones nobody finds in half a day of scheduled runs. */
async function missedOf(pages: number): Promise<string> {
  const { w, real } = await search(pages);
  for (let run = 0; run < 144; run++) {
    w.now += 5 * MINUTE;
    await w.service.lookAround();
  }
  w.now += DAY / 24;
  const all = await found(w);
  return `${real.filter((name) => !all.includes(name)).length} of ${real.length}`;
}

test('every old project is found in half a day, however many pages there are', async () => {
  const missed = [];
  for (const pages of [4, 5]) missed.push(`${await missedOf(pages)}, ${pages} full pages`);
  assert.deepEqual(missed, ['0 of 4, 4 full pages', '0 of 5, 5 full pages']);
});

test('a page that GitHub does not show does not send the search back to its beginning', () => {
  // An organization can close its projects to our access. Then each of its issues is an empty place in the answer.
  const from = START - DAY;
  const page = { pageInfo: { hasNextPage: true }, nodes: Array.from({ length: FOUND_PAGE }, () => null) };
  const { next_from } = toFoundPage(page, from);
  assert.ok(next_from !== null && next_from > from, `it goes on at ${next_from}`);
});
