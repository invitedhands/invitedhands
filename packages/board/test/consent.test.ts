import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeGitHub } from '@invitedhands/github/fake';
import { FakePublicIssues } from '@invitedhands/interop/fake';
import { digestOf, type RepoEntry } from '@invitedhands/protocol';
import { Projects } from '../src/consent.ts';
import {
  DAY,
  HEAD,
  HOUR,
  MINUTE,
  type Person,
  policyText,
  REPO,
  SPONSOR,
  World,
  weeklyPolicy,
} from './world.ts';

/** Rules that a project wrote down for other platforms, and work that is taken there. All files are real formats. */

const message = (body: Record<string, unknown>): string => (body.error as { message: string }).message;
const put = (w: World, path: string, text: string): void => {
  w.github.repo(REPO).files[path] = text;
};
const remove = (w: World, path: string): void => {
  delete w.github.repo(REPO).files[path];
};
const named = { repositories: [REPO], issue: 1 };
const BAN = 'version: 1\nsummary: disallowed\nautonomousAgents: {allowed: false}\n';
const FREE =
  'limits: {max_open_agent_contributions: 9, max_per_contributor_per_week: 9, cooldown_hours: 0}\n';
const HELP = (extra = '', docs = '', limits = FREE): string =>
  `---\nversion: 1\nhelp_docs: {enabled: true, scope: "label:documentation", output: pr${docs}}\n${limits}${extra}---\n\n# For agents\n`;
const QUEUE = 'eliorpom-cmd/antipode';

test('a ban in another format acts like the maintainer at registration, claim, review, gate and release', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  put(w, 'ai-policy.yaml', BAN);
  const registration = await w.send(alice.key, 'POST', '/v1/repositories', REPO);
  assert.equal(registration.status, 422);
  assert.match(
    message(registration.body),
    /^Another file in this project has rules about AI that do not allow this work/,
  );
  remove(w, 'ai-policy.yaml');
  await w.register(alice);
  put(w, 'ai-policy.yaml', BAN);
  assert.match(
    (await w.claim(alice, ['implementer'], named)).reasons.join(),
    /^Another file in this project/,
  );
  remove(w, 'ai-policy.yaml');
  const { task } = await w.candidate();
  const { correct, secure, tester } = await w.reviewers();
  await w.submitReview(correct, await w.mustClaim(correct, ['correctness']));
  await w.submitReview(secure, await w.mustClaim(secure, ['security']));
  const last = await w.mustClaim(tester, ['test_run']);
  put(w, 'ai-policy.yaml', BAN);
  await w.submitReview(tester, last);
  assert.equal(w.state(task), 'cancelled', 'at the gate');

  const x = await World.create();
  const done = await x.qualified();
  put(x, 'ai-policy.yaml', BAN);
  assert.equal((await x.release(done.author, done.task)).status, 409);
  assert.equal(x.state(done.task), 'cancelled', 'at release');
  assert.match(JSON.stringify((await x.status(done.author, done.task)).checks), /ai-policy\.yaml/);
  const y = await World.create();
  const waiting = await y.candidate();
  put(y, 'ai-policy.yaml', BAN);
  assert.equal((await y.claim(await y.person('bob'), ['security'])).work, null);
  assert.equal(y.state(waiting.task), 'cancelled', 'before a review starts');
});

test('a policy file that was not read, or cannot be read, stops the work', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  const read = w.github.read.bind(w.github);
  w.github.read = async (request) => {
    const reading = await read(request);
    if (reading) delete reading.text_files['VOUCHED.td'];
    return reading;
  };
  assert.match((await w.claim(alice, ['implementer'], named)).reasons.join(), /^GitHub could not be read/);
  assert.equal(
    (await w.send(alice.key, 'POST', '/v1/repositories', { owner: 'acme', name: 'Widgets' })).status,
    200,
  );
  w.now += 11 * MINUTE;
  assert.equal((await w.send(alice.key, 'POST', '/v1/repositories', REPO)).status, 502);
  w.github.read = read;
  for (const text of ['\u0000unreadable', 'version: [broken', 'x'.repeat(100_000)]) {
    put(w, '.well-known/ai-policy.yaml', text);
    w.now += HOUR;
    assert.equal((await w.claim(alice, ['implementer'], named)).work, null, text.slice(0, 20));
  }
  remove(w, '.well-known/ai-policy.yaml');
  w.now += HOUR;
  assert.ok((await w.claim(alice, ['implementer'], named)).work);
});

