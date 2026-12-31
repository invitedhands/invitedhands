import { PRODUCT } from '@invitedhands/protocol';
import { BoardError } from '../client.ts';
import { type Args, BOARD, type Command } from '../command.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT, type ExitCode, messageOf } from '../errors.ts';
import { atTerminal } from '../flow/person.ts';
import {
  ABOUT_GH,
  afterForms,
  afterPosting,
  MOST_BY_HAND,
  partForm,
  partsList,
  WHY_TOKEN,
  WITH_GH,
  wholeIssue,
} from '../maintainer/approve.ts';
import { boardFor, offerListing, whereToList } from '../maintainer/listing.ts';
import {
  ABOUT_TOKEN,
  newTokenLink,
  PersonalToken,
  TOKEN_LIST,
  TOKEN_VARIABLE,
  tokenSteps,
} from '../maintainer/personal-token.ts';
import type { PlanEditor } from '../maintainer/plan-editor.ts';
import type { PlanState } from '../maintainer/plan-source.ts';
import type { PostedPart, PostOutcome } from '../maintainer/post-plan.ts';
import { projectFolder } from '../maintainer/project.ts';
import {
  BY,
  FEWER,
  OBJECTIONS,
  PLANS_LINE,
  SplitWork,
  STATE_TEXT,
  waitingNote,
  whyNoPlan,
} from '../maintainer/split.ts';
import { usableAgents } from '../maintainer/suggest.ts';
import { issueArgument } from '../repositories.ts';
import { fullText, plural, safe } from '../terminal.ts';
import { showPage } from './open.ts';

const { bin } = PRODUCT;

// ---------------------------------------------------------------- where the plan comes from

/** What volunteers have, if anybody asked them. A board that does not answer keeps nobody from going on. */
async function askBoard(ctx: Context, work: SplitWork, args: Args): Promise<PlanState['kind'] | null> {
  const board = await boardFor(ctx, args.text('board'));
  if (board === null) return null;
  try {
    return (await work.lookForPlan(board, args.text('board-key'))).kind;
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    ctx.term.print(...whyNoPlan(error));
    return null;
  }
}

async function askVolunteers(ctx: Context, work: SplitWork): Promise<ExitCode> {
  const { term } = ctx;
  if (work.planLabel === null) {
    term.print(
      '',
      'Your policy has to allow plans first. This line would be added to it:',
      `  ${PLANS_LINE}`,
      'It allows only suggestions. Nothing becomes an issue without you.',
    );
    if (!(await term.confirm('Add it?'))) {
      term.print('Nothing was changed.');
      return EXIT.declined;
    }
    term.print(
      `Changed: ${await work.allowPlans()}. Commit and push it, because volunteers read it on GitHub.`,
    );
  }
  term.print(
    '',
    `Now put the label "${work.planLabel}" on #${work.parent}. That asks volunteers for a plan:`,
    `  ${wholeIssue(work.repo, work.parent)}`,
    'One of them writes it with their own AI, and two others read it. Nobody starts with the work itself.',
    `Later, see here whether it is there: ${bin} split ${work.parent}`,
  );
  const board = await whereToList(ctx, work.repo);
  if (board !== null) await offerListing(ctx, work.repo, board);
  return EXIT.ok;
}

