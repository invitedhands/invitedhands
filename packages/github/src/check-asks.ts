import {
  CommitSchema,
  type Evidence,
  EvidenceSchema,
  fromBase64,
  POLICY_PATH,
  type RecordRef,
  setAsideIn,
  type TaskEnvelope,
} from '@invitedhands/protocol';
import { isNewerCertificate, isNewerReport, PRODUCT } from '@invitedhands/protocol/certificate';
import { z } from 'zod';
import { CheckError } from './check-result.ts';
import { type Confirmation, confirmSigners, NewerForm } from './confirm.ts';
import { readCapped } from './http.ts';
import { authorKind } from './parts.ts';
import { findInRecord, type RecordPlace } from './record-line.ts';
import { settingsFiles, settingsOf } from './settings.ts';

/** Everything that a check of a pull request asks at GitHub and at the board, and the forms of the answers. */

export interface PullCheckOptions {
  board: string;
  /**
   * The board's public key, pinned by whoever runs the check. Never read from the pull request. Several are
   * accepted, so that a planned key change breaks neither old codes nor existing setups.
   */
  board_key: string | readonly string[];
  fetch?: typeof fetch;
  /** Without it, or for another board, nobody can look up the line of a public record that a commit names. */
  record?: RecordPlace | null | undefined;
  /** Optional read-only token; raises GitHub's limit of 60 anonymous requests an hour. */
  github_token?: string;
  /** Told the name of the branch that the pull request has now, by GitHub. */
  on_branch?: (name: string) => void;
}

const PullSchema = z.object({
  body: z.string().nullable(),
  /** Set by GitHub. */
  created_at: z.iso.datetime().optional(),
  user: z.object({ login: z.string(), id: z.int().optional(), type: z.string().optional() }).nullable(),
  draft: z.boolean().optional(),
  author_association: z.string().optional(),
  /** While it can still be merged, every proof has to be there. One that is closed can be opened again. */
  merged: z.boolean().optional(),
  /**
   * `sha` is a commit of the project's own branch that GitHub noted, and nobody can choose it. It does not follow the
   * branch, so the project can have other rules by now.
   */
  base: z.object({
    ref: z.string(),
    sha: CommitSchema,
    repo: z.object({ default_branch: z.string() }),
  }),
  head: z.object({ sha: CommitSchema, ref: z.string().optional() }),
});
export type Pull = z.infer<typeof PullSchema>;
/** Everything outside the signed part is only shown, or compared with the digest in that part. */
export const AnswerSchema = z.looseObject({
  certificate: z.object({
    payloadType: z.string(),
    payload: z.string(),
    signatures: z.array(z.object({ keyid: z.string(), sig: z.string() })),
  }),
});
/** Left out by nobody, but a file from another program gets no benefit of the doubt either. */
const FreshnessSchema = z.array(z.object({ id: z.string(), status: z.string(), detail: z.string() }));
/** Objections that count no more. The maintainer has to know of them where they decide. */
export const asideIn = (bundle: Record<string, unknown>): string[] => {
  const found = setAsideIn(FreshnessSchema.parse(bundle.freshness ?? []));
  return found === null ? [] : [found];
};
const TextSchema = z.object({ encoding: z.literal('base64'), content: z.string() });
const CompareSchema = z.object({
  total_commits: z.int(),
  merge_base_commit: z.object({ sha: z.string() }),
  commits: z.array(
    z.object({
      commit: z.object({
        message: z.string(),
        author: z.object({ name: z.string(), email: z.string() }).nullish(),
      }),
      // The accounts that GitHub knows by these addresses. Anybody can write any address into a commit.
      author: z.object({ id: z.int() }).nullish(),
      committer: z.object({ id: z.int() }).nullish(),
    }),
  ),
  files: z.array(
    z.object({
      filename: z.string(),
      status: z.string(),
      sha: z.string().nullable(),
      previous_filename: z.string().optional(),
    }),
  ),
});
export type Compared = z.infer<typeof CompareSchema>;
export type ComparedCommit = Compared['commits'][number];
const TreeSchema = z.object({
  truncated: z.boolean(),
  tree: z.array(
    z.object({ path: z.string(), mode: z.string(), type: z.string(), sha: z.string().optional() }),
  ),
});

export type Tree = z.infer<typeof TreeSchema>;
type Rules = ReadonlyMap<string, string | null>;

interface Answer {
  status: number;
  body: unknown;
}

export interface PullTarget {
  owner: string;
  name: string;
  number: number;
}

/** Where the demonstration runs. A real service is never at such an address. */
const isLoopback = (address: string): boolean =>
  ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname);

const RULES_CHANGED =
  'the project has other rules now than when this pull request was opened, and it follows the older ones';
