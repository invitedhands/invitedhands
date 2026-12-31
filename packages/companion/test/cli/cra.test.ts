import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { POLICY_PATH } from '@invitedhands/protocol';
import { Context } from '../../src/context.ts';
import { Folder } from '../../src/discovery/folder.ts';
import { CRA_ISSUES, OFFERED_ISSUES } from '../../src/draft/index.ts';
import { OFFERS_WORKFLOW } from '../../src/maintainer/cra.ts';
import { type Role, roleOf, whatChangesIt } from '../../src/maintainer/cra-words.ts';
import { pageThere, writeNewPage } from '../../src/maintainer/save.ts';
import type { LawAnswers } from '../../src/state/notices.ts';
import { content, Program } from './agent-program.ts';
import { type Browser, decoded } from './browser.ts';
import {
  ASKED,
  answers,
  type Desk,
  desk,
  FORM,
  files,
  PROJECT,
  page,
  read,
  run,
  STARTS,
} from './cra-desk.ts';
import { type Answer, DAY, put } from './helpers.ts';
import { at, ORIGIN } from './result-list.ts';

/** Help with the Cyber Resilience Act, on the page and at a terminal. GitHub is a stand-in, and nothing is posted. */

/** The end for free software of a private person: first every change that matters, and then that they can stay away. */
const STAY_AWAY =
  /The answer changes when somebody has to pay, when the software shows ads, .* or when a company, also your own, or an association takes it over\. You do not have to come back before that\./;
/** The button that leads to the words that we have, in each kind of list. */
const FIX = /Fix|Show me words|Write the first pages/;
const POLICY = 'version: 1\nenabled: true\n';
const CONDITION = `${POLICY}invitation:
  mode: license_condition
  condition:
    terms: LICENSE
    contributions_per_month: 1
    applies_to: commercial use
`;

test('every pair of answers leads to the result of the review, and doubt to the stricter one', () => {
  const role = (pays: LawAnswers['pays'], who: LawAnswers['who'], more: LawAnswers['more'] = null) =>
    roleOf({ pays, who, more }, false);
  const wanted: [Role, Role][] = [
    ['free', role('nobody', 'people')],
    ['free', role('nobody', 'organisation', 'no')],
    ['steward', role('nobody', 'organisation', 'yes')],
    ['steward', role('nobody', 'organisation', 'unsure')],
    ['seller', role('some', 'people')],
    ['seller', role('earns', 'people')],
    ['seller', role('some', 'organisation', 'no')],
    ['seller', role('earns', 'organisation', 'unsure')],
    ['steward', role('some', 'organisation', 'yes')],
    ['unclear', role('licence', 'people')],
    ['unclear', role('unsure', 'organisation')],
  ];
  for (const [expected, found] of wanted) assert.equal(found, expected);

  for (const pays of ['nobody', 'some', 'earns', 'licence', 'unsure'] as const)
    for (const who of ['people', 'organisation'] as const)
      for (const more of ['yes', 'no', 'unsure'] as const)
        assert.ok(
          ['unclear', 'seller'].includes(roleOf({ pays, who, more }, true)),
          `${pays} ${who} ${more}`,
        );
});

test('a free project of one person: two questions, one answered beforehand, and three clicks to "I am done"', async (t) => {
  const it = desk(t);
  const before = files(it);
  const browser = await page(t, it);
  assert.match(browser.text, /Your answers stay on this computer\./);
  assert.match(browser.text, /training are fine\. No ads, and nobody has to give data about themselves\./);
  const main = /<main[\s\S]*<\/main>/.exec(browser.html)?.[0] ?? '';
  const words = decoded(main.replaceAll(/<[^>]+>/g, ' ')).split(/\s+/);
  assert.ok(words.length > 100 && words.length <= 185, `the first screen has ${words.length} words`);
  assert.equal((browser.html.match(/<fieldset/g) ?? []).length, 2);
  assert.match(browser.html, /name="who" value="people" required checked/, 'from the kind of account');
  assert.doesNotMatch(browser.html, /name="pays"[^>]* checked/, 'nobody guesses about money');

  await browser.press('Show the result', answers('nobody'));
  assert.match(browser.text, /Most likely, this law asks nothing of you for this project\./);
  assert.match(
    browser.text,
    /open-source software is usually outside, as long as the software itself earns no/,
  );
  assert.ok(browser.text.includes(whatChangesIt('people')));
  assert.match(
    browser.text,
    /From your answers of 28 December 2026\. Source: .*points 40 to 66 and 87 \. These words are from December 2026\. This is no legal advice\./,
  );
  assert.match(
    browser.html,
    /href="https:\/\/eur-lex\.europa\.eu\/[^"]+" target="_blank" rel="noopener noreferrer"/,
  );
  await browser.press('I am done');
  assert.match(
    browser.text,
    /That was all about the law\. You can close this page\. Below is the rest of this/,
  );

  assert.deepEqual(files(it), before, 'nothing about money or anything else is in the project');
  assert.deepEqual(
    it.asked.map(({ url }) => url),
    ASKED.map((what) => `https://api.github.com/repos/acme/queue${what}`),
  );
  for (const { headers } of it.asked) {
    assert.deepEqual([...headers.keys()].toSorted(), ['accept', 'user-agent']);
    assert.doesNotMatch([...headers.values()].join(' '), /mona|queue/);
  }
  await browser.get(`${browser.base}cra`);
  assert.match(browser.text, /Most likely, this law asks nothing/, 'the answers are still known');
});

