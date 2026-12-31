import { POLICY_PATH, PRODUCT } from '@invitedhands/protocol';
import { defaultOf, infoOf, type Setting } from '../draft/index.ts';
import {
  RISK,
  RISKS,
  riskNow,
  SAY_MORE,
  STRICTER,
  STRICTER_PRICE,
  stricterSays,
  TELL,
  WHY_TELL,
} from '../maintainer/about.ts';
import {
  APPROVERS_NOTE,
  ASK,
  aboutLastLook,
  amountChoices,
  basicsNow,
  firstLastLook,
  lastLooks,
  type Mine,
  SECURITY_REVIEWS,
  SHORT,
  SUBMISSIONS,
  TYPES,
  testChoices,
  testedByChoices,
  WANTS,
  WAYS,
  type Whose,
  whichChoices,
  whoseNow,
} from '../maintainer/basics.ts';
import type { ProjectSetup } from '../maintainer/project.ts';
import {
  ABOUT_SECURITY,
  choicesOf,
  currentText,
  GITHUB_WORDS,
  HINTS,
  isSwitch,
  titleOf,
} from '../maintainer/words.ts';
import { CONDITION_NOTICE } from '../policy/describe.ts';
import { NOT_READ } from '../policy/wrong-name.ts';
import type { Choice } from '../terminal.ts';
import type { Place } from './app.ts';
import { type Html, html, prose, type Shell } from './html.ts';
import {
  type Desk,
  FIRST_PLACES,
  MORE,
  NAMES,
  OWN_COMMANDS,
  PROSE,
  pick,
  placeField,
  type Shown,
  several,
  shownText,
  TERMS,
  TRUSTED,
  testsNow,
  tick,
  valuesOf,
} from './project-fields.ts';
import { button, folderForm, form, shell } from './views.ts';

/** The forms with the questions about a policy. What somebody typed comes back with what is wrong with it. */

export const folderView = (place: Place, notice: string[], cwd: string): Shell =>
  shell(place, `Set up ${PRODUCT.name} for your project`, notice, [
    html`<section><p>You say once what you would like. The result is one file in your project, and what you do not choose stays off.</p>${folderForm(place, 'my-project-begin', cwd)}<p class="hint">Do you want to help other projects? You need no page for that: ask your AI assistant, or type ${PRODUCT.bin} setup.</p></section>`,
  ]);

/** The first questions. A new project gets the recommended answers, any other one its own. */
export function basicsView(
  desk: Desk,
  setup: ProjectSetup,
  { has_ai, mine }: { has_ai: boolean; mine: Mine },
): Shell {
  const { place, notice, begun } = desk;
  const now = basicsNow(setup);
  const { answered } = setup;
  const ask = (
    name: 'checks' | 'tested_by' | 'submission' | 'amount',
    choices: Choice<string | null>[],
    only?: Shown['only'],
  ): Html => pick(name, ASK[name], choices, now[name], { recommend: !answered, ...(only ? { only } : {}) });
  // Who comes back, or whose assistant has read the project already, only goes on.
  const ways = answered || setup.suggested ? [{ value: 'hand', label: 'Continue' }] : WAYS;
  return shell(place, `Set up ${PRODUCT.name} for your project`, notice, [
    html`<section><p>Project: <strong>${setup.folder.root}</strong>${begun ? null : html` · <a href="${place.base}my-project-folder">Another folder</a>`}</p><p>${answered ? 'Your answers so far are already chosen' : 'Choose what you would like. The recommended answers to the rest are already chosen'}, and you can change everything later. Nothing is written before you press Save.</p>${
      setup.wrong_name ? html`<p>${setup.wrong_name}${setup.before === null ? ` ${NOT_READ}` : ''}</p>` : null
    }${
      setup.broken
        ? html`<p>The ${POLICY_PATH} that is there now does not work. Saving replaces it.</p>`
        : null
    }<p class="hint">${GITHUB_WORDS.join(' ')}</p></section>`,
    answered
      ? null
      : html`<section>${SHORT.map(({ value, label, hint }) => html`${form(place, 'my-project-only', button(label, 'only', value))}<p class="hint">${hint}</p>`)}</section>`,
    form(
      place,
      'my-project-basics',
      html`${several('want', ASK.wants, WANTS, now.wants)}
<div class="if-work">${several('type', ASK.types, TYPES, now.types)}</div>
${ask('checks', whichChoices(now.checks), 'if-checks')}
${ask('tested_by', testedByChoices(setup), 'if-tests')}
<div class="if-work">${ask('submission', SUBMISSIONS)}
${ask('amount', amountChoices(now.amount), 'if-sent')}
${whoseAi(desk, 'last_look', { choices: lastLooks(mine), about: aboutLastLook(has_ai) }, now.last_look, firstLastLook(setup, now, { me: desk.login(), has_ai }))}
${whoseAi(desk, 'security', { choices: SECURITY_REVIEWS, about: ABOUT_SECURITY }, now.security, { whose: whoseNow(now.security, desk.login()), why: answered ? 'kept' : 'recommended' })}</div>
${ways.map(({ value, label }) => (value === 'ai' ? html`<div class="if-help">${button(label, 'way', value)}</div>` : button(label, 'way', value)))}`,
    ),
    answered ? html`<p><a href="${place.base}my-project">Back without changes</a></p>` : null,
  ]);
}

