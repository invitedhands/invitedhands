import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  ASK_PAYS,
  answerForCompanies,
  EXAMPLE,
  MORE,
  PAYS,
  WHO,
  whatChangesIt,
} from '../../src/maintainer/cra-words.ts';
import type { LawAnswers } from '../../src/state/notices.ts';
import { mit } from '../licence-text.ts';
import { answers, desk, type Facts, page, run, STARTS } from './cra-desk.ts';
import { type Answer, NOW, put, ROOT } from './helpers.ts';

/** Who reads which result of the help with the Cyber Resilience Act, and what is still right on another day. */

interface Visitor {
  who: string;
  github?: Partial<Facts>;
  /** What the screens say to exactly this person, before they choose. Without it they would choose the wrong answer. */
  warned: RegExp;
  pays: LawAnswers['pays'];
  /** What they choose when they are not sure. */
  example?: RegExp;
  publishes: LawAnswers['who'];
  more?: NonNullable<LawAnswers['more']>;
  reads: RegExp;
}
const MANUFACTURER = /you probably have the duties of a manufacturer/;
const STEWARD = /Your organisation probably has a small role in this law/;
/** Somebody read about each of them "most likely nothing", although the law may ask something of them today. */
const NOT_NOTHING: Visitor[] = [
  {
    who: 'sells the finished app in a store, and the code is free',
    ...{ warned: /finished program in an app store/, pays: 'some', publishes: 'people' },
    reads: /duties of a manufacturer, also as a private person\..*within 24 hours has applied since/s,
  },
  {
    who: 'sells an online service that the free app uses',
    ...{ warned: /people pay you for something through it, such as your online service/, pays: 'earns' },
    ...{ publishes: 'people', reads: MANUFACTURER },
  },
  {
    who: 'has a company with a free program whose code is closed',
    ...{ github: { licence: null }, warned: /The code is open\./, pays: 'nobody' },
    ...{ publishes: 'organisation', more: 'no' },
    reads:
      /We cannot tell before your project has a licence file.*and you give it away as a part of your business, ask a lawyer/s,
  },
  {
    who: 'shows ads, and gives training as well',
    ...{ warned: /No ads, and nobody has to give data/, pays: 'unsure', example: /it shows ads/ },
    ...{ publishes: 'people', reads: MANUFACTURER },
  },
  {
    who: 'has a company that wrote a library for its own product',
    ...{ warned: /your own company included/, pays: 'nobody', publishes: 'organisation', more: 'yes' },
    reads: STEWARD,
  },
  {
    who: 'publishes for a small company from a normal account',
    ...{ warned: /Not if you do it for a company\./, pays: 'nobody', publishes: 'organisation', more: 'yes' },
    reads: STEWARD,
  },
  {
    who: 'sells an app for three euros as a private person',
    ...{ warned: /Yes, some people pay/, pays: 'some', publishes: 'people' },
    reads: /also as a private person.*A price for the software itself does not fall under this\./s,
  },
  {
    who: 'has a licence that forbids use by companies',
    ...{ warned: /forbids some uses/, pays: 'licence', publishes: 'people', reads: /We cannot tell\./ },
  },
];

test('nobody of whom the law may ask something reads "most likely nothing", on the page and at a terminal', async (t) => {
  const numberOf = (choices: readonly { value: string }[], value: string): string =>
    String(choices.findIndex((choice) => choice.value === value) + 1);
  for (const { who, github, warned, pays, example, publishes, more, reads } of NOT_NOTHING) {
    const fits = example && EXAMPLE.find(({ label }) => example.test(label))!.value;
    const browser = await page(t, desk(t, github));
    const seen = [browser.text];
    await browser.press('Show the result', answers(pays, publishes));
    seen.push(browser.text);
    if (fits) await browser.press('Go on', { example: fits });
    if (more) await browser.press(MORE.find(({ value }) => value === more)!.label);
    assert.match(seen.join('\n'), warned, who);
    assert.match(browser.text, reads, who);
    assert.doesNotMatch(browser.text, /Most likely/, who);
    assert.throws(() => browser.form('Give me an answer for companies'), who);

    const { text } = await run(
      desk(t, github),
      ['cra'],
      [
        [/Does anybody have to pay/, numberOf(PAYS, pays)],
        ...(fits ? [[/most like your project/, numberOf(EXAMPLE, fits)] as Answer] : []),
        [/Who publishes it/, numberOf(WHO, publishes)],
        ...(more ? [[/\?/, numberOf(MORE, more)] as Answer] : []),
        [reads, { pick: /I am done/ }],
      ],
    );
    assert.match(text, warned, who);
    assert.doesNotMatch(text, /Most likely/, who);
  }
});

