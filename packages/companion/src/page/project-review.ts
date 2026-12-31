import { POLICY_PATH, type Policy, PRODUCT, type RepoRef } from '@invitedhands/protocol';
import { repositoryOf } from '../discovery/scan.ts';
import type { Setting } from '../draft/index.ts';
import { hasTold, RISK, RISKS, riskSuggested, TELL, WHY_TELL } from '../maintainer/about.ts';
import { basicsNow, type Mine, wantsHelp } from '../maintainer/basics.ts';
import { aboutForm, hasForm, issueForm, lacksForm } from '../maintainer/issue-form.ts';
import type { Listed, ProjectSetup, Saved, Whose } from '../maintainer/project.ts';
import {
  currentText,
  effectOf,
  FROM_AI,
  howToStop,
  labelsPage,
  nextSteps,
  originOf,
  originsOf,
  readmeOffer,
  type Step,
  sentPage,
  titleOf,
  valueText,
} from '../maintainer/words.ts';
import type { PolicyProblem } from '../policy/check.ts';
import { describePolicy, describeShort, runsForVolunteers } from '../policy/describe.ts';
import { copyText, plural } from '../terminal.ts';
import type { Place } from './app.ts';
import { type Html, html, type Shell } from './html.ts';
import {
  answerField,
  type Desk,
  decisionField,
  keepWatch,
  switchOff,
  TAKE_ALL,
  takeField,
  tick,
} from './project-fields.ts';
import { button, form, linked, shell } from './views.ts';

/** The policy to look over before and after it is saved. */

const MOST_DROPPED = 50;
type Works = Exclude<Awaited<ReturnType<ProjectSetup['result']>>, { problems: PolicyProblem[] }>;

const saveLabel = ({ before }: ProjectSetup): string =>
  before === null ? 'Save to my project' : 'Replace the file in my project';

const problemList = (problems: PolicyProblem[]): Html =>
  html`<h2>This cannot be saved yet</h2>${problems.map(({ where, what, fix }) => html`<p><strong>${where}</strong>: ${what}. ${fix}</p>`)}`;

/** The first question of the optional step, with a button for each answer. What an assistant thinks is no answer. */
function riskView(place: Place, setup: ProjectSetup): Html | null {
  // Without volunteers there is no AI to tell anything.
  if (hasTold(setup) || !wantsHelp(basicsNow(setup))) return null;
  const suggested = riskSuggested(setup);
  return html`<section><h2>${TELL}</h2><p class="hint">${WHY_TELL}</p><p><strong>${RISK}</strong></p>${
    suggested
      ? html`<p class="hint">Your AI thinks: ${valueText('about.risk', suggested.value)}. ${originsOf(suggested).join(' ')}</p>`
      : null
  }${form(
    place,
    'my-project-risk',
    RISKS.map(({ value, label }) => button(label, 'risk', value)),
  )}</section>`;
}

/** One look and one button. What applies in full is folded away, and what can be changed is on the next page. */
export async function reviewView({ place, notice, tried, ends }: Desk, setup: ProjectSetup): Promise<Shell> {
  const result = await setup.result();
  const [said, ideas] = [setup.waiting('project'), setup.waiting('idea')];
  const waiting = said.length + ideas.length;
  const link = (view: string, label: string): Html => html`<a href="${place.base}${view}">${label}</a>`;
  return shell(place, 'Check your policy', notice, [
    html`<section>${start(setup)}${
      result.problems
        ? waiting > 0
          ? html`<p>Something is still missing. It can come from the suggestions below.</p>`
          : problemList(result.problems)
        : html`<ul>${describeShort(result.intended).map((line) => html`<li>${line}</li>`)}</ul>${(await ends(result.intended)).map((line) => html`<p>${line}</p>`)}${everything(result)}`
    }<p>${link('my-project-questions', 'Answer the first questions again')}${hasTold(setup) && wantsHelp(basicsNow(setup)) ? html` · ${link('my-project-about', 'What the AI cannot see in your code')}` : null}</p></section>`,
    riskView(place, setup),
    form(
      place,
      'my-project-save',
      html`${decisions(setup)}${questions(setup)}${suggestions('project', said)}${suggestions('idea', ideas)}${notUsed(setup)}${
        setup.imageOfProject
          ? tick(
              'image',
              true,
              html`Look up the exact version of ${setup.imageOfProject}, so that everybody uses the same one<br><span class="hint">This asks the public website that it comes from, once and without an account. Without it, only documentation is accepted, and no tests are run.</span>`,
            )
          : null
      }${switchOff(setup)}${result.problems && waiting === 0 ? null : button(saveLabel(setup))}${button('Change something first', 'then', 'change')}${keepWatch(setup)}<p class="hint">Saving writes one file: ${setup.folder.root}/${POLICY_PATH}. Nothing is committed or pushed.</p>`,
    ),
    !result.problems && runsForVolunteers(result.intended) ? trySection(place, tried) : null,
    form(place, 'my-project-leave', button('Leave without saving')),
  ]);
}

