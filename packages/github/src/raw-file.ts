import { PRODUCT } from '@invitedhands/protocol';
import { VERSIONS_FILE } from '@invitedhands/protocol/versions';
import { askGitHub, type GitHubAccess, readCapped } from './http.ts';
import { UpstreamError } from './reader.ts';

/**
 * Files of our own as they stand at GitHub, as text that nobody has checked yet. Asks without a login, because everybody
 * can read them and our token has nothing to do there.
 */

type RawOptions = Omit<GitHubAccess, 'token'>;

/** Null when there is no such file, or no such project. */
async function readRawFile(path: string, limit: number, options: RawOptions): Promise<string | null> {
  const response = await askGitHub(`https://raw.githubusercontent.com/${path}`, options);
  if (response.status === 404) return null;
  if (response.status !== 200) throw new UpstreamError(`GitHub answered ${response.status}`);
  return readCapped(response, limit).catch(() => {
    throw new UpstreamError('GitHub could not be read completely');
  });
}

/** The list of our own versions. */
export async function readVersionList(options: RawOptions = {}): Promise<string> {
  const path = `${new URL(PRODUCT.home).pathname.slice(1)}/HEAD/${VERSIONS_FILE}`;
  const list = await readRawFile(path, 8 * 1024 * 1024, options);
  if (list === null) throw new UpstreamError('GitHub answered 404');
  return list;
}

/** One file of a public record. `repository`: as `owner/name`. */
export const readRecordFile = (
  repository: string,
  file: string,
  options: RawOptions = {},
): Promise<string | null> => readRawFile(`${repository}/HEAD/${file}`, 1024 * 1024, options);
