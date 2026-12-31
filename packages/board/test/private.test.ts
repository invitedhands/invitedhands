import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Evidence,
  EvidenceSchema,
  type Finding,
  openCheckReport,
  openPlanReport,
  type Predicate,
} from '@invitedhands/protocol';
import { hand, LARGE, message, PATH, PLANS, review, start } from './planned.ts';
import {
  andQuality,
  DAY,
  decideAgain,
  HOUR,
  MINUTE,
  type Person,
  policyText,
  REPO,
  saysOf,
  serious,
  World,
} from './world.ts';

/** A review of ordinary work comes across a flaw in code that is merged already. */

const SECRET = 'It accepts an empty password.';
const flaw = (over: Partial<Finding> = {}): Finding => ({
  severity: 'high',
  category: 'authorization',
  path: 'src/auth.js',
  line: null,
  summary: SECRET,
  ...over,
});
const OWN = flaw({ path: 'docs/guide.md', category: 'correctness', summary: 'The second line is wrong.' });
const CALLER = flaw({
  severity: 'low',
  category: 'correctness',
  path: 'src/other.js',
  summary: 'The other caller has the old order.',
});
const NOBODY =
  'A reviewer has a serious objection that names no file of this change. It may be about code that is merged already, so only the maintainer can read it.';

const NOTES = '/v1/repos/acme/widgets/private';
const ask = (w: World, by: Person) =>
  w.send<{ notes: { number: number; said: string[] }[] }>(by.key, 'GET', NOTES);
const said = async (w: World, number = 1): Promise<string[][]> => {
  const { status, body } = await ask(w, await w.person('maintainer'));
  assert.equal(status, 200, JSON.stringify(body));
  return body.notes.filter((note) => note.number === number).map((note) => note.said);
};
interface Results {
  about_goals: { goal: number; part: number; at: number }[];
  results: { reason: string | null }[];
}
const results = async (w: World): Promise<Results> =>
  (await w.send<Results>(null, 'GET', '/v1/repos/acme/widgets/results')).body;
const without = (words: string, ...seen: unknown[]): void => {
  for (const one of seen) assert.ok(!JSON.stringify(one).includes(words), JSON.stringify(one));
};
/** Nothing of it is in the bundle, not even inside a signed statement, and a note says that something is missing. */
function published(evidence: Evidence, roles: string[]): void {
  const { attestations, freshness } = evidence;
  assert.deepEqual(attestations.map((item) => item.assigned_role).toSorted(), roles.toSorted());
  for (const { envelope } of attestations)
    without('password', Buffer.from(envelope.payload, 'base64').toString());
  without('password', evidence);
  const { status, detail } = freshness.find(({ id }) => id === 'private_objections')!;
  assert.equal(status, 'note');
  assert.match(detail, /^1 not shown here, .*only the maintainer can read it$/);
}

test('no approval of an ordinary change, and no statement by its author, names a flaw in merged code', async () => {
  const w = await World.create();
  const author = await w.person('author');
  await w.register(author);
  const work = await w.mustClaim(author, ['implementer']);
  const mild = (over: Partial<Finding> = {}) => ({ findings: [flaw({ severity: 'medium', ...over })] });
  const own = await w.submitCandidate(author, work, undefined, mild());
  assert.equal(own.status, 422);
  assert.match(
    message(own.body as never),
    /Your own statement names a flaw in a file that this change does not/,
  );
  assert.equal((await w.submitCandidate(author, work)).status, 200);

  const { correct, secure } = await w.reviewers();
  const reading = await w.mustClaim(correct, ['correctness']);
  const guarding = await w.mustClaim(secure, ['security']);
  for (const [by, on, over, why] of [
    [
      secure,
      guarding,
      mild(),
      /does not touch.*Put it into `for_maintainer`, which only the maintainer reads/,
    ],
    [secure, guarding, mild({ category: 'maintainability', severity: 'low' }), /does not touch/],
    [secure, guarding, mild({ path: null, category: 'other' }), /a flaw without a file/],
    [secure, guarding, { ...mild(), verdict: 'inconclusive' }, /does not touch/],
    [correct, reading, mild(), /does not touch/],
    [correct, reading, mild({ path: null }), /a flaw without a file/],
  ] as const) {
    const { status, body } = await w.submitReview(by, on, over);
    assert.equal(status, 422, JSON.stringify(over));
    assert.match(message(body), why);
  }
  // What a change means for the rest of the project is what this review is for.
  assert.equal((await w.submitReview(correct, reading, { findings: [CALLER] })).status, 200);
  const near = mild({ path: 'docs/guide.md' });
  assert.equal((await w.submitReview(secure, guarding, near)).status, 200);
  assert.equal(w.count('private_notes'), 0);
});