/** False when there is no plan and nothing more to do now. */
async function findPlan(ctx: Context, work: SplitWork, args: Args): Promise<ExitCode | null> {
  const { term } = ctx;
  const title = await work.findIssue();
  if (title !== null) term.print(fullText(title));
  const state = await askBoard(ctx, work, args);
  if (state === 'ready') return null;
  if (state !== null && state !== 'nobody') term.print('', STATE_TEXT[state]);
  // The run uses the person's own money, so only they can approve it.
  const { agents } = ctx.attended ? await usableAgents(ctx) : { agents: [] };
  const asked = state === 'waiting' || state === 'in_work';
  if (asked && agents.length === 0) {
    term.print(`There is nothing to do until then. To look again: ${bin} split ${work.parent}`);
    return EXIT.ok;
  }
  const way = await term.choose<number | 'volunteers' | 'stop'>(
    `How do you want to split #${work.parent}?`,
    [
      ...agents.map((agent, value) => ({
        value,
        label: `${agent.display_name} suggests it now`,
        hint: 'It uses your own AI plan. You see the limits first.',
      })),
      ...(asked
        ? []
        : [
            {
              value: 'volunteers' as const,
              label: 'Ask volunteers to suggest it',
              hint: `They use their own AI. ${FEWER}`,
            },
          ]),
      { value: 'stop', label: 'Not now' },
    ],
    agents.length > 0 ? 0 : undefined,
  );
  if (way === 'stop') return EXIT.declined;
  if (way === 'volunteers') return askVolunteers(ctx, work);
  const outcome = await work.askAssistant(atTerminal(ctx), agents[way]!);
  if (outcome === 'suggested') return null;
  return outcome === 'declined' ? EXIT.declined : EXIT.problem;
}

// ---------------------------------------------------------------- reading it

function show(ctx: Context, work: SplitWork, editor: PlanEditor): void {
  const { term } = ctx;
  const { goal, summary } = editor.plan;
  const { issues } = editor;
  // Text by volunteers or an assistant is marked as text on every line.
  if (work.objections.length > 0)
    term.print('', OBJECTIONS, ...work.objections.map((text) => fullText(text)));
  term.print('', `The plan for #${work.parent}:`, fullText(goal), '  |', fullText(summary), '');
  term.print(...work.about);
  const decided = issues.filter(({ part }) => part.decisions.length > 0);
  if (decided.length > 0)
    term.print(
      '',
      'Already decided. Read this first: reviewers will read it as your own words.',
      ...decided.flatMap(({ title, part }) => [
        fullText(title),
        ...part.decisions.map((text) => fullText(text, '  |   - ')),
      ]),
    );
  for (const [index, { title, body, part }] of issues.entries())
    term.print(
      '',
      `Part ${index + 1} of ${issues.length}. ${BY[part.by]}`,
      fullText(title),
      '  |',
      fullText(body),
    );
  for (const problem of editor.problems) term.print('', `This does not work yet: ${safe(problem, 500)}`);
}

// ---------------------------------------------------------------- creating the issues

/** From the environment or typed without showing it. Null when the person gives none. */
async function askToken(ctx: Context, work: SplitWork): Promise<PersonalToken | null> {
  const { term, deps } = ctx;
  const given = deps.env[TOKEN_VARIABLE];
  if (given?.startsWith('github_pat_')) {
    term.print('', `The token in ${TOKEN_VARIABLE} is used for this.`);
    return PersonalToken.read(given);
  }
  term.print(
    '',
    ABOUT_TOKEN,
    '',
    `  ${newTokenLink(work.repo)}`,
    ...tokenSteps(work.repo).map((step, index) => `  ${index + 1}. ${step}`),
    '',
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    const text = await term.askHidden('Paste it here. Nothing appears while you do. Enter alone stops:');
    if (text.trim() === '') return null;
    try {
      return PersonalToken.read(text);
    } catch (error) {
      term.print(messageOf(error));
    }
  }
  return null;
}

const partLines = (parts: readonly PostedPart[]): string[] =>
  parts.map(({ number, title }) => `  #${number} ${title}`);

