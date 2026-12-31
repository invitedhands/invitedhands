import type { LawAnswers } from '../state/notices.ts';
import { type Choice, monthInWords } from '../terminal.ts';

/**
 * The questions of the help with the Cyber Resilience Act, and what each answer leads to. A change to the words needs
 * another review of what the law says. We never say that a project complies or that a person has no duty.
 */

export const LAW = 'EU Cyber Resilience Act';

/** Almost all of the law applies from this day. The duty of manufacturers to report attacks began earlier. */
const STARTS = Date.UTC(2027, 11, 11);
/** Whoever has something to prepare looks at it again half a year before that. */
const LOOK_AGAIN = Date.UTC(2027, 5, 1);
const applies = (now: number): string =>
  now < STARTS ? 'applies from 11 December 2027' : 'has applied since 11 December 2027';
/** Begins a sentence. Afterwards the sentence is simply true. */
const from = (now: number, next: string): string =>
  now < STARTS ? `From 11 December 2027, ${next}` : `${next[0]!.toUpperCase()}${next.slice(1)}`;

// ---------------------------------------------------------------- the questions

export const ASK_PAYS =
  'Does anybody have to pay, or give something else, for the software, its updates or its fixes?';
export const PAYS: Choice<LawAnswers['pays']>[] = [
  {
    value: 'nobody',
    label: 'No, everybody gets everything',
    hint: 'The code is open. Donations, sponsors and paid help such as support or training are fine. No ads, and nobody has to give data about themselves.',
  },
  {
    value: 'some',
    label: 'Yes, some people pay, or only donors get it',
    hint: 'Also for the finished program in an app store, earlier fixes or older versions.',
  },
  {
    value: 'earns',
    label:
      'It is free, but shows ads, or people pay you for something through it, such as your online service, or they have to give data about themselves',
  },
  {
    value: 'licence',
    label: 'Our licence asks for money or work, or forbids some uses',
    hint: 'MIT, Apache and GPL do not.',
  },
  { value: 'unsure', label: 'I am not sure' },
];

/** Shown to somebody who is not sure, before that counts as the answer. */
export const ASK_EXAMPLE = 'Which of these is most like your project?';
const EXAMPLES: { label: string; means: LawAnswers['pays']; hint: string }[] = [
  {
    label: 'People can download it for free, without ads, and some pay us only for training or help',
    ...{ means: 'nobody', hint: 'Then nobody has to pay.' },
  },
  {
    label: 'The code is free, and the finished app costs money in a store',
    ...{ means: 'some', hint: 'Then some people pay.' },
  },
  {
    label: 'Customers get fixes that others do not get, or get later',
    ...{ means: 'some', hint: 'Then some people pay.' },
  },
  {
    label: 'There is a paid edition with more in it, or a paid licence for companies',
    ...{ means: 'some', hint: 'Then some people pay, for that one.' },
  },
  { label: 'Only donors get the updates', ...{ means: 'some', hint: 'Then some people pay.' } },
  {
    label: 'The app is free, and people pay for our online service that it uses',
    ...{ means: 'earns', hint: 'Then it earns money.' },
  },
  {
    label: 'The app is free, and it shows ads, or we earn on what people buy in it',
    ...{ means: 'earns', hint: 'Then it earns money.' },
  },
  { label: 'Nothing fits', ...{ means: 'unsure', hint: 'Then we cannot tell.' } },
];
export const EXAMPLE: Choice<string>[] = EXAMPLES.map(({ label, hint }, index) => ({
  ...{ value: String(index), label, hint },
}));
export const meansOf = (example: string): LawAnswers['pays'] => EXAMPLES[Number(example)]?.means ?? 'unsure';

export const ASK_WHO = 'Who publishes it and decides about releases?';
export const WHO: Choice<LawAnswers['who']>[] = [
  {
    value: 'people',
    label: 'I do, or a few private people',
    hint: 'Also a group at GitHub. Not if you do it for a company.',
  },
  {
    value: 'organisation',
    label: 'An organisation',
    hint: 'Also a Ltd or a GmbH with one person, a foundation or registered association.',
  },
];
export const MORE: Choice<NonNullable<LawAnswers['more']>>[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: 'unsure', label: 'Not sure' },
];
export const PRIVATE = 'Your answers stay on this computer.';