test('of an objection the author reads what is about the change, and the maintainer the rest', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const { secure } = await w.reviewers();
  await w.submitReview(secure, await w.mustClaim(secure, ['security']), {
    verdict: 'fail',
    findings: [flaw(), OWN],
    summary: `Look at the login. ${SECRET}`,
  });
  await w.restOfRound(task);
  const status = await w.status(author, task);
  const { feedback } = await w.mustClaim(author, ['implementer']);
  assert.deepEqual(
    feedback.map(({ summary, path }) => [summary, path]),
    [
      [OWN.summary, 'docs/guide.md'],
      [NOBODY, null],
    ],
  );
  const list = await results(w);
  assert.deepEqual(list.about_goals, [], 'no hint for everybody that there is something');
  without('password', status, feedback, list, w.logs);

  const others = await Promise.all([author, secure, await w.person('stranger')].map((by) => ask(w, by)));
  for (const { status: refused, body } of others) {
    assert.equal(refused, 404);
    without('password', body);
  }
  const expected = [[`high, authorization, src/auth.js: ${SECRET}`]];
  assert.deepEqual(await said(w), expected);
  assert.deepEqual(await said(w), expected, 'and it can be read again');
  w.now += 91 * DAY;
  w.store.cleanup();
  assert.equal((await ask(w, await w.person('maintainer'))).status, 404);
});

interface Note {
  number: number;
  part: number | null;
  objects: boolean;
  at: number;
  read_at: number | null;
  said: string[];
}
const notes = async (w: World, by: Person): Promise<Note[] | null> => {
  const { status, body, headers } = await w.send<{ notes: Note[] }>(by.key, 'GET', NOTES);
  if (status !== 200) assert.equal(status, 404);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('access-control-allow-origin'), null);
  return status === 200 ? body.notes : null;
};

test('a remark next to an approval reaches the maintainer, and nobody else learns that there is one', async () => {
  const w = await World.create();
  const { author, task, digest } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  const remark = flaw({ line: 12 });
  const sent = { for_maintainer: [remark, flaw({ ...OWN, severity: 'low', line: 40 })] };
  const work = await w.mustClaim(secure, ['security']);
  const answer = await w.submitReview(secure, work, {}, sent);
  assert.deepEqual([answer.status, answer.body], [200, { accepted: true, counts: true }]);
  await w.submitReview(tester, await w.mustClaim(tester, ['test_run']));
  assert.equal(w.state(task), 'qualified', 'it stops nothing');

  const at = w.now;
  w.now += HOUR;
  const evidence = await w.send<Evidence>(
    author.key,
    'GET',
    `/v1/evidence/${digest}?repository=acme/widgets`,
  );
  assert.equal(evidence.status, 200);
  const status = await w.status(author, task);
  const mine = await w.send(author.key, 'GET', '/v1/devices/me');
  without('password', evidence.body, status, mine.body, await results(w), w.logs);
  // The name of whoever put the label on stands in every task, among those who may finish the checks.
  const { task: about, ...rest } = evidence.body;
  const { own_checks, ...job } = about;
  assert.deepEqual(own_checks!.people, ['acme', 'maintainer']);
  without('maintainer', rest, job, status, (await results(w)).about_goals);
  for (const by of [author, secure]) assert.equal(await notes(w, by), null);

  const maintainer = await w.person('maintainer');
  const expected = {
    number: 1,
    part: null,
    objects: false,
    at,
    read_at: null,
    said: [
      `high, authorization, src/auth.js:12: ${SECRET}`,
      `low, correctness, docs/guide.md:40: ${OWN.summary}`,
    ],
  };
  const calls = w.github.calls;
  assert.deepEqual(await notes(w, maintainer), [expected]);
  assert.equal(w.github.calls - calls, 2);
  assert.deepEqual(
    await notes(w, maintainer),
    [{ ...expected, read_at: w.now }],
    'an old one can be told from a new one',
  );
  // The reviewer still finds it among their own data.
  assert.match(JSON.stringify((await w.send(secure.key, 'GET', '/v1/devices/me')).body), /password/);
});

