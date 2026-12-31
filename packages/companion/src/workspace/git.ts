import { fileURLToPath } from 'node:url';
import { OwnerSchema, RepoNameSchema } from '@invitedhands/protocol/basics';
import { bareEnvironment } from '../platform/index.ts';
import { WorkspaceError } from './files.ts';

/** Where a project may come from, and a Git program that knows nothing of the person. */

export function githubUrl(repository: { owner: string; name: string }): string {
  return `https://github.com/${OwnerSchema.parse(repository.owner)}/${RepoNameSchema.parse(repository.name)}`;
}

export function checkSource(url: string, allowLocal: boolean): 'https' | 'file' {
  if (allowLocal && url.startsWith('file:///')) {
    fileURLToPath(url);
    return 'file';
  }
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(url);
  if (!match || !OwnerSchema.safeParse(match[1]).success || !RepoNameSchema.safeParse(match[2]).success) {
    throw new WorkspaceError('only https://github.com/<owner>/<name> addresses are fetched');
  }
  return 'https';
}

/** For a repository on this computer, as in the practice world. Nothing of the person's own settings, logins and hooks. */
export const localGitEnvironment = (home: string): Record<string, string> => ({
  ...bareEnvironment(home),
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_LFS_SKIP_SMUDGE: '1',
});
