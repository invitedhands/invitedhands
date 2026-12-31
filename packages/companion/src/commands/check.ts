import {
  checkPullRequestUrl,
  type PullCheckResult,
  type PullCheckStatus,
  parsePullRequestUrl,
  placeOf,
  type Remark,
} from '@invitedhands/github';
import { type CheckReport, PRODUCT } from '@invitedhands/protocol';
import { BOARD, type Command } from '../command.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { originArgument } from '../flow/setup.ts';
import { TOKEN_VARIABLE } from '../maintainer/personal-token.ts';
import { fullText, minute, safe } from '../terminal.ts';
import { boardKey } from './verify.ts';

const EXIT_FOR: Record<PullCheckStatus, ExitCode> = {
  genuine: EXIT.ok,
  altered: EXIT.problem,
  forged: EXIT.problem,
  withdrawn: EXIT.problem,
  checked: EXIT.ok,
  objections: EXIT.problem,
  no_code: EXIT.problem,
  // The code is real, but GitHub does not show who reviewed the change.
  unconfirmed: EXIT.problem,
  unknown: EXIT.network,
};

interface Trust {
  board: string;
  board_key: string | readonly string[];
}

/**
 * What nobody has to type: the board of this computer first, then the public one. The keys of that one come with
 * the program and never from the service itself, because that would prove nothing.
 */
export async function knownTrust(ctx: Context): Promise<Trust[]> {
  const identity = await ctx.keys.load().catch(() => null);
  const { board, board_keys } = PRODUCT;
  return [
    ...(identity?.enrolled ? [{ board: identity.board, board_key: identity.enrolled.board_key }] : []),
    ...(board && board_keys.length > 0 ? [{ board, board_key: board_keys }] : []),
  ];
}

/** The key must never come from the board or the pull request in the same run. That would prove nothing. */
async function expected(ctx: Context, given: string | null, keys: string[]): Promise<Trust> {
  const known = await knownTrust(ctx);
  const board = given === null ? known[0]?.board : originArgument(given);
  if (board === undefined) {
    throw new CliError(
      EXIT.usage,
      'It is not known which noticeboard to ask. It hands out the work and signs what was verified.',
      'Add --board <url> and --board-key <key>. Both are published by the people who run it.',
    );
  }
  if (keys.length > 0) return { board, board_key: keys.map(boardKey) };
  const trust = known.find((one) => one.board === board);
  if (trust) return trust;
  throw new CliError(
    EXIT.usage,
    'The public key of the board is missing.',
    'Add --board-key <key>. Take it from a source you trust, not from the pull request.',
  );
}

/** Without a board and keys, those that are known already are used. */
export async function checkLink(
  ctx: Context,
  link: string,
  board: string | null,
  keys: string[],
): Promise<PullCheckResult> {
  if (!parsePullRequestUrl(link)) {
    throw new CliError(
      EXIT.usage,
      'That is not a link to a pull request.',
      'It looks like https://github.com/owner/name/pull/123',
    );
  }
  const trust = await expected(ctx, board, keys);
  const token = ctx.deps.env[TOKEN_VARIABLE];
  return checkPullRequestUrl(link, {
    ...trust,
    fetch: ctx.deps.fetch,
    record: ctx.deps.record,
    ...(token ? { github_token: token } : {}),
  });
}

/** More than that nobody reads. Each one that is shown is whole. */
const MOST_REMARKS = 20;

/** Our words first, and behind the bar everything that the reviewer wrote, the name of the file as well. */
const remarkLines = (remark: Remark): string[] => [
  `  ${remark.what}:`,
  ...[placeOf(remark), remark.text].flatMap((text) => (text ? [fullText(text, '    | ')] : [])),
];
const allRemarks = (remarks: Remark[]): string[] => [
  ...remarks.slice(0, MOST_REMARKS).flatMap(remarkLines),
  ...(remarks.length > MOST_REMARKS
    ? [`  And ${remarks.length - MOST_REMARKS} more. To read all of them, add --json`]
    : []),
];

/** For a pull request that a maintainer asked volunteers to look at. The whole commits stand in the JSON. */
const reportLine = ({ issued_at, base_branch, head_commit }: CheckReport): string =>
  `The report is from ${minute(issued_at)}. It is about commit ${head_commit.slice(0, 12)}, and about ${safe(base_branch, 250)} as it was when this change branched off. After another push it needs the label again.`;

export function checkLines(result: PullCheckResult): string[] {
  const { certificate, report, status, objections, remarks } = result;
  const signed = [result.signers, result.reported].flatMap((line) =>
    line === null ? [] : [safe(line, 1200)],
  );
  const problems = result.problems.slice(0, 30).map((problem) => `  ${safe(problem, 300)}`);
  // What is wrong comes first there, and who signed it at the end.
  const isAgainst = status === 'objections';
  return [
    result.summary,
    ...(isAgainst ? ['', ...allRemarks(objections), ...problems, '', result.done.join(' ')] : signed),
    ...(status === 'checked'
      ? ['That does not mean it is free of mistakes, wanted by the project or approved for merging.']
      : []),
    ...(remarks.length > 0
      ? ['Smaller things that they noticed, and that stop nothing:', ...allRemarks(remarks)]
      : []),
    ...(isAgainst ? [] : problems),
    ...(result.notes.length > 0
      ? [
          'Look at this yourself before you merge:',
          ...result.notes.slice(0, 30).map((note) => `  ${safe(note, 600)}`),
        ]
      : []),
    ...(report
      ? [reportLine(report)]
      : result.head_commit
        ? [`Looked at commit ${result.head_commit}. A later push needs a new check.`]
        : []),
    ...(isAgainst ? signed : []),
    ...(certificate && status === 'genuine'
      ? [
          // When somebody else opened it, the first sentence says who, with the names that GitHub shows.
          `Verified on ${minute(certificate.issued_at)} for issue #${certificate.issue}${certificate.opened_by ? '' : `, opened by ${safe(certificate.submitter_login, 40)}`}.`,
          'It is unchanged since then. Whether it is right for your project is still your decision.',
        ]
      : []),
  ];
}

const check: Command = {
  name: 'check',
  summary: 'Check whether a pull request is what was verified, and what others found.',
  usage: [
    'check https://github.com/owner/name/pull/123',
    'check <pull request link> --board <url> --board-key <key>',
  ],
  about: [
    'For maintainers, and for anyone else. Needs no account and changes nothing. Asks GitHub for the pull request as it',
    'is now, asks the board for the certificate behind its code, and compares every file.',
    '',
    'Start a check here, in the GitHub Action or at an address you know. Never follow a link inside the pull request:',
    'a false pull request can link to a false checker.',
    '',
    'The command succeeds for two answers. "Genuine": it came from this network and is unchanged since it was verified.',
    '"Checked": a maintainer asked for a check, other people reviewed exactly this commit, and no objection stands.',
    'Neither means free of mistakes, and only the maintainers decide about merging.',
  ],
  options: {
    board: BOARD,
    'board-key': {
      type: 'string',
      multiple: true,
      value: 'key',
      help: 'Its public key. Default: the one this computer knows. Repeat it during a planned key change.',
    },
    json: { type: 'boolean', help: 'Print the result as JSON.' },
  },
  positionals: { min: 1, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const link = args.rest[0]!;
    const result = await checkLink(ctx, link, args.text('board'), args.list('board-key'));
    if (args.flag('json')) ctx.term.json({ link, ...result });
    else ctx.term.print(...checkLines(result));
    return EXIT_FOR[result.status];
  },
};

export const checkCommands = [check];