const TOO_OLD = 'the evidence has a form that this version of the check does not know; try a newer one';

/** The board sent something signed, and it does not hold up. Unlike no answer at all, that is never passed over. */
export class InvalidAnswer extends CheckError {}

/** An answer of the board that this version does not understand is no proof of anything. */
export function evidenceIn(body: unknown): Evidence {
  const { success, data } = EvidenceSchema.safeParse(body);
  if (!success) throw new InvalidAnswer(TOO_OLD);
  return data;
}

const API = 'https://api.github.com';

/** The same address with and without a slash at its end. */
const withoutSlash = (address: string): string => {
  let end = address.length;
  while (end > 0 && address[end - 1] === '/') end -= 1;
  return address.slice(0, end);
};

/** For comparing two ways to write one address: scheme and host in small letters, no default port, no last slash. */
const comparable = (address: string): string => {
  try {
    return withoutSlash(new URL(address).href);
  } catch {
    return withoutSlash(address);
  }
};

export class CheckAsks {
  readonly target: PullTarget;
  private readonly options: PullCheckOptions;
  private readonly request: typeof fetch;
  private readonly repo: string;
  private readonly service: string;
  private readonly record: RecordPlace | null;
  /** The same file is often in two versions of the project, and GitHub counts requests. */
  private readonly texts = new Map<string, Promise<string | null>>();

  constructor(target: PullTarget, options: PullCheckOptions) {
    this.target = target;
    this.options = options;
    this.request = options.fetch ?? fetch;
    this.repo = `${API}/repos/${target.owner}/${target.name}`;
    this.service = withoutSlash(options.board);
    const { record } = options;
    this.record = record && comparable(record.board) === comparable(this.service) ? record : null;
  }

  private async get(
    address: string,
    github: boolean,
    { missing = [], anonymous = false }: { missing?: number[]; anonymous?: boolean } = {},
  ): Promise<Answer> {
    // Some runtimes refuse a `fetch` that is called as a method of something else.
    const { request } = this;
    let response: Response;
    try {
      response = await request(address, {
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
        headers: github
          ? {
              accept: 'application/vnd.github+json',
              // GitHub refuses requests without one, and not every runtime adds its own.
              'user-agent': PRODUCT.slug,
              ...(this.options.github_token && !anonymous
                ? { authorization: `Bearer ${this.options.github_token}` }
                : {}),
            }
          : { accept: 'application/json' },
      });
    } catch {
      throw new CheckError(github ? 'GitHub could not be reached' : 'the noticeboard could not be reached');
    }
    if (missing.includes(response.status)) return { status: response.status, body: null };
    if (github && response.status !== 200) {
      throw new CheckError(
        response.status === 403 || response.status === 429
          ? 'GitHub is limiting requests from this address; try again later'
          : `GitHub answered ${response.status}`,
      );
    }
    const text = await readCapped(response, 8 * 1024 * 1024).catch(() => {
      throw new CheckError('the answer was too large');
    });
    try {
      return { status: response.status, body: text === '' ? null : JSON.parse(text) };
    } catch {
      throw new CheckError('the answer could not be read');
    }
  }

  async pull(): Promise<Pull> {
    const address = `${this.repo}/pulls/${this.target.number}`;
    const pull = PullSchema.parse((await this.get(address, true)).body);
    if (pull.head.ref !== undefined) this.options.on_branch?.(pull.head.ref);
    return pull;
  }

  async compare(from: string, to: string): Promise<Compared> {
    const address = `${this.repo}/compare/${encodeURIComponent(from)}...${to}`;
    return CompareSchema.parse((await this.get(address, true)).body);
  }

  async treeAt(commit: string): Promise<Tree> {
    const address = `${this.repo}/git/trees/${encodeURIComponent(commit)}?recursive=1`;
    return TreeSchema.parse((await this.get(address, true)).body);
  }

  private async readText(address: string): Promise<string | null> {
    const { body } = await this.get(`${this.repo}/${address}`, true, { missing: [404] });
    if (body === null) return null;
    return new TextDecoder().decode(fromBase64(TextSchema.parse(body).content.replaceAll('\n', '')));
  }

  private textAt(address: string): Promise<string | null> {
    const text = this.texts.get(address) ?? this.readText(address);
    this.texts.set(address, text);
    return text;
  }

  /** Whether this work followed the rules of now. They stand on the main branch, whatever the change is meant for. */
  async followsRulesOfNow(task: TaskEnvelope): Promise<boolean> {
    return this.followed(task, new Map([[POLICY_PATH, await this.textAt(`contents/${POLICY_PATH}`)]]));
  }

  /**
   * Whether this work followed the rules at this commit, which has to be one of the project and not only of somebody's
   * copy.
   */
  async followsRulesAt(task: TaskEnvelope, commit: string, tree: Tree): Promise<boolean> {
    return this.followed(task, await this.rulesAt(commit, tree));
  }

