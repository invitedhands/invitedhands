import {
  type AnswerRequest,
  type AttestationRequest,
  type CandidateRequest,
  type ClaimRequest,
  type ClaimResponse,
  ClaimResponseSchema,
  type Device,
  type DeviceKey,
  DeviceSchema,
  type EnrollRequest,
  type Envelope,
  ERROR_CODES,
  type ErrorCode,
  ErrorSchema,
  type Evidence,
  EvidenceSchema,
  type Info,
  InfoSchema,
  type LeaseActionSchema,
  MAX_CLOCK_SKEW_S,
  type OpeningAnswer,
  OpeningAnswerSchema,
  PLATFORM_LIMITS,
  type PlanAnswer,
  PlanAnswerSchema,
  PRODUCT,
  type Preview,
  PreviewSchema,
  type PrivateNotes,
  PrivateNotesSchema,
  type ReleaseRequest,
  type ReleaseResponse,
  ReleaseResponseSchema,
  type RepoEntry,
  RepoEntrySchema,
  RepoListSchema,
  type RepoRef,
  type ResultList,
  ResultListSchema,
  sentenceOf,
  signRequest,
  type TaskStatus,
  TaskStatusSchema,
  UNKNOWN_SENTENCE,
  type Unfinished,
  UnfinishedSchema,
  utf8,
} from '@invitedhands/protocol';
import { type EntryAnswer, EntryAnswerSchema } from '@invitedhands/protocol/record';
import { z } from 'zod';
import { CliError, messageOf } from './errors.ts';
import { boundedFetch, HttpProblem, parseJson } from './http.ts';
import { plural, safe } from './terminal.ts';

export type PrivateNote = PrivateNotes['notes'][number];

/** Typed access to one board. Every answer is validated; nothing that changes state is ever sent twice. */

/** For what a newer board says. Everything else has a sentence of its own in the table of the protocol. */
const REFUSED: Record<ErrorCode, string> = {
  bad_request: 'The board could not use this request.',
  unauthenticated: 'The board does not know this computer, or the clock of this computer is wrong.',
  forbidden: 'The board does not allow this.',
  not_found: 'The board does not have this.',
  conflict: 'Something changed at the board in the meantime.',
  gone: 'The board does not have this any more.',
  too_large: 'This is larger than the board accepts.',
  unprocessable: 'The board looked at this and refused it.',
  rate_limited: 'The board wants a pause, because there were too many requests.',
  upstream_unavailable: 'The board could not read from GitHub.',
  paused: 'The board has paused all work.',
};
/** For our own board only. It never sends an address: whoever took it over could lead people anywhere. */
const MORE_AT_OURS = new Map<string | undefined, string>([
  ...['account_blocked', 'kept_out'].map((says): [string, string] => [
    says,
    `In private: ${PRODUCT.home}/security/advisories/new`,
  ]),
  ...['work_paused', 'submissions_paused'].map((says): [string, string] => [
    says,
    `We write here what happened: ${PRODUCT.home}/issues`,
  ]),
]);
const isCode = (code: string): code is ErrorCode => Object.hasOwn(ERROR_CODES, code);

/** `message` holds only our own words, because the board sends nothing but codes. */
export class BoardError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterS: number | null;
  /** Which sentence of the protocol it was, where more than one stands behind a code. */
  readonly says: string | null;
  constructor(
    code: string,
    status: number,
    message: string,
    retryAfterS: number | null = null,
    says: string | null = null,
  ) {
    super(message);
    this.says = says;
    this.code = code;
    this.status = status;
    this.retryAfterS = retryAfterS;
  }
}

/** The board has deleted this computer: from another one with the same account, or after a year without a question. */
export class Forgotten extends BoardError {}

/** What went wrong, for a person. Whatever somebody else wrote about it is marked. */
export const linesOf = (error: unknown): string[] =>
  error instanceof CliError ? error.lines : [messageOf(error)];

export function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

/** People leave out what a browser adds by itself. Only this computer may do without encryption. */
function withScheme(text: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  const isHere = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?\/?$/i.test(text);
  return `${isHere ? 'http' : 'https'}://${text}`;
}

/**
 * Returns the bare origin, or throws a sentence that explains what is wrong. It shows no example, because somebody took
 * one for the answer.
 */
export function boardOrigin(text: string): string {
  let url: URL;
  try {
    url = new URL(withScheme(text.trim()));
  } catch {
    throw new TypeError('That is not the address of a noticeboard. Please look for a typing mistake.');
  }
  if (url.username || url.password)
    throw new TypeError('The board address must not contain a user name or password.');
  if (url.pathname !== '/' || url.search || url.hash)
    throw new TypeError('The board address must not contain a path.');
  if (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname))) return url.origin;
  throw new TypeError('The board address must start with https://. Plain http works only for this computer.');
}

