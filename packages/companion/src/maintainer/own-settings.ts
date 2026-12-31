import type { AgentAdapter } from '../contracts.ts';
import type { Person } from '../flow/person.ts';
import type { HowOftenRead } from '../own/index.ts';
import { safe } from '../terminal.ts';
import type { OwnDesk } from './own-desk.ts';
import type { OwnProject } from './own-store.ts';

/** What a maintainer chooses once for their project: who writes, who reads, the tests, and whether `gh` may be used. */

/** `gh` holds the login of the person, so using it is a question of its own. False: they do it by hand. */
export async function allowLogin(
  desk: OwnDesk,
  person: Person,
  project: OwnProject,
  why: string,
): Promise<OwnProject> {
  if (!desk.ctx.deps.gh || project.github_login !== null) return project;
  const answer = await person.choose({
    facts: [
      '',
      `The program "gh" by GitHub is on this computer, and it holds your login. ${why}`,
      `  This program never sees the login. For ${desk.name} it would only read what is there, add a branch after your yes to a change, and open a pull request from it. It never merges or deletes anything.`,
    ],
    ask: `May this program use "gh" for ${desk.name}?`,
    choices: [
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No, I do that by hand' },
    ],
  });
  if (answer === null) return project;
  const next = { ...project, github_login: answer === 'yes' };
  desk.store.keepProject(next);
  return next;
}

/** What somebody can choose and does not have to. */
export async function changeSettings(desk: OwnDesk, person: Person): Promise<string[]> {
  const agents = await desk.agents();
  let project = desk.settingsOf(agents[0]!.id);
  const named = (id: string | null): string =>
    agents.find((agent) => agent.id === id)?.display_name ?? safe(id ?? 'none', 60);
  const OFTEN: Record<HowOftenRead, string> = {
    when_it_matters: 'a second time when more is at stake',
    always_twice: 'always twice',
    always_once: 'always once',
  };
  for (;;) {
    const { writer, reader, run_tests, how_often_read, github_login }: OwnProject = project;
    const part = await person.choose({
      facts: ['', `Your own AI on ${desk.name}:`],
      ask: 'What do you want to change?',
      choices: [
        ...(agents.length > 1
          ? ([
              { value: 'writer', label: `Who writes: ${named(writer)}` },
              { value: 'reader', label: `Who reads the change: ${named(reader ?? writer)}` },
            ] as const)
          : []),
        { value: 'often', label: `How often a change is read: ${OFTEN[how_often_read]}` },
        {
          value: 'tests',
          label: `Run the tests of the project on this computer: ${run_tests ? 'yes, in a container' : 'no'}`,
        },
        ...(desk.ctx.deps.gh
          ? ([
              {
                value: 'login',
                label: `Use my GitHub login in "gh": ${github_login === null ? 'ask me' : github_login ? 'yes' : 'no'}`,
              },
            ] as const)
          : []),
        { value: 'done', label: 'Nothing, close this' },
      ],
    });
    if (part === null || part === 'done') return ['Your settings are saved.'];
    const next = await oneSetting(desk, person, project, part, agents, OFTEN);
    if (next) {
      project = next;
      desk.store.keepProject(next);
    }
  }
}

async function oneSetting(
  desk: OwnDesk,
  person: Person,
  project: OwnProject,
  part: 'writer' | 'reader' | 'often' | 'tests' | 'login',
  agents: AgentAdapter[],
  often: Record<HowOftenRead, string>,
): Promise<OwnProject | null> {
  if (part === 'login') {
    const asked = await allowLogin(desk, person, { ...project, github_login: null }, 'It can be used here.');
    // Without an answer, the one from before counts.
    return asked.github_login === null ? null : asked;
  }
  if (part === 'often') {
    const how_often_read = await person.choose<HowOftenRead>({
      facts: [
        'The second reading only asks whether the change is safe. It matters for issues by strangers, for files that can run something, and when your policy says that much is at stake. It uses about a third more.',
      ],
      ask: 'How often should your AI read a finished change?',
      choices: (Object.entries(often) as [HowOftenRead, string][]).map(([value, label]) => ({
        value,
        label: label.charAt(0).toUpperCase() + label.slice(1),
      })),
    });
    return how_often_read && { ...project, how_often_read };
  }
  if (part === 'tests') {
    const answer = await person.choose({
      facts: [
        'Then the code of the change runs on this computer, in a closed container without a network. No container is perfectly tight, so say no on a computer from which nothing may ever get out. You need Docker or Podman for it.',
        'With a no, your project tests the pull request at GitHub, as always.',
      ],
      ask: 'Should the tests of your project run here?',
      choices: [
        { value: 'yes', label: 'Yes, in a container' },
        { value: 'no', label: 'No' },
      ],
    });
    return answer && { ...project, run_tests: answer === 'yes' };
  }
  const id = await person.choose({
    facts: part === 'reader' ? ['Another AI sees other mistakes than the one that wrote the change.'] : [],
    ask: part === 'writer' ? 'Who should write?' : 'Who should read the change?',
    choices: agents.map(({ id: value, display_name }) => ({ value, label: display_name })),
  });
  if (!id) return null;
  const next = part === 'writer' ? { ...project, writer: id } : { ...project, reader: id };
  return { ...next, reader: next.reader === next.writer ? null : next.reader, at: desk.ctx.deps.now() };
}
