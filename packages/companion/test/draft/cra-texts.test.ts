import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksSensitive } from '@invitedhands/protocol';
import { Folder } from '../../src/discovery/folder.ts';
import {
  CRA_ISSUES,
  fileLink,
  OFFERED_ISSUES,
  rulesProblem,
  rulesText,
  type Support,
  securityLinks,
  securityText,
  supportText,
} from '../../src/draft/cra-texts.ts';
import { type Need, needs } from '../../src/draft/needs.ts';
import { IssueRequest } from '../../src/maintainer/request.ts';
import { write } from './projects.ts';

const REPO = { owner: 'org', name: 'project' };
const TODAY = new Date('2026-12-28T12:00:00Z');
const NOTHING = { repairs: null, changes: null, components: null };
const ALL = { repairs: 'https://a.example', changes: 'https://b.example', components: 'https://c.example' };
const PAID: Support = { kind: 'until', product: 'Tidy Pro', next_to_free: true, month: 3, year: 2032 };
function words(support: Support): string {
  const found = supportText(support, TODAY);
  assert.ok('text' in found);
  return found.text;
}
const support = [words({ kind: 'newest' }), words(PAID), words({ ...PAID, next_to_free: false })];
const issues = Object.values(CRA_ISSUES);

test('volunteers can start with each of the issues, because our own rules accept their text', async (t) => {
  for (const issue of issues) {
    const request = await IssueRequest.begin(REPO, new Folder(write(t, { 'README.md': '# Project\n' })));
    request.edit(issue);
    assert.deepEqual([request.missing, request.warnings], [[], []], issue.title);
    assert.equal(request.link.paste, false, 'it fits into the address of the form on GitHub');
    assert.deepEqual(request.wish, issue, 'nothing in it has to be repaired');
  }
  assert.ok(looksSensitive('Repair the vulnerability'), 'control: the filter is at work');
});

test('no text says that a project complies, or asks for a hole that is still open', () => {
  const texts = [
    securityText(REPO, NOTHING),
    securityText(REPO, ALL),
    rulesText(REPO, TODAY),
    ...support,
    ...issues.flatMap(({ title, what, why, criteria }) => [title, what, why, ...criteria]),
  ];
  for (const text of texts)
    assert.doesNotMatch(text, /\b(?:compl(?:y|ies|iant|iance)|certif\w+|conform\w*|secure)\b|\bready\b/i);
  for (const { what } of [CRA_ISSUES.tests, CRA_ISSUES.setup])
    assert.match(what, /do not mention it in public/);
});

test('a promise with a date is about one product, and never about the free version', () => {
  assert.equal(support[0], '# Support\n\nOnly the newest version gets fixes. We promise no date.\n');
  assert.equal(
    support[1],
    `# Support

**Tidy Pro, the version that people pay for:** security fixes at least until March 2032.

**The free version in this project:** only the newest version gets fixes, and we promise no date.
`,
  );
  assert.equal(support[2], '# Support\n\n**Tidy Pro:** security fixes at least until March 2032.\n');
  for (const product of ['', '  ', 'a'.repeat(81), 'Tidy\nPro', '**Pro', '[Pro](https://evil.example)'])
    assert.ok('problem' in supportText({ ...PAID, product }, TODAY), JSON.stringify(product));
});

test('a date for repairs is a month that is still to come', () => {
  const until = (month: number, year: number) => supportText({ ...PAID, month, year }, TODAY);
  assert.ok('text' in until(12, 2026));
  for (const [month, year] of [
    [11, 2026],
    [0, 2030],
    [13, 2030],
    [1, 2999],
    [1.5, 2030],
    [1, 2030.5],
    [Number.NaN, 2030],
  ] as const)
    assert.ok('problem' in until(month, year), `${month} ${year}`);
});

test('the page about security names only what the project has', (t) => {
  const folder = write(t, {
    'README.md': '# Project\n',
    'CHANGELOG.md': '# 1.2.0\n\nRepaired something.\n',
    'deep folder/go.mod': 'module x\n',
  });
  const links = securityLinks(REPO, needs(folder));
  assert.deepEqual(links, {
    repairs: null,
    changes: 'https://github.com/org/project/blob/HEAD/CHANGELOG.md',
    components: 'https://github.com/org/project/blob/HEAD/deep%20folder/go.mod',
  });
  const text = securityText(REPO, { ...links, repairs: fileLink(REPO, 'SUPPORT.md') });
  assert.deepEqual(text.match(/^- .*$/gm), [
    '- **How long versions get fixes:** https://github.com/org/project/blob/HEAD/SUPPORT.md',
    '- **What changed:** https://github.com/org/project/blob/HEAD/CHANGELOG.md',
    '- **What it is built from:** https://github.com/org/project/blob/HEAD/deep%20folder/go.mod',
  ]);
  assert.doesNotMatch(securityText(REPO, NOTHING), /\*\*/);
  const released = needs(folder, { private_reports: null, releases: { count: 2, last: '2026-12-03' } });
  assert.equal(securityLinks(REPO, released).changes, 'https://github.com/org/project/releases');
});

test('nobody can save the page about rules before they wrote who is responsible', () => {
  const text = rulesText(REPO, TODAY);
  assert.match(text, /\*\*Date:\*\* 28 December 2026/);
  assert.equal(rulesProblem(text), 'Write who it is, in place of "(name or role)" and "(names or roles)".');
  const half = text.replace('(name or role)', 'Ada, the treasurer');
  assert.equal(rulesProblem(half), 'Write who it is, in place of "(names or roles)".');
  assert.equal(rulesProblem(half.replace(/^- \(names or roles\).*\n/m, '')), null, 'a line can be deleted');
  assert.equal(rulesProblem(' \n'), 'The page is empty.');
});

test('each page of ours is recognised once it is saved', (t) => {
  const rules = rulesText(REPO, TODAY).replaceAll(/\(nam[^)]*\)/g, 'Ada');
  for (const repairs of support) {
    const folder = write(t, {
      'README.md': '# Project\n',
      'SECURITY.md': securityText(REPO, ALL),
      'SUPPORT.md': repairs,
      'SECURITY-RULES.md': rules,
    });
    const found = new Map(needs(folder).map((item) => [item.need, item]));
    for (const need of ['private_reports', 'repairs', 'security_rules'] satisfies Need[])
      assert.equal(found.get(need)?.state, 'there', need);
    assert.equal(found.get('repairs')?.source?.path, 'SUPPORT.md');
    assert.match(
      found.get('repairs')?.check ?? '',
      repairs.includes('2032') ? /date still right/ : /no date/,
    );
  }
});

test('nobody is offered an issue that can lead an author to a hole, while the answer has no private part', () => {
  assert.deepEqual(OFFERED_ISSUES, ['removal']);
  assert.doesNotMatch(CRA_ISSUES.removal.what, /private part/);
});