test('from nothing to everything in place: fix both, save, press the switch, done', async (t) => {
  const it = desk(t, { releases: 14 });
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  await browser.press('Make it easy for companies to trust my project');
  assert.match(browser.text, /Four things help companies most\. Two are there\./);
  assert.match(
    browser.text,
    /What changed in each version[^✗✓?]*14 releases at GitHub, the last on 3 December 2026/,
  );
  assert.match(browser.text, /✓ What it is built from : go\.\w+/);
  assert.match(browser.html, /<summary>Show 5 more<\/summary>/);
  assert.doesNotMatch(browser.text, /The law asks for this|CE mark/, 'that is for others');

  await browser.press('Fix both');
  assert.match(browser.text, /This is what people will read\. Change what you like\./);
  assert.ok(browser.html.includes(FORM), 'the whole text is on the screen before it is saved');
  assert.match(browser.html, /name="support" value="newest" required checked/);
  assert.deepEqual([existsSync(path.join(it.repo, 'SECURITY.md')), it.opened.length], [false, 0]);

  await browser.press('Save both in my project');
  assert.match(read(it, 'SECURITY.md'), /^# Security\n\nPlease do not report a security problem in public\./);
  assert.ok(read(it, 'SECURITY.md').includes(FORM));
  assert.match(read(it, 'SUPPORT.md'), /Only the newest version gets fixes\. We promise no date\./);
  assert.ok(
    read(it, 'SECURITY.md').includes(`**How long versions get fixes:** ${PROJECT}/blob/HEAD/SUPPORT.md`),
    'one link answers all four things',
  );
  assert.ok(read(it, 'SECURITY.md').includes(`**What changed:** ${PROJECT}/releases`));
  assert.match(browser.text, /Written: SECURITY\.md, SUPPORT\.md\. Nothing was committed\./);
  const status = execFileSync('git', ['status', '--porcelain', 'SECURITY.md'], {
    cwd: it.repo,
    encoding: 'utf8',
  });
  assert.match(status, /^\?\? /, 'not even added to Git');

  assert.match(browser.text, /One switch is left, and only you can press it\./);
  assert.ok(browser.html.includes(`href="${PROJECT}/settings/security_analysis"`));
  await browser.press('Done');
  assert.match(browser.text, /GitHub says that it is still off/);
  it.github.reports = true;
  await browser.press('Done');

  assert.match(browser.text, /Done for now\..*Put the two files on GitHub: Commit, then Push/);
  assert.match(browser.text, /git add SECURITY\.md SUPPORT\.md/);
  assert.ok(browser.html.includes(`Then send companies this link: <a href="${PROJECT}/security"`));
  assert.match(browser.text, STAY_AWAY);
  assert.doesNotMatch(
    browser.text,
    /Volunteers can do/,
    'a workflow runs its tests, so nothing is left for them',
  );

  await browser.press('Done');
  await browser.get(`${browser.base}cra`);
  await browser.press('Make it easy for companies to trust my project');
  assert.match(browser.text, /All four are there\./);
  assert.throws(() => browser.form(FIX), 'nothing is left to fix');
});

test('an organisation gets a third question, and the list that its role asks for', async (t) => {
  const it = desk(t, { type: 'Organization' });
  const browser = await page(t, it);
  assert.doesNotMatch(
    browser.html,
    /name="who"[^>]* checked/,
    'a group at GitHub says nothing about the law',
  );
  await browser.press('Show the result', answers('nobody', 'organisation'));
  assert.match(
    browser.text,
    /Is it meant for companies to use or to build into their products, your own company included, and does your organisation keep it going for years\? If only one is true, choose No\./,
  );
  assert.equal(
    new Context(it.person.deps()).notices.load().eu_law['acme/queue'],
    undefined,
    'not half an answer',
  );
  await browser.press('Not sure');
  assert.match(
    browser.text,
    /probably has a small role in this law\..*The law says "steward".*needs written security rules.*All of that applies from 11 December 2027.*points 69 to 84/,
  );
  assert.throws(() => browser.form('Give me an answer for companies'), 'it would be wrong for them');
  assert.match(browser.text, /Let a lawyer confirm this\./);
  await browser.press('Show what is missing');
  assert.match(browser.text, /What is there, and what is missing/);
  const [, needed, useful, there] = browser.text.split(
    /The law asks for this from 11 December 2027|Show \d that help as well|Show \d that are there/,
  );
  assert.match(needed!, /How to report a security hole in private.*Written rules for security/);
  assert.match(useful!, /A page about what could go wrong/);
  assert.match(there!, /✓/);
  assert.doesNotMatch(`${needed}${useful}`, /✓/, 'what is there is folded up');
  assert.match(browser.html, /<details><summary>Show \d that help as well<\/summary>/);
  assert.doesNotMatch(browser.text, /A list of components with each version/, 'only sellers need it');

  await browser.press('I am done for now');
  assert.match(
    browser.text,
    /The list is a beginning, and not all that the law asks\. From 11 December 2027, your organisation also has to live by its rules, answer the authorities and report some attacks\. Put 1 June 2027 into your calendar, and look again then\./,
  );
  assert.doesNotMatch(browser.text, /Volunteers/, 'they came only because of the law');

  put(it.file, POLICY, 0o644);
  await browser.get(`${browser.base}cra`);
  assert.match(
    browser.text,
    /Volunteers can do 1 of the other points\. Nothing starts until you add your label to the issue at GitHub\./,
    'their project invites volunteers',
  );
});

test('an organisation gets words for its written rules, and nobody can save them unread', async (t) => {
  const it = desk(t, { type: 'Organization', reports: true });
  put(path.join(it.repo, 'SECURITY.md'), `Tell us about a hole here: ${FORM}\n`, 0o644);
  put(path.join(it.repo, 'SUPPORT.md'), 'Only the latest version gets security fixes.\n', 0o644);
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody', 'organisation'));
  await browser.press('Yes');
  await browser.press('Show what is missing');
  await browser.press('Show me words for it');
  assert.match(browser.text, /Delete each line that you do not really do\./);
  await browser.press('Save it in my project');
  assert.match(browser.text, /Write who it is, in place of "\(name or role\)".*Nothing was saved/);
  const half = 'Responsible: Ada, 28 December 2026. (names or roles) read the reports.';
  await browser.press('Save it in my project', { rules: half });
  assert.match(browser.text, /in place of "\(names or roles\)"/);
  assert.ok(decoded(browser.html).includes(half), 'nobody has to write it twice');
  assert.ok(!existsSync(path.join(it.repo, 'SECURITY-RULES.md')));
  await browser.press('Save it in my project', { rules: half.replace('(names or roles)', 'Two people') });
  assert.match(read(it, 'SECURITY-RULES.md'), /^Responsible: Ada.*Two people read the reports\.\n$/);
  assert.match(browser.text, /Done for now\..*Put the file on GitHub.*git add SECURITY-RULES\.md/);

  const terminal = desk(t, { type: 'Organization', reports: true });
  put(terminal.file, POLICY, 0o644);
  put(path.join(terminal.repo, 'SECURITY.md'), `Tell us about a hole here: ${FORM}\n`, 0o644);
  const { text } = await run(
    terminal,
    ['cra'],
    [
      [/Does anybody have to pay/, { pick: /No, everybody/ }],
      [
        /Who publishes it[\s\S]*Not if you do it for a company\.[\s\S]*Also a Ltd or a GmbH(?![\s\S]*Press Enter)/,
        { pick: /organisation/ },
      ],
      [/keep it going for years\?\nIf only one/, { pick: /Yes/ }],
      [/steward/, { pick: /Show what is missing/ }],
      [
        /The law asks for this(?![\s\S]*what could go wrong)[\s\S]*What now\?[\s\S]*that are there/,
        { pick: /that help as well/ },
      ],
      [/what could go wrong(?![\s\S]*that help as well)[\s\S]*What now\?/, { pick: /that are there/ }],
      [/\[x\](?![\s\S]*that are there)[\s\S]*What now\?/, { pick: FIX }],
      [/SUPPORT\.md: for how long/, ''],
      [/Save it in/, 'yes'],
      [/written rules[\s\S]*Do you want this page\?/, 'yes'],
      [/Who is responsible\?/, 'Ada'],
      [/Who reads the reports\?/, 'Ada and Grace'],
      [/Ada and Grace read these reports[\s\S]*Delete each line[\s\S]*Save it in/, 'yes'],
      [/Ask for one of them\?/, ''],
    ],
  );
  assert.match(read(terminal, 'SECURITY-RULES.md'), /\*\*Responsible:\*\* Ada\n/, text);
});

test('somebody who is not sure gets examples first, and then an answer', async (t) => {
  for (const [example, wanted] of [
    [/some pay us only for training or help/, /Most likely, this law asks nothing of you/],
    [/Customers get fixes that others do not get/, /For the version that people pay for/],
    [
      /we earn on what people buy in it/,
      /Your software is free, but you probably have the duties of a manufacturer for it/,
    ],
    [/Nothing fits/, /We cannot tell/],
  ] as const) {
    const browser = await page(t, desk(t));
    await browser.press('Show the result', answers('unsure'));
    const labels = [...decoded(browser.html).matchAll(/name="example" value="(\d)" required> ([^<]+)/g)];
    const chosen = labels.find(([, , label]) => example.test(label!))!;
    await browser.press('Go on', { example: chosen[1]! });
    assert.match(browser.text, wanted);
  }
});

test('a finished answer for the company that sends a form, with a link only when there is one', async (t) => {
  const it = desk(t);
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  await browser.press('Give me an answer for companies');
  const text = (): string => decoded(browser.html);
  assert.match(browser.text, /If you have a contract with this company, look there first/);
  assert.match(
    text(),
    /so I do not fill in forms about it\.\n\nThe EU's Cyber Resilience Act leaves this check/,
  );
  await browser.press('Make it easy for companies to trust my project');
  await browser.press('Fix both');
  await browser.press('Save both in my project');
  await browser.press('Done');
  await browser.press('Go on without it');
  assert.match(
    browser.text,
    /Do not put SECURITY\.md on GitHub yet\. Its form opens only after you press that switch/,
  );
  assert.doesNotMatch(browser.text, /companies this link|git add SECURITY|do not have to come back/);
  await browser.press('Give me an answer for companies');
  assert.doesNotMatch(text(), /What we publish about its security is here/, 'the form does not open');
  await browser.press('I am done');

  it.github.reports = true;
  const later = await page(t, it);
  await later.press('Give me an answer for companies');
  assert.ok(decoded(later.html).includes(`is here: ${PROJECT}/security If you find a security hole`));

  const paid = await page(t, desk(t));
  await paid.press('Show the result', answers('some'));
  assert.throws(() => paid.form('Give me an answer for companies'));
  assert.match(
    paid.text,
    /If people pay for your help.*point 58.*A price for the software itself does not fall/,
  );
});

test('who sells hears that this is the smaller part, and has to name a month and a year', async (t) => {
  const it = desk(t);
  const browser = await page(t, it);
  await browser.press('Show the result', answers('some'));
  assert.match(
    browser.text,
    /For the version that people pay for, you probably have the duties of a manufacturer, also as a private person\./,
  );
  assert.match(browser.text, /within 24 hours has applied since 11 September 2026\. Get advice now\./);
  await browser.press('Show what is missing');
  assert.match(browser.text, /This is the smaller part\..*the CE mark.*Call your lawyer the same day\./);
  assert.match(
    browser.text,
    /You report in one place, ENISA's Single Reporting Platform \. You need an EU Login/,
  );
  assert.ok(browser.html.includes('href="https://www.enisa.europa.eu/cra-srp/"'));
  assert.ok(!OFFERS_WORKFLOW, 'only after the security review has tried to break it');
  assert.doesNotMatch(browser.text, /finished workflow|component-list/);
  assert.match(
    browser.text,
    /You need one with each release, and you do not have to publish it\. We have no finished way for that yet\./,
  );
  await browser.press('Write the first pages');
  assert.doesNotMatch(browser.text, /Only the newest version gets fixes/);
  assert.doesNotMatch(
    browser.html,
    /<option value="\d+" selected|name="year"[^>]* value="\d/,
    'no date of ours',
  );

  const until = { support: 'until', product: 'Queue Pro' };
  for (const [typed, wrong] of [
    [{ support: 'newest' }, /You have to name a month and a year\. Nothing was saved/],
    [until, /choose a month and a year\. Nothing was saved/],
    [{ ...until, month: '11', year: '2026' }, /This month is over/],
    [{ support: 'until', month: '6', year: '2032' }, /Write the name of what this promise is for/],
    [{ ...until, product: '**Pro**', month: '6', year: '2032' }, /signs in it that change the page/],
  ] as const) {
    await browser.press('Save both in my project', { product: '', month: '', ...typed });
    assert.match(browser.text, wrong);
    assert.ok(!existsSync(path.join(it.repo, 'SECURITY.md')), 'both or none');
  }
  assert.match(browser.html, /name="free" value="yes">/, 'nobody ticked it for them');
  await browser.press('Save both in my project', { ...until, month: '6', year: '2032' });
  assert.match(
    browser.text,
    /Your SUPPORT\.md will say this\..*\*\*Queue Pro:\*\* security fixes at least until June 2032/,
  );
  assert.doesNotMatch(browser.text, /free version/, 'only somebody who says so has one');
  assert.ok(!existsSync(path.join(it.repo, 'SUPPORT.md')), 'they read it first');
  await browser.press('Change it');
  assert.match(browser.html, /name="year"[^>]* value="2032"/, 'nobody has to type it twice');
  await browser.press('Save both in my project', { ...until, month: '6', year: '2032', free: 'yes' });
  assert.match(browser.text, /The free version in this project/);
  await browser.press('Save both in my project');
  assert.match(
    read(it, 'SUPPORT.md'),
    /\*\*Queue Pro, the version that people pay for:\*\* security fixes at least until June 2032\.\n\n\*\*The free version in this project:\*\* only the newest version/,
  );
  assert.match(browser.text, /Your written rules for security/);
  await browser.press('Go on without it');
  await browser.press('Done');
  await browser.press('Go on without it');
  assert.match(
    browser.text,
    /Write down a new date before June 2032 is over, and put that into your calendar\./,
  );

  const later = desk(t);
  const second = await page(t, later);
  await second.press('Show the result', answers('some'));
  await second.press('Show what is missing');
  await second.press('Write the first pages');
  await second.press('Save both in my project', { support: 'own', own: '' });
  assert.ok(!existsSync(path.join(later.repo, 'SUPPORT.md')));
  assert.doesNotMatch(read(later, 'SECURITY.md'), /SUPPORT\.md/, 'no line that leads nowhere');
});

test('free software that earns money is "your software" everywhere, and nobody is asked about a paid version', async (t) => {
  const it = desk(t);
  const browser = await page(t, it);
  assert.match(
    browser.text,
    /but shows ads, or people pay you for something through it, such as your online service, or/,
  );
  await browser.press('Show the result', answers('earns'));
  assert.match(
    browser.text,
    /Your software is free, but you probably have the duties of a manufacturer for it\./,
  );
  const seen = [browser.text];
  await browser.press('Show what is missing');
  assert.match(
    browser.text,
    /If somebody attacks your software, the first deadline is 24 hours after you hear of it\. Call your lawyer the same day\./,
  );
  seen.push(browser.text);
  await browser.press('Write the first pages');
  seen.push(browser.text);
  assert.match(browser.text, /You have to name a month and a year, normally five years away or more\./);
  const promise = { support: 'until', product: 'Queue', month: '6', year: '2032' };
  await browser.press('Save both in my project', promise);
  seen.push(browser.text);
  await browser.press('Save both in my project');
  assert.match(read(it, 'SUPPORT.md'), /\*\*Queue:\*\* security fixes at least until June 2032\.\n$/);
  await browser.press('Go on without it');
  await browser.press('Done');
  await browser.press('Go on without it');
  assert.match(
    browser.text,
    /Write down a new date before June 2032 is over, and put that into your calendar\./,
  );
  assert.doesNotMatch(seen.join('\n'), /paid product|Whoever sells|version that people pay for|free version/);
});

test('who has a SUPPORT.md already gets a line to copy that names a month, and the right thing', async (t) => {
  for (const [pays, line] of [
    ['some', '**(Name of the version that people pay for):** security fixes at least until (month, year).'],
    ['earns', '**(Name):** security fixes at least until (month, year).'],
    ['nobody', 'Only the newest version gets fixes.'],
  ] as const) {
    const it = desk(t);
    put(path.join(it.repo, 'SUPPORT.md'), 'Ask us in the forum.\n', 0o644);
    const browser = await page(t, it);
    await browser.press('Show the result', answers(pays));
    await browser.press(/Show what is missing|Make it easy/);
    await browser.press(FIX);
    assert.ok(decoded(browser.html).includes(line), pays);
    await browser.press('Save it in my project');
    assert.equal(read(it, 'SUPPORT.md'), 'Ask us in the forum.\n');
  }
});

/** The lines that somebody pastes to put the pages on GitHub. */
const added = (browser: Browser): string => /git add [^\n<]+/.exec(decoded(browser.html))?.[0] ?? '';

test('while the form is closed, no page that leads to it goes to GitHub', async (t) => {
  const rules = (browser: Browser) => ({
    rules: decoded(browser.html.split('<textarea name="rules"')[1]!.split('>').slice(1).join('>'))
      .split('</textarea')[0]!
      .replace('(name or role)', 'Ada')
      .replace('(names or roles)', 'Ada'),
  });
  const steward = async (it: Desk): Promise<Browser> => {
    const browser = await page(t, it);
    await browser.press('Show the result', answers('nobody', 'organisation'));
    await browser.press('Yes');
    await browser.press('Show what is missing');
    await browser.press(FIX);
    return browser;
  };

  const all = desk(t, { type: 'Organization' });
  const browser = await steward(all);
  await browser.press('Save both in my project');
  await browser.press('Save it in my project', rules(browser));
  await browser.press('Done');
  await browser.press('Go on without it');
  assert.match(
    browser.text,
    /Do not put SECURITY\.md and SECURITY-RULES\.md on GitHub yet\. Their form opens only after/,
  );
  assert.equal(added(browser), 'git add SUPPORT.md');
  assert.doesNotMatch(browser.text, /companies this link|do not have to come back/);

  // The page with the form may be public for years already, so nobody can hold it back.
  const older = desk(t, { type: 'Organization' });
  put(path.join(older.repo, 'SECURITY.md'), `Tell us about a hole here: ${FORM}\n`, 0o644);
  put(path.join(older.repo, 'SUPPORT.md'), 'Only the latest version gets security fixes.\n', 0o644);
  const second = await steward(older);
  await second.press('Save it in my project', rules(second));
  await second.press('Done');
  await second.press('Go on without it');
  assert.match(
    second.text,
    /The form in your SECURITY\.md does not open\. Press Enable next to "Private vulnerability reporting" here, before you put SECURITY-RULES\.md on GitHub:/,
  );
  assert.equal(added(second), '', 'nothing is left to put there');

  const free = desk(t);
  put(path.join(free.repo, 'SECURITY.md'), `Tell us about a hole here: ${FORM}\n`, 0o644);
  const third = await page(t, free);
  await third.press('Show the result', answers('nobody'));
  await third.press('Make it easy for companies to trust my project');
  await third.press('Fix both');
  await third.press('Save it in my project');
  await third.press('Done');
  await third.press('Go on without it');
  assert.match(
    third.text,
    /The form in your SECURITY\.md does not open\. Press Enable next to "Private vulnerability reporting" here:/,
  );
  assert.equal(added(third), 'git add SUPPORT.md');
  assert.doesNotMatch(third.text, /do not have to come back|Do not put/);
  free.github.reports = true;
  const later = await page(t, free);
  await later.press('Make it easy for companies to trust my project');
  await later.press('I am done for now');
  assert.match(later.text, STAY_AWAY);
});

test('an organisation that uses all its income for a good cause gets the list for its role, though people pay', async (t) => {
  const it = desk(t, { type: 'Organization', reports: true });
  const browser = await page(t, it);
  await browser.press('Show the result', answers('some', 'organisation'));
  await browser.press('Yes');
  assert.match(browser.text, /probably has a small role in this law/);
  await browser.press('Show what is missing');
  assert.match(browser.text, /This is the smaller part\. Living by your rules, answering the authorities/);
  assert.doesNotMatch(browser.text, /24 hours|Call your lawyer|EU Login/);
  await browser.press('Write the first pages');
  assert.match(browser.html, /name="support" value="newest" required checked/, 'no month is asked of them');
  assert.doesNotMatch(browser.text, /You have to name a month/);
});

test('a licence that asks for work never ends in "most likely nothing"', async (t) => {
  for (const text of [CONDITION, `${CONDITION}broken: [`]) {
    const it = desk(t);
    put(it.file, text, 0o644);
    const browser = await page(t, it);
    assert.match(browser.html, /name="pays" value="licence" required checked/);
    await browser.press('Show the result', answers('nobody', 'people'));
    assert.match(browser.text, /We cannot tell\..*Ask a lawyer before you rely on anything here/);
    assert.match(browser.text, /Your policy makes contributing a condition of your licence/);
    assert.doesNotMatch(browser.text, /Most likely/);
    await browser.press('Show what companies look for');
    assert.match(browser.text, /Four things help companies most/);
    assert.doesNotMatch(browser.text, /You do not have to fill in forms/, 'that could be wrong for them');
    assert.throws(() => browser.form('Give me an answer for companies'));
    await browser.press('Fix both');
    await browser.press('Save both in my project');
    await browser.press('Done');
    await browser.press('Go on without it');
    assert.match(browser.text, /We still cannot tell whether this law concerns you/);
    assert.doesNotMatch(browser.text, /You do not have to come back/);
  }
  const it = desk(t);
  put(it.file, `${POLICY}# invitation: {mode: license_condition}\n`, 0o644);
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  assert.match(browser.text, /Most likely/, 'a comment is no condition');
});

test('a page that is there is never replaced, in any place and any spelling', async (t) => {
  const it = desk(t);
  put(path.join(it.repo, '.github', 'security.md'), 'Our words.\n', 0o644);
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  await browser.press('Make it easy for companies to trust my project');
  await browser.press('Fix it');
  assert.match(
    browser.text,
    /\.github\/security\.md This file is there already, and this program never replaces it/,
  );
  assert.ok(decoded(browser.html).includes(FORM), 'the words are there to copy');
  assert.throws(() => browser.form('Save both in my project'));
  // Somebody writes the other one while the page is open.
  put(path.join(it.repo, 'docs', 'SUPPORT.rst'), 'Ask us.\n', 0o644);
  const { path: to, body } = browser.form('Save it in my project');
  await browser.post(to, body);
  await browser.get(`${browser.base}cra`);
  assert.match(browser.text, /docs\/SUPPORT\.rst exists already.*Nothing was saved/);
  await browser.post(to, `${body}&security=Evil`);
  assert.equal(read(it, '.github/security.md'), 'Our words.\n');
  assert.deepEqual(
    [existsSync(path.join(it.repo, 'SECURITY.md')), existsSync(path.join(it.repo, 'SUPPORT.md'))],
    [false, false],
  );
  await browser.get(`${browser.base}cra`);
  assert.match(browser.text, /docs\/SUPPORT\.rst/);

  assert.throws(() => writeNewPage(new Folder(it.repo), 'SUPPORT', 'text'), /docs\/SUPPORT\.rst exists/);
  const other = desk(t);
  symlinkSync('/etc/hostname', path.join(other.repo, 'SECURITY.md'));
  assert.throws(() => writeNewPage(new Folder(other.repo), 'SECURITY', 'text'), /never replaces it/);
});

test('when only the switch is missing, the words of the person stay and nothing is written', async (t) => {
  const it = desk(t);
  put(path.join(it.repo, 'SECURITY.md'), `Tell us about a hole here: ${FORM}\n`, 0o644);
  put(path.join(it.repo, 'SUPPORT.md'), 'Only the latest version gets security fixes.\n', 0o644);
  const before = files(it);
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  await browser.press('Make it easy for companies to trust my project');
  assert.match(browser.text, /private reports are switched off there, so it does not open/);
  await browser.press('Fix it');
  assert.match(browser.text, /One switch is left/);
  it.github.down = true;
  await browser.press('Done');
  assert.match(browser.text, /Done for now/, 'without an answer the person is believed');
  assert.doesNotMatch(browser.text, /git add/);
  assert.deepEqual(files(it), before);
});

test('without an answer from GitHub everything still works, and nothing is chosen beforehand', async (t) => {
  const it = desk(t, { down: true });
  const browser = await page(t, it);
  assert.doesNotMatch(browser.html, / checked/);
  const { path: to, body } = browser.form('Show the result', answers('nobody'));
  await browser.post(to, body);
  await browser.get(`${browser.base}cra`);
  assert.match(browser.text, /Please answer each question\. Nothing was saved/);
  await browser.press('Show the result', answers('nobody', 'people'));
  await browser.press('Make it easy for companies to trust my project');
  assert.match(browser.text, /Whether there are releases at GitHub was not looked up/);
  await browser.press('Fix both');
  await browser.press('Save both in my project');
  assert.match(browser.text, /One switch is left/, 'nobody could see whether it is on');

  const nowhere = await page(t, desk(t, {}, false));
  assert.match(
    nowhere.text,
    /is not connected to a project at GitHub yet.*guides\/cra\.md.*Folder of your project/,
  );
});

test('the texts for volunteers pass our own filter, and open as a request that the person reads first', async (t) => {
  const it = desk(t, { type: 'Organization' });
  put(
    it.file,
    `${POLICY}tasks: {types: [documentation, tests], eligible_labels: [help-us]}\nquality: {test_profile: node-test}\n`,
    0o644,
  );
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody', 'organisation'));
  await browser.press('Yes');
  await browser.press('Show what is missing');
  await browser.press('I am done for now');
  assert.deepEqual(OFFERED_ISSUES, ['removal'], 'the others could make somebody publish a hole');
  assert.match(browser.html, /<summary>Show the issue<\/summary>/);
  const { path: to, body } = browser.form('Ask for this');
  await browser.post(to, body.replace('removal', 'setup'));
  await browser.get(`${browser.base}cra`);
  assert.match(browser.text, /Done for now/, 'one that is not offered does nothing');
  await browser.press('Ask for this', {}, /value="removal"/);
  assert.match(browser.text, /Your request is ready/);
  assert.doesNotMatch(browser.text, /Volunteers could not start|does not accept this kind/);
  const link = decoded(
    /href="(https:\/\/github\.com\/acme\/queue\/issues\/new[^"]+)"/.exec(browser.html)![1]!,
  );
  assert.equal(new URL(link).searchParams.get('title'), CRA_ISSUES.removal.title);
  assert.match(browser.text, /these labels .*"help-us"|this label .*"help-us"/);
});

