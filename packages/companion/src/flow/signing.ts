import { safe } from '../terminal.ts';
import { type Person, type Typist, yesNo } from './person.ts';

/** What only a person can say about a change that goes to a project: their signature, and the name in the commit. */

export type SignOff = 'none' | 'dco' | 'cla';
export interface Author {
  name: string;
  email: string;
}

const QUESTIONS: Record<Exclude<SignOff, 'none'>, (project: string) => { facts: string[]; ask: string }> = {
  dco: (project) => ({
    facts: [
      '',
      `${project} uses the Developer Certificate of Origin: https://developercertificate.org`,
      'By signing off you state that you have the right to submit this change under the licence of the project. Consider that an AI wrote it. Read the certificate first. If you agree, a line "Signed-off-by" with your name and address is added to the commit, and everybody can read it.',
    ],
    ask: `Do you certify this for this change in ${project}?`,
  }),
  cla: (project) => ({
    facts: [
      '',
      `${project} requires a contributor licence agreement. You sign it yourself, in the way the project describes. This program cannot do it and adds nothing for it.`,
    ],
    ask: 'Have you signed it, or will you when the project asks?',
  }),
};

/** Whether the person confirmed what the project asks for. Without that, the change cannot go there. */
export async function askToSign(person: Person, kind: SignOff, project: string): Promise<boolean> {
  if (kind === 'none') return true;
  const answer = await person.choose({
    ...QUESTIONS[kind](project),
    choices: yesNo(kind === 'dco' ? 'Yes, I sign it off' : 'Yes', 'No, do not send it'),
  });
  return answer === 'yes';
}

const PRIVATE = 'GitHub shows an address for you that hides your own: https://github.com/settings/emails';

/** `known`: what Git on this computer has. Null when nobody answered. */
export async function askAuthor(person: Typist, known: Author | null): Promise<Author | null> {
  const facts = ['', 'The commit carries a name and an address. Everybody can read them, for ever.', PRIVATE];
  if (known) {
    const answer = await person.choose({
      facts,
      ask: `Should it be ${safe(known.name, 200)} <${safe(known.email, 200)}>, as in your Git?`,
      choices: yesNo('Yes', 'No, I type others'),
    });
    if (answer !== 'no') return answer && known;
  }
  const typed = await person.fill({
    facts: known ? [] : facts,
    fields: [
      { name: 'name', label: 'Name', length: { min: 1, max: 200 } },
      { name: 'email', label: 'Address', length: { min: 3, max: 200 } },
    ],
  });
  return typed?.name && typed.email ? { name: typed.name, email: typed.email } : null;
}
