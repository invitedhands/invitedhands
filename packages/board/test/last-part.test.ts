import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UpstreamError } from '@invitedhands/github';
import {
  type Envelope,
  type Finding,
  generateKey,
  openRelease,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Predicate,
  type ResultList,
  type ReviewRole,
  type Work,
} from '@invitedhands/protocol';
import { addPart, asked, LARGE, large, message, named, PATH, POLICY, planned, start } from './planned.ts';
import {
  andQuality,
  type Candidate,
  DAY,
  HEAD,
  HOUR,
  MINUTE,
  type Person,
  REPO,
  World,
  type WorldOptions,
} from './world.ts';

/** Parts of a goal whose split volunteers suggested. The last one covers all of them. */

const quick = (policy: string): string =>
  policy.replace('per_week: 1', 'per_week: 5, max_open_pull_requests: 5');
const MANY = quick(POLICY.replace('[documentation]', '[documentation], max_active: 5'));
const NOTES = '/v1/repos/acme/widgets/private';
const HARMFUL: Partial<Predicate> = {
  verdict: 'fail',
  unread: [],
  findings: [
    {
      severity: 'high',
      category: 'data_exposure',
      path: 'docs/a21.md',
      line: 3,
      summary: 'Together the parts send the token to another server.',
    },
  ],
};

/** A project with a plan of ours for a large issue and these parts of it. */
async function split(parts: number[], policy = MANY, options: Partial<WorldOptions> = {}): Promise<World> {
  const w = await start(policy, options);
  await planned(w);
  for (const number of parts) addPart(w, number);
  return w;
}

/** The codes that the maintainer gets. */
const whyNot = async (w: World): Promise<[number, string][]> =>
  (
    await w.send<{ refused: ResultList['refused'] }>(null, 'GET', '/v1/repos/acme/widgets/results')
  ).body.refused.map(({ number, reason }) => [number, reason.says]);
/** What a volunteer reads. The maintainer reads that one part has to come last. */
const WAITS = /^This issue has to wait until other work is finished/;
const refusal = async (w: World, by: Person, issue: number): Promise<string> => {
  const { work, reasons } = await w.claim(by, ['implementer'], named(issue));
  assert.equal(work, null, `nobody can start ${issue} now`);
  return reasons.join(' ');
};
const begin = (w: World, by: Person, issue: number): Promise<Work> =>
  w.mustClaim(by, ['implementer'], named(issue));
async function giveBack(w: World, by: Person, { lease }: Work, reason?: string): Promise<void> {
  const body = { fence: lease.fence, ...(reason === undefined ? {} : { reason }) };
  assert.equal((await w.send(by.key, 'POST', `/v1/leases/${lease.id}/release`, body)).status, 200);
}

/** The pull request for a part is merged, with these files, and GitHub closes the issue. */
async function finish(w: World, issue: number, pull: number, login: string, files: string[]): Promise<void> {
  const after = Object.fromEntries(files.map((path) => [path, `${path}\n`]));
  await w.addPull(pull, { state: 'merged', author: { login, is_bot: false }, before: {}, after });
  w.github.closeIssue(REPO, issue, [pull]);
}

/** Part 23 is the last one. `ann` and `ben` built the others, and 23 waits for its reviews. */
async function lastPart(policy = MANY): Promise<{ w: World; last: Candidate }> {
  const w = await split([21, 22, 23], policy);
  await finish(w, 21, 101, 'ann', ['docs/a21.md', 'docs/index.md']);
  await finish(w, 22, 102, 'Ben', ['docs/b22.md', 'docs/index.md']);
  return { w, last: await w.candidate(23) };
}
async function mayReview(w: World, by: Person, role: ReviewRole): Promise<Work | null> {
  return (await w.claim(by, [role], { repositories: [REPO] })).work;
}

// ---------------------------------------------------------------- when a part may start

test('a part may start as long as another one is left that can be the last', async () => {
  const w = await split([21, 22, 23]);
  const [ann, ben, cleo] = await w.people('ann', 'ben', 'cleo');
  const first = await begin(w, ann!, 21);
  assert.deepEqual(first.task.part, { goal: LARGE, since: HEAD, last: null });
  await begin(w, ben!, 22);
  assert.match(await refusal(w, cleo!, 23), WAITS);
  // The next claim is asked again, because somebody may have stopped.
  await giveBack(w, ann!, first);
  w.now += 11 * MINUTE;
  assert.equal((await begin(w, cleo!, 23)).task.part!.last, null);
  assert.match(await refusal(w, await w.person('dan'), 21), WAITS);
  // The maintainer reads more. The list of the project is older than its parts, so it is read again first.
  w.now += 11 * MINUTE;
  await w.register(await w.person('eve'));
  assert.deepEqual(await whyNot(w), [[21, 'comes_last']]);
});

