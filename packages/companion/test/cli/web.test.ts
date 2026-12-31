import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import {
  DEFAULT_CHECK_LABEL,
  DEFAULT_PLAN_LABEL,
  type Feature,
  featuresOf,
  POLICY_PATH,
  type Policy,
  parsePolicy,
  TASK_TYPES,
  type TaskType,
  TEST_PROFILES,
  type TestProfile,
} from '@invitedhands/protocol';
import { Folder } from '../../src/discovery/folder.ts';
import {
  ABOUT_LAST_LOOK,
  AMOUNTS,
  type Amount,
  ASK,
  applyBasics,
  applyTerms,
  BY_PROJECT_PRICE,
  LAST_LOOKS,
  SECURITY_REVIEWS,
  SHORT,
  SUBMISSIONS,
  TESTED_BY,
  type TestedBy,
  TYPES,
  WANTS,
  WHICH,
  type Which,
} from '../../src/maintainer/basics.ts';
import { ProjectSetup } from '../../src/maintainer/project.ts';
import { GITHUB_WORDS, SECURITY_PRICE } from '../../src/maintainer/words.ts';
import { CONDITION_NOTICE, describePolicy } from '../../src/policy/describe.ts';
import { ROOT, tempDir } from './helpers.ts';

interface PolicyAnswers {
  wants: Feature[];
  types: TaskType[];
  amount: Amount;
  tested_by: TestedBy;
  profile: TestProfile;
  submission: Policy['submission']['mode'];
  label: string;
  approvers: string[];
  max_files: number;
  max_diff_lines: number;
  protected_paths: string[];
  sign_off: Policy['submission']['sign_off'];
  own_checks_after_days: number | 'never';
  security: string[];
  last_look: string[];
  pull_requests: Which;
  message: string | null;
  suggested_share_percent: number | null;
  condition: {
    terms: string;
    contributions_per_month: number;
    applies_to: string;
    alternative_url: string | null;
  } | null;
}

/** What `policy.js` puts on the page. These tests run the real scripts, but no real browser. */
interface Wizard {
  POLICY_PATH: string;
  DEFAULTS: PolicyAnswers;
  policyText(answers: PolicyAnswers): string;
  describe(answers: PolicyAnswers): string[];
  problemsWith(answers: PolicyAnswers): [string, string][];
  parseRepository(text: string): { owner: string; name: string } | null;
  badBranch(text: string): boolean;
  editorAddress(repository: { owner: string; name: string }, branch: string, text: string): string;
}
const page = (name: string): string => readFileSync(`${ROOT}packages/web/${name}`, 'utf8');
await import(`file://${ROOT}packages/web/policy.js`);
const wizard = (globalThis as unknown as { PolicyWizard: Wizard }).PolicyWizard;
/** Nothing is chosen on the page itself, and most of what can be set belongs to work on issues. */
const DEFAULT_ANSWERS: PolicyAnswers = { ...wizard.DEFAULTS, wants: ['work'] };
const BOTH: Feature[] = ['work', 'checks'];
const html = page('index.html');

