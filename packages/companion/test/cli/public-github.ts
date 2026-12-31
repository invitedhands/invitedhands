import assert from 'node:assert/strict';
import { type Parents, publicGitHub, type Said } from '@invitedhands/github/fake-public';
import type { World } from './helpers.ts';

/** The network of a computer in these tests. GitHub answers as it does to everybody without a login. */

export { publicGitHub, type Said };

export type Copies = Map<string, { actions: boolean; created_at: string; parent: string }>;
export const AUTHOR = 'author';
const COPIES = new WeakMap<World, Copies>();
/** The copies in the account `author`, by their names. */
export function copiesOf(world: World): Copies {
  const known = COPIES.get(world) ?? new Map();
  COPIES.set(world, known);
  return known;
}
const parentsOf = (world: World): Parents => ({
  get: (name) =>
    name.startsWith(`${AUTHOR}/`) ? copiesOf(world).get(name.slice(AUTHOR.length + 1)) : undefined,
});

/** The board of this world, and GitHub without a login. */
export const withGitHub =
  (world: World): typeof fetch =>
  async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host !== 'api.github.com') return world.fetch(input, init);
    assert.ok(!new Headers(init?.headers).has('authorization'), 'nothing of a login is sent');
    const [status, body] = publicGitHub(world.github, url.pathname + url.search, {
      copies: parentsOf(world),
    });
    return Response.json(body, { status });
  };
