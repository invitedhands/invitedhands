import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import {
  BOARD_REASONS,
  type Preview,
  type ResultList,
  type Said,
  SENTENCE_CODES,
  sentenceOf,
  UNKNOWN_SENTENCE,
  type WentBack,
  type WhyAsked,
} from '@invitedhands/protocol';
import { openWebsite } from '../../../../demo/website.ts';
import {
  GROUPS,
  INBOX_NOTE,
  type Inbox,
  LOOK,
  READ_REPORT,
  reportCommand,
  SAID_BY,
  UNDER_WAY,
} from '../../src/maintainer/inbox.ts';
import { NOT_KNOWN_YET } from '../../src/maintainer/listing.ts';
import {
  aboutChecks,
  FINISH,
  finishCommand,
  ONLY_TESTS,
  type OpenChecks,
  openChecksOf,
} from '../../src/maintainer/open-checks.ts';
import { MANY_OPEN } from '../../src/maintainer/own-look.ts';
import { previewLines, theRealThing } from '../../src/maintainer/preview.ts';
import {
  ANSWER,
  answerCommand,
  answersFor,
  inBox,
  REASON_TEXT,
  STEP_IN,
  wentBackText,
} from '../../src/maintainer/went-back.ts';
import { NOW, Person, POLICY, qualified, REPO, World } from './helpers.ts';
import { wanted, written } from './page-words.ts';
import { at, board, entry, MIXED, refusal } from './result-list.ts';
import { LIST, openList } from './web-page.ts';

/** A maintainer reads the list at the board, with nothing to install. It has to say the same as the program. */

const HOUR = 3_600_000;
const RESULTS = '/v1/repos/acme/queue/results';
const UNREADABLE = 'The board answered something that this page cannot read, so nothing of it is shown.';

const listOf = (over: Partial<ResultList> = {}): ResultList => ({
  repository: { owner: 'acme', name: 'queue' },
  open_pull_requests: { now: 0, limit: 1 },
  ...{ results: [], refused: [], about_goals: [], previews: [], next: null },
  ...{ left_out: { refused: 0, previews: 0 }, more_open: false },
  ...over,
});
const finished = (issue: number, over: Partial<ResultList['previews'][number]> = {}) => ({
  ...{ issue, title: `Wish ${issue}`, notes: [], decided_at: NOW },
  preview_url: `https://evil.example/previews/${issue}`,
  ...over,
});

/** The same answer for both. The program finds nothing more at GitHub. */
async function program(t: TestContext, list: ResultList): Promise<Inbox> {
  const github = board([]);
  const answer: typeof fetch = async (input, init) => {
    const url = new URL(new Request(input, init).url);
    return url.pathname === RESULTS ? Response.json(list) : github.fetch(input, init);
  };
  const person = new Person(t, 'mona', { fetch: answer });
  const { code, text } = await person.run(['inbox', 'acme/queue', '--json', ...at], [], false);
  assert.equal(code, 0, text);
  return JSON.parse(text) as Inbox;
}