/** A policy from before the setup asked what somebody would like. */
const OLD = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';

test('"No, thanks" at the end of the setup is final, and "Show me" leads to the questions', async (t) => {
  const it = desk(t);
  put(`${it.repo}/${POLICY_PATH}`, OLD, 0o644);
  const browser = await page(t, it, 'my-project');
  await browser.press('Replace the file in my project');
  assert.match(
    browser.text,
    /The EU has a new law about the security of software\..*Two questions show whether that is likely for yours\./,
  );
  assert.deepEqual(it.asked, [], 'nobody is asked before that click');
  await browser.press('No, thanks');
  assert.match(browser.text, /Fine\. Nobody brings it up again/);
  assert.doesNotMatch(browser.text, /The EU has a new law/);
  assert.match(browser.text, /This is what you do next/, 'the steps are still there');
  await browser.press('Done');
  await browser.get(`${browser.base}my-project-hand`);
  await browser.get(`${browser.base}my-project`);
  assert.doesNotMatch(browser.text, /The EU has a new law/);
  await browser.get(`${browser.base}cra`);
  assert.match(browser.text, /Does anybody have to pay/, 'who comes back by themselves is welcome');

  const other = desk(t);
  put(`${other.repo}/${POLICY_PATH}`, OLD, 0o644);
  const second = await page(t, other, 'my-project');
  await second.press('Replace the file in my project');
  await second.press('Show me');
  assert.match(second.text, /Does anybody have to pay/);
  await second.press('Show the result', answers('nobody'));
  await second.press('I am done');
  assert.match(second.text, /This is what you do next/, 'four clicks later, back at the steps');
  assert.doesNotMatch(second.text, /That was all about the law/, 'they came for the rest as well');
  assert.doesNotMatch(second.text, /The EU has a new law/);
});