export interface ClientOptions {
  origin: string;
  /** Whether it is the board that the makers of this program run. */
  is_ours?: boolean;
  /** Absent for the public reads. */
  key?: DeviceKey | null;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  /** Returns 0 to 1. Replaced in tests. */
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Work carries a whole issue and a candidate; evidence carries every attestation. */
const MAX_BYTES = 4 * 1024 * 1024;
const RETRIES = 2;
/** Longer waits are the person's decision, not ours. */
const LONGEST_WAIT_S = 20;

const Anything = z.unknown();
const Others = z.object({ device: z.object({ other_computers: z.int().min(0) }) });
/** The least of a job that it takes to give it back. */
const GivenJob = z.object({ work: z.object({ lease: z.object({ id: z.string(), fence: z.int() }) }) });
const ReceiptIn = z
  .object({ receipt: z.unknown() })
  .catch({ receipt: undefined })
  .transform(({ receipt }) => receipt);
type LeaseAction = z.infer<typeof LeaseActionSchema>;

export class BoardClient {
  readonly origin: string;
  readonly #options: ClientOptions;

  constructor(options: ClientOptions) {
    this.origin = boardOrigin(options.origin);
    this.#options = options;
  }

  async #once<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body: unknown,
    signed: boolean,
  ): Promise<T> {
    const url = new URL(path, this.origin);
    const text = body === undefined ? '' : JSON.stringify(body);
    if (utf8.encode(text).length > PLATFORM_LIMITS.requestBytes) {
      throw new BoardError('too_large', 0, 'The result is larger than the board accepts.');
    }
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (signed) {
      const key = this.#options.key;
      if (!key) throw new BoardError('unauthenticated', 0, 'This computer is not connected.');
      Object.assign(headers, await signRequest(key, method, url, text, (this.#options.now ?? Date.now)()));
    }
    let answer: Awaited<ReturnType<typeof boundedFetch>>;
    try {
      answer = await boundedFetch(
        this.#options.fetch ?? fetch,
        url,
        { method, headers, ...(body === undefined ? {} : { body: text }) },
        { timeoutMs: this.#options.timeoutMs ?? 20_000, maxBytes: MAX_BYTES },
      );
    } catch (error) {
      if (!(error instanceof HttpProblem)) throw error;
      throw new BoardError(error.kind, 0, this.#noAnswer(error));
    }
    if (answer.status < 200 || answer.status > 299)
      throw this.#refusal(answer.status, answer.headers, answer.text);
    if (answer.status === 204 || answer.text === '') return this.#validate(schema, null);
    let data: unknown;
    try {
      data = parseJson(answer.text);
    } catch {
      throw new BoardError('bad_answer', answer.status, `${this.origin} did not answer with JSON.`);
    }
    return this.#validate(schema, data);
  }

  #validate<T>(schema: z.ZodType<T>, data: unknown): T {
    const parsed = schema.safeParse(data);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0]!;
    throw new BoardError(
      'bad_answer',
      0,
      `${this.origin} gave an answer this version does not understand (${safe(issue.path.join('.'), 80) || 'top level'}). Nothing was done with it.`,
    );
  }

  /** The most usual reasons are a computer without internet and a board that rests, so it says what to do. */
  #noAnswer({ kind, message }: HttpProblem): string {
    if (kind === 'unreachable')
      return `The noticeboard ${this.origin} cannot be reached. Is this computer online? If it is, try again later.`;
    if (kind === 'timeout') return `The noticeboard ${this.origin} gave no answer in time. Try again later.`;
    return `The noticeboard ${this.origin} gave an answer that cannot be used: ${message}.`;
  }

  /** Where to go with it, when the board is ours. */
  moreAbout = (says: string | undefined): string | undefined =>
    this.#options.is_ours ? MORE_AT_OURS.get(says) : undefined;

  #refusal(status: number, headers: Headers, text: string): BoardError {
    const wait = Number(headers.get('retry-after') ?? Number.NaN);
    const retryAfter = Number.isInteger(wait) && wait >= 0 && wait <= 7 * 24 * 3600 ? wait : null;
    // A free board that had too much to do today says so with a page of its host, and not in our form.
    const other =
      status === 429 || status >= 500
        ? `The noticeboard cannot answer right now (${status}). Nothing is wrong with this computer. Try again later.`
        : `The board answered ${status}.`;
    try {
      const { error } = ErrorSchema.parse(JSON.parse(text));
      const [code, kind] = isCode(error.code) ? [error.code, REFUSED[error.code]] : ['error', other];
      const sentence = sentenceOf(error);
      const message = sentence === UNKNOWN_SENTENCE ? kind : sentence;
      const unknown = error.says === 'not_connected' ? this.#whyUnknown(status, headers) : null;
      if (unknown) return unknown;
      const more = this.moreAbout(error.says);
      return new BoardError(
        code,
        status,
        more ? `${message} ${more}` : message,
        retryAfter,
        error.says ?? null,
      );
    } catch {
      return new BoardError('error', status, other, retryAfter);
    }
  }

  /** The board gives one answer to both, and the time in it tells them apart. Null without a time. */
  #whyUnknown(status: number, headers: Headers): BoardError | null {
    const theirs = Date.parse(headers.get('date') ?? '');
    if (Number.isNaN(theirs)) return null;
    const off = Math.abs(theirs - (this.#options.now ?? Date.now)());
    // Its time has no parts of a second, and the answer took a moment.
    if (off > (MAX_CLOCK_SKEW_S - 10) * 1000)
      return new BoardError(
        'unauthenticated',
        status,
        `The clock of this computer is wrong by about ${plural(Math.round(off / 60_000), 'minute')}, so the board cannot check who is asking. Set the clock and try again.`,
      );
    return new Forgotten(
      'unauthenticated',
      status,
      `The board does not know this computer any more. It was deleted from another computer with your account, or it asked nothing for a year. To connect it again: ${PRODUCT.bin} connect`,
    );
  }

  /** Reads may be repeated. A wait is never shorter than what the server asked for, plus jitter. */
  async #get<T>(path: string, schema: z.ZodType<T>, signed = false): Promise<T> {
    const random = this.#options.random ?? Math.random;
    const sleep =
      this.#options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#once('GET', path, schema, undefined, signed);
      } catch (error) {
        const transient =
          error instanceof BoardError &&
          (['unreachable', 'timeout'].includes(error.code) || [429, 502, 503, 504].includes(error.status));
        if (!transient || attempt >= RETRIES) throw error;
        const wait = error.retryAfterS ?? 0.5 * 2 ** attempt;
        if (wait > LONGEST_WAIT_S) throw error;
        await sleep(wait * 1000 + random() * Math.max(500, wait * 250));
      }
    }
  }

  #send<T>(
    method: 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    signed = true,
  ): Promise<T> {
    return this.#once(method, path, schema, body, signed);
  }

  info(): Promise<Info> {
    return this.#get('/v1/info', InfoSchema);
  }

  async repositories(): Promise<RepoEntry[]> {
    return (await this.#get('/v1/repositories', RepoListSchema)).repositories;
  }

  /** What waits for the maintainers of a project, one page at a time. Public, so nothing is signed. */
  results({ owner, name }: RepoRef, cursor: string | null): Promise<ResultList> {
    const query = cursor === null ? '' : `?${new URLSearchParams({ cursor })}`;
    return this.#get(
      `/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/results${query}`,
      ResultListSchema,
    );
  }

  /** What a finished change would look like, for a project that wants only previews. Public as well. */
  preview({ owner, name }: RepoRef, issue: number): Promise<Preview> {
    return this.#get(
      `/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/previews/${issue}`,
      PreviewSchema,
    );
  }

  /** The split that volunteers suggest for one issue. Public, because the maintainer needs no account to read it. */
  plan({ owner, name }: RepoRef, issue: number): Promise<PlanAnswer> {
    return this.#get(
      `/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/plans/${issue}`,
      PlanAnswerSchema,
    );
  }

  /** What reviewers left for the maintainers of a project alone. Signed, because only they may read it. Counts as read from then on. */
  privateNotes({ owner, name }: RepoRef): Promise<PrivateNotes> {
    const path = `/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/private`;
    return this.#get(path, PrivateNotesSchema, true);
  }

  /** How a change goes on that volunteers cannot finish. Only people of the project are heard. */
  async answerChange({ owner, name }: RepoRef, answer: AnswerRequest): Promise<void> {
    const path = `/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/answers`;
    await this.#send('POST', path, Anything, answer);
  }

  /** One change that went back, with its last version and the words about safety. For whoever may decide about it. */
  unfinished({ owner, name }: RepoRef, issue: number): Promise<Unfinished> {
    const path = `/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/changes/${issue}`;
    return this.#get(path, UnfinishedSchema, true);
  }

  /** Makes a project with a valid policy known to the board, which reads the policy itself. Needs no device. */
  registerRepository({ owner, name }: RepoRef): Promise<RepoEntry> {
    const signed = Boolean(this.#options.key);
    return this.#send('POST', '/v1/repositories', RepoEntrySchema, { owner, name }, signed);
  }

  enroll(request: EnrollRequest): Promise<Device> {
    return this.#send('POST', '/v1/devices', DeviceSchema, request);
  }

  /** Everything the board holds about this device. The shape is its own business; we only show it. */
  exportMine(): Promise<unknown> {
    return this.#get('/v1/devices/me', Anything, true);
  }

  /** How many more computers this account has connected. An older board does not say. */
  async othersOfMine(): Promise<number> {
    const { data } = Others.safeParse(await this.exportMine());
    return data?.device.other_computers ?? 0;
  }

  /** `everywhere`: all computers of this account, also those that nobody can use any more. */
  async deleteMine(everywhere = false): Promise<void> {
    await this.#send('DELETE', everywhere ? '/v1/devices' : '/v1/devices/me', Anything);
  }

  /** A job with something in it that came later goes back at once. Otherwise nobody would get it for an hour. */
  async claim(request: ClaimRequest): Promise<ClaimResponse> {
    const answer = await this.#send('POST', '/v1/claims', Anything, request);
    const newer = ClaimResponseSchema.safeParse(answer).success ? null : GivenJob.safeParse(answer).data;
    if (!newer) return this.#validate(ClaimResponseSchema, answer);
    const { id, fence } = newer.work.lease;
    await this.releaseLease(id, fence).catch(() => undefined);
    throw new BoardError(
      'bad_answer',
      0,
      'There is a job for which this version of the program is too old. It was given back, and somebody else gets it.',
    );
  }

  async renew(lease: string, fence: number): Promise<number | null> {
    const answer = await this.#send('POST', `/v1/leases/${encodeURIComponent(lease)}/renew`, Anything, {
      fence,
    });
    const parsed = z.object({ expires_at: z.int() }).safeParse(answer);
    return parsed.success ? parsed.data.expires_at : null;
  }

  /** A reason only when nobody else should get the job either. It is one of our codes, never words. */
  async releaseLease(lease: string, fence: number, reason?: LeaseAction['reason']): Promise<void> {
    const body: LeaseAction = { fence, ...(reason ? { reason } : {}) };
    await this.#send('POST', `/v1/leases/${encodeURIComponent(lease)}/release`, Anything, body);
  }

  /** Returns what the board gave as a receipt. By now it has the change, so a wrong answer is no reason to fail. */
  uploadCandidate(lease: string, body: CandidateRequest): Promise<unknown> {
    return this.#send('POST', `/v1/leases/${encodeURIComponent(lease)}/candidate`, ReceiptIn, body);
  }

  uploadAttestation(lease: string, body: AttestationRequest): Promise<unknown> {
    return this.#send('POST', `/v1/leases/${encodeURIComponent(lease)}/attestation`, ReceiptIn, body);
  }

  /** The proof that something stands in the public record, for whoever has the receipt. */
  recordEntry(receipt: Envelope): Promise<EntryAnswer> {
    return this.#send('POST', '/v1/record/entry', EntryAnswerSchema, { receipt });
  }

  task(id: string): Promise<TaskStatus> {
    return this.#get(`/v1/tasks/${encodeURIComponent(id)}`, TaskStatusSchema, true);
  }

  /** Signed, because the result is not public before its release. The project tells equal changes apart. */
  evidence(digest: string, { owner, name }: RepoRef): Promise<Evidence> {
    const query = new URLSearchParams({ repository: `${owner}/${name}` });
    return this.#get(`/v1/evidence/${encodeURIComponent(digest)}?${query}`, EvidenceSchema, true);
  }

  authorizeRelease(task: string, request: ReleaseRequest): Promise<ReleaseResponse> {
    return this.#send(
      'POST',
      `/v1/tasks/${encodeURIComponent(task)}/release`,
      ReleaseResponseSchema,
      request,
    );
  }

  /** Asks for a finished change whose writer did not open the pull request. Without projects: of any project. */
  opening(repositories: RepoRef[]): Promise<OpeningAnswer> {
    return this.#send('POST', '/v1/openings', OpeningAnswerSchema, { repositories });
  }

  /** From whoever wrote the change it means that nobody else opens it. From others it ends only their own turn. */
  async notSent(task: string): Promise<void> {
    await this.#send('POST', `/v1/tasks/${encodeURIComponent(task)}/not-sent`, Anything, {});
  }

  async submitted(task: string, pullRequest: number): Promise<void> {
    await this.#send('POST', `/v1/tasks/${encodeURIComponent(task)}/submitted`, Anything, {
      pull_request: pullRequest,
    });
  }
}