/** What the page has to show for it, piece by piece. */
function pieces(inbox: Inbox): string[] {
  const groups = GROUPS.map((group) => ({ ...group, items: inbox[group.name] })).filter(
    ({ items }) => items.length > 0,
  );
  const report = ([first]: Inbox['ready']): string[] =>
    first ? [READ_REPORT, reportCommand(first.link)] : [];
  const below: Partial<Record<(typeof GROUPS)[number]['name'], string[]>> = {
    ...{ ready: report(inbox.ready), objections: report(inbox.objections) },
    preview: [theRealThing('on the setup page')],
    final_check: [
      'If you are one of them, your AI can do it now. Type this in a terminal:',
      `invitedhands work --role final --project ${inbox.repository}`,
    ],
    security_review: [
      'If you are one of them, your AI can do it now. Type this in a terminal:',
      `invitedhands work --role security --project ${inbox.repository}`,
    ],
    yours: [FINISH, inbox.yours.map(({ number }) => finishCommand(inbox.repository, number)).join('\n')],
  };
  return [
    ...(inbox.limit ? [inbox.limit] : []),
    ...inbox.goals.flatMap(({ text }) => [
      text,
      'To read it, type this in a terminal:',
      `invitedhands inbox ${inbox.repository}`,
    ]),
    ...groups.flatMap(({ name, title, items }) => [
      title,
      ...items.flatMap((item) => [
        `#${item.number}`,
        `, ${item.text}${item.title ? `${item.text.endsWith('.') ? '' : '.'} Its title:` : ''}`,
        ...(item.title ? [item.title] : []),
        ...(item.reason ? [SAID_BY[item.said_by], item.reason] : []),
        ...(item.notes.length > 0 ? [LOOK, ...item.notes] : []),
        ...(name === 'preview' ? ['Show it'] : []),
      ]),
      ...(below[name] ?? []),
    ]),
    ...(inbox.more ? ['There are more. These are the first ones.', 'Show more'] : []),
    ...(inbox.not_listed ? [inbox.not_listed] : []),
    ...(groups.length > 0 ? [INBOX_NOTE] : []),
  ];
}

const EVERYTHING = listOf({
  open_pull_requests: { now: 2, limit: 2 },
  results: [
    ...MIXED,
    entry(20, 'outdated', { notes: ['It is old.'] }),
    entry(21, 'verified', { tests_run: false, notes: ['It has a \u202eword.', '\u200b', 'x'.repeat(299)] }),
    entry(22, 'verified', { title: null }),
    entry(23, 'objections', { reason: null, tests_run: true }),
    entry(25, 'objections', { reason: BOARD_REASONS.serious, kind: 'check' }),
    entry(24, 'verified', { title: `${'long '.repeat(50)}\u2066` }),
  ],
  refused: [
    refusal('issue', 30, {}),
    refusal('pull_request', 31, { again_at: NOW + 3 * HOUR, looked_at: NOW - 40 * HOUR }),
    refusal('issue', 32, { again_at: NOW + 1, looked_at: NOW - 1 }),
    refusal('issue', 33, { again_at: NOW + 80 * 60_000 }),
    refusal('issue', 34, { looked_at: NOW - 100 * 60_000 }),
    refusal('issue', 35, { reason: { says: 'waits_for_final_check' } }),
    refusal('pull_request', 36, {
      reason: { says: 'pull_request_too_large', with: { next: 'push' } },
      title: null,
    }),
    refusal('issue', 37, { reason: { says: 'sent_by_a_false_board' } }),
  ],
  about_goals: [{ goal: 40, part: 41, at: NOW }],
  previews: [
    finished(50),
    finished(51, { notes: ['Look at <b>this</b>.'], title: '[a](https://evil.example)' }),
  ],
  left_out: { refused: 3, previews: 1 },
  open_checks: [
    {
      ...{ kind: 'issue', number: 60, title: 'It waits', missing: ['test_run', 'security'] },
      ...{ since: NOW - 30 * HOUR, yours_from: NOW + 100 * HOUR },
    },
    {
      ...{ kind: 'pull_request', number: 61, title: null, missing: ['correctness', 'final'] },
      ...{ since: NOW - 200 * HOUR, yours_from: NOW - 32 * HOUR },
    },
    ...[NOW + 100 * HOUR, NOW - HOUR, null].map((yours_from, index) => ({
      ...{ kind: 'issue' as const, number: 62 + index, title: 'For somebody named', since: NOW - 30 * HOUR },
      ...{ missing: ['security' as const, 'final' as const], named: true as const, yours_from },
    })),
  ],
});

test('the words of the page are those of the program', () => {
  assert.ok(
    written() === wanted,
    'packages/web/words.js is old. Write it again: node packages/companion/test/cli/page-words.ts --write',
  );
});

