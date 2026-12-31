import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CLAIM_WORDS, type Policy, PRODUCT } from '@invitedhands/protocol';
import { stringify } from 'yaml';
import type { Folder } from '../discovery/folder.ts';
import { CliError, EXIT } from '../errors.ts';
import { type Question, yesNo } from '../flow/person.ts';
import { lstatOrNull } from '../state/files.ts';
import { approvalLabel, kindLabel } from './labels.ts';

/**
 * A form at GitHub with the fields of `ask`, so that a maintainer can ask without this program. GitHub turns each field
 * into a heading with the text below it, and the board reads the list from there. Anybody can fill it in, so it puts no
 * label on. It belongs to the project afterwards and is no part of the policy.
 */

export const FORM_PATH = '.github/ISSUE_TEMPLATE/ai-contribution.yml';

const quoted = (label: string): string => `"${label}"`;

/** For the kind of work. Empty when the project accepts only one. */
const kindLabels = (policy: Policy): string[] => [
  ...new Set(policy.tasks.types.flatMap((kind) => kindLabel(policy, kind) ?? [])),
];

/** Whoever approves has to know this, on GitHub and at the end of the setup. */
export function howToApprove(policy: Policy): string {
  const kinds = kindLabels(policy);
  const label = quoted(approvalLabel(policy));
  return `Two minutes after the issue was created or later, ${kinds.length > 0 ? `first put a label for the kind of work on (${kinds.map(quoted).join(', ')}), then ${label}` : `put the label ${label} on`}. That is your approval of exactly this text.`;
}

export function issueForm(policy: Policy): string {
  const { credit } = policy.submission;
  const us = credit === false ? '' : `, through [${PRODUCT.name}](${PRODUCT.home})`;
  const field = (id: string, attributes: Record<string, string>, required: boolean) => ({
    ...{ type: 'textarea', id, attributes },
    ...(required ? { validations: { required } } : {}),
  });
  const form = {
    name: 'A wish that AI of volunteers can work on',
    description: 'Say what should change, and what is true when it is done.',
    body: [
      {
        type: 'markdown',
        attributes: {
          value: [
            `Anybody can write down a wish here. AI of volunteers can work on it${us}, but only after a maintainer of this project has read it and put the label ${quoted(approvalLabel(policy))} on. This form puts no label on.`,
            `People go first: if you would like to do it yourself, write "${CLAIM_WORDS}" in a comment afterwards.`,
            'Is it about a security hole? Then please do not write it here, because everybody can read it.',
            `**For maintainers:** ${howToApprove(policy)}`,
          ].join('\n\n'),
        },
      },
      field(
        'what',
        {
          label: 'What should change?',
          description: 'In short, plain sentences. Say what is not part of it.',
        },
        true,
      ),
      field(
        'why',
        { label: 'Why', description: 'Who has which problem today? You can leave this empty.' },
        false,
      ),
      field(
        'criteria',
        {
          label: 'Acceptance criteria',
          description:
            'What is true when it is done? One statement in each line, with a dash in front. Somebody has to be able to check each one. Without this list nobody can start.',
          value: '- ',
        },
        true,
      ),
    ],
  };
  return `# A form for new issues. Written by "${PRODUCT.bin} policy init", and yours to change.\n# Please add no "labels:" here. Anybody can fill in this form, and your label is your approval.\n${stringify(form, { lineWidth: 0 })}`;
}

export const hasForm = (folder: Folder): boolean => lstatOrNull(path.join(folder.root, FORM_PATH)) !== null;

/** A project that asks for work on issues and has no such form. */
export const lacksForm = (folder: Folder, policy: Policy): boolean =>
  policy.tasks.types.length > 0 && !hasForm(folder);

export function aboutForm(folder: Folder): string[] {
  const others = lstatOrNull(path.join(folder.root, path.dirname(FORM_PATH))) !== null;
  return [
    `GitHub can show a form for your wishes, with the same questions as "${PRODUCT.bin} ask". Then you can ask on GitHub alone. This writes one more file: ${FORM_PATH}`,
    `${others ? 'It is then listed next to the forms that your project has.' : 'Whoever opens an issue then chooses between this form and an empty issue.'} It puts no label on. That stays your approval.`,
  ];
}

export const mayWriteForm = (folder: Folder, policy: Policy): Question<'yes' | 'no'> => ({
  facts: ['', ...aboutForm(folder)],
  ask: 'Write this form too?',
  choices: yesNo('Yes, write it too', 'No, thanks'),
  details: { label: 'Show me the file first', text: issueForm(policy) },
});

/** Only after a yes of a person. A file that is there is never replaced, and no folder may lead anywhere else. */
export function writeForm(folder: Folder, policy: Policy): string {
  const file = path.join(folder.root, FORM_PATH);
  const refuse = (why: string): never => {
    throw new CliError(EXIT.problem, `${why} The form was not written.`);
  };
  try {
    for (const dir of [path.dirname(path.dirname(file)), path.dirname(file)]) {
      if (!lstatOrNull(dir)) mkdirSync(dir);
      if (!lstatOrNull(dir)?.isDirectory()) refuse(`${dir} is not a real folder.`);
    }
    writeFileSync(file, issueForm(policy), { flag: 'wx', mode: 0o644 });
  } catch (error) {
    if (error instanceof CliError) throw error;
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EEXIST') refuse(`${FORM_PATH} exists already, and this program never replaces it.`);
    refuse(`This computer does not let us write ${file} (${code}).`);
  }
  return file;
}