test('whoever saw the first question is not asked a second time, and whoever chose it goes on at once', async (t) => {
  const left = await page(t, desk(t), 'my-project');
  await left.press('Continue. I decide the rest myself', { 'want-work': 'yes' });
  await left.press('Save to my project', { image: '' });
  assert.match(left.text, /This is what you do next/);
  assert.doesNotMatch(left.text, /The EU has a new law/);

  const chose = await page(t, desk(t), 'my-project');
  await chose.press('Continue. I decide the rest myself', { 'want-work': 'yes', 'want-cra': 'yes' });
  await chose.press('Save to my project', { image: '' });
  assert.match(chose.text, /You also wanted help with the/);
  await chose.press('Go on with it');
  assert.match(chose.text, /Does anybody have to pay/);
});

test('the same at a terminal, from the first question to the link for companies', async (t) => {
  const it = desk(t, { releases: 1 });
  const { code, text } = await run(
    it,
    ['cra'],
    [
      [/Does anybody have to pay[\s\S]*training are fine/, { pick: /No, everybody/ }],
      [/Who publishes it[\s\S]*Press Enter for 1/, ''],
      [
        /Most likely, this law asks nothing of you for this project\.[\s\S]*no legal advice[\s\S]*What now\?/,
        { pick: /Give me an answer/ },
      ],
      [/Copy it, change it, send it[\s\S]*Thank you for asking[\s\S]*What now\?/, { pick: /Make it easy/ }],
      [
        /Two are there\.[\s\S]*\[ \] How to report[\s\S]*\[x\] What it is built from/,
        { pick: /Show 5 more/ },
      ],
      [/\[x\] A guide for people/, { pick: /Fix both/ }],
      [/SUPPORT\.md: for how long/, ''],
      [
        /This is what people will read:[\s\S]*Please do not report[\s\S]*Only the newest[\s\S]*Save both in/,
        'yes',
      ],
      [/One switch is left[\s\S]*Open GitHub now\?/, 'yes'],
      [/Press Enter when you are done/, ''],
      [/it is still off[\s\S]*What now\?/, { pick: /Look again/ }],
      [/it is still off[\s\S]*What now\?/, { pick: /Go on without it/ }],
    ],
  );
  assert.equal(code, 0, text);
  assert.deepEqual(it.opened, [`${PROJECT}/settings/security_analysis`]);
  assert.ok(read(it, 'SECURITY.md').includes(FORM) && read(it, 'SUPPORT.md').includes('newest version'));
  assert.match(text, /git add SUPPORT\.md[\s\S]*Do not put SECURITY\.md on GitHub yet/);
  assert.doesNotMatch(text, /companies this link|do not have to come back/);
  it.github.reports = true;
  const again = await run(
    it,
    ['cra'],
    [
      [/Most likely/, { pick: /Make it easy/ }],
      [/What now\?/, { pick: /I am done for now/ }],
    ],
  );
  assert.match(
    again.text,
    new RegExp(
      `Send companies this link: ${PROJECT}/security\nThe answer changes when .*You do not have to come back before that\\.`,
    ),
  );

  const declined = desk(t);
  const no = await run(
    declined,
    ['cra'],
    [
      [/Does anybody have to pay/, { pick: /some people pay/ }],
      [/Who publishes it/, ''],
      [/manufacturer/, { pick: /Show what is missing/ }],
      [
        /smaller part[\s\S]*The law asks for this from[\s\S]*no finished way/,
        { pick: /Write the first pages/ },
      ],
      [/how long do you fix(?![\s\S]*Only the newest)/, { pick: /a month that I name/ }],
      [/Name of the version that people pay for/, 'Queue Pro'],
      [/Month/, '6'],
      [/Year/, '2032'],
      [/Is there a free version as well\?/, 'yes'],
      [/Queue Pro[\s\S]*until June 2032[\s\S]*The free version[\s\S]*Save both/, 'no'],
      [/Do you want this page\?/, 'no'],
    ],
  );
  assert.equal(no.code, 0, no.text);
  assert.ok(!existsSync(path.join(declined.repo, 'SECURITY.md')), 'no means no');
});