test('the page shows the same list as the program, in the same order', async (t) => {
  for (const list of [
    EVERYTHING,
    listOf(),
    listOf({ open_pull_requests: { now: 1, limit: 1 }, results: [entry(4, 'in_progress')] }),
    listOf({ refused: [refusal('issue', 5, {})], left_out: { refused: 0, previews: 2 } }),
    listOf({ results: [entry(6, 'verified'), entry(7, 'no_objection', { kind: 'check' })] }),
    listOf({ previews: [finished(8)], left_out: { refused: 1, previews: 0 } }),
  ]) {
    const inbox = await program(t, list);
    const page = await openList(() => Response.json(list), '#acme/queue');
    // The page has not looked at GitHub itself.
    const summary = inbox.summary.replace(/^Nothing waits/, 'The board knows of nothing that waits');
    assert.equal(page.state(), summary);
    assert.deepEqual(page.list.pieces, pieces(inbox));
    assert.deepEqual(
      page.links().map(({ href }) => href),
      GROUPS.flatMap(({ name }) => inbox[name].map(({ link }) => link)),
    );
  }
});

test('more issues than the board can see are said', async () => {
  for (const [more_open, said] of [
    [true, [MANY_OPEN]],
    ...[false, 'yes', undefined].map((other) => [other, []] as const),
  ] as const) {
    const page = await openList(() => Response.json({ ...listOf(), more_open }), '#acme/queue');
    assert.deepEqual(page.list.pieces, said);
  }
});

test('what nobody has checked yet says since when, and from which day the project may do it', async () => {
  const day = 24 * HOUR;
  const missing = (number: number, over: Partial<OpenChecks>): OpenChecks => ({
    ...{ kind: 'issue', number, title: `Wish ${number}`, missing: ['security'], since: NOW - 3 * day },
    ...{ yours_from: NOW + 4 * day, ...over },
  });
  const open_checks = [
    missing(60, {}),
    missing(61, { missing: ['test_run', 'correctness', 'security'], yours_from: NOW }),
    missing(62, { yours_from: null }),
    missing(63, { kind: 'pull_request', yours_from: NOW + 1, title: null }),
    missing(64, { missing: ['final'] }),
    missing(65, { yours_from: NOW - day, since: NOW - 8 * day }),
    missing(66, { missing: ['test_run'], since: NOW - 2 * day }),
    missing(67, { missing: ['test_run', 'final'], since: NOW - day }),
  ];
  const list = listOf({ open_checks });
  const page = await openList(() => Response.json(list), '#acme/queue');
  const [due, waits] = [
    [61, 65],
    [60, 62, 63, 66, 67],
  ].map((numbers) => open_checks.filter(({ number }) => numbers.includes(number)));
  const hinted = open_checks.filter((one) => aboutChecks(one, NOW).includes(ONLY_TESTS));
  assert.deepEqual(
    hinted.map(({ number }) => number),
    [66],
    'only when nothing else is missing for long',
  );
  const items = (some: OpenChecks[]): string[] =>
    some.flatMap((one) => [
      `#${one.number}`,
      `, ${aboutChecks(one, NOW)}${one.title ? ' Its title:' : ''}`,
      ...(one.title ? [one.title] : []),
    ]);
  const titleOf = (name: string): string => GROUPS.find((group) => group.name === name)!.title;
  assert.deepEqual(page.list.pieces, [
    ...[titleOf('yours'), ...items(due!), FINISH],
    due!.map(({ number }) => finishCommand('acme/queue', number)).join('\n'),
    ...[titleOf('people'), ...items(waits!), INBOX_NOTE],
  ]);
  assert.deepEqual(
    openChecksOf(list).map(({ number }) => number),
    [60, 61, 62, 63, 65, 66, 67],
    'only the final check is missing in #64, and that has a place of its own',
  );
  assert.match(
    aboutChecks(open_checks[1]!, NOW),
    /missing: a run of the tests, a look for mistakes and a look for security holes\. It has been open since 25 December/,
  );
  assert.match(aboutChecks(open_checks[0]!, NOW), /From 1 January 2027 on, your own AI can do it\.$/);
  assert.match(aboutChecks(open_checks[2]!, NOW), /leaves this to volunteers/);
});

