import { type GitHubReader, UpstreamError } from '@invitedhands/github';
import type { PublicIssuePort } from '@invitedhands/interop';
import {
  ApiError,
  type DeviceKey,
  type GateCheck,
  inertText,
  say,
  stopsChange,
} from '@invitedhands/protocol';
import type { z } from 'zod';
import { Projects } from '../consent.ts';
import { Limiters } from '../limiter.ts';
import { Memo } from '../memo.ts';
import type { Past } from '../older-state.ts';
import type { OwnVersions } from '../own-versions.ts';
import type { StorePort } from '../port.ts';
import { PullRequests } from '../pulls.ts';
import type { PublicRecord } from '../record.ts';
import { SlowPolicies } from '../slow-policies.ts';

/**
 * Everything that needs a signature check, GitHub or a key. It keeps no state that matters: facts are read first,
 * the store then commits only if the row it was asked about has not moved.
 */
export interface BoardConfig {
  /** The public address, exactly as clients sign it and as gist proofs name it. */
  origin: string;
  key: DeviceKey;
  /** Public half of the operator's own key. Null turns the operator route off. */
  operator_key: string | null;
  /** A simulated board accepts made-up identities and can never authorise a pull request. */
  simulated: boolean;
  webhook_secret: string | null;
  /** Digests of the published standard setups. Work done any other way does not count. */
  approved_recipes: readonly string[];
  /**
   * The changed files of a pull request may have this many KiB together, the larger version of each. Computing time
   * grows with it, and Cloudflare's free plan ends a request that needs too much. Left out, only GitHub's reader limits it.
   */
  max_pull_kib?: number;
  /** Where Cloudflare runs and stores the database, as it says itself. Null when it is bound to no place. */
  data_in?: string | null;
  /** Look for projects at GitHub by our label. Left out, only those take part that somebody registers. */
  find_projects?: boolean;
  /** Also when only this computer reaches the board. Such a board is for trying, and strangers never hear from it. */
  find_projects_locally?: boolean;
}

export interface ServiceOptions {
  config: BoardConfig;
  store: StorePort;
  reader: GitHubReader;
  /** Public issue lists of other platforms, to see whether somebody already works on an issue there. */
  lists: PublicIssuePort;
  now?: () => number;
  /** Told about failures that must not change an answer. Receives no request data. */
  onError?: (where: string, error: unknown) => void;
  /** Left out as long as nobody made the keys for our versions. Then nobody is asked, and there is nothing to give out. */
  versions?: OwnVersions | null;
  /** Older states of the database. Left out where it is a file on one's own computer. */
  past?: Past | null;
  /** Where the public record stands. Left out, there is none: no receipts and no lines. */
  record?: PublicRecord | null;
}

export interface SignedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: Uint8Array;
}

/** JSON that is already text. Patches pass through without being parsed and written again. */
export class RawJson {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

export function parse<T extends z.ZodType>(schema: T, body: unknown, hint = ''): z.output<T> {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  const where = issue.path.length > 0 ? ` at ${issue.path.join('.')}` : '';
  const detail = `${hint}It is not valid${where}: ${issue.message}`.slice(0, 300);
  throw new ApiError('bad_request', say('request_not_accepted'), detail);
}

export const failures = (checks: GateCheck[]): GateCheck[] => checks.filter(stopsChange);

/** Details can quote file names and labels, so they stay inert wherever the message is shown. */
export const describe = (checks: GateCheck[]): string =>
  failures(checks)
    .slice(0, 3)
    .map((check) => inertText(check.detail, 200))
    .join('; ');

/**
 * What every function in this folder gets first: the settings, GitHub and the store. It keeps nothing that has to last,
 * because another copy of the service can answer the next request.
 */
export class Board {
  readonly config: BoardConfig;
  readonly options: ServiceOptions;
  readonly store: StorePort;
  readonly projects: Projects;
  readonly pulls: PullRequests;
  readonly now: () => number;
  /** Issues that were not available a moment ago, for everybody or for one device. Saves reading GitHub again. */
  readonly unavailable = new Memo<number>();
  readonly keys = new Memo<string>();
  /** What counts requests by address, see `http.ts`. */
  readonly limiters = new Limiters();
  operatorId: string | null = null;

  constructor(options: ServiceOptions) {
    this.config = options.config;
    this.options = options;
    this.store = options.store;
    this.projects = new Projects(options.reader, options.lists, new SlowPolicies(options.store));
    this.now = options.now ?? Date.now;
    this.pulls = new PullRequests(options.reader, this.projects, options.config, this.now);
  }

  async quietly(where: string, run: () => Promise<unknown>): Promise<boolean> {
    try {
      await run();
      return true;
    } catch (error) {
      if (!(error instanceof UpstreamError)) this.options.onError?.(where, error);
      return false;
    }
  }
}