/** The third question. `condition`: their policy asks for contributions as a part of the licence. */
export function moreQuestion(
  { pays, who }: Pick<LawAnswers, 'pays' | 'who'>,
  condition: boolean,
): { ask: string; note: string } | null {
  if (who === 'people' || pays === 'licence' || pays === 'unsure') return null;
  if (pays !== 'nobody')
    return {
      ask: 'Is it a non-profit organisation, such as a foundation, whose own rules say that all money left after costs goes to its purpose?',
      note: 'A company that puts its profit back into the business is not one.',
    };
  // The answer would change nothing.
  if (condition) return null;
  return {
    ask: 'Is it meant for companies to use or to build into their products, your own company included, and does your organisation keep it going for years?',
    note: 'If only one is true, choose No.',
  };
}

// ---------------------------------------------------------------- what the answers lead to

export type Role = 'free' | 'steward' | 'seller' | 'unclear';

/** "Not sure" leads to the stricter result. Such a condition in the licence never ends in "most likely nothing". */
export function roleOf({ pays, who, more }: LawAnswers, condition: boolean): Role {
  if (pays === 'licence' || pays === 'unsure') return 'unclear';
  const organisation = who === 'organisation';
  if (pays !== 'nobody' && !(organisation && more === 'yes')) return 'seller';
  if (condition) return 'unclear';
  return pays !== 'nobody' || (organisation && more !== 'no') ? 'steward' : 'free';
}

/** The only place that says what makes another answer right. The guide has the sentence for private people as well. */
export const whatChangesIt = (who: LawAnswers['who']): string =>
  `The answer changes when somebody has to pay, when the software shows ads, when people pay you for something through it or have to give data about themselves, ${who === 'people' ? 'or when a company, also your own, or an association takes it over' : 'or when companies start to use it or build it into their products'}.`;

export interface Source {
  label: string;
  url: string;
}
const guidance = (points: string): Source => ({
  label: `guidance of the EU Commission of 2026, ${points}`,
  url: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=OJ:C_202606013',
});
const law = (articles: string): Source => ({
  label: `Regulation (EU) 2024/2847, ${articles}`,
  url: 'https://eur-lex.europa.eu/eli/reg/2024/2847/oj',
});

export interface Result {
  role: Role;
  title: string;
  text: string;
  /** Why it is unclear, or what could make it different. */
  why: string | null;
  sources: Source[];
  /** The button that leads to the list. */
  next: string;
}

/** What was found about the licence, because "most likely nothing" is only for open-source software. */
export type LicenceFound = 'known' | 'unknown' | 'none';

const LICENCE =
  'A licence that asks for money or work, or forbids some uses, is probably not open source in the sense of this law, so you could have the duties of a manufacturer.';
const CONDITION = `Your policy makes contributing a condition of your licence. ${LICENCE}`;
/** We know only a few licences, so the title says for which ones it is true. */
const UNKNOWN_LICENCE =
  'We did not recognise your licence. If it forbids some uses, or if your code is not meant to be open and you give it away as a part of your business, ask a lawyer, because you could have the duties of a manufacturer.';
const ONLY_COSTS =
  'If people pay for your help and get the software with it, and the price only covers your costs, a reasonable living included, you may be outside: point 58 of the guidance. A price for the software itself does not fall under this.';
const FREE_ONE_TOO =
  'For a free open-source version next to it, your organisation is probably a steward as well: point 53 of the guidance.';

function sellerResult({ pays, who }: LawAnswers, now: number): Omit<Result, 'role'> {
  const like = who === 'people' ? 'also as a private person' : 'like a company that makes a device';
  return {
    title:
      pays === 'earns'
        ? 'Your software is free, but you probably have the duties of a manufacturer for it.'
        : `For the version that people pay for, you probably have the duties of a manufacturer, ${like}.`,
    text: `The law asks a lot of you. Most of it ${applies(now)}. The duty to report attacks within 24 hours has applied since 11 September 2026. Get advice now. We can help with a part of it.`,
    why: pays !== 'some' ? null : who === 'people' ? ONLY_COSTS : FREE_ONE_TOO,
    sources: [law('Articles 3(13), 13 and 14'), guidance('points 40 to 66')],
    next: 'Show what is missing',
  };
}