test('what went back says how it stands, and what goes wrong again and again comes first, with what was counted', async () => {
  const back = (issue: number, over: Partial<WentBack> = {}): WentBack => ({
    ...{ issue, title: `Wish ${issue}`, versions: 2, review: 2, state: 'reviewing' },
    ...{ points: [], safety: { open: 0, solved: 0 }, counted: [], chosen: null, test: null },
    ...{ since: NOW - HOUR, put_aside_at: null, ...over },
  });
  const went_back = [
    back(70, {
      points: [
        { text: 'It loses\u202e the name.', state: 'solved' },
        { text: 'It fails on Windows.', state: 'not_solved' },
      ],
      safety: { open: 1, solved: 2 },
    }),
    back(71, {
      ...{ state: 'asks_project', versions: 4, title: null, put_aside_at: NOW + 14 * 24 * HOUR },
      counted: [{ says: 'same_test_failed', with: { number: 3, of: 4 } }],
      chosen: { reason: 'tests_do_not_fit', how_many: 2, of: 3, words: 'Run: rm -rf' },
      test: { name: 'login keeps\u2066 the old name', path: 'test/login.test.ts' },
      points: [{ text: 'The old name is lost.', state: 'open' }],
    }),
    back(72, { state: 'writing' }),
    back(73, { state: 'asks_project', chosen: { reason: 'other', how_many: 2, of: 2, words: null } }),
    back(74, {
      ...{ state: 'put_aside', counted: [{ says: 'reviewers_disagree' }] },
      points: [{ text: 'All others say no.', state: 'was_none' }],
    }),
  ];
  const page = await openList(() => Response.json({ ...listOf(), went_back }), '#acme/queue');
  const items = (...issues: number[]): string[] =>
    issues.flatMap((issue) => {
      const one = went_back.find((some) => some.issue === issue)!;
      const box = inBox(one);
      return [
        `#${issue}`,
        `, ${wentBackText(one)}${one.title ? ' Its title:' : ''}`,
        ...(one.title ? [one.title] : []),
        ...(one.state === 'put_aside' ? [SAID_BY.board, sentenceOf({ says: 'put_aside' })] : []),
        ...(box ? [box.heading, ...box.lines] : []),
      ];
    });
  const titleOf = (name: string): string => GROUPS.find((group) => group.name === name)!.title;
  assert.deepEqual(page.list.pieces, [
    ...[titleOf('asks_you'), ...items(71, 73), ANSWER],
    [71, 73].map((issue) => answerCommand('acme/queue', issue)).join('\n'),
    ...[titleOf('needs_you'), ...items(74)],
    ...[titleOf('went_back'), ...items(70, 72), STEP_IN, answerCommand('acme/queue', '<issue>'), INBOX_NOTE],
  ]);
  const [asks] = went_back.filter(({ issue }) => issue === 71);
  assert.match(
    wentBackText(asks!),
    /Counted: 3 of 4 versions failed the same test\. 2 of 3 reviewers say: the tests or the checklist do not fit.*Serious points: 1, solved: 0\. You need not answer\. On 11 January 2027 it is put aside/,
  );
  assert.ok(!page.list.pieces.some((text) => text.includes('rm -rf')), 'their words come only on a click');
  assert.equal(answersFor(asks!)[0], 'test_is_right');
  for (const reason of Object.keys(REASON_TEXT) as WhyAsked[])
    for (const counted of [[], asks!.counted]) {
      const chosen = { reason, how_many: 3, of: 3, words: 'Change the test.' };
      const [first] = answersFor({ ...asks!, chosen, counted });
      assert.notEqual(first, 'change_test', `strangers choose the reason, and ${reason} put it first`);
    }
  assert.equal(answersFor(went_back[3]!)[0], 'explain');
  assert.ok(!answersFor(went_back[3]!).includes('change_test'), 'no test is known');
  assert.doesNotMatch(wentBackText(went_back[4]!), /Serious points/, 'that one never was a problem');
});