test('what the change itself adds has to stand in the review', async () => {
  const w = await World.create();
  const author = await w.person('author');
  await w.register(author);
  const work = await w.mustClaim(author, ['implementer']);
  const long = Array.from({ length: 80 }, (_, index) => `line ${index + 1}`);
  w.github.repo(REPO).files['docs/guide.md'] = long.join('\n');
  const files = [
    // Two lines more at the top, one line changed further down (now line 42), and a new file.
    await buildFileChange('docs/guide.md', long.join('\n'), ['a', 'b', ...long.with(39, 'NEW')].join('\n')),
    await buildFileChange('docs/new.md', null, 'x\n'),
  ];
  const change = await w.changeset('', { files: files.map((file) => file!) });
  assert.equal((await w.submitCandidate(author, work, change)).status, 200);
  const { secure } = await w.reviewers();
  const review = await w.mustClaim(secure, ['security']);
  for (const [path, line] of [
    ['docs/guide.md', 1],
    ['docs/guide.md', 12],
    ['docs/guide.md', 32],
    ['docs/guide.md', 42],
    ['docs/guide.md', 52],
    ['docs/guide.md', null],
    ['docs/new.md', 1],
    ['docs/new.md', null],
  ] as const) {
    const { status, body } = await w.submitReview(
      secure,
      review,
      {},
      { for_maintainer: [flaw({ path, line })] },
    );
    assert.equal(status, 422, `${path}:${line}`);
    assert.match(message(body), /about a place that this change touches. It belongs into the review itself/);
  }
  assert.equal(w.count('private_notes'), 0);
  const old = [13, 31, 53].map((line) => flaw({ path: 'docs/guide.md', line }));
  const nowhere = await w.submitReview(secure, review, {}, { for_maintainer: [flaw({ path: null })] });
  assert.equal(nowhere.status, 422);
  assert.match(message(nowhere.body), /names no file. Name the file that it is about, or object/);
  const mild = flaw({ path: null, severity: 'medium' });
  assert.equal((await w.submitReview(secure, review, {}, { for_maintainer: [...old, mild] })).status, 200);
});

test('whoever takes the name that a project gave up reads nothing about it, and finds an empty place', async () => {
  // A person renames their account. A stranger takes the old name and makes a project that looks the same.
  const taken = async (seen: boolean) => {
    const w = await World.create();
    w.github.repo(REPO).owned_by_person = true;
    const owner = await w.person('acme');
    const { task } = await w.candidate();
    const { secure } = await w.reviewers();
    await w.submitReview(secure, await w.mustClaim(secure, ['security']), {
      verdict: 'fail',
      findings: [flaw(), OWN],
    });
    await w.restOfRound(task);
    assert.equal((await notes(w, owner))!.length, 1, 'control: the owner reads it');
    w.github.numbers.set('acme', 666);
    w.addRepo(REPO, policyText());
    w.github.repo(REPO).owned_by_person = true;
    w.addIssue(1);
    if (seen) {
      w.now += 11 * MINUTE;
      await w.claim(await w.person('zoe'), ['implementer']);
    }
    return { w, task };
  };
  for (const seen of [false, true]) {
    const { w, task } = await taken(seen);
    const stranger = await w.person('acme');
    assert.equal(await notes(w, stranger), null);
    assert.equal(w.count('private_notes'), seen ? 0 : 1);
    assert.equal(w.state(task), seen ? 'cancelled' : 'changes_requested');
  }
});