test('only a person answers: no assistant, no script and no tool of ours', async (t) => {
  const it = desk(t);
  it.person.env.CLAUDECODE = '1';
  const refused = await run(it, ['cra']);
  assert.equal(refused.code, 4);
  assert.match(refused.text, /needs a person at a terminal/);
  delete it.person.env.CLAUDECODE;
  assert.equal((await it.person.run(['cra'], [], false, { cwd: it.repo })).code, 2);
  assert.deepEqual(it.asked, [], 'and nobody was asked');
});

test('on the day on which the law applies the list of the maintainer has one line about it, and nobody else sees it', async (t) => {
  const it = desk(t);
  await run(
    it,
    ['cra'],
    [
      [/Does anybody have to pay/, { pick: /No, everybody/ }],
      [/Who publishes it/, ''],
      [/What now\?/, { pick: /I am done/ }],
    ],
  );
  const inbox = ['inbox', 'acme/queue', ...at];
  it.clock.now = STARTS - 1;
  assert.doesNotMatch((await run(it, inbox)).text, /you said/);
  it.clock.now = STARTS;
  const question =
    /On 28 December 2026 you said that you publish this project as a private person, that everybody gets everything for free, that there are no ads, that nobody pays you for something through it, and that nobody has to give data about themselves\. Is all of that still true\?/;

  const json = await run(it, [...inbox, '--json']);
  const piped = await it.person.run(inbox, [], false);
  const program = await new Program(it.person).start();
  const tool = await program.call('project_inbox', { repository: 'acme/queue' });
  await program.close();
  for (const text of [json.text, piped.text, JSON.stringify(content(tool))])
    assert.doesNotMatch(
      text,
      /for free|private person/,
      'it is about money, and only the person may read it',
    );

  const browser = await page(t, it, 'inbox');
  await browser.press('Show the list', { repository: 'acme/queue', board: ORIGIN });
  assert.match(browser.text, question);
  await browser.press('Yes', {}, /name="answer"/);
  assert.doesNotMatch(browser.text, question);
  assert.doesNotMatch((await run(it, inbox)).text, question);

  it.clock.now += 365 * DAY;
  await browser.get(`${browser.base}inbox`);
  await browser.press('No', {}, /name="answer"/);
  assert.match(browser.text, /Does anybody have to pay/);
  assert.doesNotMatch(browser.html, /name="pays"[^>]* checked/, 'the old answer is not offered again');
  await browser.press('Show the result', answers('nobody'));

  it.clock.now += 365 * DAY;
  assert.match(
    (await run(it, inbox, [[/still true\?/, 'no']])).text,
    /answer the questions again, in the folder of the project: \S+ cra/,
  );
  await run(
    it,
    ['cra'],
    [
      [/Does anybody have to pay(?![\s\S]*Press Enter)/, { pick: /some people pay/ }],
      [/Who publishes it/, ''],
      [/manufacturer/, { pick: /I am done/ }],
    ],
  );
});