test('two people cannot both take one of the last two parts, however close together they ask', async () => {
  const w = await split([21, 22]);
  const [ann, ben] = await w.people('ann', 'ben');
  const answers = await Promise.all([
    w.claim(ann!, ['implementer'], named(21)),
    w.claim(ben!, ['implementer'], named(22)),
  ]);
  assert.equal(answers.filter(({ work }) => work).length, 1);
  assert.match(answers.flatMap(({ reasons }) => reasons).join(), WAITS);
});

test('a part that somebody outside works on is not left to be the last', async () => {
  const w = await split([21, 22, 23]);
  const ann = await w.person('ann');
  w.issue(22).assignees = ['someone'];
  w.issue(23).competing_pull_requests = [{ number: 77, author: 'someone', head: 'fix' }];
  assert.match(await refusal(w, ann, 21), WAITS);
  w.issue(22).assignees = [];
  w.now += 11 * MINUTE;
  assert.equal((await begin(w, ann, 21)).task.part!.last, null);
});

test('a part whose pull request is merged counts as finished, whether its issue is closed or not', async () => {
  const w = await split([21, 22], MANY, { webhook_secret: 'webhook-secret' });
  const first = await w.qualified(21);
  await w.submit(first, 101);
  const cleo = await w.person('cleo');
  assert.match(await refusal(w, cleo, 22), WAITS, 'it waits for the maintainer');
  await finish(w, 21, 101, first.author.login, ['docs/a21.md']);
  // Nothing at GitHub says that this pull request belongs to the issue.
  w.github.closeIssue(REPO, 21, []);
  w.issue(21).state = 'open';
  assert.equal((await w.event(101)).status, 200);
  assert.equal(w.state(first.task), 'merged');
  w.now += 11 * MINUTE;
  assert.deepEqual((await begin(w, cleo, 22)).task.part!.last, { files: ['docs/a21.md'], more: 0 });
});

test('a part whose pull request is still open keeps the last one waiting, also when its issue is closed', async () => {
  const w = await split([21, 22], MANY, { webhook_secret: 'webhook-secret' });
  const first = await w.qualified(21);
  await w.submit(first, 101);
  const cleo = await w.person('cleo');
  // Somebody else's pull request closed the issue, or a click did.
  await finish(w, 21, 99, 'zoe', ['docs/z.md']);
  w.now += 11 * MINUTE;
  assert.match(await refusal(w, cleo, 22), WAITS);
  // GitHub knows of the merge before anybody tells us.
  await finish(w, 21, 101, first.author.login, ['docs/a21.md']);
  w.github.closeIssue(REPO, 21, [99, 101]);
  w.now += 11 * MINUTE;
  assert.deepEqual((await begin(w, cleo, 22)).task.part!.last, {
    files: ['docs/a21.md', 'docs/z.md'],
    more: 0,
  });
});

test('work that was split by hand starts as always, and costs no extra request', async () => {
  const w = await World.create({ policy: MANY });
  w.addIssue(LARGE, { labels: [] });
  addPart(w, 21);
  const ann = await w.person('ann');
  await w.register(ann);
  const before = w.github.calls;
  const { task } = await begin(w, ann, 21);
  assert.equal(task.part, undefined);
  assert.equal(w.github.calls - before, 1);
});

test('a plan is recognised by its parts long after it was deleted, and a second one does not hide the first', async () => {
  const w = await split([]);
  w.now += 100 * DAY;
  w.store.cleanup();
  w.store.cleanup();
  assert.equal((await w.send(null, 'GET', `${PATH}/${LARGE}`)).status, 410);
  w.github.repo(REPO).head = 'c'.repeat(40);
  large(w, LARGE, { label_events: asked(w.now) });
  await planned(w, ['nora', 'omar', 'pia']);
  assert.equal((await w.send(null, 'GET', `${PATH}/${LARGE}`)).status, 200);
  addPart(w, 21);
  const { part } = (await begin(w, await w.person('ann'), 21)).task;
  assert.deepEqual(part, { goal: LARGE, since: HEAD, last: { files: [], more: 0 } });
});

// ---------------------------------------------------------------- what the last part is about

test('the last part names every file that the merged pull requests changed, also one added after our checks', async () => {
  const w = await split([21, 22, 23, 24], MANY, { webhook_secret: 'webhook-secret' });
  const ours = await w.qualified(21);
  assert.deepEqual(ours.work.task.part!.last, null);
  await w.submit(ours, 101);
  // What we checked changed `docs/guide.md` only.
  await finish(w, 21, 101, ours.author.login, ['docs/guide.md', 'src/added-later.ts']);
  await w.event(101);
  await finish(w, 22, 102, 'somebody', ['docs/guide.md', 'docs/b.md']);
  w.github.closeIssue(REPO, 23, []);
  const { task } = await begin(w, await w.person('zoe'), 24);
  assert.deepEqual(task.part, {
    goal: LARGE,
    since: HEAD,
    last: { files: ['docs/b.md', 'docs/guide.md', 'src/added-later.ts'], more: 0 },
  });
});