export function resultOf(
  answers: LawAnswers,
  { condition, licence, now }: { condition: boolean; licence: LicenceFound; now: number },
): Result {
  const role = roleOf(answers, condition);
  const unknown = licence === 'unknown' ? UNKNOWN_LICENCE : null;
  if (role === 'seller') return { role, ...sellerResult(answers, now) };
  if (role === 'unclear') {
    const why = condition ? CONDITION : answers.pays === 'licence' ? LICENCE : null;
    return {
      role,
      title: 'We cannot tell.',
      text: 'Ask a lawyer before you rely on anything here.',
      why,
      sources: [...(why ? [law('Article 3(48)')] : []), guidance('points 40 to 66')],
      next: 'Show what companies look for',
    };
  }
  if (licence === 'none')
    return {
      role: 'unclear',
      title: 'We cannot tell before your project has a licence file.',
      text: 'Our answer is only for open-source software, and we found no licence file. If your licence stands somewhere else, put its text into a file called LICENSE. If you have none yet, choosealicense.com helps you to choose one. If your code is not meant to be open and you give it away as a part of your business, ask a lawyer, because you could have the duties of a manufacturer.',
      why: null,
      sources: [law('Article 3(48)'), guidance('points 40 to 46')],
      next: 'Show what companies look for',
    };
  if (role === 'steward')
    return {
      role,
      title: `${unknown ? 'If your licence is open source, your' : 'Your'} organisation probably has a small role in this law.`,
      text: `The law says "steward": an organisation that looks after free software which companies use. It needs written security rules, has to answer the authorities, and has to report some attacks. All of that ${applies(now)}. How much it reports depends on how much it takes part in the development. Let a lawyer confirm this.`,
      why: unknown,
      sources: [law('Articles 3(14), 24 and 71(2)'), guidance('points 69 to 84')],
      next: 'Show what is missing',
    };
  return {
    role,
    title: unknown
      ? 'If your licence is open source, this law most likely asks nothing of you for this project.'
      : 'Most likely, this law asks nothing of you for this project.',
    text: `The EU Commission says that open-source software is usually outside, as long as the software itself earns no money. You do not have to fill in forms that companies send you. ${whatChangesIt(answers.who)}`,
    why: unknown,
    sources: [guidance(`points 40 to 66${answers.who === 'people' ? '' : ', 74'} and 87`)],
    next: 'Make it easy for companies to trust my project',
  };
}
/** Next to the sources of each result, because nobody can notice by themselves that a law has changed. */
export const NO_ADVICE = 'These words are from December 2026. This is no legal advice.';

// ---------------------------------------------------------------- above the list

/** Without these words, a list for people who sell would look complete. */
const SELLER_PART =
  'This is the smaller part. An assessment of the risks, a signed declaration, the CE mark (the sign on products that they keep the rules of the EU), papers that you keep for at least ten years, reports and free fixes stay with you.';
const STEWARD_PART =
  'This is the smaller part. Living by your rules, answering the authorities and reporting some attacks stay with you.';
/** `paid`: there is a version that people pay for, and the duties are about that one. */
const deadline = (paid: boolean): string =>
  `If somebody attacks your ${paid ? 'paid product' : 'software'}, the first deadline is 24 hours after you hear of it. Call your lawyer the same day.`;
const whyCompanies = (now: number): string =>
  `${from(now, 'a company that builds your project into its product has to tell you about holes that it finds in it, and share its fix if it made one.')} It looks into \`SECURITY.md\` to see where to send it.`;
/** Only for those of whom the law most likely asks nothing. For the others it could be wrong. */
const NO_FORMS = 'You do not have to fill in forms of companies or sign anything.';

export function notesAbove(role: Role, paid: boolean, now: number): string[] {
  if (role === 'steward') return [STEWARD_PART];
  if (role === 'seller') return [SELLER_PART, deadline(paid)];
  return [role === 'free' ? `${whyCompanies(now)} ${NO_FORMS}` : whyCompanies(now)];
}
/** For sellers, next to the first deadline. */
export const REPORT_AT: Source = {
  label: "ENISA's Single Reporting Platform",
  url: 'https://www.enisa.europa.eu/cra-srp/',
};
export const REPORT_NEEDS = 'You need an EU Login with a second factor, so create that before you need it.';
export const neededTitle = (now: number): string =>
  `The law asks for this${now < STARTS ? ' from 11 December 2027' : ''}`;
/** Next to a point of the list for sellers, as long as the workflow is not offered. */
export const NO_WORKFLOW =
  'You need one with each release, and you do not have to publish it. We have no finished way for that yet.';

// ---------------------------------------------------------------- the answer for companies

export const COMPANIES = 'Give me an answer for companies';
export const COPY_IT =
  'Copy it, change it, send it. If you have a contract with this company, look there first.';
