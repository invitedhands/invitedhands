import { PRODUCT, type RepoRef } from '@invitedhands/protocol';
import type { Command } from '../command.ts';
import type { Context } from '../context.ts';
import type { Folder } from '../discovery/folder.ts';
import { CRA_ISSUES, componentsWorkflow, type FoundNeed, NEEDS, needPage } from '../draft/index.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import {
  ANSWER_AGAIN,
  DECLINED,
  forgetAnswers,
  gettingOld,
  LawHelp,
  newMonth,
  OFFER,
  OFFERS_WORKFLOW,
  offerFor,
  type PointGroup,
  RULES_NOTE,
  type SupportChoice,
  stillRight,
  VOLUNTEERS_CAN,
} from '../maintainer/cra.ts';
import {
  ASK_EXAMPLE,
  ASK_PAYS,
  ASK_WHO,
  COMPANIES,
  COPY_IT,
  EXAMPLE,
  LAW,
  MORE,
  meansOf,
  moreQuestion,
  NO_ADVICE,
  NO_WORKFLOW,
  PAYS,
  PRIVATE,
  REPORT_NEEDS,
  WHO,
} from '../maintainer/cra-words.ts';
import { projectFolder } from '../maintainer/project.ts';
import { type Choice, copyText, safe } from '../terminal.ts';
import { finishRequest } from './ask.ts';

const { bin } = PRODUCT;
const WHAT = 'Answering what a law may ask of you';

/** Our own sentences mark names of files and words, which a terminal cannot show. */
const flat = (text: string): string => text.replaceAll('`', '');
const MARKS = { there: '[x]', missing: '[ ]', ask: '[?]' } as const;

async function questions({ term }: Context, help: LawHelp): Promise<void> {
  const { pays: before, who: known } = help.suggested;
  const why = help.answers ? 'kept' : 'usual';
  let pays = await term.choose(ASK_PAYS, PAYS, before ?? undefined, why);
  if (pays === 'unsure') pays = meansOf(await term.choose(ASK_EXAMPLE, EXAMPLE));
  const who = await term.choose(ASK_WHO, WHO, known ?? undefined, why);
  const question = moreQuestion({ pays, who }, help.condition);
  const more = question ? await term.choose(`${question.ask}\n${question.note}`, MORE) : null;
  help.keep({ pays, who, more });
}

function printResult({ term }: Context, help: LawHelp): void {
  const { title, text, why, from, sources } = help.result;
  term.print(
    '',
    title,
    text,
    ...(why ? [why] : []),
    '',
    `${from} Source: ${sources.map(({ label }) => label).join(' and the ')}. ${NO_ADVICE}`,
    ...sources.map(({ url }) => `  ${url}`),
  );
}

function pointLines(help: LawHelp, { need, state, says, source, check }: FoundNeed): string[] {
  const { title, help: how } = NEEDS[need];
  const page = state !== 'there' && how === 'github' ? needPage(need, help.repo) : null;
  const where = source
    ? `: ${safe(source.path, 200)}${source.line === null ? '' : `, line ${source.line}`}`
    : '';
  return [
    `  ${MARKS[state]} ${title}${where}`,
    `      ${flat(says)}${check ? ` ${flat(check)}` : ''}`,
    ...(page ? [`      ${page}`] : []),
    ...(how === 'workflow' && state !== 'there' && !OFFERS_WORKFLOW ? [`      ${NO_WORKFLOW}`] : []),
  ];
}

const groupLines = (help: LawHelp, { title, points, behind }: PointGroup): string[] =>
  points.length === 0
    ? []
    : ['', ...(title && !behind ? [`${title}:`] : []), ...points.flatMap((point) => pointLines(help, point))];

function printWorkflow({ term }: Context, help: LawHelp): void {
  const made = componentsWorkflow(help.folder.root);
  if ('problem' in made) {
    term.print('', flat(made.problem));
    return;
  }
  term.print(
    '',
    `Read it, and save it as ${made.path}. This program does not write it.`,
    '',
    copyText(made.text),
    '',
    ...made.notes.map(flat),
  );
}