test('a project that moved to an association is asked about it on the day on which the law applies', async (t) => {
  const it = desk(t);
  const before = await page(t, it);
  await before.press('Show the result', answers('nobody', 'people'));
  assert.ok(before.text.includes('or when a company, also your own, or an association takes it over'));
  it.clock.now = STARTS;
  const browser = await page(t, it);
  assert.match(
    browser.text,
    /you publish this project as a private person.*nobody pays you for something through it.*Is all of that still true\?/,
  );
  await browser.press('No');
  await browser.press('Show the result', answers('nobody', 'organisation'));
  await browser.press('Yes');
  assert.match(browser.text, STEWARD);
});

test('the GPL is no licence that asks for something, and an unusual one is named', async (t) => {
  const gpl = await page(
    t,
    desk(t, {
      licence:
        'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n\nBut first, please read <https://www.gnu.org/licenses/why-not-lgpl.html>.\n',
    }),
  );
  assert.match(gpl.text, /MIT, Apache and GPL do not\./);
  await gpl.press('Show the result', answers('nobody', 'people'));
  assert.match(gpl.text, /Most likely, this law asks nothing of you/);
  assert.doesNotMatch(gpl.text, /recognise your licence/);
  const own = await page(t, desk(t, { licence: 'Our own words.\n' }));
  await own.press('Show the result', answers('nobody', 'people'));
  assert.match(
    own.text,
    /If your licence is open source, this law most likely asks nothing of you.*We did not recognise your licence\./,
  );
});

test('after somebody adds the licence, the same answers are enough', async (t) => {
  const it = desk(t, { licence: null });
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  assert.match(
    browser.text,
    /and we found no licence file\. If your licence stands somewhere else, put its text into a file/,
  );
  assert.throws(() => browser.form('Give me an answer for companies'));
  put(path.join(it.repo, 'LICENSE'), mit(), 0o644);
  assert.match((await page(t, it)).text, /Most likely, this law asks nothing of you/);
});

test('an organisation and a seller are asked half a year before the law applies, and read what is true that day', async (t) => {
  const it = desk(t, { type: 'Organization' });
  const first = await page(t, it);
  await first.press('Show the result', answers('nobody', 'organisation'));
  await first.press('Yes');
  it.clock.now = Date.parse('2027-05-31T00:00:00Z');
  assert.match((await page(t, it)).text, STEWARD);
  it.clock.now = Date.parse('2027-06-01T00:00:00Z');
  const soon = await page(t, it);
  assert.match(
    soon.text,
    /Most of the EU Cyber Resilience Act applies from 11 December 2027, so this is a good day to look again\. On 28 December 2026 you said that an organisation publishes this project, that everybody gets everything for free, that there are no ads, that nobody pays you for something through it, and that nobody has to give data about themselves\. Is all of that still true\?/,
  );
  await soon.press('Yes');
  await soon.press('Show what is missing');
  await soon.press('I am done for now');
  assert.match(soon.text, /That is soon, so go through the rest of the list now\./);

  it.clock.now = STARTS;
  const now = await page(t, it);
  assert.match(now.text, /All of that has applied since 11 December 2027\./);
  await now.press('Show what is missing');
  assert.match(now.text, /The law asks for this(?! from)/);
  await now.press('I am done for now');
  assert.match(
    now.text,
    /Your organisation also has to live by its rules.*Look at the list again in a year\./,
  );

  const seller = desk(t);
  const paid = await page(t, seller);
  await paid.press('Show the result', answers('some'));
  await paid.press('Show what is missing');
  await paid.press('I am done for now');
  assert.match(
    paid.text,
    /The duty to report attacks applies today\. For the rest, start now, because it has to be finished on 11 December 2027\./,
  );
  seller.clock.now = STARTS;
  assert.match(
    (await page(t, seller)).text,
    /Act has applied since 11 December 2027, so .* you answered "Yes, some people pay, or only donors get it" and "I do, or a few private people"\. Is that still right\?/,
  );
});

