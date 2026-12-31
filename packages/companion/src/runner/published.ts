import { settingsOf } from '@invitedhands/github';
import type { Work } from '@invitedhands/protocol';
import type { InMemory } from '../workspace/index.ts';
import { Abandoned } from './job.ts';

/**
 * A job names commands, an image, limits and instructions, and says that the project published them. Whoever takes over
 * the board could write anything there. So the settings are worked out once more from the project's own files, with
 * the same rules, and only a job with exactly these is done.
 *
 * The files come from the main branch as it is now, not from the commit of the job. GitHub also hands out the commits of
 * every copy of a project under its name, so a commit alone does not prove who wrote what is in it.
 */
export async function checkSettings({ task }: Work, published: InMemory['published']): Promise<void> {
  const digest = await settingsOf(task, published);
  if (digest === null)
    throw new Abandoned(
      'invalid_work',
      'This job was refused, because the project does not ask for such work in its own files. It may have changed them a moment ago.',
    );
  if (digest !== task.policy_digest)
    throw new Abandoned(
      'invalid_work',
      'This job was refused, because its settings are not the ones that the project publishes. The project may have changed them a moment ago, or your version of this program is old. If this happens again, please tell us.',
    );
}