test('all notes of a project are read with one request, by whoever has a say there today', async () => {
  const w = await World.create({ policy: policyText('tasks: {types: [documentation], max_active: 5}\n') });
  const [maintainer, olga, paul] = await w.people('maintainer', 'olga', 'paul');
  assert.equal(await notes(w, maintainer!), null);
  w.addIssue(2);
  w.issue(2).label_events[0]!.actor = 'olga';
  for (const issue of [1, 2]) {
    await w.candidate(issue);
    const person = await w.person(`reader-${issue}`);
    const work = await w.mustClaim(person, ['security'], { repositories: [REPO] });
    assert.equal(work.task.issue.number, issue);
    if (issue === 1) await w.submitReview(person, work, { verdict: 'fail', findings: [flaw()] });
    else await w.submitReview(person, work, {}, { for_maintainer: [flaw()] });
    w.now += MINUTE;
  }
  w.github.repo(REPO).collaborators = ['maintainer', 'olga', 'paul'];
  for (const by of [maintainer!, olga!])
    assert.deepEqual(
      (await notes(w, by))!.map(({ number, objects }) => [number, objects]),
      [
        [2, false],
        [1, true],
      ],
    );
  assert.equal(await notes(w, paul!), null, 'has rights, and approved nothing');
  assert.deepEqual((await results(w)).about_goals, []);
  // Neither the people who stopped it for a week nor the operator can hide a hole from whoever has to close it.
  for (const [n, by] of (await w.experienced('rosa', 'saul')).entries()) {
    w.addIssue(3 + n);
    const { lease } = await w.mustClaim(by, ['implementer'], { repositories: [REPO], issue: 3 + n });
    const why = { fence: lease.fence, reason: 'suspicious_project' };
    assert.equal((await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, why)).status, 200);
  }
  assert.equal((await w.send(null, 'GET', '/v1/repos/acme/widgets/results')).status, 403, 'control');
  assert.equal((await notes(w, maintainer!))!.length, 2);
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  assert.equal((await notes(w, maintainer!))!.length, 2);
  assert.equal(await notes(w, paul!), null);
});

test('of more notes than fit the oldest unread ones come first, and only what was shown counts as read', async () => {
  const w = await World.create();
  const maintainer = await w.person('maintainer');
  await w.register(maintainer);
  // Three computers at every moment, so that a time says nothing about which of them were shown.
  for (let n = 0; n < 230; n++)
    w.driver.exec(
      `INSERT INTO private_notes (repo, goal, at, device_id, part, objects, said) VALUES (?, 1, ?, ?, 1, 0, ?)`,
      'acme/widgets',
      w.now + Math.floor(n / 3),
      `device-${n % 3}`,
      JSON.stringify([`note ${n}`]),
    );
  w.now += HOUR;
  const page = async () => {
    const { body } = await w.send<{ notes: Note[]; more: number }>(maintainer.key, 'GET', NOTES);
    assert.deepEqual(
      body.notes.map(({ at }) => at),
      body.notes.map(({ at }) => at).sort((a, b) => b - a),
      'the newest of them on top',
    );
    return { more: body.more, notes: body.notes.map((note) => note.said[0]!), all: body.notes };
  };
  const seen: string[] = [];
  for (const [fresh, more] of [
    [100, 130],
    [100, 30],
    [30, 0],
  ]) {
    const { all, ...shown } = await page();
    assert.equal(all.length, 100);
    assert.equal(shown.more, more);
    const unread = all.filter((note) => note.read_at === null).map((note) => note.said[0]!);
    assert.equal(unread.length, fresh);
    seen.push(...unread);
    assert.equal(
      w.driver.exec('SELECT COUNT(*) AS n FROM private_notes WHERE read_at IS NOT NULL')[0]!.n,
      seen.length,
    );
    w.now += MINUTE;
  }
  assert.equal(new Set(seen).size, 230, 'each one was new exactly once');
  assert.ok(seen.indexOf('note 0') < 100 && seen.indexOf('note 229') >= 200);
  const { more, all } = await page();
  assert.deepEqual([more, all.length], [0, 100]);
  assert.match(all[0]!.said[0]!, /^note 22[89]$/, 'after that the newest ones');
});