test('the strictest rule wins, and the task carries exactly those rules', async () => {
  const w = await World.create();
  put(w, 'AGENTS-CONTRIBUTING.md', HELP('forbidden_paths: [docs/internal/]\n'));
  const author = await w.person('author');
  await w.register(author);
  const { task, task_id } = await w.mustClaim(author, ['implementer'], named);
  assert.ok(task.policy.changes.protected_paths.some((glob) => glob.startsWith('docs/internal')));
  assert.equal(task.policy_digest, await digestOf(task.policy));
  assert.equal(task.origin.authorization.reference, '.github/ai-contributions.yml');
  assert.equal(task.policy.submission.mode, 'verified_only', 'our own policy file decides about submission');
  put(w, 'AGENTS-CONTRIBUTING.md', HELP('forbidden_paths: [docs/]\n'));
  w.now += 7 * HOUR;
  await w.service.maintain();
  assert.notEqual(w.state(task_id), 'implementing', 'a stricter rule stops work that started before');
});

test('a project with only AGENTS-CONTRIBUTING.md invites others, so nobody works on it here', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  const ours = w.github.repo(REPO).files['.github/ai-contributions.yml']!;
  remove(w, '.github/ai-contributions.yml');
  put(w, 'AGENTS-CONTRIBUTING.md', HELP());
  const registration = await w.send(alice.key, 'POST', '/v1/repositories', REPO);
  assert.equal(registration.status, 422);
  assert.match(message(registration.body), /^This project works with another service/);
  put(w, '.github/ai-contributions.yml', ours);
  w.now += HOUR;
  const { task } = await w.candidate();
  remove(w, '.github/ai-contributions.yml');
  w.now += HOUR;
  const { work, reasons } = await w.claim(alice, ['correctness']);
  assert.equal(work, null, reasons.join());
  assert.equal(w.state(task), 'cancelled', 'work that started before stops as well');
});

test('a vouch list decides who may start and who may submit, without destroying finished work', async () => {
  const w = await World.create();
  put(w, 'VOUCHED.td', 'author1\n-mallory\n');
  const [bob, mallory] = await w.people('bob', 'mallory');
  await w.register(bob!);
  assert.equal((await w.claim(bob!, ['implementer'])).work, null);
  assert.match(
    (await w.claim(bob!, ['implementer'], named)).reasons.join(),
    /this account is not among them/,
  );
  assert.match(
    (await w.claim(mallory!, ['implementer'], named)).reasons.join(),
    /this account is not among them/,
  );
  // Reviewers do not contribute to the project, so its list is not about them.
  const { author, task } = await w.qualified();
  put(w, 'VOUCHED.td', '-author1\n');
  const refused = await w.release(author, task);
  assert.equal(refused.status, 409);
  assert.match(message(refused.body), /this account is not among them.*blocked this account/);
  assert.equal(w.state(task), 'qualified');
  put(w, 'VOUCHED.td', 'author1\n');
  assert.equal((await w.release(author, task)).status, 200);
});

test('a provider rule needs the provider at the claim and in the signed statement', async () => {
  const w = await World.create();
  put(w, 'AGENTS-CONTRIBUTING.md', HELP('providers: {allow: [anthropic]}\n'));
  const author = await w.person('author');
  await w.register(author);
  assert.match(
    (await w.claim(author, ['implementer'], named)).reasons.join(),
    /only from certain assistants/,
  );
  const other = { ...named, provider: 'openai' };
  assert.match(
    (await w.claim(author, ['implementer'], other)).reasons.join(),
    /only from certain assistants/,
  );
  const work = await w.mustClaim(author, ['implementer'], { ...named, provider: 'anthropic' });
  await w.submitCandidate(author, work);
  await review(w);
  assert.equal(w.state(work.task_id), 'qualified');
  // The statement of the test world names no provider, whatever the claim said.
  const refused = await w.release(author, work.task_id);
  assert.match(message(refused.body), /only from certain assistants.*only work made with anthropic/);
  assert.equal(w.state(work.task_id), 'qualified');
});