/** `link`: what the project publishes about its security. Null when there is no page that works. */
export function answerForCompanies(link: string | null, now: number): string {
  const here = link
    ? ` What we publish about its security is here: ${link} If you find a security hole or have a fix, please send it there.`
    : '';
  return `Thank you for asking. This is free software, and there is no contract between us, so I do not fill in forms about it.${here}

The EU's Cyber Resilience Act leaves this check to the company that builds a component into its product (Article 13(5)). It also asks that company to report holes to the project and to share its fixes (Article 13(6)). Both ${now < STARTS ? 'apply from' : 'have applied since'} 11 December 2027. The EU Commission explains both in point 88 of its guidance C/2026/6013.`;
}

// ---------------------------------------------------------------- the end, and another day

interface Ending {
  role: Role;
  who: LawAnswers['who'];
  licence: LicenceFound;
  /** The month until which they promised fixes, such as `2031-06`. */
  until: string | null;
  /** They saved a page of ours just now. */
  saved: boolean;
  /** Something of theirs is still open, so nobody hears that they can stay away. */
  open: boolean;
}

/** Never "you are done": the last screen says what the pages do not do, and until when the answer is right. */
export function lastWords(end: Ending, now: number): string {
  const { role, until, open } = end;
  const month = until
    ? [`Write down a new date before ${monthInWords(until)} is over, and put that into your calendar.`]
    : [];
  return [...month, ...ending(end, now), ...(role === 'free' && !open ? [stay(until)] : [])].join(' ');
}

const stay = (until: string | null): string =>
  until
    ? 'For anything else, you do not have to come back before that.'
    : 'You do not have to come back before that.';

function ending({ role, who, licence, saved }: Ending, now: number): string[] {
  if (role === 'free') return [whatChangesIt(who)];
  if (role === 'unclear') {
    const when = licence === 'none' ? 'your project has a licence file' : 'you know more';
    return [`We still cannot tell whether this law concerns you. Start this again when ${when}.`];
  }
  if (role === 'seller')
    return [
      'The list is the smaller part. The duty to report attacks applies today.',
      now < STARTS
        ? 'For the rest, start now, because it has to be finished on 11 December 2027.'
        : 'So does the rest, since 11 December 2027.',
    ];
  const [what, live] = saved ? ['These pages are', 'do what they say'] : ['The list is', 'live by its rules'];
  return [
    `${what} a beginning, and not all that the law asks.`,
    from(now, `your organisation also has to ${live}, answer the authorities and report some attacks.`),
    now < LOOK_AGAIN
      ? 'Put 1 June 2027 into your calendar, and look again then.'
      : now < STARTS
        ? 'That is soon, so go through the rest of the list now.'
        : 'Look at the list again in a year.',
  ];
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** Asks once whether old answers are still right, and names all of them: a yes counts for every one. */
export function askAgain(answers: LawAnswers, at: number, day: string, now: number): string | null {
  const role = roleOf(answers, false);
  if (role === 'unclear') return null;
  const fixed = role === 'free' ? STARTS : LOOK_AGAIN;
  if (now < (at < LOOK_AGAIN ? fixed : at + YEAR_MS)) return null;
  if (role !== 'free')
    return `Most of the ${LAW} ${applies(now)}, so this is a good day to look again. On ${day} ${whatTheySaid(answers)}`;
  const first =
    answers.who === 'people'
      ? 'you publish this project as a private person'
      : 'this project is not meant for companies, or that you do not keep it going for years';
  return `On ${day} you said that ${first}, that everybody gets everything for free, that there are no ads, that nobody pays you for something through it, and that nobody has to give data about themselves. Is all of that still true?`;
}

/** Nobody remembers their answers after half a year, and a wrong yes can hide a duty that began in between. */
function whatTheySaid({ pays, who, more }: LawAnswers): string {
  if (pays === 'nobody')
    return 'you said that an organisation publishes this project, that everybody gets everything for free, that there are no ads, that nobody pays you for something through it, and that nobody has to give data about themselves. Is all of that still true?';
  if (more === 'yes')
    return 'you said that a non-profit organisation publishes this project, and that its own rules say that all money left after costs goes to its purpose. Is that still true?';
  const [first, second] = [labelOf(PAYS, pays), labelOf(WHO, who)];
  return `you answered "${first}" and "${second}". Is that still right?`;
}
const labelOf = <T extends string>(choices: Choice<T>[], value: T): string =>
  choices.find((choice) => choice.value === value)!.label;