const condition = {
  ...{ terms: 'LICENSE.md', contributions_per_month: 2, applies_to: 'commercial "use" & more' },
  alternative_url: 'https://acme.example/buy?a=1&b=2',
};
const VARIANTS: Partial<PolicyAnswers>[] = [
  {},
  {
    types: ['documentation', 'tests'],
    profile: 'npm-test',
    submission: 'verified_only',
    approvers: ['ada', 'b-c'],
  },
  { types: [...TASK_TYPES], profile: 'python-pytest', sign_off: 'dco', max_files: 1, max_diff_lines: 1 },
  { label: 'ok"]\\ # : {', protected_paths: ['src/legal/**', '*.md'], sign_off: 'cla' },
  { message: 'Danke! 感谢 "you" ❤️ 👩🏽‍💻 1️⃣', suggested_share_percent: 5 },
  { wants: BOTH },
  ...(['checks', 'plans', 'watch', 'cra'] as const).map((feature) => ({ wants: [feature] })),
  { wants: [] },
  { wants: ['work', 'checks', 'plans', 'watch', 'cra'], profile: 'node-test' },
  { wants: ['checks', 'watch'], pull_requests: 'outside', approvers: ['ada'], tested_by: 'project' },
  { wants: ['plans', 'cra'], approvers: ['ada', 'b-c'], message: 'Hello' },
  { wants: ['work', 'cra'] },
  { wants: ['work', 'cra'], types: ['bugfix'], profile: 'node-test' },
  { wants: BOTH, profile: 'node-test', submission: 'verified_only' },
  { wants: BOTH, pull_requests: 'outside', amount: 'one', profile: 'node-test' },
  {
    wants: BOTH,
    pull_requests: 'outside',
    amount: 'lot',
    profile: 'node-test',
    submission: 'verified_only',
  },
  { wants: BOTH, amount: 'few', profile: 'node-test' },
  { own_checks_after_days: 'never' },
  { wants: ['checks'], own_checks_after_days: 0, profile: 'node-test' },
  { own_checks_after_days: 1 },
  { own_checks_after_days: 13, types: ['tests'], tested_by: 'project' },
  { security: ['ada'] },
  { wants: ['checks'], last_look: ['ada', 'b-c'], own_checks_after_days: 'never' },
  { wants: BOTH, security: ['ada', 'b-c', 'dora'], last_look: ['Ada'], own_checks_after_days: 0 },
  { types: [...TASK_TYPES], tested_by: 'project', submission: 'verified_only' },
  { wants: BOTH, tested_by: 'project' },
  { amount: 'lot', submission: 'verified_only' },
  { condition },
  { condition: { ...condition, alternative_url: null, contributions_per_month: 1 }, message: 'Hello' },
];

/** The same answers in the guided setup of the program. */
function fillIn(setup: ProjectSetup, answers: PolicyAnswers): void {
  applyBasics(setup, {
    ...{ wants: answers.wants, types: answers.types, checks: answers.pull_requests },
    amount: answers.amount,
    tested_by: answers.tested_by,
    submission: answers.submission,
    ...{ last_look: [], security: [] },
  });
  const [works, onCode] = [['work'], ['work', 'checks']].map((some) =>
    answers.wants.some((want) => some.includes(want)),
  );
  if (onCode && answers.tested_by === 'volunteer') setup.change('quality.test_profile', [answers.profile]);
  const { own_checks_after_days: days } = answers;
  if (onCode) setup.change('quality.own_checks_after_days', days === 7 ? [] : [String(days)]);
  if (onCode) {
    setup.change('quality.security_reviewers', answers.security);
    setup.change('quality.trusted_reviewers', answers.last_look);
  }
  setup.change('tasks.approvers', answers.approvers);
  applyTerms(setup, answers.condition);
  if (works) {
    setup.change('tasks.eligible_labels', [answers.label]);
    setup.change('changes.max_files', [String(answers.max_files)]);
    setup.change('changes.max_diff_lines', [String(answers.max_diff_lines)]);
    setup.change('changes.protected_paths', answers.protected_paths);
    setup.change('submission.sign_off', [answers.sign_off]);
  }
  setup.change('invitation.message', answers.message ? [answers.message] : []);
  const share = answers.suggested_share_percent;
  setup.change('invitation.suggested_share_percent', share === null ? [] : [String(share)]);
}

test('the page and the program turn the same answers into the same rules and the same explanation', async (t) => {
  assert.equal(wizard.POLICY_PATH, POLICY_PATH);
  const empty = new Folder(tempDir(t));
  for (const variant of VARIANTS) {
    const setup = await ProjectSetup.begin(empty);
    const answers = { ...DEFAULT_ANSWERS, ...variant };
    assert.deepEqual(wizard.problemsWith(answers), []);
    const result = await parsePolicy(wizard.policyText(answers));
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(wizard.describe(answers), describePolicy(result.policy));
    fillIn(setup, answers);
    const own = await parsePolicy(setup.fileText);
    assert.ok(own.ok, JSON.stringify(own));
    assert.deepEqual(result.policy, own.policy);
  }
});