test('names that do not fit are counted', async () => {
  const w = await split([21, 22]);
  const { wholeFiles } = PLATFORM_LIMITS;
  const names = Array.from({ length: wholeFiles + 3 }, (_, n) => `docs/${String(n).padStart(4, '0')}.md`);
  await finish(w, 21, 100, 'ann', [`docs/${'x'.repeat(240)}.md`]);
  const pulls = [100];
  // The made-up GitHub knows no more files of one pull request.
  for (let from = 0; from < names.length; from += PLATFORM_LIMITS.maxFiles) {
    pulls.push(101 + from);
    await finish(w, 21, 101 + from, 'ann', names.slice(from, from + PLATFORM_LIMITS.maxFiles));
  }
  const more = { state: 'merged', changed_files: 150, after: { 'docs/0000.md': 'x' } } as const;
  await w.addPull(99, more);
  w.github.closeIssue(REPO, 21, [99, ...pulls]);
  const { last } = (await begin(w, await w.person('zoe'), 22)).task.part!;
  assert.deepEqual(last!.files, names.slice(0, wholeFiles));
  assert.equal(last!.more, 4 + 149);
});

test('without GitHub the last part waits, and nothing else in the project does', async () => {
  const w = await split([21, 22]);
  w.addIssue(5);
  await finish(w, 21, 101, 'ann', ['docs/a.md']);
  const zoe = await w.person('zoe');
  const down = () => Promise.reject(new UpstreamError('down'));
  for (const method of ['changedFiles', 'goalParts'] as const) {
    w.now += 11 * MINUTE;
    Object.assign(w.github, { [method]: down });
    assert.match(await refusal(w, zoe, 22), /^GitHub could not be read just now/);
    Reflect.deleteProperty(w.github, method);
  }
  assert.equal(w.count('tasks WHERE part_of IS NOT NULL'), 0);
  assert.equal((await w.mustClaim(zoe, ['implementer'], { repositories: [REPO] })).task.issue.number, 5);
  w.now += 11 * MINUTE;
  const task = (await begin(w, await w.person('yan'), 22)).task;
  assert.deepEqual(task.part!.last, { files: ['docs/a.md'], more: 0 });
});

// ---------------------------------------------------------------- who reviews it

test('nobody who built a part does the security review of the last one, by account', async () => {
  const { w } = await lastPart();
  const [ann, ben, cleo] = await w.people('ann', 'ben', 'cleo');
  const second = await w.person('ann');
  for (const person of [ann!, second, ben!]) assert.equal(await mayReview(w, person, 'security'), null);
  const correct = await mayReview(w, ben!, 'correctness');
  assert.equal(correct!.task.issue.number, 23, 'whether it works is for everybody');
  assert.equal((await mayReview(w, cleo!, 'security'))!.task.issue.number, 23);
});

test('whoever built a part here counts, also when somebody else opened the pull request on GitHub', async () => {
  const w = await split([21, 22], MANY, { webhook_secret: 'webhook-secret' });
  const ours = await w.qualified(21);
  await w.submit(ours, 101);
  await finish(w, 21, 101, 'the-maintainer', ['docs/a.md']);
  await w.event(101);
  await w.candidate(22);
  assert.equal(await mayReview(w, ours.author, 'security'), null);
  const copy = await w.send<{ implemented_tasks: object[] }>(ours.author.key, 'GET', '/v1/devices/me');
  assert.equal(copy.status, 200);
  assert.ok(copy.body.implemented_tasks.length > 0);
  assert.ok(!JSON.stringify(copy.body).includes('built_by'), 'who built the others is not about them');
});

const leave = async (w: World, by: Person): Promise<void> =>
  assert.equal((await w.send(by.key, 'DELETE', '/v1/devices/me')).status, 200);

test('whoever built a part and comes back after leaving still does not review the last one', async () => {
  const w = await split([21, 22], MANY, { webhook_secret: 'webhook-secret' });
  const ours = await w.qualified(21);
  await w.submit(ours, 101);
  await finish(w, 21, 101, 'the-maintainer', ['docs/a.md']);
  await w.event(101);
  await leave(w, ours.author);
  await w.candidate(22);
  assert.equal(await mayReview(w, await w.person(ours.author.login), 'security'), null);
  assert.ok(await mayReview(w, await w.person('cleo'), 'security'), 'control');
});

