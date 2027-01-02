import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { featuresOf, POLICY_PATH, PRODUCT } from '@invitedhands/protocol';
import type { Args, Command } from '../command.ts';
import type { Context } from '../context.ts';
import { Folder } from '../discovery/folder.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { previewHere } from '../maintainer/own-look.ts';
import { projectFolder } from '../maintainer/project.ts';
import { guideAtTerminal, newTrials, tryAtTerminal } from '../maintainer/terminal.ts';
import type { Trials, TryResult } from '../maintainer/try.ts';
import { checkPolicyText, type PolicyProblem } from '../policy/check.ts';
import { describePolicy, describeSwitches, NOTHING_ON } from '../policy/describe.ts';
import { allWarnings } from '../policy/other-rules.ts';
import { wrongNameHere } from '../policy/wrong-name.ts';
import { lstatOrNull } from '../state/files.ts';
import { safe } from '../terminal.ts';
import { offerCra, startCra } from './cra.ts';
import { projectArgument } from './inbox.ts';
import { showPage } from './open.ts';

const { bin } = PRODUCT;

function printProblems(ctx: Context, name: string, problems: PolicyProblem[]): void {
  ctx.term.print(
    `${name} does not work yet. Until it is fixed, nobody can start anything in your project.`,
    ...problems.flatMap((item) => [
      '',
      `${item.line === null ? '' : `Line ${item.line}: `}${safe(item.where, 200)}: ${safe(item.what, 500)}`,
      `  Fix: ${safe(item.fix, 1000)}`,
    ]),
  );
}

async function init(ctx: Context, args: Args): Promise<ExitCode> {
  const folder = projectFolder(ctx.deps.cwd, args.rest[0]);
  if (!lstatOrNull(path.join(folder.root, '.git')))
    throw new CliError(
      EXIT.usage,
      `${folder.root} is not in a Git repository.`,
      `Go to your project first, or name it: ${bin} policy init <folder>`,
    );
  if (args.flag('page')) return showPage(ctx, { project: folder });
  if (!ctx.term.interactive)
    throw new CliError(
      EXIT.usage,
      'The questions need a terminal.',
      `Use "${bin} policy init --page" for buttons in your browser.`,
    );
  const { code, law } = await guideAtTerminal(ctx, folder);
  if (code === EXIT.ok && law) await (law === 'begin' ? startCra : offerCra)(ctx, folder);
  return code;
}

function readPolicyFile(
  ctx: Context,
  given: string | undefined,
): { file: string; text: string; root: string } {
  let file = path.resolve(ctx.deps.cwd, given ?? POLICY_PATH);
  try {
    if (statSync(file).isDirectory()) file = path.join(file, POLICY_PATH);
    if (statSync(file).size > 1024 * 1024) throw new CliError(EXIT.problem, `${file} is much too large.`);
    const text = readFileSync(file, 'utf8');
    const dir = path.dirname(file);
    return { file, text, root: path.basename(dir) === path.dirname(POLICY_PATH) ? path.dirname(dir) : dir };
  } catch (error) {
    if (error instanceof CliError) throw error;
    const wrong =
      given === undefined ? wrongNameHere(ctx.deps.cwd) : wrongNameHere(path.resolve(ctx.deps.cwd, given));
    throw new CliError(
      EXIT.usage,
      existsSync(file) ? `${file} cannot be read.` : `There is no ${file} yet.`,
      wrong ?? `To create one: ${bin} policy init`,
    );
  }
}

async function check(ctx: Context, args: Args): Promise<ExitCode> {
  const { term } = ctx;
  const { file, text, root } = readPolicyFile(ctx, args.rest[0]);
  const result = await checkPolicyText(text);
  const wrong = wrongNameHere(root);
  const warnings = [
    ...(wrong ? [wrong] : []),
    ...(result.ok ? await allWarnings(result.policy, text, new Folder(root)) : []),
  ];
  if (args.flag('json')) {
    term.json({ file, ...result, ...(result.ok && { switched_on: featuresOf(result.policy) }), warnings });
    return result.ok ? EXIT.ok : EXIT.problem;
  }
  if (!result.ok) {
    printProblems(ctx, file, result.problems);
    return EXIT.problem;
  }
  const switches = describeSwitches(result.policy);
  term.print(`${file} is valid.`, ...switches);
  if (switches.includes(NOTHING_ON)) term.print(`To choose what you would like: ${bin} policy init`);
  const meaning = describePolicy(result.policy).filter((line) => !switches.includes(line));
  if (meaning.length > 0) term.print('', 'It means:', ...meaning.map((line) => `  ${line}`));
  for (const warning of warnings) term.print('', `Please check: ${safe(warning, 1000)}`);
  return EXIT.ok;
}

