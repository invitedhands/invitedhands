import { PRODUCT, renderDiff, type Sponsor, stopsChange } from '@invitedhands/protocol';
import { linesOf } from '../client.ts';
import type { Command } from '../command.ts';
import type { Context } from '../context.ts';
import { Cancelled, CliError, EXIT, type ExitCode } from '../errors.ts';
import { worthALook } from '../evidence.ts';
import { handOver, LAST_CLICK, type LastClick } from '../flow/hand-over.ts';
import { STATE_TEXT } from '../flow/outcomes.ts';
import { atTerminal } from '../flow/person.ts';
import { type Candidate, isReady, NOT_SENT, preview, type Signed } from '../flow/release.ts';
import { askAuthor, askToSign } from '../flow/signing.ts';
import { BOARD, NOBODY_ASKS, theirWords } from '../strangers.ts';
import { fullText, safe } from '../terminal.ts';
import { reviewerRows } from './verify.ts';

const { bin } = PRODUCT;
/** The invisible spaces keep GitHub from notifying people. They mean nothing to somebody who reads this. */
const shownBody = (body: string): string => fullText(body.replace(/(?<=[@#])\u200b/g, ''));

function printPreview(ctx: Context, shown: Candidate): void {
  const { term } = ctx;
  const { evidence, report } = shown;
  const findings = report.gate!.residual_findings;
  term.print(
    `This is a preview. ${NOT_SENT}`,
    '',
    `Pull request to: ${shown.status.repository.owner}/${shown.status.repository.name}, branch ${evidence.task.baseline.branch}`,
    `From branch: ${shown.branch}`,
    `Title: ${safe(shown.title, 200)}`,
    'Text:',
    shownBody(shown.body),
    '',
    'The complete change:',
    fullText(renderDiff(evidence.changeset)),
    '',
    'Who checked it, as they report it themselves:',
    ...reviewerRows(report).map((row) => row.join('  ')),
    '',
    findings.length === 0
      ? 'The reviewers left no findings. That is not proof that there are none.'
      : `The reviewers left ${findings.length} findings that you should know:`,
    ...findings.map(
      (item) => `  ${item.severity}: ${safe(item.summary, 600)}${item.path ? ` (${safe(item.path)})` : ''}`,
    ),
    ...worthALook(report),
  );
}

/** Three separate questions to a person. There is no other source for these answers anywhere in this program. */
async function personalStatement(ctx: Context): Promise<Sponsor> {
  const { term } = ctx;
  term.print(
    '',
    'This project wants a person who answers for the change. That is you, not your assistant.',
    'The project will see these three statements in your name.',
    '',
  );
  const questions = [
    'I have read the complete change above.',
    'I can explain what it does and why.',
    'I will answer review comments from the project.',
  ];
  for (const [index, statement] of questions.entries()) {
    if (!(await term.confirm(`${index + 1} of 3. "${statement}" Is this true?`))) {
      throw new Cancelled(`Then this is not ready. ${NOT_SENT} You can come back later.`);
    }
  }
  return { read_diff: true, can_explain: true, will_respond: true };
}

/** Sentences of the project itself. Each needs its own yes and is then sent word for word. */
async function confirmAll({ term }: Context, sentences: string[]): Promise<string[]> {
  for (const [index, sentence] of sentences.entries()) {
    term.print(
      '',
      `The project wants you to confirm a sentence, ${index + 1} of ${sentences.length}. It is from the project, not from this program:`,
      `  | ${safe(sentence, 500)}`,
    );
    if (!(await term.confirm('Is what the project wrote there true?')))
      throw new Cancelled(`Without it the project does not accept the change. ${NOT_SENT}`);
  }
  return sentences;
}

/** Everything that only a person can say, one after the other. A no to any of it ends here. */
async function sign(ctx: Context, { status, evidence }: Candidate): Promise<Signed> {
  const sponsor = await personalStatement(ctx);
  const [person, { owner, name }] = [atTerminal(ctx), status.repository];
  if (!(await askToSign(person, evidence.task.policy.submission.sign_off, `${owner}/${name}`)))
    throw new Cancelled(`Without it the project does not accept the change. ${NOT_SENT}`);
  const confirmed = await confirmAll(ctx, status.confirmations);
  const author = await askAuthor(person, await ctx.deps.gitIdentity());
  if (author === null) throw new Cancelled(NOT_SENT);
  return { sponsor, confirmed, author };
}

const lastClick = ({ page, paste }: LastClick, signed: boolean): string[] => [
  '',
  ...LAST_CLICK,
  `  ${page}`,
  ...(paste === null
    ? []
    : ['', 'The text is too long for the address. Paste this as the description:', '', paste]),
  '',
  ...(signed
    ? [
        'Please answer the comments there, as you said you would. If you add a commit, "check" calls the change altered,',
        'because only this one was verified. That is fine when the project asks for it. Just say so in a comment.',
      ]
    : []),
  NOBODY_ASKS,
];

async function chooseTask(ctx: Context, given: string | undefined): Promise<string> {
  if (given !== undefined) return given;
  const own = ctx.history
    .read()
    .entries.filter((entry) => entry.role === 'implementer' && !entry.plan && entry.outcome === 'uploaded')
    .reverse();
  const unique = [...new Map(own.map((entry) => [entry.task_id, entry])).values()].slice(0, 20);
  if (unique.length === 0)
    throw new CliError(EXIT.problem, 'You have not sent a change from this computer yet.');
  if (unique.length === 1) return unique[0]!.task_id;
  if (!ctx.attended)
    throw new CliError(
      EXIT.usage,
      `You have sent ${unique.length} changes. Say which one: ${bin} submit <task-id>`,
      `This shows the ones that are ready: ${bin} status`,
    );
  return ctx.term.choose(
    'Which change?',
    unique.map((entry) => ({ value: entry.task_id, label: `${entry.owner}/${entry.name} #${entry.issue}` })),
  );
}

const submit: Command = {
  name: 'submit',
  summary: 'Preview your finished change, and open a pull request if you want.',
  usage: ['submit', 'submit <task-id>', 'submit <task-id> --preview'],
  about: [
    'Shows the exact title, text, branch and complete change. That is all it does until you say yes.',
    '',
    'Then the change goes to your own copy of the project (a fork), Git signs in for you as it always does, and you open',
    'the pull request with one click at GitHub. Nothing ever writes to the project directly.',
    '',
    'Some projects want a person who signs or confirms something. There you also say that you read the change, can explain',
    'it, and will answer comments. No option answers these questions.',
  ],
  options: {
    preview: { type: 'boolean', help: 'Stop after the preview without asking.' },
  },
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const config = ctx.requireConfig();
    const identity = await ctx.requireIdentity(config);
    const client = ctx.client(identity.board, identity);
    const taskId = await chooseTask(ctx, args.rest[0]);

    const status = await client.task(taskId);
    if (status.type === 'plan')
      throw new CliError(
        EXIT.usage,
        'This is a suggested split. It never becomes a pull request, and the maintainers can read it once others have.',
      );
    if (!isReady(status)) {
      term.print(`This change cannot be sent now: ${STATE_TEXT[status.state]}.`);
      const reasons = status.checks.filter(stopsChange).map(({ detail }) => detail);
      term.print(...theirWords(BOARD, reasons));
      return EXIT.problem;
    }
    const shown = await preview(client, identity, status);
    printPreview(ctx, shown);
    if (status.simulated || shown.report.gate!.simulated) {
      term.print('', 'This is a simulation, so it can never become a pull request.');
      return EXIT.ok;
    }
    if (shown.evidence.task.policy.submission.mode === 'preview') {
      term.print('', 'The project only wants previews for now, so this is all you can do.');
      return EXIT.ok;
    }
    if (args.flag('preview')) return EXIT.ok;
    if (!ctx.attended) {
      term.print('', 'This was only the preview. Sending needs you at a terminal.');
      return EXIT.ok;
    }
    if (config.paused) {
      term.print('', `You stopped everything, so this ends here. To continue: ${bin} resume`);
      return EXIT.blocked;
    }
    term.print('');
    if (shown.person && !(await term.confirm('Do you want to send this to the project?'))) {
      term.print(NOT_SENT);
      return EXIT.ok;
    }
    try {
      const signed = shown.person ? await sign(ctx, shown) : null;
      const last = await handOver(ctx, atTerminal(ctx), client, identity, shown, { signed });
      term.print(...(last === null ? [NOT_SENT] : lastClick(last, signed !== null)));
      return EXIT.ok;
    } catch (error) {
      if (error instanceof CliError) throw error;
      const [message, ...words] = linesOf(error);
      const next = `Your change is still safe. To try again: ${bin} submit ${taskId}`;
      throw new CliError(EXIT.problem, message!, next, words);
    }
  },
};

export const submitCommands = [submit];
