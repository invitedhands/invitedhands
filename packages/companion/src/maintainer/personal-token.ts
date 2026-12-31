import { PRODUCT, type RepoRef, redactSecrets } from '@invitedhands/protocol';
import { CliError, EXIT } from '../errors.ts';
import { type BoundedResponse, boundedFetch } from '../http.ts';
import { safe } from '../terminal.ts';
import { API_VERSION, type GitHubAccess } from './issue-tracker.ts';

/**
 * The maintainer's own GitHub token, for one posting. It stays in memory, is sent to api.github.com and nowhere else,
 * and is dropped at the end. Nothing here can print it: a private field is left out of every log and of JSON.
 */

/** The older kind (`ghp_`) can do nearly everything in every project, so it is refused before it is sent anywhere. */
const FINE_GRAINED = /^github_pat_[A-Za-z0-9_]{20,300}$/;

export const TOKEN_VARIABLE = 'INVITEDHANDS_GITHUB_TOKEN';
/** Where a person deletes it afterwards. */
export const TOKEN_LIST = 'https://github.com/settings/personal-access-tokens';

export class PersonalToken {
  #text: string | null;

  private constructor(text: string) {
    this.#text = text;
  }

  static read(given: string): PersonalToken {
    const text = given.trim();
    if (FINE_GRAINED.test(text)) return new PersonalToken(text);
    throw new CliError(
      EXIT.usage,
      text === ''
        ? 'No token was given, so nothing was created.'
        : 'This is not the right kind of token, so it was not used and not kept. The right one begins with github_pat_, because only that kind can be made for a single project.',
    );
  }

  /** For the header of one request. */
  get header(): string {
    if (this.#text === null) throw new Error('the token was already dropped');
    return `Bearer ${this.#text}`;
  }

  /** Text from outside for a person. It could repeat what we sent, or somebody else's secret. */
  hide(text: string): string {
    return redactSecrets(this.#text === null ? text : text.replaceAll(this.#text, '[your token]'));
  }

  drop(): void {
    this.#text = null;
  }
}

export class TokenAccess implements GitHubAccess {
  readonly by_token = true;
  readonly #token: PersonalToken;
  readonly #fetch: typeof fetch;
  constructor(token: PersonalToken, fetcher: typeof fetch) {
    this.#token = token;
    this.#fetch = fetcher;
  }

  send(method: 'GET' | 'POST', path: string, body: string | null): Promise<BoundedResponse> {
    const headers = {
      accept: 'application/vnd.github+json',
      authorization: this.#token.header,
      'user-agent': PRODUCT.slug,
      'x-github-api-version': API_VERSION,
      ...(body === null ? {} : { 'content-type': 'application/json' }),
    };
    return boundedFetch(
      this.#fetch,
      new URL(path, 'https://api.github.com'),
      { method, headers, ...(body === null ? {} : { body }) },
      { timeoutMs: 30_000, maxBytes: 8 * 1024 * 1024 },
    );
  }

  // The person chose at GitHub what this token may do, so nothing more is held back here.
  agreed(): void {}
  exists(): void {}

  why(status: number, text: string): string {
    const why = safe(this.#token.hide(text), 200);
    const said = why ? ` GitHub says: ${why}` : '';
    if (status === 401) return 'GitHub does not accept this token. Maybe it expired or was deleted.';
    if (status === 403 || status === 404)
      return `The token may not do that, or GitHub cannot find it. It needs the permission "Issues: Read and write" for this project, and some organisations have to approve a token first.${said}`;
    if (status === 410) return `Issues are turned off in this project.${said}`;
    return `GitHub refused that (${status}).${said}`;
  }

  drop(): void {
    this.#token.drop();
  }
}

/** GitHub's own form with everything filled in that a link can fill in. */
export const newTokenLink = ({ owner, name }: RepoRef): string =>
  `${TOKEN_LIST}/new?${new URLSearchParams({
    name: `${PRODUCT.name}: split work`.slice(0, 40),
    description: `Creates the issues of one split in ${owner}/${name}. Can be deleted afterwards.`,
    target_name: owner,
    // The shortest that GitHub offers, in days.
    expires_in: '1',
    issues: 'write',
  })}`;

/** What a person does to get one. We cannot see what a token may do, so the person has to choose it right. */
export const tokenSteps = ({ name }: RepoRef): string[] => [
  "Open GitHub's form. The rights and the end after one day are filled in already.",
  `Under "Repository access" choose "Only select repositories", and there only ${name}.`,
  'Leave the permissions as they are: "Issues: Read and write", and "Metadata: Read-only", which GitHub adds itself. We cannot see whether a token may do more, so please look there.',
  'Press "Generate token" and copy what GitHub shows. It begins with github_pat_.',
];

export const ABOUT_TOKEN =
  'A token is a password for a program. This one may only create and change issues in this one project. It is used for this one time, sent only to api.github.com, kept in memory and never saved, and no assistant sees it. Do not let your browser save it, and delete it at GitHub afterwards.';
