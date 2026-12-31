import type { RepoRef } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { addProject, repoArgument } from '../repositories.ts';
import { untilRight } from './connect.ts';
import type { Form, Typist } from './person.ts';
import { lacksProject, NO_PROJECT } from './setup.ts';

/** The step after "Only projects that I choose". Whoever wanted help to go anywhere never sees it. */

const MOST = 20;
const WHICH: Form = {
  facts: [
    'Which projects would you like to help? The name has two parts, such as octo-org/octo-repo. With more than one, put a space between them.',
    'You can leave this empty and choose later.',
  ],
  fields: [{ name: 'projects', label: 'Names of projects', length: { min: 0, max: 2000 } }],
};

function namesIn(text: string): RepoRef[] {
  const names = text.split(/[\s,;]+/).filter(Boolean);
  if (names.length > MOST) throw new CliError(EXIT.usage, `Please name at most ${MOST} at once.`);
  return names.map((name) => repoArgument(name));
}

/** Returns what the person has to know. */
export async function nameProjects(ctx: Context, person: Typist): Promise<string[]> {
  if (!lacksProject(ctx.requireConfig())) return [];
  const named = await untilRight(
    person,
    WHICH,
    async (typed) => namesIn(typed.projects ?? ''),
    (error) => [error.message],
  );
  if (!named || named.length === 0) return NO_PROJECT;
  ctx.configs.update((config) => named.reduce((all, repo) => addProject(all, repo, 'manual'), config));
  return [`Chosen: ${named.map(({ owner, name }) => `${owner}/${name}`).join(', ')}.`];
}
