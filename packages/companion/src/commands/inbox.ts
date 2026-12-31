import { PRODUCT, type RepoRef } from '@invitedhands/protocol';
import { BOARD, type Command } from '../command.ts';
import type { Context } from '../context.ts';
import { repositoryOf } from '../discovery/scan.ts';
import { EXIT, type ExitCode } from '../errors.ts';
import {
  CHECK_ONE,
  GROUPS,
  hasReport,
  INBOX_NOTE,
  type Inbox,
  isForNamed,
  keepPrivate,
  LOOK,
  NAMED_CHECK,
  namedCheck,
  openNote,
  PRIVATE_NOTES,
  type PrivateNotes,
  READ_REPORT,
  readInbox,
  readPrivateNotes,
  reportCommand,
  SAID_BY,
} from '../maintainer/inbox.ts';
import { boardFor, noBoard, offerListing } from '../maintainer/listing.ts';
import { FINISH, finishCommand } from '../maintainer/open-checks.ts';
import { lastLook } from '../maintainer/own-look.ts';
import { IN_TERMINAL, previewLines, readCommand, readPreview, theRealThing } from '../maintainer/preview.ts';
import { projectFolder } from '../maintainer/project.ts';
import { ANSWER, answerCommand, STEP_IN } from '../maintainer/went-back.ts';
import { issueArgument, repoArgument } from '../repositories.ts';
import { fullText, localTime, plural } from '../terminal.ts';
import { warningLines } from '../watch/lines.ts';
import { noteIfHere } from '../watch/mine.ts';
import { askIfOld } from './cra.ts';

const { bin } = PRODUCT;
/** Enough for one sitting. A large project can still see everything. */
const SHOWN = 20;

/** The one that was named, or the one in the folder where the person is. */
export function projectArgument(ctx: Context, text: string | undefined, command: string): RepoRef {
  if (text !== undefined) return repoArgument(text, command);
  return repositoryOf(projectFolder(ctx.deps.cwd, undefined)) ?? repoArgument(undefined, command);
}

/** The project of the folder where this program was started, when it is one. */
export function projectHere({ deps }: Context): RepoRef | null {
  try {
    return repositoryOf(projectFolder(deps.cwd, undefined));
  } catch {
    return null;
  }
}

function lines(inbox: Inbox, all: boolean): string[] {
  return GROUPS.flatMap(({ name, title }) => {
    const items = inbox[name];
    const shown = all ? items : items.slice(0, SHOWN);
    if (shown.length === 0) return [];
    const note = name === 'open' ? openNote(shown) : null;
    return [
      '',
      `${title}:`,
      ...shown.flatMap(({ number, link, title, text, reason, said_by, notes, box }) => [
        `  #${number}, ${text}${text.endsWith('.') ? '' : '.'} ${link}`,
        ...(title ? [fullText(title, '    | ')] : []),
        ...(reason ? [`    ${SAID_BY[said_by]}`, fullText(reason, '    | ')] : []),
        ...(notes.length > 0 ? [`    ${LOOK}`, ...notes.map((note) => fullText(note, '    | '))] : []),
        ...(box ? [`    ${box.heading}`, ...box.lines.map((line) => fullText(line, '    | '))] : []),
      ]),
      ...(shown.length < items.length ? [`  And ${items.length - shown.length} more: add --all`] : []),
      ...(name === 'preview'
        ? [
            '  To read one:',
            `    ${readCommand(inbox.repository, shown[0]!.number)}`,
            `  ${theRealThing(IN_TERMINAL)}`,
          ]
        : []),
      ...(hasReport(name) ? [`  ${READ_REPORT}`, `    ${reportCommand(shown[0]!.link)}`] : []),
      ...(note ? [`  ${note}`] : []),
      ...(isForNamed(name) ? [`  ${NAMED_CHECK}`, `    ${namedCheck(name, inbox.repository)}`] : []),
      ...(name === 'asks_you'
        ? [`  ${ANSWER}`, ...shown.map(({ number }) => `    ${answerCommand(inbox.repository, number)}`)]
        : []),
      ...(name === 'went_back' ? [`  ${STEP_IN}`, `    ${answerCommand(inbox.repository, '<issue>')}`] : []),
      ...(name === 'yours'
        ? [`  ${FINISH}`, ...shown.map(({ number }) => `    ${finishCommand(inbox.repository, number)}`)]
        : []),
    ];
  });
}