async function review(w: World): Promise<void> {
  const people = await w.reviewers(`reviewer${w.now}`);
  const seats: [Person, 'correctness' | 'security' | 'test_run'][] = [
    [people.correct, 'correctness'],
    [people.secure, 'security'],
    [people.tester, 'test_run'],
  ];
  for (const [person, role] of seats) await w.submitReview(person, await w.mustClaim(person, [role]));
}

test('a limit per person counts the pull requests this person opened in this project', async () => {
  const w = await World.create({ policy: weeklyPolicy().replace('per_week: 1', 'per_week: 5') });
  put(w, 'AGENTS-CONTRIBUTING.md', HELP('', '', FREE.replace('per_week: 9', 'per_week: 1')));
  for (const n of [2, 3]) w.addIssue(n);
  const { author, task } = await w.qualified();
  const { authorization } = (await w.release<{ authorization: { payload: string } }>(author, task)).body;
  const second = { repositories: [REPO], issue: 2 };
  assert.match(
    (await w.claim(author, ['implementer'], second)).reasons.join(),
    /only so much work from one person/,
  );
  w.openPull(7, JSON.parse(atob(authorization.payload)).branch, author.login);
  await w.send(author.key, 'POST', `/v1/tasks/${task}/submitted`, { pull_request: 7 });
  w.now += HOUR;
  assert.match(
    (await w.claim(author, ['implementer'], second)).reasons.join(),
    /only so much work from one person/,
  );
  assert.ok((await w.claim(await w.person('bob'), ['implementer'], second)).work, 'others are not affected');
  w.now += 7 * DAY;
  assert.ok((await w.claim(author, ['implementer'], { repositories: [REPO], issue: 3 })).work);
});

const TRAP = 'a note to @octocat, see #12 ![x](https://evil.example) `code`';
const asks = (...require: string[]): string =>
  HELP('', `, require: [${require.map((text) => `'${text}'`).join(', ')}]`);