test('an organisation that began to earn money since then sees in the question what its "yes" would confirm', async (t) => {
  const it = desk(t, { type: 'Organization' });
  const before = await page(t, it);
  await before.press('Show the result', answers('nobody', 'organisation'));
  await before.press('Yes');
  assert.match(before.text, STEWARD);
  it.clock.now = Date.parse('2027-06-01T00:00:00Z');
  const { text } = await run(
    it,
    ['cra'],
    [
      [/that nobody pays you for something through it[\s\S]*Is all of that still true\?/, 'no'],
      [/Does anybody have to pay(?![\s\S]*Press Enter)/, { pick: /It is free, but shows ads/ }],
      [/Who publishes it/, { pick: /An organisation/ }],
      [/non-profit/, { pick: /No$/ }],
      [MANUFACTURER, { pick: /I am done/ }],
    ],
  );
  assert.match(text, /within 24 hours has applied since 11 September 2026/);

  const charity = desk(t, { type: 'Organization' });
  const good = await page(t, charity);
  await good.press('Show the result', answers('some', 'organisation'));
  await good.press('Yes');
  charity.clock.now = STARTS;
  assert.match(
    (await page(t, charity)).text,
    /you said that a non-profit organisation publishes this project, and that its own rules say that all money left after costs goes to its purpose\. Is that still true\?/,
  );
});

test('a company with closed code and a file "All rights reserved" never reads "most likely nothing" without an if', async (t) => {
  const closed = { licence: 'Copyright (c) 2026 Acme Ltd. All rights reserved.\n' };
  const warning =
    /We did not recognise your licence\. If it forbids some uses, or if your code is not meant to be open and you give it away as a part of your business, ask a lawyer, because you could have the duties of a manufacturer\./;
  for (const [more, title] of [
    ['No', /If your licence is open source, this law most likely asks nothing of you for this project\./],
    ['Yes', /If your licence is open source, your organisation probably has a small role in this law\./],
  ] as const) {
    const browser = await page(t, desk(t, closed));
    await browser.press('Show the result', answers('nobody', 'organisation'));
    await browser.press(more);
    const { text } = await run(
      desk(t, closed),
      ['cra'],
      [
        [/Does anybody have to pay/, { pick: /No, everybody/ }],
        [/Who publishes it/, { pick: /An organisation/ }],
        [/keep it going for years\?/, { pick: new RegExp(`${more}$`) }],
        [title, { pick: /I am done/ }],
      ],
    );
    for (const seen of [browser.text, text]) {
      assert.match(seen, title);
      assert.match(seen, warning);
      assert.doesNotMatch(seen, /Most likely|Your organisation probably/);
    }
  }
});

test('a page without a date is enough for a free project, and missing for a seller', async (t) => {
  for (const [pays, wanted] of [
    ['nobody', /✓ For how long you fix holes.*It names no date\. Whoever has the duties of a manufacturer/],
    ['some', /The law asks for this.*✗ For how long.*SUPPORT\.md names no date\. You need one with a month/],
  ] as const) {
    const it = desk(t);
    put(path.join(it.repo, 'SUPPORT.md'), 'Only the latest version gets security fixes.\n', 0o644);
    const browser = await page(t, it);
    await browser.press('Show the result', answers(pays));
    await browser.press(/Show what is missing|Make it easy/);
    assert.match(browser.text, wanted);
    if (pays === 'some')
      assert.match(browser.text, /threat model\).*a beginning for the assessment of the risks/);
  }
});

test('a company with a paid version hears about its free one as well', async (t) => {
  const browser = await page(t, desk(t));
  await browser.press('Show the result', answers('some', 'organisation'));
  await browser.press('No');
  assert.match(
    browser.text,
    /like a company that makes a device\..*For a free open-source version next to it, .*point 53/,
  );
});

test('the guide and the program say the same', () => {
  const guide = readFileSync(`${ROOT}docs/guides/cra.md`, 'utf8');
  const flat = guide.replaceAll('\n> ', ' ').replaceAll('\n>', '');
  for (const words of [
    ASK_PAYS.slice('Does '.length),
    whatChangesIt('people'),
    answerForCompanies(null, NOW).split('\n\n')[1]!,
  ])
    assert.ok(flat.includes(words), words);
});