/** For a person at their own terminal. An assistant that runs this command is told that there may be some, and no more. */
function privateLines(notes: PrivateNotes, repo: RepoRef, all: boolean): string[] {
  if (notes.state !== 'some') return [];
  const { fresh, read, more, list } = notes;
  const people = list.length > 0 ? ['', ...list] : [];
  const shown = (all ? [...fresh, ...read] : [...fresh]).sort((a, b) => a.number - b.number || a.at - b.at);
  const one = read.length === 1;
  const older = `${plural(read.length, 'private note')} that somebody has read before`;
  if (shown.length + read.length === 0) return people;
  if (shown.length === 0)
    return [...people, '', `There ${one ? 'is' : 'are'} ${older}. To see ${one ? 'it' : 'them'}, add --all`];
  return [
    ...people,
    '',
    'Only for you, from people who reviewed:',
    ...shown.flatMap(({ number, part, objects, at, said }) => [
      `  #${number}, ${objects ? 'an objection' : 'a remark, which is no objection'}${part === null ? '' : ` to all parts together, from whoever read #${part}`}, ${localTime(at)}. https://github.com/${repo.owner}/${repo.name}/issues/${number}`,
      `    ${SAID_BY.volunteer}`,
      ...said.map((text) => fullText(text, '    | ')),
    ]),
    ...(all || read.length === 0 ? [] : [`  And ${older}: add --all`]),
    ...(more > 0
      ? [
          `  And ${plural(more, 'more private note')}. ${more === 1 ? 'It comes' : 'They come'} when you ask again.`,
        ]
      : []),
    ...keepPrivate(repo).map((line) => `  ${line}`),
  ];
}

/** Nothing public says that there are some, so without a look the person has to know how to look. */
function aboutPrivate(notes: PrivateNotes | null, repo: RepoRef, board: string): string[] {
  const again = `${bin} inbox ${repo.owner}/${repo.name}`;
  if (notes === null)
    return [`${PRIVATE_NOTES} You see them when you type this in your own terminal:`, `  ${again}`];
  if (notes.state === 'some') return [];
  if (notes.state === 'none')
    return [
      `There are no private notes for ${notes.login}. Only an account that may approve work in this project gets them.`,
    ];
  if (notes.state === 'unknown') return [`Your private notes could not be read now: ${notes.why}`];
  return [
    `${PRIVATE_NOTES} To see them, connect this computer with a GitHub account that may approve work there:`,
    `  ${bin} connect --board ${board}`,
  ];
}

const inbox: Command = {
  name: 'inbox',
  summary: 'See what waits for you in your project.',
  usage: ['inbox <owner/name>', 'inbox', 'inbox <owner/name> --preview <issue>'],
  about: [
    'One list: the pull requests that volunteers made or checked, and what you asked for and nobody can start on, with',
    'the reason. It needs no account and changes nothing. Without a name it uses the project in this folder. Merging',
    'stays with you, on GitHub. Lines with | in front are text by other people.',
    '',
    'On a connected computer it also shows the notes that reviewers left for the maintainers of this project alone.',
  ],
  options: {
    board: BOARD,
    preview: {
      type: 'string',
      value: 'issue',
      help: 'Show the finished change for this issue, in a project that wants only previews. Nothing is sent.',
    },
    all: { type: 'boolean', help: `Show everything, not only ${SHOWN} of each kind.` },
    json: { type: 'boolean', help: 'Print the list as JSON.' },
  },
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const repo = projectArgument(ctx, args.rest[0], 'inbox');
    const board = await boardFor(ctx, args.text('board'));
    if (board === null) throw noBoard(ctx, `inbox ${repo.owner}/${repo.name}`);
    const preview = args.text('preview');
    if (preview !== null) {
      const issue = issueArgument(preview, 'inbox --preview 40');
      ctx.term.print(...previewLines(await readPreview(ctx, repo, issue, board), repo, IN_TERMINAL));
      return EXIT.ok;
    }
    const json = args.flag('json');
    let found = await readInbox(ctx, repo, board);
    if (found.to_register && ctx.attended && !json && (await offerListing(ctx, repo, board)))
      found = await readInbox(ctx, repo, board, lastLook(ctx, repo));
    if (json) {
      ctx.term.json(found);
      return EXIT.ok;
    }
    // Asking counts as reading, so nobody asks when no person sees the answer.
    const notes = ctx.attended ? await readPrivateNotes(ctx, repo, board) : null;
    const seen = notes?.state === 'some' ? [...notes.fresh, ...notes.read] : [];
    const some = GROUPS.some(({ name }) => found[name].length > 0);
    if (ctx.attended) noteIfHere(ctx, repo);
    ctx.term.print(
      ...warningLines(ctx),
      found.summary,
      ...(found.limit ? [found.limit] : []),
      ...found.about_project,
      ...(found.to_register ? [found.to_register] : []),
      ...(notes ? privateLines(notes, repo, args.flag('all')) : []),
      ...found.goals
        .filter(({ goal }) => !seen.some(({ number, part }) => number === goal && part !== null))
        .flatMap(({ text }) => ['', text]),
      ...lines(found, args.flag('all')),
      ...(found.more ? ['', 'There are more. These are the first ones.'] : []),
      ...(found.not_listed ? ['', found.not_listed] : []),
      '',
      ...(some ? [INBOX_NOTE] : []),
      CHECK_ONE,
      `  ${bin} check <link of the pull request>`,
      ...aboutPrivate(notes, repo, board),
    );
    await askIfOld(ctx, repo);
    return EXIT.ok;
  },
};

export const inboxCommands = [inbox];