test('whoever wants nothing but this help hears the same question from it, without a noticeboard', async (t) => {
  const it = desk(t);
  const first = await page(t, it);
  await first.press('Show the result', answers('nobody'));
  const done: Answer = [/Most likely[\s\S]*What now\?/, { pick: /I am done/ }];
  it.clock.now = STARTS - 1;
  assert.doesNotMatch((await run(it, ['cra'], [done])).text, /still true/);

  it.clock.now = STARTS;
  const browser = await page(t, it);
  assert.match(browser.text, /On 28 December 2026 you said that .* Is all of that still true\?/);
  assert.doesNotMatch(browser.text, /Most likely/, 'an old answer is not shown as if it were still right');
  await browser.press('Yes');
  assert.match(browser.text, /Most likely.*From your answers of 11 December 2027\./);

  it.clock.now += 365 * DAY;
  const { text } = await run(
    it,
    ['cra'],
    [
      [/On 11 December 2027 you said[\s\S]*still true\?/, 'no'],
      [/Does anybody have to pay(?![\s\S]*Press Enter)/, { pick: /No, everybody/ }],
      [/Who publishes it/, ''],
      done,
    ],
  );
  assert.match(text, /From your answers of 10 December 2028\./);
  assert.ok(!it.asked.some(({ url }) => !url.startsWith('https://api.github.com/')), 'only GitHub was asked');
});