test('who wrote or read a plan is remembered until its last part is merged, also when they leave', async () => {
  const w = await start(MANY, { webhook_secret: 'webhook-secret' });
  const { paula, rhea, silas } = await planned(w);
  const theirs = rhea.key.deviceId;
  const rows = () => w.driver.exec(`SELECT owner FROM participation WHERE type = 'plan'`).length;
  assert.equal(rows(), 3);
  addPart(w, 21);
  await leave(w, rhea);
  await leave(w, paula);
  assert.equal(rows(), 3);
  const last = await w.candidate(21);
  for (const login of ['rhea', 'Paula']) {
    const again = await w.person(login);
    assert.notEqual(again.key.deviceId, theirs);
    assert.equal(await mayReview(w, again, 'security'), null, login);
  }
  for (const [login, role] of [
    ['cleo', 'correctness'],
    ['dora', 'security'],
    ['eve', 'test_run'],
  ] as const) {
    const person = await w.person(login);
    const work = await w.mustClaim(person, [role], { repositories: [REPO] });
    const { status, body } = await w.submitReview(person, work, role === 'security' ? { unread: [] } : {});
    assert.equal(status, 200, JSON.stringify(body));
  }
  await w.submit(last, 101);
  await finish(w, 21, 101, 'author21', ['docs/a.md']);
  await w.event(101);
  assert.equal(w.state(last.task), 'merged', 'control');
  await leave(w, silas);
  assert.equal(rows(), 2, 'nothing is left to review');
});

test('the pull request says when nobody will ever look at all parts together', async () => {
  const permission = async (outside: (w: World) => Promise<unknown>) => {
    const w = await split([21, 22]);
    const { author, task } = await w.qualified(21);
    await outside(w);
    w.now += 11 * MINUTE;
    const { body } = await w.release<{ authorization: Envelope }>(author, task);
    return (await openRelease(body.authorization, w.keys.board.publicKey, w.now))!;
  };
  const [COMES, NEVER] = [/comes with the last one and has not happened yet/, /Nobody has looked at/];
  // The program of whoever sends it makes the text itself, and can know this only from the field.
  const open = await permission(async () => undefined);
  assert.equal(open.no_part_left, false);
  assert.match(open.body, COMES);
  assert.doesNotMatch(open.body, NEVER);
  for (const outside of [
    (w: World) => finish(w, 22, 102, 'friend', ['src/hidden.ts']),
    async (w: World) => w.github.closeIssue(REPO, 22, []),
    // Somebody outside works on it already, and their pull request does not come to us.
    async (w: World) => w.addIssue(22, { part_of: LARGE, assignees: ['friend'] }),
  ]) {
    const none = await permission(outside);
    assert.equal(none.no_part_left, true);
    assert.doesNotMatch(none.body, COMES);
    assert.match(none.body, NEVER);
  }
});

test('whoever is trusted has the last look at the last part, too, whatever they built', async () => {
  const { w, last } = await lastPart(
    andQuality(
      POLICY.replace('[documentation]', '[documentation], max_active: 5'),
      'trusted_reviewers: [ann]',
    ),
  );
  const [ann, cleo, dan, tim] = await w.people('ann', 'cleo', 'dan', 'tim');
  assert.equal(await mayReview(w, ann!, 'correctness'), null, 'they come last');
  await w.submitReview(cleo!, (await mayReview(w, cleo!, 'correctness'))!);
  await w.submitReview(dan!, (await mayReview(w, dan!, 'security'))!, { unread: [] });
  await w.submitReview(tim!, (await mayReview(w, tim!, 'test_run'))!);
  assert.equal(w.state(last.task), 'independent_review');
  const answer = await w.submitReview(ann!, (await mayReview(w, ann!, 'final'))!);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(w.state(last.task), 'qualified');
});

test('a security review that does not say what it left out is refused, and one that left out too much does not count', async () => {
  const { w, last } = await lastPart();
  const [cleo, dan, eve, tim] = await w.people('cleo', 'dan', 'eve', 'tim');
  const work = (await mayReview(w, cleo!, 'security'))!;
  const refused = await w.submitReview(cleo!, work);
  assert.equal(refused.status, 422);
  assert.match(message(refused.body), /has to name the files that were not read/);
  const lazy = { unread: ['docs/a21.md', 'docs/b22.md'] };
  assert.equal((await w.submitReview(cleo!, work, lazy)).status, 200);
  await w.submitReview(dan!, (await mayReview(w, dan!, 'correctness'))!);
  await w.submitReview(tim!, (await mayReview(w, tim!, 'test_run'))!);
  assert.equal(w.state(last.task), 'independent_review');
  const again = (await mayReview(w, eve!, 'security'))!;
  assert.equal(again.task_id, last.task, 'somebody else gets the seat');
  await w.submitReview(eve!, again, { unread: ['docs/a21.md'] });
  assert.equal(w.state(last.task), 'qualified');
  const { checks } = await w.status(last.author, last.task);
  const note = checks.find(({ id }) => id === 'whole_review')!;
  assert.equal(note.status, 'note');
  assert.match(note.detail, /docs\/a21\.md/);
});

