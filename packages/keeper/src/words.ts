import type { Envelope } from '../../protocol/src/keys.ts';
import type { AnyLine, KeptLine } from '../../protocol/src/record.ts';

/** What people read: one sentence for each run, and an issue when something does not fit. */

export interface Problem {
  /** The title of the issue. There is one issue for each title, so it names what is special about this case. */
  title: string;
  text: string;
  /** Whether the run fails as well. When this repository can go on, it does so only until the owner closes the issue. */
  red: 'until_read' | 'until_repaired' | null;
}

const issue = (...parts: string[]): string => `${parts.join('\n\n')}\n`;
const NOTHING_TO_DO =
  '**What you have to do:** nothing. Please leave this repository as it is, because now it is needed.';
const CLOSE_IT =
  'GitHub writes to you after each run until you close this issue. Close it when you have read it. The program goes on.';
const REPAIR_IT = 'It stays red until then, also when you close this issue.';
const proofOf = (one: Envelope, other: Envelope): string =>
  `\`\`\`json\n${JSON.stringify(one)}\n${JSON.stringify(other)}\n\`\`\``;

/** `from`: who showed the second one. */
export const twoLines = ([one, other]: readonly [Envelope, Envelope], from: string): Problem => ({
  title: `Two signed lines do not fit together (${numberOf(one)} and ${numberOf(other)})`,
  text: issue(
    `The noticeboard signed both of these lines, and only one of them can be true. The second one was shown by ${from}. So somebody changed the past of the record, or has the key of the noticeboard.`,
    proofOf(one, other),
    'Everybody can check this with nothing but these two lines and the key in `settings.json`.',
    '**What this repository does:** it keeps every line that it had, and does not take the second one.',
    NOTHING_TO_DO,
    CLOSE_IT,
  ),
  red: 'until_read',
});
/** Both were signed by the board and read before, so this cannot fail. */
const numberOf = ({ payload }: Envelope): number =>
  (JSON.parse(Buffer.from(payload, 'base64').toString()) as AnyLine).number;

export const gone = ({ number, line }: KeptLine, first: string): Problem => ({
  title: `Line ${number} is not in ${first} any more`,
  text: issue(
    `This repository has line ${number}, for ${line.day}, with the signature of the noticeboard. In \`${first}\` it cannot be found. Somebody took it out there, or the repository was deleted, renamed or made private.`,
    '**What this repository does:** it keeps every line and goes on adding new ones.',
    NOTHING_TO_DO,
    CLOSE_IT,
  ),
  red: 'until_read',
});

export const damaged = (place: string): Problem => ({
  title: `${place} cannot be read any more`,
  text: issue(
    'Somebody changed a file of the record in this repository by hand. The program only ever adds lines at the end, so it cannot have done this.',
    '**What this repository does:** it adds nothing until the file is right again.',
    '**What you have to do:** open the file here at GitHub, choose "History", and look at the newest change that did not come from `github-actions`. Put back what stood there before. If you did not make that change yourself, somebody else can write here: change your password at GitHub first.',
    'If you have just changed `settings.json`, look there first: every key that the noticeboard ever had stands in it.',
    REPAIR_IT,
  ),
  red: 'until_repaired',
});

export const unknownKey = (lines: number, last: KeptLine | undefined): Problem => ({
  title: `The noticeboard signs with a key that is not in settings.json (after line ${last?.number ?? 0})`,
  text: issue(
    `It sent ${lines === 1 ? 'one line' : `${lines} lines`}, and none has a signature that this repository knows. Either the noticeboard has a new key, or somebody else answers in its place.`,
    '**What this repository does:** it adds nothing until a person has looked.',
    '**What you have to do:** read what the project says about a new key. If it says so, open `settings.json` in the first repository and copy the whole text into yours. The newest version of its program names the same key. If nobody says anything about a new key, change nothing.',
    REPAIR_IT,
  ),
  red: 'until_repaired',
});

