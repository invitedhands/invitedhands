import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { BoardFile } from './folder.ts';

/** What Cloudflare gets told: `packages/board/wrangler.jsonc`, with what is only known about one board. */

/** Two names, so that a board for trying never leaves anything behind in the real one. */
export const nameOf = (real: boolean): string => `invitedhands-board${real ? '' : '-try'}`;
const SECRETS = ['BOARD_PRIVATE_KEY', 'GITHUB_TOKEN'] as const;

export function configurationFor(
  root: string,
  board: BoardFile,
  keys: { board: string; operator: string },
): Record<string, unknown> {
  const { $schema: _, ...base } = readBase(root);
  const { hostname } = new URL(board.address);
  return {
    ...base,
    name: nameOf(board.real),
    main: path.join(root, 'packages/board/src/worker.ts'),
    assets: { ...base.assets, directory: path.join(root, 'packages/web') },
    // Without them it would only answer that it is not ready. So it is not even put up.
    secrets: { required: SECRETS },
    vars: {
      ...base.vars,
      BOARD_ORIGIN: board.address,
      BOARD_PUBLIC_KEY: keys.board,
      BOARD_OPERATOR_KEY: keys.operator,
      BOARD_RECIPES: setupsIn(root).join(','),
      BOARD_SIMULATED: String(!board.real),
      BOARD_RECORD_REPOSITORY: board.record,
      ...(board.data_in === 'eu' ? {} : { BOARD_DATA_IN: board.data_in }),
    },
    ...(isFree(hostname) ? { workers_dev: true } : { routes: [{ pattern: hostname, custom_domain: true }] }),
  };
}

export const isFree = (hostname: string): boolean => hostname.endsWith('.workers.dev');

interface Base {
  $schema?: string;
  assets: Record<string, unknown>;
  vars: Record<string, string>;
}

/** Its comments all have lines of their own. */
function readBase(root: string): Base {
  const text = readFileSync(path.join(root, 'packages/board/wrangler.jsonc'), 'utf8');
  return JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as Base;
}

/** The digests of all standard setups of this version. Work done with any other setup does not count. */
const setupsIn = (root: string): string[] =>
  globSync('recipes/*/manifest.json', { cwd: root })
    .sort()
    .map(
      (file) =>
        `sha256:${createHash('sha256')
          .update(readFileSync(path.join(root, file)))
          .digest('hex')}`,
    );