// ---------------------------------------------------------------- an objection to the whole

interface Listed {
  about_goals: { goal: number; part: number; at: number }[];
}
const listed = async (w: World, page = '') =>
  (await w.send<Listed>(null, 'GET', `/v1/repos/acme/widgets/results${page}`)).body.about_goals;
interface Said {
  notes: { number: number; part: number; at: number; said: string[] }[];
}
const mayRead = async (w: World, by: Person): Promise<boolean> =>
  (await w.send(by.key, 'GET', NOTES)).status === 200;
/** What the account reads that put the label for the plan on. */
const said = async (w: World): Promise<string[][]> => {
  const maintainer = await w.person('maintainer');
  const { status, body } = await w.send<Said>(maintainer.key, 'GET', NOTES);
  assert.equal(status, 200);
  return body.notes.filter(({ number }) => number === LARGE).map((note) => note.said);
};
/** Somebody objects to all parts together. */
async function objected(policy = MANY, over: Partial<Predicate> = HARMFUL) {
  const { w, last } = await lastPart(policy);
  const cleo = await w.person('cleo');
  assert.equal((await w.submitReview(cleo, (await mayReview(w, cleo, 'security'))!, over)).status, 200);
  return { w, last, cleo };
}

test('an objection to all parts together reaches the maintainer at once, and stays when the work ends', async () => {
  const { w, last } = await lastPart();
  assert.deepEqual(await listed(w), []);
  const cleo = await w.person('cleo');
  await w.submitReview(cleo, (await mayReview(w, cleo, 'security'))!, HARMFUL);
  const at = w.now;
  const expected = [{ goal: LARGE, part: 23, at }];
  assert.deepEqual(await listed(w), expected, 'and not a word of what it is about');
  assert.deepEqual(await listed(w, '?cursor=0.1.1'), [], 'once, on the first page');
  const found = 'high, data exposure, docs/a21.md:3: Together the parts send the token to another server.';
  const maintainer = await w.person('maintainer');
  const { body, headers } = await w.send<Said>(maintainer.key, 'GET', NOTES);
  assert.deepEqual(body.notes, [
    {
      number: LARGE,
      part: 23,
      objects: true,
      at,
      read_at: null,
      said: [found, 'Corrected the second line.'],
    },
  ]);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('access-control-allow-origin'), null);

  await w.admin({ action: 'revoke_owner', login: last.author.login });
  assert.equal(w.state(last.task), 'cancelled');
  w.now += 60 * DAY;
  w.store.cleanup();
  assert.equal(w.state(last.task), 'undefined');
  assert.deepEqual(await listed(w), expected);
  w.now += 31 * DAY;
  w.store.cleanup();
  assert.deepEqual(await listed(w), []);
});

test('only people with a say in the project read it, and everybody else gets one and the same answer', async () => {
  const { w, last, cleo } = await objected();
  assert.equal((await w.send(null, 'GET', NOTES)).status, 401);
  const refused = [
    await w.send(cleo.key, 'GET', NOTES),
    await w.send(last.author.key, 'GET', NOTES),
    await w.send((await w.person('maintainer')).key, 'GET', '/v1/repos/acme/unknown/private'),
    await w.send(cleo.key, 'GET', '/v1/repos/acme/unknown/private'),
  ];
  for (const { status, body } of refused) {
    assert.equal(status, 404);
    assert.deepEqual(body, refused[0]!.body);
  }
  assert.match(message(refused[0]!.body), /this account.*or this account may not approve work/s);
  await w.admin({ action: 'block_repository', repository: REPO, blocked: true });
  assert.equal(await mayRead(w, cleo), false);
  assert.equal(await mayRead(w, await w.person('maintainer')), true, 'a stop hides nothing from them');
});

