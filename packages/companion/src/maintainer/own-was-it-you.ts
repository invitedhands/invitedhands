import { repoKey } from '@invitedhands/protocol';
import { CliError, EXIT } from '../errors.ts';
import type { Person } from '../flow/person.ts';
import { Unanswered } from '../github-public.ts';
import { holds, mainNow, Refused } from '../own/index.ts';
import type { OwnDesk } from './own-desk.ts';
import type { OwnProject } from './own-store.ts';
import { IF_NOT_YOU, type Strange, wasItYou, wasItYouBriefly } from './own-words.ts';

/**
 * Somebody with the login of the maintainer can rewrite the project, and their own AI would build on it. So this
 * computer remembers the main branch, and asks when it is another one or has lost what it had. New commits are normal.
 */
async function isAsBefore(desk: OwnDesk, person: Person, project: OwnProject): Promise<boolean> {
  const read = desk.fetch(project);
  const { id, main } = await mainNow(read, desk.repository);
  // An attacker can give the project another name as well, and the number stays.
  const same = desk.store.withNumber(id).filter(({ repository }) => repoKey(repository) !== desk.key);
  const keep = (): true => {
    const own = desk.store.project(desk.repository) ?? project;
    for (const one of [...same, own]) desk.store.keepProject({ ...one, id, main });
    return true;
  };
  const known = [project, ...same].flatMap(({ main: before }) => before ?? []);
  const strange: Strange[] = project.id !== null && project.id !== id ? [{ kind: 'other_project' }] : [];
  for (const before of known) {
    const lost = !(await holds(read, desk.repository, main.commit, before.commit));
    if (before.branch !== main.branch || lost) strange.push({ kind: 'rewritten', before, lost });
  }
  const [first] = strange;
  if (!first) return keep();
  const facts = wasItYou(desk.name, first, main);
  const answer = await person.choose({
    ...{ facts, brief: wasItYouBriefly(desk.name, first, main), more: facts },
    ask: 'Was this you?',
    choices: [
      { value: 'yes', label: 'Yes, that was me' },
      { value: 'no', label: 'No' },
    ],
  });
  if (answer === 'yes') return keep();
  if (answer === 'no') await desk.tell(person, 'Nothing was started or uploaded.', IF_NOT_YOU);
  return false;
}

export async function isStillTheirs(desk: OwnDesk, person: Person, project: OwnProject): Promise<boolean> {
  try {
    return await isAsBefore(desk, person, project);
  } catch (error) {
    if (error instanceof Refused) throw new CliError(EXIT.problem, error.message);
    if (!(error instanceof Unanswered)) throw error;
    throw new CliError(EXIT.network, 'GitHub gave no answer that can be used. Nothing was done.');
  }
}