/** The final check and the security review: the same three answers, and a field for the names. */
function whoseAi(
  { typed: all, login }: Desk,
  name: keyof typeof NAMES,
  { choices, about }: { choices: Choice<Whose>[]; about: string },
  now: string[],
  first: { whose: Whose; why: 'kept' | 'recommended' },
): Html {
  const typed = all.get(NAMES[name]);
  const chosen = (all.get(name)?.value as Whose | undefined) ?? first.whose;
  const names = typed?.value ?? (now.length > 0 ? now.join(' ') : login());
  return html`<div class="if-sent">${pick(name, ASK[name], choices, chosen, { recommend: first.why === 'recommended' && chosen === first.whose, about })}<label class="field if-${name}">GitHub names<span class="hint"> With a space between them.</span>${typed ? html`<strong class="problem"> ${typed.problem}</strong>` : null}<input name="${NAMES[name]}" value="${names}" autocomplete="off"></label></div>`;
}

export function testsView(desk: Desk, setup: ProjectSetup): Shell {
  const { place, notice } = desk;
  return shell(place, ASK.tests, notice, [
    html`<section><p>Nothing in your project says it. Volunteers run your tests before and after each change, in a container on their own computer.</p></section>`,
    form(
      place,
      'my-project-tests',
      html`${pick('tests', ASK.tests, testChoices(setup), null)}<fieldset class="if-own"><legend>Your own commands</legend>${OWN_COMMANDS.map((setting) => field(desk, setup, setting))}</fieldset>${button('Continue')}${
        setup.suggested
          ? null
          : html`<button name="way" value="ai" formnovalidate>I do not know. Let my AI read the project and find out</button>`
      }`,
    ),
  ]);
}

/** The mark alone would not say that it was taken away, because a browser sends nothing then. */
function switchField({ typed }: Desk, setup: ProjectSetup, setting: Setting): Html {
  const name = `s:${setting}`;
  const problem = typed.get(setting)?.problem;
  const label = html`${titleOf(setting)}${problem ? html`<strong class="problem"> ${problem}</strong>` : null}${HINTS[setting] ? html`<br><span class="hint">${HINTS[setting]!}</span>` : null}`;
  return html`<input type="hidden" name="shown:${setting}" value="yes">${tick(name, shownText(setup, setting) === 'true', label)}`;
}

function field(desk: Desk, setup: ProjectSetup, setting: Setting): Html {
  if (isSwitch(setting)) return switchField(desk, setup, setting);
  const typed = desk.typed.get(setting);
  const { form: shape } = infoOf(setting);
  const text = typed?.value ?? shownText(setup, setting);
  const name = `s:${setting}`;
  const choices = choicesOf(setting);
  const fallback = defaultOf(setting);
  const field = choices
    ? html`<select name="${name}"><option value="">${`As usual: ${currentText({}, setting)}`}</option>${choices.map(({ value, label }) => html`<option value="${value}"${value === text ? html` selected` : null}>${label}</option>`)}</select>`
    : shape === 'one'
      ? html`<input name="${name}" value="${text}" placeholder="${fallback[0] ?? ''}" autocomplete="off">`
      : html`<textarea name="${name}" rows="${Math.min(12, Math.max(2, text.split('\n').length + 1))}">${text}</textarea>`;
  return html`<label class="field">${titleOf(setting)}${shape === 'one' || PROSE.includes(setting) ? null : html`<span class="hint"> One in each line.</span>`}${HINTS[setting] ? html`<span class="hint"> ${HINTS[setting]!}</span>` : null}${typed ? html`<strong class="problem"> ${typed.problem}</strong>` : null}${field}</label>`;
}