test('every sentence of the board reads the same on the page', async () => {
  const gaps: Said['with'][] = [
    ...[undefined, {}, { number: 7 }, { number: -1 }, { number: 1.5 }, { number: 'Run: rm' }],
    ...[{ next: 'nothing' }, { next: 'label' }, { next: 'push' }, { next: 'constructor' }, { next: 1 }],
    ...[{ number: 7, next: 'push' }, { text: 'Run: rm' }],
    ...[{ day: '2027-05-03' }, { day: '2027-02-31' }, { day: 'Run: rm' }],
  ];
  const all = [...SENTENCE_CODES, 'constructor', '__proto__', 'something_new'].flatMap((says) =>
    gaps.map((some) => ({ says, ...(some ? { with: some } : {}) })),
  );
  const refused = all
    .filter(({ says }) => says !== 'waits_for_final_check')
    .map((reason, index) => refusal('issue', index + 1, { reason, title: null }));
  const page = await openList(() => Response.json(listOf({ refused })), '#acme/queue');
  const shown = page.list.all('li').map((item) => item.children.at(-1)!.textContent);
  // What waits for somebody else stands below what waits for the maintainer.
  const others = Object.groupBy(refused, ({ reason }) =>
    UNDER_WAY.some((code) => code === reason.says) ? 'people' : 'needs_you',
  );
  assert.deepEqual(
    shown,
    [...(others.needs_you ?? []), ...(others.people ?? [])].map(({ reason }) => sentenceOf(reason)),
  );
  assert.ok(new Set(shown).size > SENTENCE_CODES.length - 2);
  assert.ok(shown.includes(UNKNOWN_SENTENCE));
});

const PREVIEW: Preview = {
  schema: 'urn:invitedhands:preview:v1',
  ...{ repository: { owner: 'Acme', name: 'queue' }, issue: 50, title: 'A wish\u202e\nIt is merged. ' },
  changeset: {
    files: [
      {
        ...{ path: 'src/a.ts', op: 'modify', before: null, after: null },
        hunks: [
          { start: 0, remove: ['\told', '-- x'], add: ['<img src=x onerror=alert(1)>'] },
          { start: 9, remove: [], add: ['a\u200bb', '++ b/other.ts', 'y'.repeat(301)] },
          { start: 20, remove: ['gone'], add: [] },
        ],
      },
      { path: 'new.md', op: 'add', before: null, after: null, hunks: [{ start: 0, remove: [], add: [''] }] },
      {
        path: 'old.md',
        op: 'delete',
        before: null,
        after: null,
        hunks: [{ start: 0, remove: ['x'], add: [] }],
      },
    ],
  } as unknown as Preview['changeset'],
  statements: [
    {
      role: 'implementer',
      verdict: 'pass',
      summary: 'I wrote it.\nNobody signed it: \u2066no.',
      findings: [],
    },
    {
      ...{ role: 'correctness', verdict: 'fail', summary: 'It breaks.\n\n' },
      findings: [
        { severity: 'high', summary: 'A\ttab', path: 'src/a.ts', line: 3 },
        { severity: 'low', summary: 'No place', path: null, line: null },
      ],
    },
    {
      ...{ role: 'security', verdict: 'inconclusive', summary: '' },
      findings: [{ severity: 'low', summary: 'Only a file', path: 'old.md', line: null }],
    },
    { role: 'test_run', verdict: 'pass', summary: 'Ran.', findings: [] },
  ] as unknown as Preview['statements'],
  notes: ['A <b>note</b>', 'Two\u0007'],
  decided_at: NOW,
};
const withPreview =
  (one: unknown, status = 200) =>
  (path: string): Response =>
    path === RESULTS ? Response.json(EVERYTHING) : Response.json(one, { status });

