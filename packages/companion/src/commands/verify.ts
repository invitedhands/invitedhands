import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  changesetStats,
  type Evidence,
  EvidenceSchema,
  type GateCheck,
  type GateResult,
  PRODUCT,
} from '@invitedhands/protocol';
import type { Args, Command } from '../command.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { checkEvidence, type EvidenceReport, ONLY_IN_FILE } from '../evidence.ts';
import { VERDICT } from '../flow/result-words.ts';
import { pullRequestLink } from '../state/history.ts';
import { minute, safe, table } from '../terminal.ts';

const { bin } = PRODUCT;

function readEvidence(file: string): Evidence {
  let text: string;
  try {
    if (statSync(file).size > 4 * 1024 * 1024) throw new CliError(EXIT.problem, `${file} is too large.`);
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(EXIT.usage, `${file} cannot be read.`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CliError(EXIT.problem, `${file} is not JSON.`);
  }
  const parsed = EvidenceSchema.safeParse(data);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  throw new CliError(
    EXIT.problem,
    `${file} is not an evidence file this version understands: ${issue.path.join('.') || 'top level'}: ${safe(issue.message)}`,
  );
}

const ROLE = {
  implementer: 'wrote it',
  correctness: 'reviewed it for mistakes',
  security: 'reviewed it for security',
  test_run: 'ran the tests',
  final: 'made the final check',
};
const DECISION: Record<GateResult['decision'], string> = {
  qualified: 'everything needed is there',
  pending: 'something is still missing',
  changes_requested: 'changes are needed',
  rejected: 'it is turned down',
};

/** Tests run without an AI, and then the statement names none. */
function doneWith({ performed_by, agent }: EvidenceReport['opened'][number]['predicate']): string[] {
  if (performed_by === 'person') return ['by hand', ''];
  if (agent.adapter === 'none') return ['by the program', 'without an AI'];
  return ['with an assistant', safe(agent.model || agent.provider || 'unknown', 60)];
}

export function reviewerRows(report: EvidenceReport): string[][] {
  return report.opened.map(({ predicate, assigned_role, by }) => [
    `  ${safe(by.owner, 40)}`,
    ROLE[assigned_role],
    ...doneWith(predicate),
    VERDICT[predicate.verdict],
  ]);
}

const checkRow = ({ id, status, detail }: GateCheck): string[] => [
  `  ${status === 'note' ? 'worth a look' : status}`,
  safe(id.replaceAll('_', ' '), 60),
  safe(detail, 160),
];

function keyArgument(args: Args): string | null {
  const key = args.text('board-key');
  return key === null ? null : boardKey(key);
}

export function boardKey(key: string): string {
  if (/^[A-Za-z0-9+/]{43}=$/.test(key)) return key;
  throw new CliError(EXIT.usage, '--board-key must be a base64 key of 44 characters.');
}

/** The key remembered from connecting, for people who are both supporter and maintainer. */
async function enrolledKey(ctx: Context): Promise<string | null> {
  try {
    return (await ctx.keys.load())?.enrolled?.board_key ?? null;
  } catch {
    return null;
  }
}

function aboutFile({ task, changeset, candidate_digest, decided_at }: Evidence): string[] {
  const stats = changesetStats(changeset);
  return [
    `Change for ${task.repository.owner}/${task.repository.name}, issue #${task.issue.number}`,
    `  ${stats.files} files, ${stats.added} lines added, ${stats.removed} removed, based on commit ${task.baseline.commit}`,
    `  Fingerprint: ${candidate_digest}`,
    `  Decided: ${minute(decided_at)}`,
    '',
  ];
}

/** What was computed again here. */
const whatHolds = (report: EvidenceReport, gate: GateResult): string[] => [
  'You can rely on this, because it was recomputed here:',
  '  The change, the task and the policy match their fingerprints.',
  `  All ${report.opened.length} statements are signed by the keys in the file and are about exactly this change.`,
  `  The release rules, applied again, give: ${DECISION[gate.decision]}.`,
  report.certificate === 'valid'
    ? '  The expected board signed the certificate, and the file was not changed since.'
    : '  Not checked: who issued this file, see the end.',
  '',
  'The rules in detail:',
  table(gate.checks.map(checkRow)),
  ...(report.only_in_file.length > 0
    ? ['', `${ONLY_IN_FILE}:`, table(report.only_in_file.map(checkRow))]
    : []),
  ...(report.unknown_fields.length > 0
    ? [
        '',
        'Not checked, because these parts of the file came later than this program. A newer version knows them:',
        `  ${report.unknown_fields
          .slice(0, 10)
          .map((name) => safe(name, 60))
          .join(', ')}`,
      ]
    : []),
];

const whoTookPart = (report: EvidenceReport): string[] => [
  '',
  'Who took part:',
  table(reviewerRows(report)),
  '',
  'Reported by the board, so this file alone cannot prove it:',
  '  Which GitHub account each key belongs to, that the issue was still approved, and the time of the decision.',
  '',
  'Reported by the people themselves, so nobody can prove it:',
  '  Whether a person or an assistant did a review, which model was used, what the reviews say, and the test results.',
  '  To check the tests, run them on the change yourself.',
];

const theRest = (report: EvidenceReport, { residual_findings: known, simulated }: GateResult): string[] => [
  ...(known.length > 0
    ? ['', 'Known, not blocking:', ...known.map((item) => `  ${item.severity}: ${safe(item.summary, 600)}`)]
    : []),
  ...(report.certificate !== 'valid'
    ? [
        '',
        'NOT PROVEN YET: anyone can make up a file that agrees with itself. Run this again with --board-key.',
      ]
    : []),
  ...(simulated ? ['', `This is a simulation. ${PRODUCT.name} never releases simulated work.`] : []),
];

const verify: Command = {
  name: 'verify',
  summary: 'Check the evidence behind a change without a network, for people who want to know exactly.',
  usage: ['verify <evidence.json>', 'verify <evidence.json> --board-key <key>'],
  about: [
    'Recomputes all fingerprints, checks every signature and applies the release rules again. Needs no account and',
    'no network, and says which parts nobody can prove.',
  ],
  options: {
    'board-key': {
      type: 'string',
      value: 'key',
      help: 'Public key of the board, from its website or another source you trust. Default: the one this computer is connected with.',
    },
  },
  positionals: { min: 1, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const evidence = readEvidence(path.resolve(ctx.deps.cwd, args.rest[0]!));
    const { pull_request: pull, issue, repository } = evidence.task;
    if (pull)
      throw new CliError(
        EXIT.usage,
        `This file is about the existing pull request #${issue.number}, and "verify" reads only files about changes from this network.`,
        `To read the report with its signature: ${bin} check ${pullRequestLink(repository, issue.number)}`,
      );
    const key = keyArgument(args) ?? (await enrolledKey(ctx));
    const report = await checkEvidence(evidence, { boardKey: key });
    const { problems, gate } = report;
    // A made-up file can agree with itself perfectly, so success also needs the board's signature.
    const good =
      problems.length === 0 &&
      report.certificate === 'valid' &&
      gate?.decision === 'qualified' &&
      !gate.simulated;
    const exit = good ? EXIT.ok : EXIT.problem;
    term.print(...aboutFile(evidence));
    if (problems.length > 0)
      term.print(
        'DO NOT RELY ON THIS FILE. It is damaged or was changed:',
        ...problems.map((text) => `  ${text}`),
      );
    else if (gate) term.print(...whatHolds(report, gate), ...whoTookPart(report), ...theRest(report, gate));
    return exit;
  },
};

export const verifyCommands = [verify];