const WHY = {
  missing: 'a line in between is missing',
  day_left_out: 'the noticeboard signed no line for the day after it',
  ahead_of_time: 'the next one is for a day that has not come yet',
} as const;
export const unclear = (why: keyof typeof WHY, last: KeptLine | undefined): Problem => ({
  title: last
    ? `The record does not go on after line ${last.number}`
    : 'The record does not begin with line 1',
  text: issue(
    `The noticeboard sent more lines, but they do not fit: ${WHY[why]}. That can be a mistake. It does not show that anybody changed something.`,
    '**What this repository does:** it keeps what comes after the gap as well, so that nobody can change it later. It asks again twice a day for what is missing.',
    '**What you have to do:** nothing.',
    CLOSE_IT,
  ),
  red: 'until_read',
});

export const stopped = ({ number, line }: KeptLine, silent: boolean): Problem => ({
  title: `The record has stopped after line ${number}`,
  text: issue(
    `The newest line is for ${line.day}. ${silent ? 'The noticeboard does not answer.' : 'The noticeboard answers, but has no newer line.'} Nothing shows that anybody changed something.`,
    '**What this repository does:** it asks again twice a day.',
    '**What you have to do:** nothing. After 60 days in which nothing happens, GitHub switches the timer off and writes to you. When the record goes on after that, open "Actions", then "keep", and press "Enable workflow".',
  ),
  red: null,
});

export interface Replaced {
  /** Lines that were here and do not count any more, the lowest number first. */
  before: readonly KeptLine[];
  /** The first of them that has another one in its place. */
  was: KeptLine;
  /** What counts now in that place. */
  instead: KeptLine;
}

export function replaced({ before, was, instead }: Replaced): Problem {
  const [first, last] = [before[0]!, before.at(-1)!];
  const isOne = before.length === 1;
  return {
    title: isOne
      ? `Line ${first.number} does not count any more, and another one came in its place`
      : `${before.length} lines do not count any more (${first.number} to ${last.number}), and others came in their place`,
    text: issue(
      `\`settings.json\` names a new key of the noticeboard. With it, ${isOne ? `the line for ${first.line.day} does` : `the lines from ${first.line.day} to ${last.line.day} do`} not count any more. This repository had fetched ${isOne ? 'it' : 'them'} before. There are two possible reasons:`,
      '- Somebody had stolen the old key and answered in the place of the noticeboard. Then what was here before is false.\n- Whoever runs the noticeboard wrote these days anew. Then what was here before is true, and the past was changed.',
      `Both have a right signature, so no program can say which one it is. This is the first day that is different, before and now:`,
      proofOf(was.envelope, instead.envelope),
      '**What this repository does:** it keeps the old lines as well, because it never deletes anything, and goes on with the new ones.',
      '**What you have to do:** read what the project says about the stolen key, and since when. If it says nothing, or names other days, please tell others about this issue. And leave this repository as it is, because now it is needed.',
      CLOSE_IT,
    ),
    red: 'until_read',
  };
}

/** `board` and `first`: whether they answered. */
export function inShort(about: {
  added: readonly KeptLine[];
  last: KeptLine | undefined;
  board: boolean;
  first: boolean;
  isCopy: boolean;
}): string {
  const { added, last, board, first, isCopy } = about;
  return [
    added.length > 0
      ? `${named(added)} added.`
      : last
        ? `Nothing new after line ${last.number} (${last.line.day}).`
        : 'There is no line yet.',
    ...(board ? [] : ['The noticeboard did not answer.']),
    ...(isCopy
      ? [first ? 'Compared with the first repository.' : 'The first repository could not be read.']
      : []),
  ].join(' ');
}

/** Also what the commit is called. */
export function named(lines: readonly KeptLine[]): string {
  const [first, last] = [lines[0]!, lines.at(-1)!];
  return lines.length === 1
    ? `Line ${last.number} (${last.line.day})`
    : `Lines ${first.number} to ${last.number} (until ${last.line.day})`;
}