test('a name in the policy counts only for the account that has something to do with the project', async () => {
  const { w } = await objected(
    POLICY.replace('[documentation]', '[documentation], max_active: 5, approvers: [Maintainer, Olga, gone]'),
  );
  const [maintainer, olga, paul, gone] = await w.people('maintainer', 'olga', 'paul', 'gone');
  assert.equal(await mayRead(w, maintainer!), true);
  const before = w.github.calls;
  assert.equal(await mayRead(w, olga!), false, 'nothing at GitHub shows that this is still the same account');
  assert.equal(w.github.calls - before, 2);
  w.github.repo(REPO).collaborators = ['olga', 'paul'];
  assert.equal(await mayRead(w, olga!), true);
  assert.equal(await mayRead(w, maintainer!), false, 'is on the list, and has no rights there any more');
  assert.equal(await mayRead(w, paul!), false, 'may change the project, and is not on the list');
  assert.equal(await mayRead(w, gone!), false);
  // Somebody else put the label on before the maintainer listed who may.
  w.issue(LARGE).label_events.push({ label: 'ai-plan-welcome', actor: 'paul', at: w.now });
  assert.equal(await mayRead(w, paul!), false);
});

test('whoever once put the label on reads nothing after they left the project', async () => {
  const { w } = await objected();
  const maintainer = await w.person('maintainer');
  assert.equal(await mayRead(w, maintainer), true);
  w.github.repo(REPO).collaborators = ['olga'];
  assert.equal(await mayRead(w, maintainer), false);
});

test('whoever registers the name of a maintainer again reads nothing', async () => {
  for (const policy of [
    MANY,
    POLICY.replace('[documentation]', '[documentation], max_active: 5, approvers: [maintainer]'),
  ]) {
    const { w } = await objected(policy);
    w.github.repo(REPO).collaborators = ['maintainer'];
    const { key } = await generateKey();
    w.github.numbers.set('maintainer', 9999);
    const enrolment = await w.enrolment('maintainer', key);
    assert.equal((await w.send(key, 'POST', '/v1/devices', enrolment)).status, 200);
    // What the project knows is still the number of the first account.
    w.github.numbers.delete('maintainer');
    assert.equal(await mayRead(w, { login: 'maintainer', key }), false);
  }
});

test('the owner of a personal project reads it whatever the policy says, and another label gives nobody a say', async () => {
  const { w } = await objected();
  const [acme, helper] = await w.people('acme', 'helper');
  w.github.repo(REPO).collaborators.push('helper');
  assert.equal(await mayRead(w, helper!), false, 'has rights, and somebody else put the label on');
  w.issue(LARGE).label_events.push({ label: 'question', actor: 'helper', at: w.now });
  assert.equal(await mayRead(w, helper!), false);
  assert.equal(await mayRead(w, acme!), false, 'an organization is nobody');
  w.github.repo(REPO).owned_by_person = true;
  assert.equal(await mayRead(w, acme!), true);
  w.github.repo(REPO).files[POLICY_PATH] = 'version: 99\n';
  assert.equal(await mayRead(w, acme!), true);
  assert.equal(await mayRead(w, await w.person('maintainer')), false, 'nobody knows whose label counts');
  w.github.outage = 'down';
  assert.equal((await w.send(acme!.key, 'GET', NOTES)).status, 502);
});

test('the author of the last part gets what is about their own files, and otherwise that the maintainer knows', async () => {
  const words = ['one', 'two', 'three', 'four', 'five', 'six'].map((n) => `secret-${n}`);
  const flaw = (path: string | null, summary: string, severity: Finding['severity'] = 'high'): Finding => ({
    severity,
    category: 'injection',
    path,
    line: null,
    summary,
  });
  const checklist = 'review_checklist: {security: [Nothing leaves the server]}\n';
  const { w, last } = await objected(MANY + checklist, {
    verdict: 'fail',
    unread: [],
    summary: words[0]!,
    checklist: [{ holds: 'no', note: `docs/guide.md:2 ${words[1]!}` }],
    findings: [
      flaw('docs/b22.md', words[2]!, 'medium'),
      flaw('docs/a21.md', words[3]!),
      flaw(null, words[4]!, 'critical'),
      flaw('docs/guide.md', 'The second line is still wrong.'),
    ],
  });
  await w.restOfRound(last.task);
  assert.equal(w.state(last.task), 'changes_requested');
  const status = await w.status(last.author, last.task);
  const { feedback } = await w.mustClaim(last.author, ['implementer']);
  const all = 'A reviewer has a serious objection to all parts together, and the maintainer knows.';
  assert.deepEqual(
    feedback.map(({ severity, summary }) => [severity, summary]),
    [
      ['high', 'The second line is still wrong.'],
      ['high', 'Point 1 of the checklist does not hold: the maintainer knows why'],
      ['high', all],
    ],
  );
  for (const seen of [status, feedback, w.logs, w.errors])
    for (const word of words) assert.ok(!JSON.stringify(seen).includes(word), word);
  const [known] = await said(w);
  for (const word of words.slice(0, 5)) assert.ok(known!.join('\n').includes(word), word);
});

