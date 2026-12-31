import {
  AI_TITLE,
  assistantName,
  bySeverity,
  changesetStats,
  inertText,
  PRODUCT,
} from '@invitedhands/protocol';
import { plural } from '../terminal.ts';
import type { LookFirst, OwnResult, Reading } from './types.ts';

/**
 * What stands in the pull request for a change by the maintainer's own AI. Many projects have helpers that obey only
 * the maintainer, and this text is by the maintainer. So no word of an issue or of an AI is in the title, and below it
 * they stand only in code spans, where a mention or a command does nothing.
 */

export type WrittenResult = Extract<OwnResult, { outcome: 'written' }>;

const MOST_LISTED = 10;

/** The number is no link, because without its sign GitHub does not follow it. */
const titleOf = ({ request, changeset }: WrittenResult): string =>
  request.kind === 'issue'
    ? `${AI_TITLE}Change for issue ${request.number}`
    : `${AI_TITLE}Change of ${plural(changeset.files.length, 'file')}`;

function lookFirst({ look_first, tests_run_in, look_first_is_complete }: WrittenResult): string[] {
  const secrets = (one: LookFirst): boolean => one.runs_in.some(({ reaches_secrets }) => reaches_secrets);
  const lines = look_first.slice(0, MOST_LISTED).map((one) => {
    const itself = one.runs_in.some(({ workflow }) => workflow === one.path);
    const where = one.runs_in.slice(0, 3).map(({ workflow }) => inertText(workflow, 120));
    const reaches = secrets(one) ? ', which can use secrets of the project' : '';
    const says = [
      ...(itself
        ? [`is a workflow${reaches}`]
        : where.length > 0
          ? [`runs in ${where.join(', ')}${reaches}`]
          : []),
      ...(one.is_off_limits
        ? ['is a file that AI may not change without a yes, and got one for this change']
        : []),
    ];
    return `- ${inertText(one.path, 160)} ${says.join(', and ')}.`;
  });
  if (look_first.length > MOST_LISTED) lines.push(`- ${look_first.length - MOST_LISTED} more files.`);
  if (tests_run_in.length > 0)
    lines.push(
      '- A workflow that can use secrets runs the tests of the project, so all code of this change runs there.',
    );
  else if (!look_first_is_complete)
    lines.push('- More files of this change may run next to secrets than a program could find.');
  return lines.length > 0 ? ['**Look here first**', '', ...lines, ''] : [];
}

const SAYS = { no_objection: 'has no objection', objects: 'objects', unsure: 'could not judge it' } as const;

function readingLine({ asked, says, assistant, model, summary, findings }: Reading, author: string): string {
  const name = assistantName({ adapter: assistant, model });
  const who = name === author ? 'The same AI' : `Another AI (\`${name}\`)`;
  const what = asked === 'safe' ? 'only for whether it is safe' : 'for whether it is right and safe';
  return `- ${who} read it ${what}, and ${says === 'no_objection' && findings.length === 0 ? 'found nothing' : SAYS[says]}${says === 'no_objection' ? '' : `: ${inertText(summary, 300)}`}.`;
}

function risks(readings: readonly Reading[]): string[] {
  const found = readings
    .flatMap(({ findings }) => findings)
    .filter(({ severity }) => severity !== 'info')
    .sort(bySeverity);
  const lines = found
    .slice(0, 5)
    .map(
      ({ severity, summary, path }) =>
        `- ${severity}: ${inertText(summary, 240)}${path ? ` (${inertText(path, 120)})` : ''}`,
    );
  return [
    '**Known risks**',
    '',
    ...(lines.length > 0 ? lines : ['- The AI reported none. That is not proof there are none.']),
    // In every one, also when there is nothing. Otherwise the line itself would tell attackers where to look.
    '- Problems in code that was there before are never named here, because attackers could use them.',
    '',
  ];
}

/** Whoever sees the pull request has to read this before anything else. */
export const FIRST_WORDS = "**The maintainer's own AI wrote this, and nobody else has checked it.**";

/** `login`: null when nobody knows yet with which account the person opens it. */
export function ownPullRequest(
  result: WrittenResult,
  login: string | null,
): { title: string; body: string; assistant: string } {
  const { request, changeset, copy_of, written_by, readings, tested, summary, credit } = result;
  const assistant = assistantName({ adapter: written_by.assistant, model: written_by.model });
  const { files, added, removed } = changesetStats(changeset);
  const lines = [
    `${FIRST_WORDS} Please read it before you merge it. ${assistant.startsWith('AI') ? `It was an ${assistant}` : `It was \`${assistant}\``}${login === null ? '' : `, for the account ${inertText(login, 40)}`}.`,
    '',
    ...(request.kind !== 'issue'
      ? []
      : // In a copy, a number can show up in the original.
        [copy_of === null ? `Closes #${request.number}.` : `It is about issue ${request.number} here.`, '']),
    `**Change** (${plural(files, 'file')}, +${added} −${removed}), in the words of the AI: ${inertText(summary, 500)}`,
    '',
    ...lookFirst(result),
    '**What was done before**',
    '',
    ...readings.map((one) => readingLine(one, assistant)),
    '- That is no proof. What misled the author can mislead a reader as well.',
    tested
      ? '- The commands of the project ran on it on that computer, and what passed before still passes.'
      : '- No tests were run. Look at their result here before you merge.',
    '',
    ...risks(readings),
    'After you merge it, all code of the project can run in its workflows.',
    ...(credit ? ['', `Made with [${PRODUCT.name}](${PRODUCT.home}).`] : []),
  ];
  return { title: titleOf(result), body: lines.join('\n'), assistant };
}