function decisions(setup: ProjectSetup): Html | null {
  // This one has three answers and buttons of its own.
  const marks = setup.decisions.filter(({ setting }) => setting !== 'about.risk');
  if (marks.length === 0) return null;
  return html`<fieldset><legend>Only you can decide this. Without a mark, the careful default stays</legend>${marks.map(
    (decision) =>
      tick(
        decisionField(decision.setting, decision.value),
        false,
        html`${decision.question} <strong>${titleOf(decision.setting)}: ${valueText(decision.setting, decision.value)}</strong><br><span class="hint">${originsOf(decision).join(' ')} Without the mark it stays: ${currentText(setup.counted(), decision.setting)}.</span>`,
      ),
  )}</fieldset>`;
}

function questions(setup: ProjectSetup): Html | null {
  if (setup.questions.length === 0) return null;
  return html`<fieldset><legend>Your AI could not find this out. You can leave it empty</legend>${setup.questions.map(
    ({ question: ask, why, setting }) =>
      html`<label class="field">${ask}<br><span class="hint">${why}${setting ? ` Your answer goes into: ${titleOf(setting)}.` : ' Only for you to think about.'}</span>${setting ? html`<input name="${answerField(ask)}" autocomplete="off">` : null}</label>`,
  )}</fieldset>`;
}

/** Each one has a mark of its own. An idea of the AI is never marked beforehand. */
function suggestions(which: Whose, items: Listed[]): Html | null {
  if (items.length === 0) return null;
  return html`<fieldset><legend>${FROM_AI[which]}</legend>${items.map((item) => tick(takeField(item), which === 'project', html`${titleOf(item.setting)}: ${valueText(item.setting, item.entry.value)}${about(item)}`))}${which === 'idea' && items.length > 1 ? tick(TAKE_ALL, false, html`<strong>I read these, take all of them over</strong>`) : null}</fieldset>`;
}

const notUsed = ({ dropped }: ProjectSetup): Html | null =>
  dropped.length === 0
    ? null
    : html`<details><summary>${plural(dropped.length, 'suggestion')} of your AI could not be used</summary><ul>${dropped
        .slice(0, MOST_DROPPED)
        .map(
          ({ what, value, why }) => html`<li>${what}: ${value} <span class="hint">(${why})</span></li>`,
        )}</ul></details>`;

/** What volunteers and their assistants will see, and the file itself. */
const everything = ({ policy, intended, points, text }: Works): Html =>
  html`<details><summary>Show everything that applies</summary><ul>${describePolicy(intended).map((line) => html`<li>${line}</li>`)}</ul>${
    points.length === 0
      ? null
      : html`<p>Still missing. You can save it like this, and the file then only allows what already works:</p><ul>${points.map((point) => html`<li>${point}</li>`)}</ul>`
  }${agentText(policy)}<details><summary>Show the whole file</summary><pre>${copyText(text)}</pre></details></details>`;

function start(setup: ProjectSetup): Html {
  return html`<p>Project: <strong>${setup.folder.root}</strong></p>${
    setup.broken
      ? html`<p>The ${POLICY_PATH} that is there now does not work. Saving replaces it.</p>`
      : setup.before === null
        ? null
        : html`<p>You started from the file that is there now. What you do not change stays.</p>`
  }`;
}

function trySection(place: Place, tried: string[] | null): Html {
  return html`<section><h2>Try your tests</h2><p>Runs them once in a container on this computer, on a copy of your files, the way a volunteer would. It looks up the exact version of the image, and may download it and packages. Do this before you publish the file: nobody knows yet whether your tests work for others.</p>${tried ? html`<pre>${tried.join('\n')}</pre>` : null}${form(place, 'my-project-try', button('Try my tests now'))}</section>`;
}

