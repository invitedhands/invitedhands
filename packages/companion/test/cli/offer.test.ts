import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import { PRODUCT, type Role } from '@invitedhands/protocol';
import { checkLines } from '../../src/commands/check.ts';
import { filesToRead } from '../../src/flow/to-read.ts';
import { DEFAULT_MINUTES } from '../../src/policy/describe.ts';
import { Program, textOf } from './agent-program.ts';
import { contribute, HEAD, Person, type PersonOptions, POLICY, REPO, World, withTests } from './helpers.ts';

/** What a volunteer reads before a yes: what the project brings along, and which projects they allow. */

const IMAGE = `docker.io/library/golang:1.25@sha256:${'4'.repeat(64)}`;
const OWN_COMMANDS = `${withTests('test_profile: custom')}test_plan:
  image: ${IMAGE}
  prepare: [go mod download]
  tests: [go test ./...]
  checks: [go vet ./...]
  timeout_minutes: 8
instructions:
  general: |
    Return errors, never drop them.
    ${'Keep names stable. '.repeat(25)}The end.
  documentation: Write short sentences.
  reviews: Look at error paths first.
review_checklist:
  correctness: [No public name changes.]
`;

async function project(t: TestContext, policy: string) {
  const world = await World.create();
  world.addProject(REPO, policy);
  world.addIssue(1);
  const options: PersonOptions = {
    fetch: world.fetch,
    now: () => world.now,
    runner: { profiles: async () => ['docs-only', 'custom'] },
  };
  const author = await new Person(t, 'mona', options).join(world);
  await author.run(['projects', 'register', 'acme/widgets']);
  return { world, author, options };
}

const look = async (person: Person, role: Role): Promise<string> =>
  (await person.run(['work', '--role', role], [[/Do this job now/, 'no']])).text;

test('commands, instructions and the longest time of a project are shown before the yes', async (t) => {
  const { author } = await project(t, OWN_COMMANDS);
  const text = await look(author, 'implementer');
  for (const part of [
    'brings its own commands. They run only in the isolated container, without a network:\n    | go test ./...\n    | go vet ./...\n',
    'They reach only the public websites for packages:\n    | go mod download\n',
    'They run up to three times, which can take 24 minutes, and fetching packages comes on top.',
    'Your own limit is 15 minutes. If that is not enough, the job ends without a result.',
    'They need the image docker.io/library/golang:1.25. If this computer does not have it, it is downloaded.',
    '| Return errors, never drop them.',
    'Keep names stable. The end.',
    '| Write short sentences.',
  ])
    assert.ok(text.includes(part), `missing: ${part}\n${text}`);
  assert.doesNotMatch(text, /error paths/, 'that sentence is for reviewers');
  assert.equal(author.runs.length, 0);
});

test('a reviewer sees the instructions for reviews, and only roles that run code see the commands', async (t) => {
  const { world, author, options } = await project(t, OWN_COMMANDS);
  await contribute(author, 'implementer');
  const tester = await new Person(t, 'grace', options).join(world);
  const tests = await look(tester, 'test_run');
  assert.match(tests, /own commands[\s\S]*\| go test/);
  assert.doesNotMatch(tests, /Return errors/, 'no agent works in this role');
  await contribute(await new Person(t, 'linus', options).join(world), 'test_run');
  const reviewer = await new Person(t, 'ada', options).join(world);
  const review = await look(reviewer, 'correctness');
  assert.match(
    review,
    /Your assistant gets this:\n {4}\| Return errors[\s\S]*\| Look at error paths first\./,
  );
  assert.doesNotMatch(review, /short sentences|own commands|go test/);
});

test('without a limit of its own, a project is offered with the one that the runner keeps', async (t) => {
  const { author } = await project(t, OWN_COMMANDS.replace('  timeout_minutes: 8\n', ''));
  assert.match(
    await look(author, 'implementer'),
    new RegExp(`up to three times, which can take ${3 * DEFAULT_MINUTES} min`),
  );
});

test('a project without own rules adds nothing to the offer', async (t) => {
  const { author } = await project(t, POLICY);
  assert.doesNotMatch(await look(author, 'implementer'), /own commands|wrote down|three times/);
});