test('whatever the page accepts is a valid policy, and it names the field when it does not accept', async () => {
  const bad: [string, Partial<PolicyAnswers>][] = [
    ['label', { label: '' }],
    ['label', { label: 'x'.repeat(101) }],
    ['label', { label: 'ok\u3164' }],
    ['label', { label: 'ok\ud800' }],
    ['approvers', { approvers: ['not a login'] }],
    ['max_files', { max_files: 21 }],
    ['max_files', { max_files: Number('abc') }],
    ['max_diff_lines', { max_diff_lines: 1.5 }],
    ['protected_paths', { protected_paths: ['../up'] }],
    ['protected_paths', { protected_paths: ['src/**x'] }],
    ['protected_paths', { protected_paths: ['migrations/'] }],
    ['message', { message: 'x'.repeat(281) }],
    ['message', { message: 'hello\u{e0041}' }],
    ['message', { message: 'two\nlines' }],
    ['share', { suggested_share_percent: 26 }],
    ['security', { security: [''] }],
    ['last_look', { last_look: ['ada', 'not a login'] }],
    ['own_days', { own_checks_after_days: 14 }],
    ['own_days', { own_checks_after_days: Number.NaN }],
    ['terms', { condition: { ...condition, terms: '../LICENSE' } }],
    ['per_month', { condition: { ...condition, contributions_per_month: 0 } }],
    ['applies_to', { condition: { ...condition, applies_to: '' } }],
    ['alternative_url', { condition: { ...condition, alternative_url: 'http://acme.example' } }],
    ['alternative_url', { condition: { ...condition, alternative_url: 'https://a b' } }],
    ['alternative_url', { condition: { ...condition, alternative_url: 'https://acme.example/\u00fc' } }],
  ];
  for (const [field, variant] of bad) {
    const answers = { ...DEFAULT_ANSWERS, ...variant };
    assert.deepEqual(
      wizard.problemsWith(answers).map(([name]) => name),
      [field],
      JSON.stringify(variant),
    );
    assert.equal((await parsePolicy(wizard.policyText(answers))).ok, false, JSON.stringify(variant));
  }
});

test('the GitHub link carries the whole file and only goes to github.com', () => {
  const text = wizard.policyText({ ...DEFAULT_ANSWERS, condition });
  const address = new URL(wizard.editorAddress({ owner: 'acme', name: 'widgets' }, 'release/1.x', text));
  assert.equal(address.origin + address.pathname, 'https://github.com/acme/widgets/new/release/1.x');
  assert.deepEqual(
    [...address.searchParams],
    [
      ['filename', POLICY_PATH],
      ['value', text],
    ],
  );
  assert.ok(address.href.length < 8000);
  assert.deepEqual(wizard.parseRepository(' https://github.com/acme/widgets.git '), {
    owner: 'acme',
    name: 'widgets',
  });
  for (const text of ['', 'acme', 'acme/..', 'a/b/c', 'https://evil.example/a/b', '//evil/x', 'a/b?x=1'])
    assert.equal(wizard.parseRepository(text), null, text);
  for (const branch of ['', '../x', 'a b', 'main?x', 'a//b', '#'])
    assert.ok(wizard.badBranch(branch), branch);
  assert.ok(!wizard.badBranch('feature/x_1'));
});

