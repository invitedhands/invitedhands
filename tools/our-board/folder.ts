import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type DeviceKey, generateKey } from '@invitedhands/protocol';
import { z } from 'zod';
import {
  PLACES_FOR_DATA,
  type PlaceForData,
  publicRecord,
  requireOrigin,
} from '../../packages/board/src/config.ts';
import { readKeyFile } from '../../packages/board/src/node.ts';
import { Problem } from '../publisher/world.ts';
import { nameOf } from './configuration.ts';

/**
 * The folder of one board: its address and the key of whoever may stop it. The key with which the board signs is not in
 * it. It is made when the board is put up, and only Cloudflare has it, where nobody can read it again. So nobody who
 * has this folder can sign as the board. A copy would be of no use anyway: a board that begins again needs a new key,
 * because the public record allows one key only one line a day.
 */

const BoardFileSchema = z.strictObject({
  address: z.string(),
  /** Otherwise it is for trying: nobody proves an account, and no pull request ever opens. */
  real: z.boolean(),
  /** The project at GitHub with the public record, as `owner/name`. Empty means none. */
  record: z.string(),
  /** Where Cloudflare keeps its database. It cannot move later. */
  data_in: z.enum(PLACES_FOR_DATA),
  /** Null until somebody tries to put it up. Programs that work with this board have to know it. */
  board_key: z.string().nullable(),
  is_up: z.boolean(),
});
export type BoardFile = z.infer<typeof BoardFileSchema>;

const FILE = 'board.json';
const OPERATOR = 'operator.key.json';
const PRIVATE = { mode: 0o600 };

const realPath = (file: string): string =>
  existsSync(file) ? realpathSync(file) : path.join(realPath(path.dirname(file)), path.basename(file));

export async function makeFolder(
  root: string,
  folder: string,
  address: string,
  real: boolean,
  data_in: PlaceForData,
): Promise<BoardFile> {
  const inside = path.relative(realPath(root), realPath(folder));
  // A folder inside of the project may have a name that begins with two dots.
  const outside = inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside);
  if (!outside)
    throw new Problem(
      `${folder} is in the project, and the project is public. A key goes into this folder, so name one outside, such as ../my-board.`,
    );
  if (existsSync(folder) && readdirSync(folder).length > 0)
    throw new Problem(
      `${folder} exists already and is not empty. Name a new folder: each board has its own.`,
    );
  const board: BoardFile = {
    address: addressFrom(address, real),
    real,
    record: '',
    data_in,
    board_key: null,
    is_up: false,
  };
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const { exported } = await generateKey();
  writeFileSync(path.join(folder, OPERATOR), `${JSON.stringify(exported, null, 2)}\n`, {
    ...PRIVATE,
    flag: 'wx',
  });
  writeBoard(folder, board);
  return board;
}

/** People copy what Cloudflare shows them, which is `somebody.workers.dev`, or type an address of their own. */
export function addressFrom(typed: string, real: boolean): string {
  const host = typed
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '');
  const [, theirs] = /^(?:[a-z0-9-]+\.)?([a-z0-9-]+)\.workers\.dev$/.exec(host) ?? [];
  if (theirs) return `https://${nameOf(real)}.${theirs}.workers.dev`;
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(host))
    throw new Problem(
      `${typed} is no address for a board. It looks like name.workers.dev or board.example.org.`,
    );
  return requireOrigin(`https://${host}`);
}

export function readBoard(folder: string): BoardFile {
  try {
    const board = BoardFileSchema.parse(JSON.parse(readFileSync(path.join(folder, FILE), 'utf8')));
    requireOrigin(board.address);
    publicRecord(board.record);
    return board;
  } catch {
    throw new Problem(`${folder} is not the folder of a board. Make one: node tools/our-board.mjs new`);
  }
}

export function writeBoard(folder: string, board: BoardFile): void {
  writeFileSync(path.join(folder, FILE), `${JSON.stringify(board, null, 2)}\n`, PRIVATE);
}

export const operatorKey = (folder: string): Promise<DeviceKey> => readKeyFile(path.join(folder, OPERATOR));