test('a promised month that is nearly over comes up until there is a new one', async (t) => {
  const it = desk(t);
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  await browser.press('Make it easy for companies to trust my project');
  await browser.press('Fix both');
  const promise = { support: 'until', product: 'Queue', month: '6', year: '2027' };
  await browser.press('Save both in my project', promise);
  await browser.press('Save both in my project');
  assert.match(read(it, 'SUPPORT.md'), /\*\*Queue:\*\* security fixes at least until June 2027\.\n$/);
  const inbox = ['inbox', 'acme/queue', ...at];
  it.clock.now = Date.parse('2027-03-01T00:00:00Z');
  assert.doesNotMatch((await run(it, inbox)).text, /promises fixes/);
  it.clock.now = Date.parse('2027-05-01T00:00:00Z');
  const question = /Your SUPPORT\.md promises fixes until June 2027\. Which month does it name now\?/;
  await run(it, inbox, [[question, { pick: /Still the same/ }]]);
  const soon = await run(it, inbox, [
    [question, { pick: /A new one/ }],
    [/Month/, '6'],
    [/Year/, '2027'],
  ]);
  assert.match(soon.text, /or it is soon/);
  await run(it, inbox, [
    [question, { pick: /A new one/ }],
    [/Month/, '1'],
    [/Year/, '2028'],
  ]);
  assert.doesNotMatch((await run(it, inbox)).text, /promises fixes/);

  it.clock.now = Date.parse('2027-12-20T00:00:00Z');
  const list = await page(t, it, 'inbox');
  await list.press('Show the list', { repository: 'acme/queue', board: ORIGIN });
  const older = list.html;
  await list.press('Look again', { repository: 'acme/other' });
  list.html = older;
  await list.press('Yes', {}, /name="answer"/);
  assert.match(list.text, /That button was for another project\. Nothing was changed\./);
  await list.press('Look again', { repository: 'acme/queue' });
  await list.press('Yes', {}, /name="answer"/);
  assert.match(list.text, /promises fixes until January 2028/, 'the new month counts as well');
  await list.press('This one', { month: '1', year: '2030' }, /name="month"/);
  assert.doesNotMatch(list.text, /promises fixes/);
  it.clock.now = Date.parse('2029-12-20T00:00:00Z');
  await run(it, inbox, [[/you said that you publish/, 'yes']]);
  await run(it, inbox, [[/until January 2030/, { pick: /no month in it/ }]]);
  assert.doesNotMatch((await run(it, inbox)).text, /promises fixes/);
});