test('the page loads nothing from elsewhere, runs nothing inline and works from a strict policy', () => {
  assert.match(
    html,
    /default-src 'none'; img-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'/,
  );
  const loaded = [...html.matchAll(/<(?:script|link|img|iframe)[^>]*?(?:src|href)="([^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual([...new Set(loaded)].sort(), ['app.js', 'icon.svg', 'policy.js', 'style.css']);
  assert.doesNotMatch(page('icon.svg'), /<script|<foreignObject|href|url\(|\son\w+=/);
  assert.doesNotMatch(html, /\son\w+=|\sstyle=|<style|<script(?![^>]*src=)/);
  assert.doesNotMatch(page('style.css'), /url\(|@import/);
  for (const file of ['app.js', 'policy.js'])
    assert.doesNotMatch(
      page(file),
      /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|innerHTML|\beval\(|localStorage|cookie/,
    );
});

test('every field has a label, every reference exists, and the script finds what it looks for', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const [, list] of html.matchAll(/aria-(?:describedby|labelledby)="([^"]+)"/g))
    for (const id of list!.split(' ')) assert.ok(ids.includes(id), id);
  for (const [field] of html.matchAll(/<(?:input|textarea)[^>]*>/g)) {
    if (/type="(?:radio|checkbox)"/.test(field)) {
      const before = html.slice(0, html.indexOf(field));
      assert.match(before, /<label class="choice"[^>]*>$/, `${field} stands in its label`);
      continue;
    }
    const id = /id="([^"]+)"/.exec(field)![1]!;
    assert.ok(html.includes(`<label for="${id}">`), `${id} has no label`);
    assert.ok(html.includes(`id="${id}-problem"`), `${id} cannot show a problem`);
  }
  for (const [, id] of page('app.js').matchAll(/(?:byId|typed)\('([^']+)'\)/g))
    assert.ok(ids.includes(id!), id);
  for (const [, name] of page('app.js').matchAll(/chosen\('([^']+)'\)/g))
    assert.ok(html.includes(`name="${name}"`), name);
  assert.equal([...html.matchAll(/<h1/g)].length, 1);
});

test('the choices and notices on the page match the format and the command', () => {
  const values = (name: string) =>
    [...html.matchAll(new RegExp(`name="${name}" value="([^"]+)"`, 'g'))].map((match) => match[1]!);
  assert.deepEqual(values('profile'), [
    ...TEST_PROFILES.filter((name) => name !== 'docs-only' && name !== 'custom'),
    'docs-only',
  ]);
  assert.equal(html.split(DEFAULT_CHECK_LABEL).length, 3, 'in the question and in the reminder');
  assert.equal(html.split(DEFAULT_PLAN_LABEL).length, 2, 'in the reminder');
  // The same questions, with the same words, in the same order.
  for (const [prefix, choices] of [
    ['want', WANTS],
    ['type', TYPES],
  ] as const)
    assert.deepEqual(
      [...html.matchAll(new RegExp(`type="checkbox" id="${prefix}-([a-z]+)"`, 'g'))].map((match) => match[1]),
      choices.map(({ value }) => value),
    );
  assert.doesNotMatch(html, /id="want-\w+" checked/, 'nothing is chosen for the person');
  for (const { label } of SHORT)
    assert.ok(html.indexOf(`>${label}</button>`) < html.indexOf(`<legend>${ASK.wants}</legend>`), label);
  for (const [name, choices] of [
    ['pull_requests', WHICH],
    ['amount', AMOUNTS],
    ['submission', SUBMISSIONS],
  ] as const)
    assert.deepEqual(
      values(name),
      choices.map(({ value }) => value),
    );
  assert.deepEqual(values('tested_by'), Object.keys(TESTED_BY));
  for (const [name, choices] of [
    ['last_look', LAST_LOOKS],
    ['security', SECURITY_REVIEWS],
  ] as const) {
    assert.deepEqual(
      values(`whose_${name}`),
      choices.map(({ value }) => value),
    );
    const question = html.slice(html.indexOf(`<legend>${ASK[name]}</legend>`));
    const end = question.indexOf('</fieldset>');
    const said = question
      .slice(0, end)
      .replaceAll(/<[^>]*>/g, ' ')
      .replaceAll(/\s+/g, ' ');
    for (const { label, hint = '' } of choices) assert.ok(said.includes(`${label} ${hint}`), label);
    assert.equal(said.includes(SECURITY_PRICE), name === 'security');
    assert.equal(said.includes(ABOUT_LAST_LOOK), name === 'last_look');
  }
  const asked = [ASK.wants, ASK.types, ASK.checks, ASK.tested_by, ASK.tests, ASK.submission, ASK.amount];
  const places = asked.map((text) => html.indexOf(`<legend>${text}</legend>`));
  assert.ok(places[0]! > 0);
  assert.deepEqual(
    places,
    places.toSorted((a, b) => a - b),
  );
  const shown = html.replaceAll(/<[^>]*>/g, ' ').replaceAll(/\s+/g, ' ');
  for (const text of [
    ...[...asked, ...Object.values(TESTED_BY), BY_PROJECT_PRICE],
    ...[...SHORT, ...WANTS, ...TYPES, ...WHICH, ...AMOUNTS, ...SUBMISSIONS].flatMap(
      ({ label, hint = '' }) => [label, hint],
    ),
    GITHUB_WORDS.join(' '),
  ])
    assert.ok(shown.includes(text), text);
  assert.ok(html.includes(CONDITION_NOTICE.join(' ')));
  assert.match(html, /GitHub does not document that a link can fill in the content/);
});

test('text is readable in the light and the dark theme', () => {
  const css = page('style.css');
  const themes = ['light', 'dark'].map((_, index) => {
    const colour = (name: string): string =>
      new RegExp(`--${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`).exec(css)![index + 1]!;
    return colour;
  });
  const light = (hex: string): number => {
    const [r, g, b] = [1, 3, 5]
      .map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string): number => {
    const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
    return (high! + 0.05) / (low! + 0.05);
  };
  for (const colour of themes) {
    for (const [text, ground] of [
      ['ink', 'page'],
      ['ink', 'panel'],
      ['ink', 'changed'],
      ['quiet', 'page'],
      ['quiet', 'panel'],
      ['quiet', 'changed'],
      ['accent', 'page'],
      ['on-accent', 'accent'],
      ['problem', 'page'],
    ] as const)
      assert.ok(contrast(colour(text), colour(ground)) >= 4.5, `${text} on ${ground}`);
    assert.ok(contrast(colour('line'), colour('page')) >= 3, 'borders of fields');
  }
});

/** Just enough of a page to run the real scripts: elements with their attributes, and radio groups. */
class FakeElement {
  hidden: boolean;
  checked: boolean;
  value: string;
  textContent = '';
  className = '';
  href = '';
  readonly id: string;
  readonly dataset: { for: string };
  readonly attributes: Record<string, string> = {};
  readonly listeners = new Map<string, (event: object) => unknown>();
  children: FakeElement[] = [];
  readonly classList = {
    add: (name: string): void => {
      this.className = `${this.className} ${name}`.trim();
    },
  };
  constructor(tag = '') {
    const attribute = (name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
    this.id = attribute('id');
    this.dataset = { for: attribute('data-for') };
    this.value = attribute('value');
    this.className = attribute('class');
    this.hidden = /\shidden[\s>]/.test(tag);
    this.checked = /\schecked[\s>]/.test(tag);
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  addEventListener(name: string, listener: (event: object) => unknown): void {
    this.listeners.set(name, listener);
  }
  replaceChildren(...children: FakeElement[]): void {
    this.children = children;
  }
  get text(): string {
    return this.children.map((child) => child.textContent).join('');
  }
}

function openPage() {
  const elements = [...html.matchAll(/<[a-z][^>]*\s(?:id|class|data-for)="[^>]*>/g)].map(
    ([tag]) => new FakeElement(tag),
  );
  const byId = (id: string): FakeElement => {
    const found = elements.find((element) => element.id === id);
    assert.ok(found, `the script looks for #${id}`);
    return found;
  };
  const radios: Record<string, { value: string }> = {};
  for (const [tag, name, value] of html.matchAll(/<input type="radio" name="([^"]+)" value="([^"]+)"[^>]*>/g))
    if (tag.includes(' checked')) radios[name!] = { value: value! };
  const withClass = (name: string) =>
    elements.filter((element) => element.className.split(' ').includes(name));
  Object.assign(byId('questions'), {
    elements: { namedItem: (name: string) => radios[name] },
    querySelectorAll: () => withClass('problem'),
  });
  const copied: string[] = [];
  const context = createContext({
    document: {
      getElementById: byId,
      createElement: () => new FakeElement(),
      querySelectorAll: (what: string) =>
        what === '[data-for]'
          ? elements.filter(({ dataset }) => dataset.for !== '')
          : withClass('label-name'),
    },
    navigator: { clipboard: { writeText: async (text: string) => copied.push(text) } },
    ...{ URL, URLSearchParams, Blob, setTimeout },
  });
  // In the order of the page, as the plain scripts they are there.
  for (const file of ['policy.js', 'app.js']) runInContext(page(file), context, { filename: file });
  const input = (): unknown => byId('questions').listeners.get('input')!({});
  return {
    byId,
    copied,
    /** Whether a person sees the part of the page that begins with these words. */
    sees: (start: string): boolean => {
      const [tag] = new RegExp(`<[a-z][^>]*data-for="[^>]*>(?=\\s*(?:<[^>]*>)*${start})`).exec(html) ?? [];
      assert.ok(tag, start);
      const words = /data-for="([^"]*)"/.exec(tag)![1];
      return !elements.find(({ dataset }) => dataset.for === words)!.hidden;
    },
    press: (id: string): unknown => byId(id).listeners.get('click')!({}),
    type: (id: string, text: string) => {
      byId(id).value = text;
      byId(id).listeners.get('input')?.({});
      input();
    },
    mark: (id: string, checked = true) => {
      byId(id).checked = checked;
      input();
    },
    choose: (name: string, value: string) => {
      assert.ok(html.includes(`name="${name}" value="${value}"`));
      radios[name] = { value };
      input();
    },
  };
}

test('answering the questions updates the file, the explanation and the link', async () => {
  const { byId, type, choose, mark, copied } = openPage();
  assert.equal(byId('page').hidden, false);
  mark('want-work');
  assert.equal(byId('actions').hidden, false, 'one wish and the recommended answers are enough');
  assert.match(byId('file').text, /max_open_pull_requests: 1$/m);
  type('repository', 'acme/gears');
  type('approvers', '@ada, bob');

  assert.equal(byId('tests-question').hidden, true);
  mark('type-tests');
  mark('type-bugfix');
  assert.deepEqual([byId('tests-question').hidden, byId('kind').hidden], [false, false]);
  assert.equal(byId('amount-question').hidden, true, 'nothing arrives yet');
  choose('submission', 'verified_only');
  assert.equal(byId('amount-question').hidden, false);
  assert.equal(byId('named').hidden, true, 'nobody is named');
  const changed = byId('file').children.filter((line) => line.className.includes('changed'));
  assert.ok(changed.some((line) => line.textContent.includes('mode: verified_only')));

  choose('whose_last_look', 'me');
  type('last_look', 'ada');
  assert.equal(byId('named').hidden, false, 'they have to add the project');
  choose('ask', 'condition');
  assert.equal(byId('condition-details').hidden, false);
  type('per_month', '99');
  assert.match(byId('per_month-problem').textContent, /from 1 to 20/);
  assert.equal(byId('per_month').attributes['aria-invalid'], 'true');
  assert.equal(byId('actions').hidden, true);
  type('per_month', '2');
  assert.equal(byId('per_month-problem').textContent, '');

  const link = new URL(byId('open').href);
  assert.equal(link.pathname, '/acme/gears/new/main');
  const text = link.searchParams.get('value')!;
  assert.equal(text.trimEnd(), byId('file').text.trimEnd());
  const result = await parsePolicy(text);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.policy.tasks.approvers, ['ada', 'bob']);
  // The last thing on the page: where what volunteers finish for this project can be read.
  assert.equal(byId('list').href, 'list.html#acme/gears');
  assert.deepEqual(
    byId('meaning').children.map((item) => item.textContent),
    describePolicy(result.policy),
  );
  await byId('copy').listeners.get('click')!({});
  assert.deepEqual([copied, byId('done').textContent], [[text], 'Copied.']);
});

test('checks of pull requests are off until chosen, and then ask how to test and name the second label', async () => {
  const { byId, choose, mark, sees } = openPage();
  const hidden = () => [byId('tests-question').hidden, byId('no-tests').hidden, !sees('For a check of an')];
  assert.deepEqual(hidden(), [true, false, true]);
  assert.doesNotMatch(byId('file').text, /^checks:/m);

  mark('want-checks');
  assert.deepEqual(hidden(), [false, false, false]);
  assert.match(byId('file').text, /^checks:\n(?: {2}#.*\n)+ {2}eligible_labels: \["ai-check-welcome"\]$/m);
  choose('profile', 'docs-only');
  assert.match(byId('file').text, /test_profile: docs-only/);
  assert.match(
    byId('meaning')
      .children.map((item) => item.textContent)
      .join('\n'),
    /no tests are run\.\n/,
  );

  // Work on tests needs a way to run them, so that answer is taken back when it is no longer offered.
  mark('want-work');
  mark('type-tests');
  assert.deepEqual(hidden(), [false, true, false]);
  assert.match(byId('file').text, /test_profile: node-test/);
  assert.ok((await parsePolicy(byId('file').text)).ok);

  choose('pull_requests', 'outside');
  assert.match(byId('file').text, /pull_requests: outside\n {2}max_per_week: 10$/m);
  mark('want-checks', false);
  assert.doesNotMatch(byId('file').text, /^checks:/m);
  assert.equal(sees('For a check of an'), false);
});

test('whoever leaves the tests to their own project is not asked how they run', async () => {
  const { byId, choose, mark } = openPage();
  mark('want-work');
  assert.equal(byId('who-question').hidden, true, 'documentation needs no tests');
  mark('type-bugfix');
  assert.equal(byId('who-question').hidden, false);
  choose('tested_by', 'project');
  assert.equal(byId('tests-question').hidden, true);
  const text = byId('file').text;
  assert.match(text, /^ {2}require_independent_test_run: false$/m);
  assert.doesNotMatch(text, /test_profile|test_plan/);
  const { ok } = await parsePolicy(text);
  assert.ok(ok);
  const meaning = byId('meaning')
    .children.map((item) => item.textContent)
    .join('\n');
  assert.match(
    meaning,
    /No volunteer runs your tests[\s\S]*waits for your click[\s\S]*three different accounts/,
  );
  choose('tested_by', 'volunteer');
  assert.equal(byId('tests-question').hidden, false);
  assert.match(byId('file').text, /test_profile: node-test/);
});

test('how long the checks wait for volunteers is one further setting, and an empty field is not "right away"', async () => {
  const { byId, choose, mark, type } = openPage();
  const days = () => /own_checks_after_days: (.+)/.exec(byId('file').text)?.[1];
  const meaning = () =>
    byId('meaning')
      .children.map((item) => item.textContent)
      .join('\n');
  mark('want-work');
  assert.equal(days(), undefined, 'the usual answer needs no line');
  assert.match(meaning(), /within 7 days, your own AI may finish the checks\..*says who checked/);
  choose('own_checks', 'never');
  assert.equal(days(), 'never');
  assert.match(meaning(), /Only volunteers check\./);
  choose('own_checks', '0');
  assert.equal(days(), '0');
  assert.equal(byId('days-question').hidden, true);
  choose('own_checks', 'other');
  assert.equal(byId('days-question').hidden, false);
  type('own_days', '2');
  assert.equal(days(), '2');
  assert.ok((await parsePolicy(byId('file').text)).ok);
  type('own_days', '');
  assert.match(byId('own_days-problem').textContent, /from 1 to 13/);
  assert.equal(byId('actions').hidden, true);
});

test('one button for only protecting, and nobody who presses it reads about volunteers', async () => {
  const { byId, press, mark, sees } = openPage();
  assert.match(byId('nothing').textContent, /as soon as you choose something/);
  assert.deepEqual([byId('file').hidden, byId('path').hidden], [true, true]);
  mark('want-work');
  press('protect');
  assert.deepEqual([byId('want-work').checked, byId('want-watch').checked], [false, true]);
  const text = byId('file').text;
  const result = await parsePolicy(text);
  assert.ok(result.ok);
  assert.deepEqual(featuresOf(result.policy), ['watch']);
  assert.doesNotMatch(text, /tasks:|submission:|quality:|label/);
  assert.equal(sees('To switch off the warning'), true);
  for (const start of ['Choose one small issue', 'What kind of work', 'When a pull request arrives'])
    assert.equal(sees(start), false, start);
  assert.equal(byId('nothing').hidden, true);
});

test('one button for only checks of pull requests, and nobody who presses it reads about changes by us', async () => {
  const { byId, press, mark, sees } = openPage();
  mark('want-work');
  press('only-checks');
  const result = await parsePolicy(byId('file').text);
  assert.ok(result.ok);
  assert.deepEqual(featuresOf(result.policy), ['checks']);
  assert.equal(result.policy.checks?.pull_requests, 'labelled');
  assert.equal(sees('For a check of an existing pull request'), true);
  for (const start of ['Two minutes after', 'What kind of work', 'When a pull request arrives'])
    assert.equal(sees(start), false, start);
});

test('only the help with the law needs no file, and work without a kind of work is a mistake', () => {
  const { byId, mark, sees } = openPage();
  mark('want-cra');
  assert.equal(sees('For this help, run'), true);
  assert.equal(byId('nothing').textContent, 'This help needs no file in your project.');
  assert.equal(byId('file').hidden, true);
  mark('want-work');
  assert.match(byId('file').text, /^cra: true$/m);
  mark('type-documentation', false);
  assert.match(byId('type-problem').textContent, /at least one kind of work/);
  assert.equal(byId('actions').hidden, true);
});
