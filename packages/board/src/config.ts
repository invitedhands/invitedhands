import { PULL_CONTENT_BYTES, readRecordFile } from '@invitedhands/github';
import { DigestSchema, deviceIdOf } from '@invitedhands/protocol';
import type { PublicRecord } from './record.ts';
import type { BoardConfig } from './service/board.ts';

/**
 * The settings, with the same names on Node and on Cloudflare. What only one of the two has stands in its own file. A
 * wrong name or value stops the start, never a request later.
 */
const SHARED = [
  'BOARD_ORIGIN',
  'BOARD_OPERATOR_KEY',
  'BOARD_RECIPES',
  'BOARD_SIMULATED',
  'BOARD_FIND_PROJECTS',
  'BOARD_FIND_PROJECTS_LOCALLY',
  'BOARD_MAX_PULL_REQUEST_KIB',
  'BOARD_RECORD_REPOSITORY',
];

export interface Settings {
  BOARD_ORIGIN?: string;
  BOARD_OPERATOR_KEY?: string;
  BOARD_RECIPES?: string;
  BOARD_SIMULATED?: string;
  BOARD_FIND_PROJECTS?: string;
  BOARD_FIND_PROJECTS_LOCALLY?: string;
  BOARD_MAX_PULL_REQUEST_KIB?: string;
  BOARD_RECORD_REPOSITORY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
}

/** `own`: the names that only this entry point has. */
export async function settingsFrom(
  env: Settings,
  own: readonly string[],
): Promise<Omit<BoardConfig, 'key' | 'origin'>> {
  const known = [...SHARED, ...own];
  const slip = Object.keys(env).find((name) => name.startsWith('BOARD_') && !known.includes(name));
  if (slip) throw new Error(`${slip} is no setting of the board. See packages/board/README.md.`);
  const operator = env.BOARD_OPERATOR_KEY || null;
  if (operator) await deviceIdOf(operator);
  return {
    operator_key: operator,
    simulated: isOn(env, 'BOARD_SIMULATED'),
    webhook_secret: env.GITHUB_WEBHOOK_SECRET || null,
    approved_recipes: parseRecipes(env.BOARD_RECIPES ?? ''),
    max_pull_kib: parsePullLimit(env.BOARD_MAX_PULL_REQUEST_KIB ?? ''),
    find_projects: isOn(env, 'BOARD_FIND_PROJECTS'),
    find_projects_locally: isOn(env, 'BOARD_FIND_PROJECTS_LOCALLY'),
  };
}

/** Anything else is a slip. A board that is meant to be a simulated one must not become a real one by it. */
function isOn(
  env: Settings,
  name: 'BOARD_SIMULATED' | 'BOARD_FIND_PROJECTS' | 'BOARD_FIND_PROJECTS_LOCALLY',
): boolean {
  const value = env[name] ?? '';
  if (!['', 'true', 'false'].includes(value)) throw new Error(`${name} has to be true or false`);
  return value === 'true';
}

/** A board that nobody outside of this computer can reach. */
export const isLocal = (origin: string): boolean =>
  ['127.0.0.1', '[::1]', 'localhost'].includes(new URL(origin).hostname);

/** Where Cloudflare may run and store the database. */
export const PLACES_FOR_DATA = ['eu', 'us', 'anywhere'] as const;
export type PlaceForData = (typeof PLACES_FOR_DATA)[number];
interface Place<N> {
  jurisdiction(name: string): N;
}

/**
 * The databases of this place. In another place the same name is another database, so whoever changes the setting later
 * begins again with an empty one. A board on this computer has its data here, and the runtime for that knows no places.
 */
export function inPlace<N extends Place<N>>(all: N, origin: string, setting: string | undefined): N {
  const place = PLACES_FOR_DATA.find((name) => name === (setting || 'eu'));
  if (!place) throw new Error(`BOARD_DATA_IN has to be one of ${PLACES_FOR_DATA.join(', ')}`);
  if (place === 'anywhere' || isLocal(origin)) return all;
  try {
    return all.jurisdiction(place);
  } catch (error) {
    throw new PlaceRefused(`Cloudflare does not keep the data in "${place}" for this account: ${error}`);
  }
}

/** The answer of the board then. `tools/our-board` knows it by this text. */
export class PlaceRefused extends Error {
  static readonly ANSWER = 'This board cannot keep its data in the place that it is set to.';
}

export function requireOrigin(text: string): string {
  const url = new URL(text);
  if (url.origin !== text.replace(/\/$/, ''))
    throw new Error('the origin must be an address without a path, such as https://board.example');
  if (url.protocol !== 'https:' && !(isLocal(text) && url.protocol === 'http:'))
    throw new Error('the origin must start with https:// unless it is this computer');
  return url.origin;
}

/** The reader downloads both versions of each file, and never more than this. */
export const LARGEST_PULL_KIB = PULL_CONTENT_BYTES / 2 / 1024;

/** The largest pull request this server reads. Empty means no limit of its own. */
export function parsePullLimit(text: string): number {
  const kib = text === '' ? LARGEST_PULL_KIB : Number(text);
  if (!Number.isInteger(kib) || kib < 1 || kib > LARGEST_PULL_KIB)
    throw new Error(`the size limit for pull requests must be a whole number from 1 to ${LARGEST_PULL_KIB}`);
  return kib;
}

/** The project at GitHub that publishes the lines, as `owner/name`. Empty means that there is no public record. */
export function publicRecord(text: string): PublicRecord | null {
  if (text === '') return null;
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(text))
    throw new Error('the project of the public record must be written as owner/name');
  return { read: (file) => readRecordFile(text, file) };
}

/** Digests separated by commas or spaces. */
export function parseRecipes(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .filter((part) => part !== '')
    .map((part) => DigestSchema.parse(part));
}