async function report(
  ctx: Context,
  work: SplitWork,
  outcome: PostOutcome,
  byToken: boolean,
): Promise<ExitCode> {
  const { term, deps } = ctx;
  const forgotten = byToken
    ? [`The token is forgotten here. You can delete it at GitHub now: ${TOKEN_LIST}`]
    : [];
  if (outcome.kind === 'declined') {
    term.print('Nothing was created. The plan stays on this computer.', ...forgotten);
    return EXIT.declined;
  }
  if (outcome.kind === 'stopped') {
    term.print(
      '',
      outcome.why,
      ...(outcome.exist.length > 0
        ? ['These issues exist already:', ...partLines(outcome.exist)]
        : ['No issue was created.']),
      `To go on, run it again: ${bin} split ${work.parent}. It creates only what is missing.`,
      ...(byToken
        ? [`The token is forgotten here. You can use it again for the rest, or delete it: ${TOKEN_LIST}`]
        : []),
    );
    return EXIT.problem;
  }
  const list = partsList(work.repo, work.parent);
  const opened = await deps.openBrowser(list);
  term.print(
    '',
    `Created ${plural(outcome.parts.length, 'issue')}:`,
    ...partLines(outcome.parts),
    '',
    'One step is left, and it is yours. Nobody starts before it.',
    opened ? 'GitHub opens the list of all parts. If you do not see it:' : 'Open the list of all parts:',
    `  ${list}`,
    `If the list is empty, the parts are also listed in ${wholeIssue(work.repo, work.parent)}`,
    ...afterPosting(outcome, work.policy, deps.now()).map((step, index) => `  ${index + 1}. ${step}`),
    ...(byToken ? ['', ...forgotten] : []),
  );
  return EXIT.ok;
}

async function createWithForms(ctx: Context, work: SplitWork, editor: PlanEditor): Promise<ExitCode> {
  const { term, deps } = ctx;
  const { issues } = editor;
  for (const [index, issue] of issues.entries()) {
    const { title, link, body } = partForm(work.repo, issue);
    if (body !== null) term.print('', 'This text is too long for a link. Copy it from here:', '', body);
    const opened = await deps.openBrowser(link);
    term.print(
      '',
      `Part ${index + 1} of ${issues.length}: ${title}`,
      opened ? 'GitHub opens its form. If you do not see it:' : 'Open this address and create the issue:',
      `  ${link}`,
    );
    await term.ask(
      index + 1 < issues.length ? 'Press Enter for the next one:' : 'Press Enter when it is created:',
    );
  }
  term.print(
    '',
    'What is left to do on GitHub:',
    ...afterForms(issues, work.parent, work.policy).map((step, index) => `  ${index + 1}. ${step}`),
  );
  if (await term.confirm('Did you create all of them? Then the plan here is not needed any more.'))
    work.forget();
  return EXIT.ok;
}

async function create(ctx: Context, work: SplitWork, editor: PlanEditor): Promise<ExitCode> {
  ctx.requireAttended('Creating issues', 'page');
  const { term, deps } = ctx;
  const { gh } = deps;
  const { begun } = work;
  const many = editor.issues.length > MOST_BY_HAND;
  const note = begun ? null : waitingNote(work.policy);
  if (note) term.print('', note);
  // What was begun with one login cannot be finished by hand, and without `gh` there is only one way.
  if (!begun || gh) {
    const way = await term.choose<'gh' | 'token' | 'forms' | 'stop'>(
      begun ? 'With which login?' : `How do you want to create the ${plural(editor.issues.length, 'issue')}?`,
      [
        ...(gh ? [{ value: 'gh' as const, label: `All at once, ${WITH_GH}`, hint: ABOUT_GH }] : []),
        {
          value: 'token',
          label: 'All at once, with a GitHub token',
          hint: 'You make one for this one time. It may do less than your login.',
        },
        ...(begun
          ? []
          : [
              {
                value: 'forms' as const,
                label: "One by one, in GitHub's own form",
                hint: 'Needs nothing. You set the order yourself.',
              },
            ]),
        { value: 'stop', label: 'Not now' },
      ],
      gh ? 'gh' : many ? 'token' : 'forms',
    );
    if (way === 'stop') return EXIT.declined;
    if (way === 'forms') return createWithForms(ctx, work, editor);
    if (way === 'gh' && gh) return report(ctx, work, await work.post(atTerminal(ctx), gh), false);
    if (many && !begun) term.print('', WHY_TOKEN);
  }
  const token = await askToken(ctx, work);
  if (token === null) {
    term.print('Nothing was created. The plan stays on this computer.');
    return EXIT.declined;
  }
  return report(ctx, work, await work.post(atTerminal(ctx), token), true);
}