type Next = 'fix' | 'workflow' | 'done' | PointGroup;

/** Shows the list until the person wants to go on. True when they want the texts. */
async function list(ctx: Context, help: LawHelp): Promise<boolean> {
  const { term } = ctx;
  const { listTitle, listNotes, reportAt, groups, fix, points } = help;
  const [behind, inFront] = [true, false].map((which) =>
    groups.filter((group) => group.behind === which),
  ) as [PointGroup[], PointGroup[]];
  term.print(
    '',
    listTitle,
    ...listNotes.map(flat),
    ...(reportAt ? [`You report in one place, ${reportAt.label}: ${reportAt.url}`, REPORT_NEEDS] : []),
    ...inFront.flatMap((group) => groupLines(help, group)),
    '',
    '[x] is there, [ ] is missing, [?] only you know.',
  );
  let more = behind.filter((group) => group.points.length > 0);
  const sells =
    OFFERS_WORKFLOW && points.some(({ need, state }) => NEEDS[need].help === 'workflow' && state !== 'there');
  for (;;) {
    const next = await term.choose<Next>('What now?', [
      ...(fix ? [{ value: 'fix' as const, label: fix }] : []),
      ...more.map((group) => ({ value: group, label: group.title })),
      ...(sells
        ? [{ value: 'workflow' as const, label: 'Show a finished workflow for the list with each release' }]
        : []),
      { value: 'done', label: 'I am done for now' },
    ]);
    if (next === 'fix' || next === 'done') return next === 'fix';
    if (next === 'workflow') printWorkflow(ctx, help);
    else {
      term.print(...groupLines(help, next));
      more = more.filter((group) => group !== next);
    }
  }
}

async function supportWords({ term }: Context, help: LawHelp): Promise<SupportChoice | null> {
  const kinds: Choice<SupportChoice['kind']>[] = [
    ...(help.mustNameDate
      ? []
      : [
          {
            value: 'newest' as const,
            label: 'Only the newest version gets fixes. We promise no date.',
          },
        ]),
    {
      value: 'until',
      label: 'It gets security fixes at least until a month that I name.',
      ...(help.mustNameDate ? { hint: 'You have to name one, normally five years away or more.' } : {}),
    },
    { value: 'own', label: 'I write it myself.' },
  ];
  const kind = await term.choose(
    'SUPPORT.md: for how long do you fix holes?',
    kinds,
    help.mustNameDate ? undefined : 'newest',
    'usual',
  );
  if (kind === 'newest') return { kind };
  if (kind === 'own') return null;
  const product = await term.ask(`${help.askProduct}:`);
  const month = await term.askNumber('Month', 1, 12);
  const year = await term.askNumber('Year', 2026, 2100);
  const next_to_free =
    help.hasPaidVersion && (await term.confirm('Is there a free version as well? It gets no such promise.'));
  return { kind, product, next_to_free, month, year };
}

/** The person sees all of it before the one question that writes. */
async function texts(ctx: Context, help: LawHelp): Promise<void> {
  const { term } = ctx;
  const isNew = (page: string): boolean =>
    help.texts.some((text) => text.page === page && text.there === null);
  const support = isNew('SUPPORT') ? await supportWords(ctx, help) : null;
  const words = help.security(support !== null);
  for (const { page, there } of help.texts)
    if (there !== null)
      term.print(
        '',
        `${safe(there, 200)} is there already, and this program never replaces it.`,
        'If you like these words, copy them into it:',
        ...['', page === 'SECURITY' ? words : help.promise],
      );
  const security = isNew('SECURITY') ? words : null;
  const pages = [
    ...(security ? [['SECURITY.md', security]] : []),
    ...(support && support.kind !== 'own' ? [['SUPPORT.md', help.support(support)]] : []),
  ] as [string, string][];
  if (pages.length === 0) return;
  term.print('', 'This is what people will read:');
  for (const [name, text] of pages) term.print('', `${name}:`, ...inset(text));
  term.print('', 'You can change the words in your editor before you put them on GitHub.');
  if (!(await term.confirm(`Save ${pages.length === 2 ? 'both' : 'it'} in ${help.folder.root}?`))) return;
  term.print(`Written: ${help.save(security, support).join(', ')}. Nothing was committed.`);
}