export function aboutView(desk: Desk, setup: ProjectSetup): Shell {
  const { place, notice, typed } = desk;
  const says = stricterSays(setup);
  const more = SAY_MORE.some((setting) => typed.has(setting) || setup.counted()[setting]);
  const wins = valuesOf(setup, 'about.priorities');
  const goals = choicesOf('about.priorities')!;
  const problem = typed.get('about.priorities')?.problem;
  const places = Array.from(
    { length: Math.max(FIRST_PLACES, wins.length) },
    (_, index) =>
      html`<label class="field">${index + 1}.<select name="${placeField(index)}"><option value=""></option>${goals.map(({ value, label }) => html`<option value="${value}"${value === wins[index] ? html` selected` : null}>${label}</option>`)}</select></label>`,
  );
  const asked: Partial<Record<Setting, () => Html>> = {
    'about.stage': () =>
      pick(
        's:about.stage',
        titleOf('about.stage'),
        [{ value: '', label: 'I leave this out' }, ...choicesOf('about.stage')!],
        valuesOf(setup, 'about.stage')[0] ?? '',
      ),
    'about.priorities': () =>
      html`<fieldset><legend>${titleOf('about.priorities')}</legend>${problem ? html`<strong class="problem">${problem}</strong>` : null}${places}</fieldset>`,
  };
  return shell(place, TELL, notice, [
    html`<p>${WHY_TELL}</p>`,
    form(
      place,
      'my-project-about',
      html`${pick('risk', RISK, RISKS, riskNow(setup))}
<fieldset class="if-high"><legend>${STRICTER}</legend>${
        says.length === 0
          ? html`<p>The number of reviews and the size of a change are strict already.</p>`
          : tick(
              'stricter',
              false,
              html`Yes. ${says.join(' ')}<br><span class="hint">${STRICTER_PRICE}</span>`,
            )
      }${field(desk, setup, TRUSTED)}</fieldset>
${field(desk, setup, 'about.purpose')}
<details${more ? html` open` : null}><summary>Say more</summary><p class="hint">All of this is optional.</p>${SAY_MORE.map((setting) => asked[setting]?.() ?? field(desk, setup, setting))}</details>
${button('Continue')}`,
    ),
    html`<p><a href="${place.base}my-project">Back without changes</a></p>`,
  ]);
}

export function handView(desk: Desk, setup: ProjectSetup): Shell {
  const { place, notice, typed } = desk;
  const now = setup.counted();
  const approvers = typed.get('approvers');
  const terms = [...TERMS, 'invitation.mode' as const].some((setting) => now[setting] || typed.has(setting));
  return shell(place, 'More settings', notice, [
    html`<p>All of this is optional. What you leave empty keeps its careful default.</p>`,
    form(
      place,
      'my-project-hand',
      html`${setup.testedByProject ? null : pick('tests', ASK.tests, testChoices(setup), testsNow(setup))}
<fieldset><legend>${ASK.approvers}</legend><label class="field">GitHub names, separated by spaces. Leave it empty for everyone who can label issues.${approvers ? html`<strong class="problem"> ${approvers.problem}</strong>` : null}<input name="approvers" autocomplete="off" value="${approvers?.value ?? valuesOf(setup, 'tasks.approvers').join(' ')}"></label><p class="hint">${APPROVERS_NOTE}</p></fieldset>
<fieldset><legend>Rules, checklist, your own commands, labels and titles</legend>${MORE.filter((setting) => !setup.testedByProject || !setting.startsWith('test_plan.')).map((setting) => field(desk, setup, setting))}</fieldset>
<details${terms ? html` open` : null}><summary>Make it a condition in my own licence</summary>${prose([CONDITION_NOTICE.join(' ')])}${tick('condition', now['invitation.mode']?.[0]?.value === 'license_condition', 'Yes, my licence asks for contributions. Without this mark, it stays a voluntary invitation.')}${TERMS.map((setting) => field(desk, setup, setting))}</details>
${button('Continue')}`,
    ),
    html`<p><a href="${place.base}my-project-text">Edit the file as text instead</a> · <a href="${place.base}my-project">Back without changes</a></p>`,
  ]);
}

export function textView({ place, notice, text }: Desk, setup: ProjectSetup): Shell {
  return shell(place, 'Edit the file as text', notice, [
    text
      ? html`<section class="notice" role="status"><p>This does not work yet, so nothing was taken over:</p>${text.problems.map(
          ({ line, where, what, fix }) =>
            html`<p>${line === null ? '' : `Line ${line}: `}<strong>${where}</strong>: ${what}. ${fix}</p>`,
        )}</section>`
      : null,
    form(
      place,
      'my-project-text',
      html`<label class="field">${POLICY_PATH}<textarea name="text" rows="30" spellcheck="false" class="code">${text?.value ?? setup.fileText}</textarea></label>${button('Check it and continue')}`,
    ),
    html`<p class="hint">Suggestions that you did not accept yet are not in here.</p><p><a href="${place.base}my-project">Back without changes</a></p>`,
  ]);
}