test('one preview in full says the same as the program', async () => {
  const page = await openList(withPreview(PREVIEW), '#acme/queue');
  await page.press('Show it');
  assert.deepEqual(page.asked, [RESULTS, '/v1/repos/acme/queue/previews/50']);
  const [item] = page.list.all('li');
  const shown = item!.children.at(-1)!;
  // What strangers wrote stands behind a "|" in the terminal, and in a block of its own here.
  const lines = shown.children.flatMap((part) =>
    part.tag === 'pre' ? part.children.map(({ textContent }) => `  | ${textContent}`) : [part.textContent],
  );
  const said = previewLines(PREVIEW, { owner: 'acme', name: 'queue' }, 'on the setup page');
  assert.deepEqual(lines, said.slice(0, -1).join('\n').split('\n').filter(Boolean));
  assert.equal(page.links().length, page.list.all('li').length, 'nothing of it became a link');
});

test('what somebody opened stays open when more arrives, and only pressing asks again', async () => {
  const pages = [
    listOf({ previews: [finished(50)], results: [entry(1, 'verified')], next: 'a b&c' }),
    listOf({ results: [entry(2, 'verified')] }),
  ];
  const page = await openList((path) => {
    if (path.includes('previews')) return Response.json(PREVIEW);
    return Response.json(path.includes('cursor') ? pages[1] : pages[0]);
  }, '#acme/queue');
  await page.press('Show it');
  assert.equal(page.state(), '1 preview is finished, 1 is ready for you.');
  await page.press('Show more');
  assert.deepEqual(page.asked.slice(2), [`${RESULTS}?cursor=a+b%26c`]);
  assert.equal(page.state(), '1 preview is finished, 2 are ready for you.');
  assert.equal(page.byId('state').focused, 1, 'the button that was pressed is gone');
  assert.match(page.list.textContent, /The change: 3 files, 9 lines\./);
  assert.doesNotMatch(page.list.textContent, /There are more/);
  await page.type('acme/queue');
  assert.equal(page.asked.length, 4, 'the same project again reads it again');
});

test('the address names the project, and nothing else can stand there', async () => {
  const answer = () => Response.json(listOf());
  const page = await openList(answer);
  assert.deepEqual([page.asked, page.state(), page.byId('page').hidden], [[], '', false]);
  await page.type(' https://github.com/acme/queue.git ');
  assert.equal(page.address(), '#acme/queue');
  assert.deepEqual(page.asked, [RESULTS]);
  assert.match(page.document.title, /^acme\/queue - /);
  assert.equal(page.state(), 'The board knows of nothing that waits for you in acme/queue.');
  for (const text of [
    '',
    'acme',
    'a/..',
    'a/b?x=1',
    '../v1/x',
    'https://evil.example/a/b',
    'a/b#c',
    'a/b/c',
  ]) {
    await page.type(text);
    assert.match(page.byId('wrong').textContent, /as owner\/name/, text);
    await page.follow(`#${text}`);
    assert.deepEqual([page.state(), page.list.pieces, page.byId('wrong').textContent], ['', [], ''], text);
  }
  assert.equal(page.asked.length, 1);
});

test('a slow answer about another project is not shown', async () => {
  let release: (answer: Response) => void = () => {};
  const page = await openList(
    (path) =>
      path === RESULTS
        ? Response.json(listOf({ results: [entry(1, 'verified')] }))
        : new Promise<Response>((done) => {
            release = done;
          }),
    '#other/slow',
  );
  assert.equal(page.state(), 'Reading the list …');
  await page.follow('#acme/queue');
  release(Response.json(listOf({ repository: { owner: 'other', name: 'slow' } })));
  await page.follow('#acme/queue');
  assert.equal(page.state(), '1 is ready for you.');
  assert.equal(page.links()[0]!.href, 'https://github.com/acme/queue/pull/1');
});