const inset = (text: string): string[] =>
  text
    .trimEnd()
    .split('\n')
    .map((line) => (line === '' ? '' : `  ${line}`));

/** Two names are asked, because nobody can save the text without them. The rest is for the person's own editor. */
async function rules(ctx: Context, help: LawHelp): Promise<void> {
  const { term } = ctx;
  const offered = help.rules;
  if (!offered) return;
  term.print('', 'SECURITY-RULES.md, your written rules for security:', '', ...inset(help.rulesText), '');
  if (offered.there !== null) {
    term.print(
      `${safe(offered.there, 200)} is there already, and this program never replaces it. If you like these words, copy them into it. ${RULES_NOTE}`,
    );
    return;
  }
  if (!(await term.confirm('Do you want this page? You fill in two names now.'))) return;
  const who = await term.ask('Who is responsible? A name or a role:');
  const readers = await term.ask('Who reads the reports? Names or roles:');
  if (who === '' || readers === '') {
    term.print('Nothing was saved, because it needs both.');
    return;
  }
  const text = help.rulesText.replace('(name or role)', () => who).replace('(names or roles)', () => readers);
  term.print('', ...inset(text), '', RULES_NOTE, 'You can do that in your editor after it is saved.');
  if (await term.confirm(`Save it in ${help.folder.root}?`))
    term.print(`Written: ${help.saveRules(text).join(', ')}. Nothing was committed.`);
}

async function lastSwitch(ctx: Context, help: LawHelp): Promise<void> {
  const { term, deps } = ctx;
  term.print(
    '',
    'One switch is left, and only you can press it.',
    'Without it the form does not open. This page at GitHub has a line "Private vulnerability reporting". Press Enable there:',
    `  ${help.switchPage}`,
  );
  if (await term.confirm('Open GitHub now?')) await deps.openBrowser(help.switchPage);
  await term.ask('Press Enter when you are done.');
  while ((await help.lookAtSwitch()) === false) {
    term.print('GitHub says that it is still off. After you pressed it, that can take a minute.');
    const next = await term.choose('What now?', [
      { value: 'look', label: 'Look again' },
      { value: 'skip', label: 'Go on without it' },
    ]);
    if (next === 'skip') return;
  }
}

function printAnswer({ term }: Context, answer: string): void {
  term.print('', COPY_IT, '', answer);
}

async function end(ctx: Context, help: LawHelp): Promise<ExitCode> {
  const { term } = ctx;
  const { publish, link, blocked, after } = help.end;
  term.print(
    '',
    'Done for now.',
    ...(publish ? [publish.text, ...publish.paste.map((line) => `  ${line}`)] : []),
    ...(link ? [`${publish ? 'Then send' : 'Send'} companies this link: ${link}`] : []),
    ...(blocked ? [flat(blocked.text), `  ${blocked.address}`] : []),
    ...(after ? [after] : []),
  );
  const { issues } = help;
  if (issues.length === 0) return EXIT.ok;
  term.print('', `Volunteers can do ${issues.length} of the other points. ${VOLUNTEERS_CAN}`);
  const which = await term.choose(
    'Ask for one of them?',
    [
      ...issues.map((value) => ({ value, label: CRA_ISSUES[value].title })),
      { value: null, label: 'No, I am done' },
    ],
    null,
    'usual',
  );
  if (which === null) return EXIT.ok;
  const request = await help.request(which);
  if (request.note) term.print('', request.note);
  return finishRequest(ctx, request, false);
}

