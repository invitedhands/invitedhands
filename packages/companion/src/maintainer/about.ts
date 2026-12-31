import { defaultOf, type Setting } from '../draft/index.ts';
import type { Choice } from '../terminal.ts';
import type { ProjectSetup } from './project.ts';

/**
 * One optional step for what nobody can see in the code. A website for a club and a device in a hospital need different
 * work, and only the maintainer knows which of them it is. The terminal and the page ask the same.
 */

export const TELL = 'Tell the AI what it cannot see in your code';
export const WHY_TELL =
  'Optional. Work for the website of a club should look different from work for a device in a hospital, and nobody sees in the code which of them it is. Your answers are in the public file, and every AI that works for you gets them.';

type Risk = 'low' | 'normal' | 'high';
export const RISK = 'What happens if something goes wrong in your project?';
export const RISKS: Choice<Risk>[] = [
  { value: 'low', label: 'Not much' },
  { value: 'normal', label: 'It would be annoying for many people' },
  { value: 'high', label: 'A lot is at stake, and somebody may really try' },
];
export const PURPOSE = 'What is it for, and who uses it?';

/** Behind "Say more", in the order in which they are asked. */
export const SAY_MORE: Setting[] = [
  'about.threats',
  'about.threat_model',
  'about.stage',
  'about.priorities',
  'about.supports',
  'about.standards',
  'about.not_wanted',
  'about.examples',
];
export const ABOUT: Setting[] = ['about.purpose', 'about.risk', ...SAY_MORE];

const answerTo = (setup: ProjectSetup, setting: Setting): string | undefined =>
  setup.counted()[setting]?.[0]?.value;

/** The maintainer answered the first question of this step, now or in the file that is there. */
export const hasTold = (setup: ProjectSetup): boolean =>
  setup.risk_answered || (['about.risk', 'about.purpose'] as const).some((name) => answerTo(setup, name));

/** Leaving it out means "normal", so that is what somebody chose who said something else and not this. */
export const riskNow = (setup: ProjectSetup): Risk | undefined =>
  (answerTo(setup, 'about.risk') as Risk | undefined) ?? (hasTold(setup) ? 'normal' : undefined);

/** What their AI thinks. It is no answer. */
export const riskSuggested = (setup: ProjectSetup) =>
  setup.decisions.find(({ setting }) => setting === 'about.risk');

export function answerRisk(setup: ProjectSetup, risk: Risk): void {
  const suggested = riskSuggested(setup);
  // A yes keeps the line of the project that it comes from.
  if (suggested) setup.decide('about.risk', suggested.value, suggested.value === risk && risk !== 'normal');
  setup.change('about.risk', risk === 'normal' ? [] : [risk]);
  setup.risk_answered = true;
}

/** Only for projects in which a lot is at stake, and only after a yes. They are ordinary settings of the file. */
const STRICT = [
  {
    setting: 'quality.independent_reviews',
    wanted: 3,
    is: (now: number) => now >= 3,
    says: (now: number) => `Three AIs of other people review each change, not ${now}.`,
  },
  {
    setting: 'changes.max_files',
    wanted: 3,
    is: (now: number) => now <= 3,
    says: (now: number) => `One change has at most 3 files, not ${now}.`,
  },
  {
    setting: 'changes.max_diff_lines',
    wanted: 100,
    is: (now: number) => now <= 100,
    says: (now: number) => `One change has at most 100 changed lines, not ${now}.`,
  },
] as const;

export const STRICTER = 'Do you also want stricter settings?';
export const STRICTER_PRICE =
  'It takes longer, because each change waits for more people and larger work needs more changes.';
export const LAST_LOOK = 'Should the AI of somebody you trust have the last look at every change?';

const laxer = (setup: ProjectSetup) =>
  STRICT.map((one) => ({
    ...one,
    now: Number(answerTo(setup, one.setting) ?? defaultOf(one.setting)[0]),
  })).filter(({ is, now }) => !is(now));

/** What would change, in sentences. Empty when everything is as strict already. */
export const stricterSays = (setup: ProjectSetup): string[] => laxer(setup).map(({ says, now }) => says(now));

/** Never makes anything looser. */
export function applyStricter(setup: ProjectSetup): void {
  for (const { setting, wanted } of laxer(setup)) setup.change(setting, [String(wanted)]);
}