  /** Whether the main branch has other rules by now. A sentence for the maintainer, who may have good reasons. */
  async rulesChanged(task: TaskEnvelope, main: string): Promise<string[]> {
    try {
      return (await this.followsRulesAt(task, main, await this.treeAt(main))) ? [] : [RULES_CHANGED];
    } catch {
      return ['whether the project has other rules by now is not known'];
    }
  }

  private async rulesAt(commit: string, { tree, truncated }: Tree): Promise<Rules> {
    const blobs = new Map(tree.map(({ path, type, sha }) => [path, type === 'blob' ? sha : undefined]));
    const texts = (await settingsFiles()).map(async (path): Promise<[string, string | null]> => {
      const blob = blobs.get(path);
      if (blob !== undefined) return [path, await this.textAt(`git/blobs/${blob}`)];
      const address = `contents/${path}?ref=${encodeURIComponent(commit)}`;
      return [path, truncated ? await this.textAt(address) : null];
    });
    return new Map(await Promise.all(texts));
  }

  private async followed(task: TaskEnvelope, rules: Rules): Promise<boolean> {
    return (await settingsOf(task, rules)) === task.policy_digest;
  }

  /** What GitHub has there, or null. 422 is its answer about a version of a text that does not exist. */
  private async look(path: string): Promise<unknown> {
    const missing = [404, 410, 422];
    const address = `${API}${path}`;
    // A token can be allowed to see less than everybody else, so only a real answer to it counts.
    const seen = this.options.github_token
      ? await this.get(address, true, { missing }).catch(() => null)
      : null;
    if (seen?.status === 200) return seen.body;
    return (await this.get(address, true, { missing, anonymous: true })).body;
  }

  /** Whether GitHub shows the accounts that signed. `recipes`: the approved setups, where a certificate names them. */
  confirm(
    evidence: Evidence,
    { merged, created_at, draft, user, author_association }: Pull,
    recipes?: readonly string[],
  ): Promise<Confirmation> {
    const ask = (path: string): Promise<unknown> => this.look(path);
    // One that was there before was opened long before anybody could check it.
    const until = evidence.task.pull_request ? Date.now() : created_at ? Date.parse(created_at) : 0;
    const author_kind =
      author_association === undefined
        ? undefined
        : authorKind({
            author: user && { __typename: user.type ?? '', login: user.login },
            authorAssociation: author_association,
          });
    const pull = { draft, author_kind };
    const about = { board: this.service, gone_counts: merged === true, until, ask, recipes, pull };
    return confirmSigners(evidence, about).catch((error: unknown) => {
      throw error instanceof NewerForm ? new InvalidAnswer(TOO_OLD) : error;
    });
  }

  /** In the demonstration the accounts are pretend. */
  isSimulation(evidence: Evidence): boolean {
    return evidence.gate.simulated && isLoopback(this.service);
  }

  /** What the board has under this address, whatever it answers. */
  board(path: string): Promise<Answer> {
    return this.get(`${this.service}${path}`, false);
  }

  /** What the board sent, if one of the pinned keys signed it. */
  private async signedBy<T>(
    body: unknown,
    open: (envelope: z.infer<typeof AnswerSchema>['certificate'], key: string) => Promise<T | null>,
  ): Promise<T | null> {
    const answer = AnswerSchema.safeParse(body);
    if (!answer.success) return null;
    for (const key of [this.options.board_key].flat()) {
      const opened = await open(answer.data.certificate, key);
      if (opened) return opened;
    }
    return null;
  }

  /** Like `signedBy`. Something that the service did sign and that this version cannot read is no forgery. */
  async signedForm<T>(
    body: unknown,
    open: (envelope: z.infer<typeof AnswerSchema>['certificate'], key: string) => Promise<T | null>,
  ): Promise<T | null> {
    const opened = await this.signedBy(body, open);
    if (opened) return opened;
    const isNewer = await this.signedBy(
      body,
      async (envelope, key) =>
        (await isNewerCertificate(envelope, key)) || (await isNewerReport(envelope, key)) || null,
    );
    if (isNewer) throw new InvalidAnswer(TOO_OLD);
    return null;
  }

  /** Whether this line stands in the public record. Null when this check knows no record of this board. */
  async isInRecord(line: RecordRef): Promise<boolean | null> {
    if (!this.record) return null;
    const found = await findInRecord(this.record, line, { fetch: this.request }).catch(() => {
      throw new CheckError('the public record could not be read at GitHub');
    });
    if (found === 'next')
      throw new CheckError('GitHub can be some minutes behind with the public record; run the check again');
    return found === 'there';
  }
}