test('no word of ours promises more than the review allows', () => {
  const sources = [
    'maintainer/cra-words.ts',
    ...['maintainer/cra.ts', 'page/cra.ts', 'commands/cra.ts', 'draft/cra-texts.ts'],
  ].map((name) =>
    readFileSync(new URL(`../../src/${name}`, import.meta.url), 'utf8').replace(
      /\/\*\*.*?\*\/|\/\/.*$/gms,
      '',
    ),
  );
  for (const text of sources)
    assert.doesNotMatch(
      text,
      /\bcompliant\b|CRA-ready|certifi|compliance done|audit-proof|take care of the law|\bscore\b|\bbadge\b|attestation/i,
    );
});

test('a folder with the name of a page is in the way, and of two pages none is written alone', async (t) => {
  const it = desk(t);
  put(path.join(it.repo, 'SUPPORT.md', 'inner.txt'), 'text\n', 0o644);
  put(path.join(it.repo, 'docs', 'security', 'notes.txt'), 'text\n', 0o644);
  assert.equal(pageThere(new Folder(it.repo), 'SUPPORT'), 'SUPPORT.md');
  assert.equal(pageThere(new Folder(it.repo), 'SECURITY'), null, 'a folder of texts is no page');

  const other = desk(t);
  const browser = await page(t, other);
  await browser.press('Show the result', answers('nobody'));
  await browser.press('Make it easy for companies to trust my project');
  await browser.press('Fix both');
  const { openSync } = fs;
  const full = t.mock.method(fs, 'openSync', (...args: Parameters<typeof openSync>) => {
    if (String(args[0]).endsWith('SUPPORT.md')) throw new Error('the disk is full');
    return openSync(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    full.mock.restore();
    syncBuiltinESMExports();
  });
  const { path: to, body } = browser.form('Save both in my project');
  await browser.post(to, body);
  assert.ok(full.mock.callCount() > 0);
  assert.deepEqual(
    [existsSync(path.join(other.repo, 'SECURITY.md')), existsSync(path.join(other.repo, 'SUPPORT.md'))],
    [false, false],
  );
});

test('an older tab of another project changes nothing, and what was typed there stays there', async (t) => {
  const [first, second] = [desk(t, { releases: 14 }), desk(t, { releases: 14 })];
  const browser = await page(t, first);
  const toTexts = async (): Promise<void> => {
    await browser.press('Make it easy for companies to trust my project');
    await browser.press(FIX);
  };
  await browser.press('Show the result', answers('nobody'));
  await toTexts();
  const old = browser.form('Save both in my project', {
    security: '# FIRST',
    support: 'own',
    own: '# FIRST',
  });
  const unfinished = new URLSearchParams(old.body);
  unfinished.set('support', 'until');
  await browser.post(old.path, unfinished.toString());
  const other = new URLSearchParams({
    form: unfinished.get('form')!,
    folder: second.repo,
  });
  await browser.post(old.path.replace('cra-save', 'cra-folder'), other.toString());
  await browser.get(`${browser.base}cra`);
  await toTexts();
  assert.doesNotMatch(browser.html, /# FIRST/);
  const before = files(second);
  await browser.post(old.path, old.body);
  await browser.get(`${browser.base}cra`);
  assert.match(browser.text, /That button was for another project\. Nothing was changed\./);
  assert.deepEqual(files(second), before);
});

test('long texts of a person are saved, as far as the page allows them', async (t) => {
  const it = desk(t, { releases: 14 });
  const browser = await page(t, it);
  await browser.press('Show the result', answers('nobody'));
  await browser.press('Make it easy for companies to trust my project');
  await browser.press(FIX);
  const long = `# Security\n\n${'A'.repeat(20_000)}`;
  await browser.press('Save both in my project', { security: long, support: 'newest' });
  assert.ok(read(it, 'SECURITY.md').includes('A'.repeat(20_000)));
});