test('a serious point of the checklist about the whole is for the maintainer, too', async () => {
  const { w, last } = await objected(`${MANY}review_checklist: {security: [Nothing leaves the server]}\n`, {
    verdict: 'pass',
    unread: [],
    findings: [],
    summary: 'Look at this.',
    checklist: [{ holds: 'no', note: 'it sends the token away' }],
  });
  await w.restOfRound(last.task);
  const { feedback } = await w.mustClaim(last.author, ['implementer']);
  assert.match(feedback[0]!.summary, /Point 1 of the checklist does not hold: the maintainer knows why/);
  assert.deepEqual(await said(w), [
    ['Point 1 of the checklist does not hold: it sends the token away', 'Look at this.'],
  ]);
});

test('an approval of the last part cannot name a flaw in merged code, because it would be public', async () => {
  const { w, last } = await lastPart();
  const [cleo, dan] = await w.people('cleo', 'dan');
  const mild = (path: string): Partial<Predicate> => ({
    findings: [{ severity: 'medium', category: 'injection', path, line: 1, summary: 'It trusts the name.' }],
  });
  const secure = (await mayReview(w, cleo!, 'security'))!;
  const correct = (await mayReview(w, dan!, 'correctness'))!;
  for (const [by, work, over] of [
    [cleo!, secure, { unread: [] }],
    [cleo!, secure, { unread: [], verdict: 'inconclusive' }],
    [dan!, correct, {}],
    [dan!, correct, { findings: [{ ...mild('docs/a21.md').findings![0]!, category: 'maintainability' }] }],
  ] as [Person, Work, Partial<Predicate>][]) {
    const answer = await w.submitReview(by, work, { ...mild('docs/a21.md'), ...over });
    assert.equal(answer.status, 422);
    assert.match(
      message(answer.body),
      /a file that this change does not touch.*`for_maintainer`.*If it has to stop this change, object/s,
    );
  }
  const vague = { ...mild('docs/guide.md').findings![0]!, path: null, line: null };
  for (const [by, work] of [
    [cleo!, secure],
    [dan!, correct],
  ] as const) {
    const answer = await w.submitReview(by, work, { findings: [vague], unread: [] });
    assert.equal(answer.status, 422);
    assert.match(message(answer.body), /a flaw without a file.*name the file of this change that it is in/);
  }
  assert.equal((await w.submitReview(cleo!, secure, { unread: [], ...mild('docs/guide.md') })).status, 200);
  // The others can come across something as well.
  await w.submitReview(dan!, correct, { ...mild('docs/a21.md'), verdict: 'fail' });
  assert.deepEqual(await said(w), [['medium, injection, docs/a21.md:1: It trusts the name.']]);
  await w.restOfRound(last.task);
  const { feedback } = await w.mustClaim(last.author, ['implementer']);
  assert.deepEqual(
    feedback.filter(({ path }) => path !== null).map(({ path }) => path),
    ['docs/guide.md'],
  );
  assert.ok(feedback.some(({ summary }) => summary.startsWith('A reviewer has an objection to all parts')));
});

test('the first objection stays beside a later one until the last part is merged', async () => {
  const w = await split([21, 22], MANY, { webhook_secret: 'webhook-secret' });
  await finish(w, 21, 101, 'ann', ['docs/a21.md', 'docs/b21.md']);
  const last = await w.candidate(22);
  const cleo = await w.person('cleo');
  await w.submitReview(cleo, (await mayReview(w, cleo, 'security'))!, HARMFUL);
  await w.restOfRound(last.task);
  assert.equal(w.state(last.task), 'changes_requested');

  const again = await w.mustClaim(last.author, ['implementer']);
  await w.submitCandidate(last.author, again, await w.changeset('TWO, corrected'));
  w.now += MINUTE;
  const other = await w.person('other');
  const mild: Finding = {
    severity: 'low',
    category: 'other',
    path: null,
    line: null,
    summary: 'I do not like it.',
  };
  const no: Partial<Predicate> = { verdict: 'fail', unread: [], findings: [mild] };
  await w.submitReview(other, (await mayReview(w, other, 'security'))!, no);
  assert.equal((await listed(w)).length, 1, 'one line for each goal');
  const [newest, first] = await said(w);
  assert.deepEqual(newest, [
    'rejected the change',
    'low, other: I do not like it.',
    'Corrected the second line.',
  ]);
  assert.equal(first!.length, 2);

  await w.restOfRound(last.task);
  // Two of these came back, so others go first for a day.
  w.now += DAY + HOUR;
  const third = await w.mustClaim(last.author, ['implementer']);
  await w.submitCandidate(last.author, third, await w.changeset('TWO, corrected again'));
  const people = await w.reviewers();
  const pass = async (by: Person, role: ReviewRole): Promise<void> => {
    await w.submitReview(by, (await mayReview(w, by, role))!, role === 'security' ? { unread: [] } : {});
  };
  await pass(people.correct, 'correctness');
  await pass(people.secure, 'security');
  await pass(people.tester, 'test_run');
  assert.equal(w.state(last.task), 'qualified');
  await w.submit(last, 102);
  assert.equal((await listed(w)).length, 1, 'the maintainer sees both before deciding');
  await finish(w, 22, 102, last.author.login, ['docs/guide.md']);
  await w.event(102);
  assert.equal(w.state(last.task), 'merged');
  assert.deepEqual(await listed(w), []);
});