/** Where a suggestion comes from, and what it can do that nobody sees in its words. */
function about({ setting, entry }: Listed): Html {
  const effect = effectOf(setting, entry);
  const image =
    setting === 'test_plan.image' ? ' If you take it, its exact version is looked up as well.' : '';
  return html`<br><span class="hint">${originOf(entry)}${image}</span>${effect ? html`<br>${effect}` : null}`;
}

/** The words that reach every assistant and reviewer, exactly as they are in the file. */
function agentText({ about: project, instructions, review_checklist: checklist }: Policy): Html | null {
  const told = Object.entries(project ?? {}).map(([name, value]) => {
    const setting = `about.${name}` as Setting;
    const values = [value].flat().map((one) => valueText(setting, one));
    return `${titleOf(setting)}: ${values.join(', ').trimEnd()}`;
  });
  const parts = [
    ...(told.length > 0 ? [told.join('\n')] : []),
    ...Object.entries(instructions ?? {}).flatMap(([kind, text]) =>
      text ? [`${titleOf(`instructions.${kind}` as Setting)}\n${text}`] : [],
    ),
    ...Object.entries(checklist ?? {}).flatMap(([kind, points]) =>
      points?.length
        ? [
            `${titleOf(`review_checklist.${kind}` as Setting)}\n${points.map((point, index) => `${index + 1}. ${point}`).join('\n')}`,
          ]
        : [],
    ),
  ];
  return parts.length === 0
    ? null
    : html`<details><summary>Your words, as every assistant and reviewer gets them</summary><pre>${parts.join('\n\n')}</pre></details>`;
}

const PAGES = { ask: 'Ask for something', inbox: 'What waits for me' };

/** The steps that a page or a button can do are links and buttons here, so nobody is sent to a terminal. */
function stepView(
  place: Place,
  { text, does, command, paste = command ? [`${PRODUCT.bin} ${command}`] : [] }: Step,
  tried: string[] | null,
  repo: RepoRef | null,
): Html {
  if (does === 'try')
    return html`<li>${text}.${tried ? html`<pre>${tried.join('\n')}</pre>` : null}${form(place, 'my-project-try', button('Try my tests now'))}</li>`;
  if (does) return html`<li>${text}: <a href="${place.base}${does}">${PAGES[does]}</a></li>`;
  const address = repo && [sentPage(repo), labelsPage(repo)].find((page) => text.includes(page));
  return html`<li>${linked(text, address || null)}${paste.length > 0 ? html`<pre>${paste.join('\n')}</pre>` : null}</li>`;
}

export function savedView(
  place: Place,
  notice: string[],
  { file, policy, setup, warnings, is_first }: Saved & { setup: ProjectSetup },
  { tried, mine }: { tried: string[] | null; mine: Mine },
  offer: Html | null,
): Shell {
  const state = setup.triedState(policy);
  const repo = repositoryOf(setup.folder);
  const steps = nextSteps(policy, state, repo, {
    form: is_first && hasForm(setup.folder),
    mine,
  });
  const wantsForm = is_first && lacksForm(setup.folder, policy);
  const readme = is_first ? readmeOffer(policy) : null;
  return shell(place, 'Saved', notice, [
    html`<section><p>Written: <strong>${file}</strong></p>${warnings.map((warning) => html`<p>Please check: ${warning}</p>`)}<p>Nothing was committed or pushed. This is what you do next:</p><ol>${steps.map((step) => stepView(place, step, state === 'fails' ? tried : null, repo))}</ol><p>${howToStop(policy)} You set this up once.</p>${readme ? html`<p class="hint">${readme.text}</p><pre>${readme.line}</pre>` : null}${form(place, 'my-project-leave', button('Done'))}</section>`,
    wantsForm
      ? html`<section><h2>Ask on GitHub alone?</h2>${aboutForm(setup.folder).map((line) => html`<p>${line}</p>`)}<details><summary>Show me the file first</summary><pre>${copyText(issueForm(policy))}</pre></details>${form(place, 'my-project-form', button('Write this form too'))}</section>`
      : null,
    offer,
  ]);
}
