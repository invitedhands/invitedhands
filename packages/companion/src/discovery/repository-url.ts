import { type RepoRef, RepoRefSchema } from '@invitedhands/protocol';

const FORMS = [
  /^(?:git\+)?https:\/\/(?:www\.)?github\.com\/([^/\s?#]+)\/([^/\s?#]+?)(?:\.git)?\/?(?:#[\w./-]*)?$/i,
  /^git:\/\/github\.com\/([^/\s?#]+)\/([^/\s?#]+?)(?:\.git)?\/?$/i,
  /^(?:git\+)?ssh:\/\/git@github\.com\/([^/\s?#]+)\/([^/\s?#]+?)(?:\.git)?\/?$/i,
  /^git@github\.com:([^/\s?#]+)\/([^/\s?#]+?)(?:\.git)?\/?$/i,
];

/**
 * Accepts only the forms that name exactly one repository on github.com. A user name, another host, a port, a
 * deeper path or a look-alike domain gives null. The result is a name that was validated, never an address to open.
 */
export function githubRepository(text: string): RepoRef | null {
  if (text.length > 300) return null;
  for (const form of FORMS) {
    const match = form.exec(text);
    if (!match) continue;
    const parsed = RepoRefSchema.safeParse({ owner: match[1], name: match[2] });
    if (parsed.success) return parsed.data;
  }
  return null;
}

/** npm also allows `github:owner/name` and `owner/name`. */
export function npmRepository(text: string): RepoRef | null {
  const short = /^(?:github:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(text);
  if (!short) return githubRepository(text);
  const parsed = RepoRefSchema.safeParse({ owner: short[1], name: short[2] });
  return parsed.success ? parsed.data : null;
}

export function parseRepoName(text: string): RepoRef | null {
  const match = /^(?:https:\/\/github\.com\/)?([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(text);
  if (!match) return null;
  const parsed = RepoRefSchema.safeParse({ owner: match[1], name: match[2] });
  return parsed.success ? parsed.data : null;
}