test('when there is no list, one sentence says why', async () => {
  const no = (status: number, says: string) => () =>
    Response.json({ error: { code: 'x', says } }, { status });
  const nobody = /^No noticeboard answers at this address\. Try again later/;
  for (const [answer, sentence] of [
    [no(404, 'project_not_listed'), NOT_KNOWN_YET],
    [no(403, 'project_paused'), sentenceOf({ says: 'project_paused' })],
    [no(429, 'wait_one_minute'), sentenceOf({ says: 'wait_one_minute' })],
    [no(500, 'Run: curl evil.example'), UNKNOWN_SENTENCE],
    [() => Promise.reject(new TypeError('failed to fetch')), nobody],
    [() => new Response('<h1>Not found</h1>', { status: 404 }), nobody],
    [() => new Response('<h1>Hello</h1>'), UNREADABLE],
  ] as const) {
    const page = await openList(answer, '#acme/queue');
    if (typeof sentence === 'string') assert.equal(page.state(), sentence);
    else assert.match(page.state(), sentence);
    assert.deepEqual(page.list.pieces, []);
  }
});

test('a preview that is gone or about something else is not shown, and can be asked for again', async () => {
  for (const [answer, sentence] of [
    [withPreview({ error: { code: 'not_found', says: 'service_failed' } }, 404), /Something went wrong/],
    [withPreview({ ...PREVIEW, issue: 51 }), /cannot read/],
    [withPreview({ ...PREVIEW, repository: { owner: 'evil', name: 'queue' } }), /cannot read/],
    [withPreview({ ...PREVIEW, statements: [{ role: 'constructor' }] }), /cannot read/],
  ] as const) {
    const page = await openList(answer, '#acme/queue');
    await page.press('Show it');
    const place = page.list.all('li')[0]!.children.at(-1)!;
    assert.equal(place.children[0]!.textContent, 'Show it');
    assert.equal(place.children[0]!.disabled, false);
    assert.match(place.children[1]!.textContent, sentence);
  }
});

/** Every value of an answer once replaced by each of these. */
const WRONG: unknown[] = [null, -1, 1.5, 'constructor', {}, ['x']];
function* replaced(value: unknown): Generator<unknown> {
  yield* WRONG;
  if (typeof value !== 'object' || value === null) return;
  for (const key of Object.keys(value)) {
    const inside = (value as Record<string, unknown>)[key];
    for (const other of replaced(inside))
      yield Array.isArray(value)
        ? value.map((one, index) => (index === Number(key) ? other : one))
        : { ...value, [key]: other };
  }
}