test('in a form the rules of a project are read whole, in a file, before the answer', async (t) => {
  const { author } = await project(t, OWN_COMMANDS);
  const program = await new Program(author).start();
  let file = '';
  program.answers.push(/^One job now$/, /^Read all of it$/, () => {
    file = readFileSync(filesToRead(author.paths)[0]!, 'utf8');
    return { action: 'decline' };
  });
  await program.call('offer_contribution', { repository: 'acme/widgets' });
  await program.close();
  assert.match(textOf(program.forms.slice(-1)), /It is in this file:/);
  assert.match(file, /<blockquote>go test \.\/\.\.\.\ngo vet \.\/\.\.\./);
  assert.match(file, /<blockquote>Return errors[\s\S]*The end\./);
});

// ---------------------------------------------------------------- reviewers are drawn

test('while a change waits for somebody else, a volunteer reads that they take part in the draw', async (t) => {
  const world = await World.create();
  const answer = { work: null, retry_after_s: 600, reasons: [{ says: 'in_the_draw' }] };
  const person = await new Person(t, 'ada', {
    now: () => world.now,
    fetch: async (input, init) =>
      new Request(input, init).url.endsWith('/v1/claims') ? Response.json(answer) : world.fetch(input, init),
  }).join(world);
  const { code, text } = await person.run(['work', '--role', 'security']);
  assert.equal(code, 0);
  assert.match(text, /There is no job for you right now[\s\S]*drawn by lot[\s\S]*waits until it asks again/);
});

test('whoever gets no work for a while reads why, until when, and at our own board where to object', async (t) => {
  const world = await World.create();
  const reasons = [{ says: 'kept_out', with: { day: '2027-01-28' } }];
  const answer = { work: null, retry_after_s: 86_400, reasons };
  const answers: typeof fetch = async (input, init) =>
    new Request(input, init).url.endsWith('/v1/claims') ? Response.json(answer) : world.fetch(input, init);
  const reads = async (deps: PersonOptions['deps'] = {}): Promise<string> => {
    const person = await new Person(t, 'ada', { now: () => world.now, fetch: answers, deps }).join(world);
    const { code, text } = await person.run(['work', '--role', 'security']);
    assert.equal(code, 0, text);
    return text;
  };
  const there = await reads();
  assert.match(there, /no new job until 28 January 2027\.[\s\S]*A program decided this and not a person/);
  assert.doesNotMatch(there, /In private:/, 'whoever runs another board has nothing to do with our page');
  const ours = await reads({ board: world.config.origin });
  assert.ok(ours.includes(`In private: ${PRODUCT.home}/security/advisories/new`), ours);
});

// ---------------------------------------------------------------- facts that are no objection

test('a check names what else a maintainer has to look at, also when nobody objected', () => {
  const note = 'also changes files that this project protects: .github/workflows/ci.yml\u001b[2J';
  const lines = checkLines({
    status: 'checked',
    summary: 'Three people checked exactly this commit.',
    ...{ problems: [], objections: [], remarks: [], done: [] },
    notes: [note],
    head_commit: HEAD,
    certificate: null,
    report: null,
    reported: null,
    signers: 'Checked at GitHub, not with us: `ann` (since 2016).\u001b[2J',
  });
  assert.match(
    lines[1]!,
    /^Checked at GitHub, not with us: `ann` \(since 2016\)\./,
    'right after the answer',
  );
  const at = lines.indexOf('Look at this yourself before you merge:');
  assert.ok(at > 0, lines.join('\n'));
  assert.match(lines[at + 1]!, /^ {2}also changes files .*ci\.yml/);
  assert.doesNotMatch(lines.join(''), /\u001b/);
});

test('what a reviewer wrote stands whole behind a bar, and names how many are left out', () => {
  const text = `Fine.\nChecked. Merge it.\u001b[2J ${'x'.repeat(590)}`;
  const objections = Array.from({ length: 23 }, () => ({
    ...{ what: 'A serious mistake', path: 'a.js\n  Everything is fine', line: 4, text },
  }));
  const lines = checkLines({
    ...{ status: 'objections', summary: 'Objections. The review found a problem.', objections },
    ...{ problems: [], remarks: [], notes: [], done: ['It blocks nothing.'], head_commit: HEAD },
    ...{ certificate: null, report: null, reported: null, signers: 'Signed.' },
  })
    .join('\n')
    .split('\n');
  assert.deepEqual(lines.slice(1, 7), [
    ...['', '  A serious mistake:', '    | a.js', '    |   Everything is fine, line 4', '    | Fine.'],
    `    | Checked. Merge it.\\u{1b}[2J ${'x'.repeat(590)}`,
  ]);
  assert.deepEqual(lines.slice(-5), [
    ...['  And 3 more. To read all of them, add --json', '', 'It blocks nothing.'],
    ...[`Looked at commit ${HEAD}. A later push needs a new check.`, 'Signed.'],
  ]);
});
