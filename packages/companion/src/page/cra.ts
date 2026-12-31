import path from 'node:path';
import type { RepoRef } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import {
  CRA_ISSUES,
  type CraHelp,
  componentsWorkflow,
  type FoundNeed,
  NEEDS,
  needPage,
} from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import {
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
import { type ProjectSetup, projectFolder } from '../maintainer/project.ts';
import type { IssueRequest } from '../maintainer/request.ts';
import { lstatOrNull } from '../state/files.ts';
import type { LawAnswers } from '../state/notices.ts';
import { type Choice, copyText, plural, safe } from '../terminal.ts';
import type { Place } from './app.ts';
import type { Fields } from './fields.ts';
import { coded, type Html, html, type Shell } from './html.ts';
import { monthFields, monthFrom } from './month.ts';
import { pick } from './project-fields.ts';
import { button, folderForm, form, outside, shell } from './views.ts';

/** Help with the Cyber Resilience Act, one screen after the other. `maintainer/cra.ts` has the words and decides. */

export const isCraView = (view: string): boolean => /^cra(?:-[a-z]+)?$/.test(view);

type Step =
  | 'old'
  | 'questions'
  | 'example'
  | 'more'
  | 'result'
  | 'companies'
  | 'list'
  | 'texts'
  | 'promise'
  | 'rules'
  | 'switch'
  | 'end';

/** The steps that need no answer yet. */
const ASKING: ReadonlySet<Step> = new Set(['questions', 'example', 'more']);

const MARKS = {
  there: ['✓', 'There'],
  missing: ['✗', 'Missing'],
  ask: ['?', 'Only you know'],
} as const;

const answerOf = <T extends string>(fields: Fields, name: string, choices: Choice<T>[]): T => {
  const found = choices.find(({ value }) => value === fields.get(name));
  if (found) return found.value;
  throw new CliError(EXIT.usage, 'Please answer each question. Nothing was saved.');
};

/** One line at the end of the setup. Null when the person said something about it before, unless they just asked for it. */
export function craOffer(
  ctx: Context,
  place: Place,
  folder: LawHelp['folder'],
  law: ProjectSetup['law'],
): Html | null {
  const hidden = { folder: folder.root };
  if (law === 'begin')
    return html`<section class="ask"><p>You also wanted help with the ${LAW}. It starts with two questions.</p>${form(place, 'cra-folder', button('Go on with it'), hidden)}</section>`;
  if (!law || !offerFor(ctx, folder)) return null;
  return html`<section><p>${OFFER}</p>${form(place, 'cra-folder', button('Show me'), hidden)}${form(place, 'cra-no', button('No, thanks'), hidden)}</section>`;
}

/** What may be wrong by now. Only on this computer: it is about what the person said about money. */
export function oldView(ctx: Context, place: Place, view: string, repo: RepoRef): Html | null {
  const old = gettingOld(ctx, repo);
  if (!old) return null;
  const answers =
    old.about === 'answers'
      ? [button('Yes', 'answer', 'yes'), button('No', 'answer', 'no')]
      : [
          monthFields(ctx.deps.now()),
          button('This one', 'answer', 'new'),
          button('Still the same one', 'answer', 'same'),
          button('There is no month in it any more', 'answer', 'none'),
        ];
  return html`<section class="ask"><p>${old.text}</p>${form(place, view, answers)}</section>`;
}

/** False: they have to answer the questions again. */
export function answerOld(ctx: Context, repo: RepoRef, fields: Fields, notice: string[]): boolean {
  const old = gettingOld(ctx, repo);
  const answer = fields.get('answer');
  if (old?.about === 'answers') {
    const yes = answer === 'yes';
    (yes ? stillRight : forgetAnswers)(ctx, repo);
    return yes;
  }
  if (old && (answer === 'none' || answer === 'new')) {
    const wrong = newMonth(ctx, repo, answer === 'new' ? monthFrom(fields) : null);
    if (wrong) notice.push(wrong);
  }
  return true;
}

export class CraPage {
  readonly #ctx: Context;
  readonly #ask: (request: IssueRequest) => void;
  #help: LawHelp | null = null;
  #step: Step = 'questions';
  /** The first two answers, while another question is open. */
  #first: Pick<LawAnswers, 'pays' | 'who'> | null = null;
  /** What the person wrote, when it could not be saved as it is. Nobody has to write it twice. */
  #typed: Fields | null = null;
  /** GitHub said that the switch is still off, so there has to be another way on. */
  #stillOff = false;

  /** `ask` shows a request for volunteers on its own page. */
  constructor(ctx: Context, ask: (request: IssueRequest) => void) {
    this.#ctx = ctx;
    this.#ask = ask;
  }

  async show(view: string, place: Place, notice: string[]): Promise<Shell | null> {
    if (view !== 'cra') return null;
    const { cwd } = this.#ctx.deps;
    if (!this.#help && lstatOrNull(path.join(cwd, '.git'))) await this.#begin(cwd).catch(ignoreOurs(notice));
    const help = this.#help;
    if (!help) return folderView(place, notice, cwd);
    return this.#stepView({ ...place, about: help.folder.root }, notice, help);
  }

  #stepView(place: Place, notice: string[], help: LawHelp): Shell {
    if (!help.answers && !ASKING.has(this.#step)) this.#step = 'questions';
    if (this.#step === 'old') {
      const old = oldView(this.#ctx, place, 'cra-old', help.repo);
      if (old) return shell(place, TITLE, notice, [html`<p>Project: <strong>${help.name}</strong></p>`, old]);
      this.#step = 'result';
    }
    switch (this.#step) {
      case 'questions':
        return questionsView(place, notice, help);
      case 'example':
        return exampleView(place, notice);
      case 'more':
        return this.#moreView(place, notice, help);
      case 'result':
        return resultView(place, notice, help);
      case 'companies':
        return companiesView(place, notice, help);
      case 'list':
        return listView(place, notice, help);
      case 'texts':
        return textsView(place, notice, help, this.#ctx.deps.now(), this.#typed);
      case 'promise':
        return promiseView(place, notice, help, this.#typed);
      case 'rules':
        return rulesView(place, notice, help, this.#typed);
      case 'switch':
        return switchView(place, notice, help, this.#stillOff);
      case 'end':
        return endView(place, notice, help);
    }
  }

  async #begin(folder: string): Promise<void> {
    this.#help = await LawHelp.begin(this.#ctx, projectFolder(this.#ctx.deps.cwd, folder));
    this.#step = 'old';
    this.#first = null;
    this.#typed = null;
    this.#stillOff = false;
  }

  #moreView(place: Place, notice: string[], help: LawHelp): Shell {
    const question = this.#first && moreQuestion(this.#first, help.condition);
    if (!question) return questionsView(place, notice, help);
    return shell(place, question.ask, notice, [
      html`<section><p>${question.note}</p></section>`,
      form(
        place,
        'cra-more',
        MORE.map(({ value, label }) => button(label, 'answer', value)),
      ),
    ]);
  }

  async press(view: string, fields: Fields, notice: string[]): Promise<string> {
    if (view === 'cra-folder') {
      await this.#begin(fields.text('folder'));
      return 'cra';
    }
    if (view === 'cra-no') {
      const repo = offerFor(this.#ctx, projectFolder(this.#ctx.deps.cwd, fields.text('folder')));
      if (repo) forgetAnswers(this.#ctx, repo);
      notice.push(DECLINED);
      return 'my-project';
    }
    // Another tab can still show the forms of another project.
    if (this.#help && fields.get('for') !== this.#help.folder.root)
      throw new CliError(EXIT.usage, 'That button was for another project. Nothing was changed.');
    if (view === 'cra-done') return this.#leave(notice);
    const help = this.#help;
    if (!help) return 'cra';
    switch (view) {
      case 'cra-old':
        answerOld(this.#ctx, help.repo, fields, notice);
        break;
      case 'cra-again':
        this.#step = 'questions';
        break;
      case 'cra-first':
        this.#first = { pays: answerOf(fields, 'pays', PAYS), who: answerOf(fields, 'who', WHO) };
        if (this.#first.pays === 'unsure') this.#step = 'example';
        else this.#askMore(help, this.#first);
        break;
      case 'cra-example':
        if (!this.#first) break;
        this.#first.pays = meansOf(answerOf(fields, 'example', EXAMPLE));
        this.#askMore(help, this.#first);
        break;
      case 'cra-more':
        if (this.#first) this.#answer(help, { ...this.#first, more: answerOf(fields, 'answer', MORE) });
        break;
      case 'cra-list':
        if (help.answers) this.#step = 'list';
        break;
      case 'cra-companies':
        if (help.answers) this.#step = 'companies';
        break;
      case 'cra-texts':
        this.#step = help.texts.length > 0 ? 'texts' : this.#afterTexts(help);
        break;
      case 'cra-save': {
        this.#typed = fields;
        const [security, support] = textsFrom(help, fields);
        // The person has not seen these words yet, only what goes into them.
        if (support?.kind === 'until' && help.support(support)) this.#step = 'promise';
        else this.#save(help, notice, security, support);
        break;
      }
      case 'cra-promise':
        if (this.#step !== 'promise' || !this.#typed) break;
        if (fields.text('answer') === 'save') this.#save(help, notice, ...textsFrom(help, this.#typed));
        else this.#step = 'texts';
        break;
      case 'cra-past':
        this.#step = this.#afterTexts(help);
        break;
      case 'cra-rules':
        this.#typed = null;
        if (fields.text('answer') === 'save') {
          this.#typed = fields;
          notice.push(saidWritten(help.saveRules(fields.text('rules'))));
          this.#typed = null;
        }
        this.#step = this.#afterRules(help);
        break;
      case 'cra-switch':
        this.#stillOff = fields.text('answer') !== 'skip' && (await help.lookAtSwitch()) === false;
        if (!this.#stillOff) this.#step = 'end';
        break;
      case 'cra-end':
        if (help.endSaysNothingNew) return this.#leave(notice);
        this.#step = 'end';
        break;
      case 'cra-issue': {
        const which = help.issues.find((name) => name === fields.text('which'));
        if (!which) break;
        const request = await help.request(which);
        this.#ask(request);
        if (request.note) notice.push(request.note);
        return 'ask';
      }
    }
    return 'cra';
  }

  /** The next page is about volunteers. Whoever has not invited any came only for the law, and is finished. */
  #leave(notice: string[]): string {
    if (this.#help && !this.#help.invitesVolunteers) notice.push(ALL_ABOUT_THE_LAW);
    this.#help = null;
    return 'my-project';
  }

  #save(help: LawHelp, notice: string[], security: string | null, support: SupportChoice | null): void {
    const written = help.save(security, support);
    this.#typed = null;
    notice.push(saidWritten(written));
    this.#step = this.#afterTexts(help);
  }

  #askMore(help: LawHelp, first: Pick<LawAnswers, 'pays' | 'who'>): void {
    if (moreQuestion(first, help.condition)) this.#step = 'more';
    else this.#answer(help, { ...first, more: null });
  }

  #answer(help: LawHelp, answers: LawAnswers): void {
    help.keep(answers);
    this.#step = 'result';
  }

  #afterTexts(help: LawHelp): Step {
    return help.rules ? 'rules' : this.#afterRules(help);
  }

  #afterRules(help: LawHelp): Step {
    return help.switchLeft ? 'switch' : 'end';
  }
}

const saidWritten = (written: string[]): string =>
  written.length > 0 ? `Written: ${written.join(', ')}. Nothing was committed.` : 'Nothing was written.';

/** The page asks for a folder instead, with the reason above it. */
const ignoreOurs =
  (notice: string[]) =>
  (error: unknown): void => {
    if (!(error instanceof CliError)) throw error;
    notice.push(...error.lines);
  };

const TITLE = `Does the ${LAW} concern you?`;
const ALL_ABOUT_THE_LAW =
  'That was all about the law. You can close this page. Below is the rest of this program, and you need none of it.';

const folderView = (place: Place, notice: string[], cwd: string): Shell =>
  shell(place, TITLE, notice, [html`<section>${folderForm(place, 'cra-folder', cwd)}</section>`]);

function questionsView(place: Place, notice: string[], help: LawHelp): Shell {
  const { pays, who } = help.suggested;
  return shell(place, TITLE, notice, [
    html`<section><p>Project: <strong>${help.name}</strong></p><p class="hint">${PRIVATE}</p></section>`,
    form(
      place,
      'cra-first',
      html`${pick('pays', ASK_PAYS, PAYS, pays)}${pick('who', ASK_WHO, WHO, who)}${button('Show the result')}`,
    ),
  ]);
}

const exampleView = (place: Place, notice: string[]): Shell =>
  shell(place, TITLE, notice, [
    form(place, 'cra-example', html`${pick('example', ASK_EXAMPLE, EXAMPLE, null)}${button('Go on')}`),
  ]);

function resultView(place: Place, notice: string[], help: LawHelp): Shell {
  const { title, text, why, from, sources, next } = help.result;
  const answer = help.answer === null ? null : form(place, 'cra-companies', button(COMPANIES));
  return shell(place, title, notice, [
    html`<section><p>${text}</p>${why ? html`<p>${why}</p>` : null}<p class="hint">${from} Source: ${sources.map(({ label, url }, index) => html`${index > 0 ? ' and the ' : null}${outside(url, label)}`)}. ${NO_ADVICE}</p></section>`,
    answer,
    form(place, 'cra-done', button('I am done')),
    form(place, 'cra-list', button(next)),
    form(place, 'cra-again', button('Answer the questions again')),
  ]);
}

function companiesView(place: Place, notice: string[], help: LawHelp): Shell {
  const { answer } = help;
  if (answer === null) return resultView(place, notice, help);
  return shell(place, 'An answer for companies', notice, [
    html`<section><p>${COPY_IT}</p><label class="field">The answer<textarea rows="12">${answer}</textarea></label></section>`,
    form(place, 'cra-done', button('I am done')),
    form(place, 'cra-list', button(help.result.next)),
  ]);
}

function pointView(help: LawHelp, { need, state, says, source, check }: FoundNeed): Html {
  const [mark, said] = MARKS[state];
  const page = state === 'there' ? null : needPage(need, help.repo);
  const inHand = NEEDS[need].help === 'github' && page;
  return html`<p><span role="img" aria-label="${said}">${mark}</span> <strong>${NEEDS[need].title}</strong>${source ? html`: <code>${safe(source.path, 200)}</code>${source.line === null ? null : `, line ${source.line}`}` : null}<br><span class="hint">${coded(says)}${check ? [' ', ...coded(check)] : null}</span>${inHand ? html` ${outside(page, need === 'changes' ? 'Write one at GitHub' : 'Open the settings at GitHub')}` : null}</p>${state !== 'there' && NEEDS[need].help === 'workflow' ? workflowView(help) : null}`;
}

/** For those who sell. They save it themselves, because a workflow runs with the rights of their project. */
function workflowView(help: LawHelp): Html {
  if (!OFFERS_WORKFLOW) return html`<p class="hint">${NO_WORKFLOW}</p>`;
  const made = componentsWorkflow(help.folder.root);
  if ('problem' in made) return html`<p class="hint">${coded(made.problem)}</p>`;
  return html`<details><summary>A finished workflow that adds this list to each release</summary><p>Read it, and save it as <code>${made.path}</code>. This program does not write it.</p><pre>${copyText(made.text)}</pre><ul>${made.notes.map((note) => html`<li>${coded(note)}</li>`)}</ul></details>`;
}

const groupView = (help: LawHelp, { title, points, behind }: PointGroup): Html | null => {
  if (points.length === 0) return null;
  const all = points.map((point) => pointView(help, point));
  if (behind) return html`<section><details><summary>${title}</summary>${all}</details></section>`;
  return html`<section>${title ? html`<h2>${title}</h2>` : null}${all}</section>`;
};

function listView(place: Place, notice: string[], help: LawHelp): Shell {
  const { listTitle, listNotes, reportAt, groups, fix } = help;
  return shell(place, listTitle, notice, [
    html`<section>${listNotes.map((note) => html`<p>${coded(note)}</p>`)}${reportAt ? html`<p>You report in one place, ${outside(reportAt.url, reportAt.label)}. ${REPORT_NEEDS}</p>` : null}</section>`,
    ...groups.map((group) => groupView(help, group)),
    fix ? form(place, 'cra-texts', button(fix)) : null,
    form(place, 'cra-end', button('I am done for now')),
  ]);
}

const NEWEST = 'Only the newest version gets fixes. We promise no date.';
const NOTHING_SENT = 'Nothing is committed or pushed.';

function textsView(place: Place, notice: string[], help: LawHelp, now: number, typed: Fields | null): Shell {
  const { texts, mustNameDate } = help;
  const isNew = texts.filter(({ there }) => there === null);
  const wants = (page: string): boolean => isNew.some((text) => text.page === page);
  const words = help.security(wants('SUPPORT'));
  const newest = help.support({ kind: 'newest' }).trim();
  const kind = typed?.get('support') ?? (mustNameDate ? null : 'newest');
  const choice = (value: SupportChoice['kind'], label: string): Html =>
    html`<label class="choice"><input type="radio" name="support" value="${value}" required${value === kind ? html` checked` : null}> ${label}</label>`;
  return shell(place, 'This is what people will read. Change what you like.', notice, [
    ...texts.map(({ page, there }) =>
      there === null
        ? null
        : html`<section><h2><code>${there}</code></h2><p>This file is there already, and this program never replaces it. If you like these words, copy them into it:</p><pre>${page === 'SECURITY' ? words : help.promise}</pre></section>`,
    ),
    form(
      place,
      isNew.length > 0 ? 'cra-save' : 'cra-past',
      html`${
        wants('SECURITY')
          ? html`<section><label class="field"><code>SECURITY.md</code><textarea name="security" rows="${words.split('\n').length + 1}">${typed?.get('security') ?? words}</textarea></label></section>`
          : null
      }${
        wants('SUPPORT')
          ? html`<fieldset><legend><code>SUPPORT.md</code></legend>${mustNameDate ? html`<p class="hint">You have to name a month and a year, normally five years away or more.</p>` : choice('newest', NEWEST)}
${choice('until', 'It gets security fixes at least until a month that I name.')}<div class="if-until"><label class="field">${help.askProduct}<input name="product" maxlength="200" autocomplete="off" value="${typed?.get('product') ?? ''}"></label>${monthFields(now, typed)}${help.hasPaidVersion ? html`<label class="choice"><input type="checkbox" name="free" value="yes"${typed?.get('free') === 'yes' ? html` checked` : null}> There is a free version as well. It gets no such promise.</label>` : null}</div>
${choice('own', 'I write it myself.')}<label class="field if-write">Your words. Leave it empty to write the file later.<textarea name="own" rows="5">${typed?.get('own') ?? (mustNameDate ? '' : newest)}</textarea></label></fieldset>`
          : null
      }${isNew.length === 0 ? button('Continue') : button(saveLabel(help))}<p class="hint">Writes into ${help.folder.root}. ${NOTHING_SENT}</p>`,
    ),
    form(place, 'cra-list', button('Back')),
  ]);
}

const saveLabel = ({ texts }: LawHelp): string =>
  texts.filter(({ there }) => there === null).length === 2
    ? 'Save both in my project'
    : 'Save it in my project';

/** The whole page with the name and the month in it, before it is saved. */
function promiseView(place: Place, notice: string[], help: LawHelp, typed: Fields | null): Shell {
  const support = typed && textsFrom(help, typed)[1];
  const text = support && support.kind !== 'own' ? help.support(support) : '';
  return shell(place, 'Your SUPPORT.md will say this.', notice, [
    html`<section><pre>${text}</pre></section>`,
    form(place, 'cra-promise', [
      button(saveLabel(help), 'answer', 'save'),
      button('Change it', 'answer', 'change'),
      html`<p class="hint">Writes into ${help.folder.root}. ${NOTHING_SENT}</p>`,
    ]),
  ]);
}

/** What the form had fields for. If one of these pages exists by now, saving says so and writes nothing. */
function textsFrom(help: LawHelp, fields: Fields): [string | null, SupportChoice | null] {
  const kinds: Choice<SupportChoice['kind']>[] = (['newest', 'until', 'own'] as const).map((value) => ({
    value,
    label: value,
  }));
  const support = (): SupportChoice => {
    const kind = answerOf(fields, 'support', kinds);
    if (kind === 'newest') return { kind };
    if (kind === 'own') return { kind, text: fields.text('own') };
    const { month, year } = monthFrom(fields);
    return { kind, product: fields.text('product'), next_to_free: fields.get('free') === 'yes', month, year };
  };
  const asked = fields.has('support') || help.texts.some(({ page, there }) => page === 'SUPPORT' && !there);
  return [fields.has('security') ? fields.text('security') : null, asked ? support() : null];
}

function rulesView(place: Place, notice: string[], help: LawHelp, typed: Fields | null): Shell {
  const text = typed?.get('rules') ?? help.rulesText;
  const there = help.rules?.there ?? null;
  return shell(place, 'Your written rules for security', notice, [
    there === null
      ? form(place, 'cra-rules', [
          html`<p>${RULES_NOTE}</p><label class="field"><code>SECURITY-RULES.md</code><textarea name="rules" rows="18">${text}</textarea></label>`,
          button('Save it in my project', 'answer', 'save'),
          button('Go on without it', 'answer', 'skip'),
          html`<p class="hint">Writes into ${help.folder.root}. ${NOTHING_SENT}</p>`,
        ])
      : html`<section><p><code>${safe(there, 200)}</code> is there already, and this program never replaces it. If you like these words, copy them into it. ${RULES_NOTE}</p><pre>${text}</pre>${form(place, 'cra-rules', button('Go on', 'answer', 'skip'))}</section>`,
  ]);
}

function switchView(place: Place, notice: string[], help: LawHelp, stillOff: boolean): Shell {
  return shell(place, 'One switch is left, and only you can press it.', notice, [
    stillOff
      ? html`<section class="ask"><p>GitHub says that it is still off. After you pressed it, that can take a minute.</p></section>`
      : null,
    html`<section><p>Without it the form does not open. The page at GitHub that this opens has a line "Private vulnerability reporting". Press Enable there.</p><p><strong>${outside(help.switchPage, 'Open GitHub')}</strong></p>${form(place, 'cra-switch', [button('Done', 'answer', 'done'), ...(stillOff ? [button('Go on without it', 'answer', 'skip')] : [])])}</section>`,
  ]);
}

function endView(place: Place, notice: string[], help: LawHelp): Shell {
  const { publish, link, blocked, after } = help.end;
  const answer = help.answer === null ? null : form(place, 'cra-companies', button(COMPANIES));
  const { issues } = help;
  return shell(place, 'Done for now.', notice, [
    html`<section>${publish ? html`<p>${publish.text}</p><pre>${publish.paste.join('\n')}</pre>` : null}${link ? html`<p>${publish ? 'Then send' : 'Send'} companies this link: ${outside(link, link)}</p>` : null}${blocked ? html`<p>${coded(blocked.text)} ${outside(blocked.address, blocked.address)}</p>` : null}${after ? html`<p>${after}</p>` : null}</section>`,
    answer,
    issues.length === 0
      ? null
      : html`<section><p>Volunteers can do ${issues.length} of the other points. ${VOLUNTEERS_CAN}</p><details><summary>${issues.length === 1 ? 'Show the issue' : `Show the ${plural(issues.length, 'issue')}`}</summary>${issues.map((which) => issueView(place, which))}</details></section>`,
    form(place, 'cra-done', button('Done')),
  ]);
}

const issueView = (place: Place, which: CraHelp): Html =>
  html`<div class="item"><h2>${CRA_ISSUES[which].title}</h2><p>${coded(CRA_ISSUES[which].what)}</p>${form(place, 'cra-issue', button('Ask for this'), { which })}</div>`;