async function guide(ctx: Context, folder: Folder): Promise<ExitCode> {
  const { term } = ctx;
  const help = await LawHelp.begin(ctx, folder);
  term.print(`Does the ${LAW} concern ${help.name}?`, PRIVATE);
  if (!help.answers || !(await stillTrue(ctx, help.repo))) await questions(ctx, help);
  printResult(ctx, help);
  for (;;) {
    const { answer } = help;
    const next = await term.choose('What now?', [
      ...(answer === null ? [] : [{ value: 'answer', label: COMPANIES }]),
      { value: 'done', label: 'I am done' },
      { value: 'list', label: help.result.next },
      { value: 'again', label: 'Answer the questions again' },
    ]);
    if (next === 'done') return EXIT.ok;
    if (next === 'list') break;
    if (next === 'answer') printAnswer(ctx, answer!);
    else {
      await questions(ctx, help);
      printResult(ctx, help);
    }
  }
  if (await list(ctx, help)) {
    if (help.texts.length > 0) await texts(ctx, help);
    await rules(ctx, help);
    if (help.switchLeft) await lastSwitch(ctx, help);
  }
  if (help.endSaysNothingNew) return EXIT.ok;
  return end(ctx, help);
}

/** They asked for it in the setup, so nobody asks again whether they want it. */
export async function startCra(ctx: Context, folder: Folder): Promise<void> {
  ctx.term.print('');
  if (ctx.attended) await guide(ctx, folder);
  else ctx.term.print(`For the help with the ${LAW}, start this yourself: ${bin} cra`);
}

/** One question at the end of the setup, once for each project. */
export async function offerCra(ctx: Context, folder: Folder): Promise<void> {
  const { term } = ctx;
  const repo = ctx.attended ? offerFor(ctx, folder) : null;
  if (!repo) return;
  const wants = await term.choose(OFFER, [
    { value: true, label: 'Show me' },
    { value: false, label: 'No, thanks' },
  ]);
  if (wants) {
    await guide(ctx, folder);
    return;
  }
  forgetAnswers(ctx, repo);
  term.print(DECLINED);
}

/** It is about money, so it is for their eyes only. */
export async function askIfOld(ctx: Context, repo: RepoRef): Promise<void> {
  if (ctx.attended && !(await stillTrue(ctx, repo))) ctx.term.print(ANSWER_AGAIN);
}

/** What the person wrote down and what may be wrong by now. False: they have to answer the questions again. */
async function stillTrue(ctx: Context, repo: RepoRef): Promise<boolean> {
  const { term } = ctx;
  const old = gettingOld(ctx, repo);
  if (!old) return true;
  term.print('');
  if (old.about === 'answers') {
    const yes = await term.confirm(old.text);
    (yes ? stillRight : forgetAnswers)(ctx, repo);
    return yes;
  }
  const now = await term.choose(old.text, [
    { value: 'same', label: 'Still the same one. I write a later one when I have time' },
    { value: 'new', label: 'A new one' },
    { value: 'none', label: 'There is no month in it any more' },
  ]);
  if (now === 'same') return true;
  const wrong = newMonth(
    ctx,
    repo,
    now === 'none'
      ? null
      : { month: await term.askNumber('Month', 1, 12), year: await term.askNumber('Year', 2026, 2100) },
  );
  if (wrong) term.print(wrong);
  return true;
}

const cra: Command = {
  name: 'cra',
  summary: `See whether the ${LAW} is likely to concern you, and get what helps.`,
  usage: ['cra', 'cra [folder]'],
  about: [
    'Two questions, for an organisation three. The answer says what the EU says about cases like yours, with the source.',
    'Then you see what companies look for in a project and what is missing. This program has the words for two short',
    'pages, and shows them before it saves them. It never replaces a page that is there. What needs reading your code',
    'can become an issue for volunteers, if your project invites them.',
    '',
    'It is no legal advice, and it never says that your project complies. Your answers stay on this computer.',
  ],
  options: {},
  positionals: { min: 0, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    if (!ctx.term.interactive)
      throw new CliError(
        EXIT.usage,
        'The questions need a terminal.',
        `Use "${bin} open" for the same with buttons in your browser.`,
      );
    ctx.requireAttended(WHAT, 'page');
    return guide(ctx, projectFolder(ctx.deps.cwd, args.rest[0]));
  },
};

export const craCommands = [cra];