/** `read`: the person saw the plan as it is now, for example on the page. */
async function review(ctx: Context, work: SplitWork, read: boolean): Promise<ExitCode> {
  const { term } = ctx;
  for (;;) {
    const { editor, begun } = work;
    // Posted in the browser, or thrown away there.
    if (!editor) return EXIT.ok;
    if (!read) show(ctx, work, editor);
    read = true;
    const ready = editor.problems.length === 0;
    const count = plural(editor.issues.length, 'issue');
    const next = await term.choose(begun ? 'Some of these issues exist already. What now?' : 'What now?', [
      ...(ready
        ? [{ value: 'create' as const, label: begun ? 'Create the rest' : `Create these ${count}` }]
        : []),
      {
        value: 'page' as const,
        label: begun ? 'Read it in my browser' : 'Change something, in my browser',
        ...(begun ? {} : { hint: 'Every part can be changed, moved, left out or added there.' }),
      },
      { value: 'show' as const, label: 'Show it once more' },
      {
        value: 'forget' as const,
        label: 'Throw this plan away',
        ...(begun ? { hint: 'What exists on GitHub stays there.' } : {}),
      },
      { value: 'stop' as const, label: 'Stop. The plan stays on this computer' },
    ]);
    if (next === 'stop') return EXIT.ok;
    if (next === 'create') return create(ctx, work, editor);
    if (next === 'page') {
      await showPage(ctx, { split: work });
      continue;
    }
    if (next === 'forget') {
      if (!(await term.confirm('Throw it away?'))) continue;
      work.forget();
      term.print('It is gone.');
      return EXIT.ok;
    }
    read = false;
  }
}

const split: Command = {
  name: 'split',
  summary: 'Turn large work in your project into parts that others can do.',
  usage: ['split <issue>', 'split 40', 'split 40 --page'],
  about: [
    'Large work needs a plan first: which parts, in which order, and what is decided already. Volunteers or your own AI',
    'suggest it. You read every part, and change what you like in your browser. Then this program creates the issues, or you do it in',
    "GitHub's own form. You approve the parts yourself on GitHub, with a label. No program does that for you.",
    'Run it in the folder of your project. If something stops halfway, run it again: nothing is created twice.',
  ],
  options: {
    page: { type: 'boolean', help: 'Read and change it with buttons in your browser.' },
    board: BOARD,
    'board-key': {
      type: 'string',
      value: 'key',
      help: 'Its public key, to be sure who signed the plan. Default: the one this computer is connected with.',
    },
  },
  positionals: { min: 1, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const parent = issueArgument(args.rest[0]!, 'split 40');
    const work = await SplitWork.begin(ctx, projectFolder(ctx.deps.cwd, undefined), null, parent);
    if (args.flag('page')) return showPage(ctx, { split: work });
    if (!term.interactive)
      throw new CliError(
        EXIT.usage,
        'The questions need a terminal.',
        `Use "${bin} split ${parent} --page" for the same with buttons in your browser.`,
      );
    term.print(`Split #${parent} of ${work.name} into parts`);
    if (!work.editor) {
      const ended = await findPlan(ctx, work, args);
      if (ended !== null) return ended;
    } else term.print('This goes on with the plan that is saved on this computer.');
    const where = await term.choose(
      'Where do you want to read the plan?',
      [
        { value: 'page', label: 'In my browser, with buttons' },
        { value: 'here', label: 'Here in the terminal' },
      ] as const,
      'page',
    );
    if (where === 'page') await showPage(ctx, { split: work });
    return review(ctx, work, where === 'page');
  },
};

export const splitCommands = [split];