test('whoever reviews the correctness can say that other code breaks, and hides what is about security', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const { correct } = await w.reviewers();
  const breaks = { ...CALLER, severity: 'high' } as const;
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']), {
    verdict: 'fail',
    findings: [breaks, flaw({ severity: 'medium' })],
  });
  await w.restOfRound(task);
  const { feedback } = await w.mustClaim(author, ['implementer']);
  assert.deepEqual(
    feedback.map(({ summary }) => summary),
    [CALLER.summary, NOBODY.replace('a serious', 'an')],
  );
  assert.deepEqual(await said(w), [[`medium, authorization, src/auth.js: ${SECRET}`]]);
});

test('the reason for a point of the checklist reaches the author when it names nothing but files of the change', async () => {
  const policy = policyText('review_checklist: {security: [Every way in asks for a login]}\n');
  for (const [note, open] of [
    ['docs/guide.md:2 takes any name.', true],
    ['See docs/guide.md:2-3, it takes any name', true],
    ['src/auth.js:12 takes any name.', false],
    ['docs/guide.md:2:14: any name...', true],
    ['docs/guide.md calls src/auth.js, which takes any name', false],
    ['guide.md takes any name', false],
    ['The login takes any name.', false],
  ] as const) {
    const w = await World.create({ policy });
    const { author, task } = await w.candidate();
    const { secure } = await w.reviewers();
    const no: Partial<Predicate> = { verdict: 'fail', checklist: [{ holds: 'no', note }] };
    assert.equal((await w.submitReview(secure, await w.mustClaim(secure, ['security']), no)).status, 200);
    await w.restOfRound(task);
    const { feedback } = await w.mustClaim(author, ['implementer']);
    assert.equal(JSON.stringify(feedback).includes('any name'), open, note);
    if (open) assert.equal(w.count('private_notes'), 0, 'nothing that the maintainer has to look at');
    else assert.deepEqual(await said(w), [[`Point 1 of the checklist does not hold: ${note}`]]);
  }
});

test('the public report about an existing pull request leaves such an objection out, whoever found it', async () => {
  for (const [role, first, category] of [
    ['security', 'correctness', 'authorization'],
    ['correctness', 'security', 'other'],
  ] as const) {
    const w = await World.create({ policy: policyText('checks: {}\n') });
    w.github.repo(REPO).issues.clear();
    await w.addPull(7);
    await w.register(await w.person('founder'));
    const [ann, bob] = (await w.people('ann', 'bob')) as [Person, Person];
    await w.submitReview(ann, await w.mustClaim(ann, [first]));
    const findings = [flaw({ category }), OWN];
    const no: Partial<Predicate> = { verdict: 'fail', findings, summary: 'Look at the login.' };
    const work = await w.mustClaim(bob, [role]);
    assert.equal((await w.submitReview(bob, work, no)).status, 200);
    await w.restOfRound(work.task_id);
    assert.equal((await results(w)).results[0]!.reason, 'an objection that only the maintainer can read');

    const { status, body } = await w.send(null, 'GET', `/v1/checks/acme/widgets/7/${'e'.repeat(40)}`);
    assert.equal(status, 200);
    const evidence = EvidenceSchema.parse(body);
    const report = await openCheckReport(evidence.certificate, w.keys.board.publicKey);
    assert.equal(report!.result, 'objections');
    published(evidence, [first, 'test_run']);
    const again = await decideAgain(body);
    assert.deepEqual([again.decision, again.checks], [evidence.gate.decision, evidence.gate.checks]);

    // A signed statement is left out as a whole, so here the maintainer gets the whole.
    assert.deepEqual(await said(w, 7), [
      [
        `high, ${category}, src/auth.js: ${SECRET}`,
        `high, correctness, docs/guide.md: ${OWN.summary}`,
        'Look at the login.',
      ],
    ]);
  }
});