/** Runs the project's own code, but only in the container and on a copy. */
async function tryOut(ctx: Context, args: Args): Promise<ExitCode> {
  const trials = await newTrials(ctx);
  try {
    for (;;) {
      const { works, declined } = await tryOnce(ctx, trials, args.rest[0]);
      if (works) return EXIT.ok;
      if (declined || !ctx.attended || !(await wantsAgain(ctx))) return EXIT.problem;
    }
  } finally {
    await trials.close();
  }
}

/** Reads the file each time, because the person changes it between two tries. */
async function tryOnce(
  ctx: Context,
  trials: Trials,
  given: string | undefined,
): Promise<Pick<TryResult, 'works' | 'declined'>> {
  const { file, text, root } = readPolicyFile(ctx, given);
  const checked = await checkPolicyText(text);
  if (!checked.ok) {
    printProblems(ctx, file, checked.problems);
    return { works: false };
  }
  const result = await tryAtTerminal(ctx, trials, projectFolder(root, undefined), checked.policy);
  ctx.term.print('', ...result.lines);
  return result;
}

const wantsAgain = ({ term }: Context): Promise<boolean> =>
  term.choose('Try again?', [
    { value: true, label: 'Yes. I have changed my policy or my project' },
    { value: false, label: 'No, I am finished' },
  ]);

/** The board's own rules, on this computer. Reads what everybody can see, changes nothing. */
async function preview(ctx: Context, args: Args): Promise<ExitCode> {
  const { term } = ctx;
  const found = await previewHere(ctx, projectArgument(ctx, args.rest[0], 'policy preview'));
  term.print(
    `What volunteers could do in ${found.repository} now, with the policy that is on GitHub. Nothing was changed.`,
    ...found.said,
  );
  if (found.problem) return EXIT.problem;
  const good = found.issues.filter((item) => item.qualifies);
  const bad = found.issues.filter((item) => !item.qualifies);
  term.print(
    '',
    good.length > 0 ? 'Volunteers could work on:' : 'Nothing is ready for volunteers right now.',
  );
  const line = ({ number, title, is_pull_request }: (typeof good)[number]): string =>
    `  #${number} ${safe(title, 100)}${is_pull_request ? ' (a pull request to check)' : ''}`;
  for (const one of good) term.print(line(one));
  if (bad.length > 0) term.print('', 'Labelled, but not ready:');
  for (const one of bad) term.print(line(one), ...one.reasons.map((reason) => `    ${safe(reason, 300)}`));
  term.print('', found.left_out);
  return EXIT.ok;
}

const policy: Command = {
  name: 'policy',
  summary: 'Say once how others may help in your project, and try whether it works.',
  usage: [
    'policy init [folder]',
    'policy init --page',
    'policy try [folder]',
    'policy check [file]',
    'policy preview [owner/name]',
  ],
  about: [
    'Begin with "init". It asks what you would like and a few questions about that, and writes one file into your',
    'project, your policy. What the file does not name is off. Your own AI can read the project and suggest more.',
    '',
    '"try" runs your tests once in a container, the way a volunteer would. Whoever leaves the tests to their own project',
    'does not need it. "check" says what your file switches on, what is off, and what is wrong with it.',
    '"preview" shows which of your issues volunteers could work on now. It asks GitHub without a login,',
    'and takes the project in this folder when you name none.',
    '',
    'You need no account at a board. Only your AI, the exact version of an image, "try" and "preview" use a network.',
  ],
  options: {
    page: { type: 'boolean', help: 'init: do it with buttons on a private page in your browser.' },
    json: { type: 'boolean', help: 'check: print the result as JSON.' },
  },
  actions: ['init', 'try', 'check', 'preview'],
  positionals: { min: 0, max: 1 },
  run(ctx, args): Promise<ExitCode> {
    if (args.action === 'init') return init(ctx, args);
    if (args.action === 'try') return tryOut(ctx, args);
    return args.action === 'check' ? check(ctx, args) : preview(ctx, args);
  },
};

export const policyCommands = [policy];