test('when the reviewer leaves, their words go, and the maintainer still knows that somebody objected', async () => {
  for (const leave of [
    (w: World, _: Person) => w.admin({ action: 'revoke_owner', login: 'cleo' }),
    (w: World, cleo: Person) => w.send(cleo.key, 'DELETE', '/v1/devices/me'),
  ]) {
    const { w } = await lastPart();
    const cleo = await w.person('cleo');
    await w.submitReview(cleo, (await mayReview(w, cleo, 'security'))!, HARMFUL);
    const copy = await w.send<{ private_notes: object[] }>(cleo.key, 'GET', '/v1/devices/me');
    assert.equal(copy.body.private_notes.length, 1);
    await leave(w, cleo);
    const sentence =
      'Somebody who no longer takes part had something to say here. What they wrote is deleted.';
    assert.equal((await listed(w)).length, 1);
    assert.deepEqual(await said(w), [[sentence]]);
  }
});

test('only the last part speaks about the whole goal, and nothing made up does', async () => {
  const { w } = await lastPart();
  const [cleo, dan] = await w.people('cleo', 'dan');
  await w.submitReview(dan!, (await mayReview(w, dan!, 'security'))!, { ...HARMFUL, mode: 'simulated' });
  assert.equal(w.count('private_notes'), 0);
  assert.ok(cleo);

  const x = await split([21, 22]);
  await x.candidate(21);
  const eve = await x.person('eve');
  await x.submitReview(eve, (await mayReview(x, eve, 'security'))!, { ...HARMFUL, unread: undefined });
  assert.equal(x.count('private_notes'), 1);
  assert.deepEqual(await listed(x), [], 'about one part of several');

  const { w: y } = await lastPart();
  const finn = await y.person('finn');
  await y.submitReview(finn, (await mayReview(y, finn, 'correctness'))!, { ...HARMFUL, unread: undefined });
  assert.equal(y.count('private_notes'), 1, 'also about a merged part, whoever found it');
});

// ---------------------------------------------------------------- a plan that is out of date

test('a plan says when its issue has changed since, and GitHub is asked only now and then', async () => {
  const w = await split([]);
  const ask = async () =>
    (await w.send<{ outdated: boolean }>(null, 'GET', `${PATH}/${LARGE}`)).body.outdated;
  assert.equal(await ask(), false);
  w.issue(LARGE).body += '\nAnd the pictures, too.';
  assert.equal(await ask(), false, 'as it was a moment ago');
  w.now += 11 * MINUTE;
  const before = w.github.calls;
  assert.equal(await ask(), true);
  assert.equal(await ask(), true);
  assert.equal(w.github.calls - before, 1);
  w.now += 11 * MINUTE;
  w.github.outage = 'down';
  assert.equal(await ask(), true, 'without GitHub as we last knew');
  w.github.outage = null;
  w.issue(LARGE).body = w.issue(LARGE).body.replace('\nAnd the pictures, too.', '');
  assert.equal(await ask(), false, 'somebody took the words back');
});

test('when nobody can read the whole, the last part ends and the maintainer hears why', async () => {
  const { w, last } = await lastPart();
  const [rita, sam, tom] = await w.people('rita', 'sam', 'tom');
  // Only the security review of the last part is about the whole.
  await giveBack(w, rita!, (await mayReview(w, rita!, 'correctness'))!, 'whole_unreadable');
  assert.equal(w.state(last.task), 'independent_review');
  await giveBack(w, sam!, (await mayReview(w, sam!, 'security'))!, 'whole_unreadable');
  assert.equal(w.state(last.task), 'cancelled');
  assert.equal(await mayReview(w, tom!, 'security'), null);
  await refusal(w, tom!, 23);

  // The list of the project is older than its parts, so it is read again first.
  w.now += 11 * MINUTE;
  await w.register(tom!);
  assert.ok((await whyNot(w)).some(([number, says]) => number === 23 && says === 'too_large_as_a_whole'));
  // It says nothing about the project, so together with this report it does not stop it.
  addPart(w, 24);
  await giveBack(w, tom!, await begin(w, tom!, 24), 'provider_refused');
  assert.equal(w.driver.exec('SELECT blocked FROM repositories')[0]!.blocked, 0);
});