test('a plan may name files of the project, and a hole in one of them is for the maintainer', async () => {
  const w = await start();
  const [paula, quinn] = (await w.people('paula', 'quinn')) as [Person, Person];
  const missing = flaw({ category: 'scope', path: 'docs/index.md', summary: 'Nobody updates the index.' });
  const vague = flaw({ path: null, category: 'other', summary: 'The second part is too large.' });
  const open: Partial<Predicate> = { verdict: 'fail', findings: [missing, vague] };
  for (const index of [0, 1, 2]) {
    // Whoever got two versions back lets others go first.
    const writer = index === 2 ? quinn : paula;
    const work = await w.mustClaim(writer, ['implementer'], PLANS);
    if (index === 1) assert.match(JSON.stringify(work.feedback), /updates the index.*is too large/);
    if (index === 2) without('password', work.feedback);
    await hand(w, writer, work, `Goal ${index}.`);
    await review(w, 'rhea', 'correctness');
    const hidden: Partial<Predicate> = { verdict: 'fail', findings: [flaw(), missing] };
    await review(w, `silas-${index}`, 'security', index === 0 ? open : hidden);
  }
  const { body } = await w.send<{ evidence: Evidence }>(null, 'GET', `${PATH}/${LARGE}`);
  const report = await openPlanReport(body.evidence.certificate, w.keys.board.publicKey);
  assert.deepEqual([report!.result, report!.read_by.toSorted()], ['objections', ['rhea', 'silas-2']]);
  published(body.evidence, ['implementer', 'correctness']);
  assert.equal((await said(w, LARGE)).length, 2, 'the first objection was only about the plan');
});

test('a flaw that a review of a plan names without a file is for the maintainer', async () => {
  const w = await start();
  const paula = await w.person('paula');
  await hand(w, paula, await w.mustClaim(paula, ['implementer'], PLANS));
  const silas = await w.person('silas');
  const work = await w.mustClaim(silas, ['security']);
  const say = (over: object) =>
    w.submitReview(silas, work, { findings: [flaw({ path: null, severity: 'medium', ...over })] });
  assert.equal((await say({})).status, 422);
  assert.equal((await say({ category: 'injection', summary: 'Anybody can run code here.' })).status, 422);
  // Not about security: everybody who reads the plan has to know.
  assert.equal((await say({ category: 'scope', summary: 'src/index.js is in no part.' })).status, 200);

  const other = await start();
  const petra = await other.person('petra');
  await hand(other, petra, await other.mustClaim(petra, ['implementer'], PLANS));
  await review(other, 'sina', 'security', { verdict: 'fail', findings: [flaw({ path: null })] });
  await review(other, 'rhea', 'correctness');
  const next = await other.mustClaim(petra, ['implementer'], PLANS);
  without('password', next.feedback);
  assert.match(JSON.stringify(next.feedback), /only the maintainer can read it/);
});