test('nothing starts, and nothing is listed, where rules for people may hold a ban', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  put(w, '.github/AI_POLICY.md', 'We do not accept AI-generated contributions.\n');
  assert.match(
    (await w.claim(alice, ['implementer'], named)).reasons.join(),
    /^This project has rules about AI that are written for people/,
  );
  w.now += 11 * MINUTE;
  await w.claim(alice, ['implementer']);
  const [entry] = (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories')).body
    .repositories;
  assert.deepEqual([entry!.accepting, entry!.implementations_wanted], [false, 0]);
  const other = await World.create();
  put(other, 'AI_POLICY.md', 'Be kind.\n');
  const refused = await other.send((await other.person('maintainer')).key, 'POST', '/v1/repositories', REPO);
  assert.equal(refused.status, 422);
  assert.match(message(refused.body), /written for people.*`AI_POLICY\.md`/);
  put(w, '.github/ai-contributions.yml', 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n');
  assert.ok((await w.claim(alice, ['implementer'], named)).work, 'a preview is never submitted');
});

test('the maintainer opens a project with rules for people by naming that file under guidelines', async () => {
  const cases: [string, string[], string[], boolean][] = [
    ['not named', ['AI_POLICY.md'], [], false],
    ['named', ['AI_POLICY.md'], ['CONTRIBUTING.md', 'AI_POLICY.md'], true],
    ['named in the other place', ['.github/AI_POLICY.md'], ['.github/AI_POLICY.md'], true],
    ['the same name in another folder', ['AI_POLICY.md'], ['docs/AI_POLICY.md'], false],
    ['only the other one of the two', ['AI_POLICY.md', '.github/AI_POLICY.md'], ['AI_POLICY.md'], false],
    ['both', ['AI_POLICY.md', '.github/AI_POLICY.md'], ['.github/AI_POLICY.md', 'AI_POLICY.md'], true],
  ];
  for (const [name, files, guidelines, open] of cases) {
    const w = await World.create({ policy: policyText(`guidelines: ${JSON.stringify(guidelines)}\n`) });
    const alice = await w.person('alice');
    // Registered before the file was there, so that both ways into the list are seen.
    await w.register(alice);
    for (const path of files) put(w, path, 'Read what your agent wrote before you send it.\n');
    const answer = await w.send((await w.person('bob')).key, 'POST', '/v1/repositories', REPO);
    assert.equal(answer.status, 200, 'the answer of a minute ago is still good');
    w.now += 11 * MINUTE;
    const again = await w.send((await w.person('cem')).key, 'POST', '/v1/repositories', REPO);
    assert.equal(again.status, open ? 200 : 422, name);
    const { work, reasons } = await w.claim(alice, ['implementer'], named);
    assert.equal(work !== null, open, name);
    if (open) assert.deepEqual(work!.task.policy.guidelines, guidelines);
    else assert.match(reasons.join(), /can name that file under `guidelines` in `[^`]+\.ya?ml`/, name);
    w.now += 11 * MINUTE;
    await w.claim(await w.person('dora'), ['implementer']);
    const { repositories } = (await w.send<{ repositories: RepoEntry[] }>(null, 'GET', '/v1/repositories'))
      .body;
    assert.equal(repositories[0]!.accepting, open, name);
  }
});

test('nobody has to confirm the rules for people when the maintainer named the file', async () => {
  const w = await World.create({ policy: policyText("guidelines: ['AI_POLICY.md']\n") });
  put(w, 'AI_POLICY.md', 'Please be kind.\n');
  const { author, task } = await w.qualified();
  assert.deepEqual((await w.status(author, task)).confirmations, []);
  assert.equal((await w.release(author, task, { sponsor: null, confirmed: [] })).status, 200);
});

test('sentences of the project reach the person who submits and must come back word for word', async () => {
  const w = await World.create();
  put(w, 'AGENTS-CONTRIBUTING.md', asks('a changelog entry', TRAP));
  const { author, task, people } = await w.qualified();
  const { confirmations } = await w.status(author, task);
  assert.equal(confirmations.length, 2);
  assert.match(confirmations[1]!, /octocat/);
  assert.deepEqual((await w.status(people.correct, task)).confirmations, [], 'they concern only the author');

  const send = (confirmed: string[]) => w.release(author, task, { ...SPONSOR, confirmed });
  const spelling = confirmations.map((text) => text.toUpperCase());
  for (const confirmed of [[], [confirmations[0]!], spelling]) {
    const answer = await send(confirmed);
    assert.equal(answer.status, 422);
    assert.equal(w.state(task), 'qualified', 'the result is kept');
  }
  // Words of the project are nowhere but in the list of what to confirm.
  const refused = await send([confirmations[0]!]);
  assert.match(message(refused.body), /^This project wants the person who sends the change to confirm/);
  assert.doesNotMatch(JSON.stringify(refused.body), /octocat|evil/);
  assert.equal((await send(confirmations)).status, 200);
});

test('when the project changes its sentences, the old answers do not count and the new ones are shown', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  assert.deepEqual((await w.status(author, task)).confirmations, []);
  put(w, 'AGENTS-CONTRIBUTING.md', asks('a changelog entry'));
  assert.equal((await w.release(author, task)).status, 422);
  const [first] = (await w.status(author, task)).confirmations;
  assert.match(first!, /changelog/);
  put(w, 'AGENTS-CONTRIBUTING.md', asks('a signed form'));
  assert.equal((await w.release(author, task, { ...SPONSOR, confirmed: [first] })).status, 422);
  // Whoever only looks again after a while sees them as well, without a failed attempt.
  put(w, 'AGENTS-CONTRIBUTING.md', asks('two signed forms'));
  w.now += 11 * MINUTE;
  const { confirmations } = await w.status(author, task);
  assert.match(confirmations.join(), /two signed forms/);
  assert.equal((await w.release(author, task, { ...SPONSOR, confirmed: confirmations })).status, 200);
});

test('a file with rules for people that appears during the work has to be confirmed at the end', async () => {
  const w = await World.create();
  const { author, task } = await w.qualified();
  put(w, 'AI_POLICY.md', 'Please be kind.\n');
  assert.equal((await w.release(author, task)).status, 422);
  const { confirmations } = await w.status(author, task);
  assert.match(confirmations.join(), /^I have read AI_POLICY\.md/);
  assert.equal((await w.release(author, task, { ...SPONSOR, confirmed: confirmations })).status, 200);
});

test('more sentences than a person can be shown stop the work before it starts', async () => {
  const w = await World.create();
  put(w, 'AGENTS-CONTRIBUTING.md', asks(...Array.from({ length: 21 }, (_, n) => `form ${n}`)));
  const alice = await w.person('alice');
  await w.register(alice);
  const { work, reasons } = await w.claim(alice, ['implementer'], named);
  assert.equal(work, null, reasons.join());
});

const request = (over: Record<string, unknown> = {}) => ({
  number: 50,
  title: '[request] acme/widgets',
  body: '### Repository\n\nacme/widgets\n\n### What do you need?\n\nFix the guide',
  author: 'maintainer',
  labels: ['open'],
  updated_at: Date.parse('2026-12-28T11:00:00Z'),
  ...over,
});

test('an issue that is taken on another platform is left alone, and a late claim there only delays a release', async () => {
  const w = await World.create();
  const alice = await w.person('alice');
  await w.register(alice);
  w.lists.issues.set(QUEUE, { items: [request()], complete: true });
  const taken = await w.claim(alice, ['implementer'], named);
  assert.match(taken.reasons.join(), /^Somebody is already working on this issue/);
  assert.equal(w.count('tasks'), 0);
  w.lists.issues.clear();
  assert.match((await w.claim(alice, ['implementer'], named)).reasons.join(), /^Somebody is already/);
  assert.equal(w.lists.calls.length, 1, 'one reading serves everybody for ten minutes');
  w.now += 11 * MINUTE;

  const { author, task } = await w.qualified();
  const before = w.lists.calls.length;
  w.now += 2 * MINUTE;
  w.lists.issues.set(QUEUE, { items: [request()], complete: true });
  const refused = await w.release(author, task);
  assert.equal(refused.status, 409);
  assert.equal(w.lists.calls.length, before + 1, 'a release asks for a fresh list');
  assert.equal(w.state(task), 'qualified', 'anybody can write such a claim, so it destroys nothing');
  w.lists.issues.clear();
  w.now += 2 * MINUTE;
  assert.equal((await w.release(author, task)).status, 200);
});

test('a list that cannot be read stops work only where the project uses that platform', async () => {
  const w = await World.create();
  const { files } = w.github.repo(REPO);
  const alice = await w.person('alice');
  await w.register(alice);
  w.lists.outage = 'down';
  const manifest = { version: 1, license: 'MIT', gates: [['true']], allowed_paths: ['docs/**'] };
  files['.bernstein/volunteer.json'] = JSON.stringify({
    ...manifest,
    egress_allowlist: [],
    sandbox: 'container',
    max_wall_clock_minutes: 60,
    task_label: 'volunteer-ok',
    local_ok: false,
  });
  const stopped = await w.claim(alice, ['implementer'], named);
  assert.equal(stopped.work, null);
  assert.match(stopped.reasons.join(), /^GitHub could not be read just now/);
  delete files['.bernstein/volunteer.json'];
  assert.ok((await w.claim(alice, ['implementer'], named)).work);
});

test('the same files are interpreted once, and any change is seen', async () => {
  const github = new FakeGitHub();
  const files: Record<string, string> = { '.github/ai-contributions.yml': policyText() };
  const repo = github.addRepo({ ...REPO, head: HEAD, files });
  const projects = new Projects(github, new FakePublicIssues());
  const consent = async () => (await projects.read(REPO))!.consent;
  const first = await consent();
  assert.equal(await consent(), first);
  repo.head = 'b'.repeat(40);
  assert.notEqual(await consent(), first);
  repo.files['ai-policy.yml'] = BAN;
  assert.equal((await consent()).status, 'refused');
});
