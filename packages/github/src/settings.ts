import { POLICY_PATH, parsePolicy, type TaskEnvelope } from '@invitedhands/protocol';

/**
 * Works out the settings for a piece of work from the project's own files. The board says what they are, and whoever
 * takes over the board could say anything. So both the computer of a volunteer and the check of a pull request ask
 * the project itself.
 */

/** Only when it is needed, because this package can also contact other platforms. */
const interop = () => import('@invitedhands/interop');

/** Every file that can hold rules about this. */
export const settingsFiles = async (): Promise<string[]> => [
  ...new Set([POLICY_PATH, ...(await interop()).repositoryFiles()]),
];

/** The fingerprint of the settings, or null when these files do not ask for such work. A missing file is null. */
export async function settingsOf(
  { type, repository, baseline }: Pick<TaskEnvelope, 'type' | 'repository' | 'baseline'>,
  read: ReadonlyMap<string, string | null>,
): Promise<string | null> {
  const policy_text = read.get(POLICY_PATH) ?? null;
  const own = await parsePolicy(policy_text);
  // Only the project's own file can ask for a look at a pull request that exists. No other file has a say in that.
  if (type === 'pull_request') return own.ok && own.policy.enabled && own.policy.checks ? own.digest : null;
  const { resolveConsent } = await interop();
  const consent = await resolveConsent(
    Object.fromEntries((await settingsFiles()).map((path) => [path, read.get(path) ?? null])),
    {
      owner: repository.owner,
      name: repository.name,
      default_branch: baseline.branch,
      head: baseline.commit,
      policy_text,
      // The board has to look at these before it offers a job. They change nothing about the settings.
      ...{ is_public: true, is_archived: false, is_disabled: false, is_fork: false },
      ...{ accepts_outside_pull_requests: true, license_spdx: null, topics: [] },
    },
    own,
  );
  return consent.status === 'authorized' ? consent.digest : null;
}