test('whoever rejects something and tells only the maintainer why leaves the others a sentence', async () => {
  // The author of an ordinary change.
  const w = await World.create();
  const { author, task } = await w.candidate();
  const { secure } = await w.reviewers();
  const no: Partial<Predicate> = { verdict: 'fail', findings: [], summary: 'I do not accept this.' };
  const why = { for_maintainer: [flaw()] };
  await w.submitReview(secure, await w.mustClaim(secure, ['security']), no, why);
  await w.restOfRound(task);
  const { feedback } = await w.mustClaim(author, ['implementer']);
  assert.match(JSON.stringify(feedback), /A reviewer has an objection that names no file of this change/);
  without('password', feedback);
  const [note] = (await notes(w, await w.person('maintainer')))!;
  assert.deepEqual([note!.objects, note!.said], [true, [`high, authorization, src/auth.js: ${SECRET}`]]);

  // Everybody, in a public report.
  const other = await World.create({ policy: policyText('checks: {}\n') });
  other.github.repo(REPO).issues.clear();
  await other.addPull(7);
  await other.register(await other.person('founder'));
  const silas = await other.person('silas');
  const work = await other.mustClaim(silas, ['security']);
  await other.submitReview(silas, work, no, why);
  await other.restOfRound(work.task_id);
  assert.equal((await results(other)).results[0]!.reason, 'an objection that only the maintainer can read');
  const { body } = await other.send(null, 'GET', `/v1/checks/acme/widgets/7/${'e'.repeat(40)}`);
  published(EvidenceSchema.parse(body), ['correctness', 'test_run']);
  const [whole] = (await notes(other, await other.person('maintainer')))!;
  assert.deepEqual(whole!.said, [
    'rejected the change',
    'I do not accept this.',
    `high, authorization, src/auth.js: ${SECRET}`,
  ]);
});

test('a reason of its own stays in the statement, and a remark next to it is only a remark', async () => {
  const w = await World.create();
  const { author, task } = await w.candidate();
  const { correct } = await w.reviewers();
  const no: Partial<Predicate> = { verdict: 'fail', findings: [OWN] };
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']), no, {
    for_maintainer: [flaw()],
  });
  await w.restOfRound(task);
  const { feedback } = await w.mustClaim(author, ['implementer']);
  assert.deepEqual(
    feedback.map(({ summary }) => summary),
    [OWN.summary],
  );
  assert.equal((await notes(w, await w.person('maintainer')))![0]!.objects, false);
});

test('what a review of a later version says about merged code reaches the maintainer and nobody else', async () => {
  const w = await World.create({ policy: andQuality(policyText(), 'suggest_restart_after: 1') });
  const { task } = await w.candidate();
  await w.sendBack(task, serious('Line 2 sends the token.'), { role: 'security' });
  await w.nextVersion(await w.person('ben'), 'Second');
  const finn = await w.person('finn');
  const work = await w.mustClaim(finn, ['security']);
  const HOLE = `src/auth.js has the same. ${SECRET}`;
  const notes = (state: 'solved' | 'not_solved') =>
    saysOf(work, state).map((one) => ({ ...one, note: HOLE }));
  const approval = await w.submitReview(finn, work, { earlier: notes('solved') });
  assert.equal(approval.status, 422);
  assert.match(message(approval.body as never), /names a file that this change does not touch/);
  const over: Partial<Predicate> = {
    ...serious('Line 2 still sends it.'),
    earlier: notes('not_solved'),
    next_step: { step: 'start_over', why: null, reason: HOLE },
  };
  assert.equal((await w.submitReview(finn, work, over)).status, 200);
  await w.restOfRound(task);
  const next = await w.mustClaim(await w.person('cleo'), ['implementer']);
  without('password', next, await results(w));
  assert.match(
    JSON.stringify(next.feedback),
    /Not solved yet: The maintainer knows why\. Line 2 sends the token\./,
  );
  const [told] = await said(w);
  assert.deepEqual(told, [`About problem 1 from before: ${HOLE}`, `How to go on: ${HOLE}`]);
});