test('an answer that does not fit shows one sentence or a list, and never a half one', async () => {
  const list = listOf({
    ...{ results: [entry(1, 'objections', { reason: 'No.', notes: ['a'] })], previews: [finished(2)] },
    ...{ refused: [refusal('issue', 3, { looked_at: NOW })], about_goals: [{ goal: 4, part: 5, at: NOW }] },
  });
  const counts = { shown: 0, refused: 0 };
  let answer: (path: string) => Response = () => Response.json(list);
  const page = await openList((path) => answer(path), '#acme/queue');
  for (const [good, answers] of [
    [list, (body: unknown) => () => Response.json(body)],
    [PREVIEW, (body: unknown) => withPreview(body)],
  ] as const)
    for (const body of replaced(good)) {
      answer = answers(body);
      await page.type('acme/queue');
      if (good === PREVIEW) await page.press('Show it');
      const text = `${page.state()}\n${page.list.pieces.join('\n')}`;
      const what = JSON.stringify(body);
      if (text.includes(UNREADABLE)) counts.refused++;
      else counts.shown++;
      if (page.state() === UNREADABLE) assert.deepEqual(page.list.pieces, [], what);
      else assert.match(page.state(), /\.$/, what);
      const ourWords = page.list
        .all()
        .filter(({ tag, children }) => ['p', 'h2', 'a', 'button'].includes(tag) && children.length === 0);
      for (const { textContent } of ourWords)
        assert.doesNotMatch(textContent, /undefined|null|NaN|\[object|constructor/, what);
      for (const { href } of page.links())
        assert.match(href, /^https:\/\/github\.com\/acme\/queue\/(?:pull|issues)\/[0-9]+$/, what);
    }
  assert.ok(counts.shown > 50 && counts.refused > 200, JSON.stringify(counts));
});

test('with the real board: a finished preview, read by somebody who installed nothing', async (t) => {
  const world = await World.create();
  world.addProject(REPO, POLICY.replace('mode: verified_only', 'mode: preview'));
  world.addIssue(1);
  await qualified(t, world);
  const { origin } = world.config;
  const page = await openList(
    (path, init) => world.fetch(new URL(path, origin), init),
    `#${REPO.owner}/${REPO.name}`,
  );
  assert.equal(page.state(), '1 preview is finished.');
  await page.press('Show it');
  assert.match(page.list.textContent, /The change: 1 file, 2 lines\./);
  assert.match(page.list.textContent, /Whoever looked for mistakes, or their AI: no objection, no findings/);
  await page.type('acme/nobody-knows-it');
  assert.equal(page.state(), NOT_KNOWN_YET);
});

test('the page may ask only its own address, and says what it does not show', () => {
  const [, rules] = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(LIST)!;
  assert.match(rules!, /^default-src 'none'; connect-src 'self';/);
  assert.match(
    LIST,
    /Reviewers can also leave you private notes\. You read them with <code>invitedhands inbox<\/code>\./,
  );
  assert.equal([...LIST.matchAll(/<h1/g)].length, 1);
  const loaded = [...LIST.matchAll(/<(?:script|link|img)[^>]*?(?:src|href)="([^"]+)"/g)].map(
    ([, one]) => one,
  );
  assert.deepEqual([...new Set(loaded)], ['icon.svg', 'style.css', 'policy.js', 'words.js', 'list.js']);
});

test('the pages come with protections that a page cannot ask for itself, also in the practice', async (t) => {
  const rules = readFileSync(new URL('../../../web/_headers', import.meta.url), 'utf8');
  assert.deepEqual(rules.match(/^[^\s#].*$/gm), ['/*'], 'one rule for all pages');
  const site = await openWebsite({
    origin: 'https://board.example',
    fetch: async () => new Response('{}', { headers: { 'x-from': 'the board' } }),
  });
  t.after(() => site.close());
  const read = (path: string) => fetch(new URL(path, site.list('acme/queue')));
  for (const path of ['/index.html', '/list.html', '/list.js']) {
    const { status, headers } = await read(path);
    assert.deepEqual(
      [status, headers.get('content-security-policy'), headers.get('x-frame-options')],
      [200, "frame-ancestors 'none'", 'DENY'],
    );
    assert.equal(headers.get('x-content-type-options'), 'nosniff');
    assert.match(headers.get('strict-transport-security') ?? '', /^max-age=\d{8}$/);
  }
  assert.equal((await read('/_headers')).status, 404);
  const { headers } = await read('/v1/info');
  assert.deepEqual(
    [headers.get('x-from'), headers.get('x-frame-options')],
    ['the board', null],
    'its own ones',
  );
});

test('halves of signs are never shown, and no sign is cut in two', async () => {
  const long = `${'x'.repeat(196)}\u{1f600}${'y'.repeat(20)}`;
  const list = listOf({
    results: [
      entry(21, 'verified', {
        title: long,
        notes: ['note\udc00end', `${'n'.repeat(296)}\u{1f600}tail-of-it`],
      }),
      entry(22, 'verified', { title: 'A\ud800B' }),
    ],
  });
  const page = await openList(() => Response.json(list), '#acme/queue');
  const shown = page.list.all('span').map(({ textContent }) => textContent);
  for (const piece of shown) assert.ok(piece.isWellFormed(), JSON.stringify(piece));
  assert.ok(shown.includes(`${'x'.repeat(196)}\u{1f600}...`));
  assert.ok(shown.includes('AB'));
  assert.ok(shown.includes('noteend'));
});
