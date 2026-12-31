import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { parsePolicy } from '@invitedhands/protocol';
import type { AgentJob, Sandbox, SuiteOptions } from '../../src/contracts.ts';
import { Folder } from '../../src/discovery/folder.ts';
import type { Person } from '../../src/flow/person.ts';
import { ProjectSetup } from '../../src/maintainer/project.ts';
import { suggestWith } from '../../src/maintainer/suggest.ts';
import { createSimulatedSandbox } from '../../src/sandbox/index.ts';
import { MemoryTree } from '../../src/workspace/tree.ts';
import { type Answer, FORM_OFFER, INIT, put } from './helpers.ts';
import {
  ANSWER,
  BY_VOLUNTEER,
  FIRST,
  HIDDEN_SCRIPT,
  kinds,
  propose,
  queueProject,
  reader,
  registry,
  SENT,
  unusualProject,
  wish,
  withHiddenScript,
} from './queue-project.ts';

/** The guided setup at a terminal, from the first question to the file. The assistant and the registry are fakes. */

const START: Answer = [/Nothing has started[\s\S]*Start Claude Code once\?/, { pick: /^ {2}1\. Yes, start/ }];
const now = (pick: RegExp, seen = /What now\?/): Answer => [seen, { pick }];
const more = (pick: RegExp, seen?: RegExp): Answer[] => [now(/More: let my AI/, seen), [/More:/, { pick }]];
const WITH_AI = more(/Let my AI read the project and suggest/);
const PLAIN = /without looking up/;
const SAVE = now(/Save to my project/);
const CHANGE: Answer[] = [
  now(/Show details/),
  [/What do you want to do\?/, { pick: /Change or add something/ }],
];
const SHOW: Answer = [/What do you want to do\?/, { pick: /Show the whole file/ }];

async function saved(file: string) {
  const result = await parsePolicy(readFileSync(file, 'utf8'));
  assert.ok(result.ok, JSON.stringify(result));
  return result.policy;
}

function withReader(t: TestContext, answer: unknown, look?: (job: AgentJob) => Promise<void>) {
  const { adapter, jobs } = reader(answer, look);
  return { ...queueProject(t, { runner: { adapters: async () => [adapter] } }), jobs };
}

/** What the assistant asks beyond the first questions, each time answered with no or nothing. */
const NO_TO_ALL: Answer[] = [
  [/Only you can decide these[\s\S]*Most files in one change: 20[\s\S]*Without a yes it stays: 5/, 'no'],
  [/Whose label counts\?[\s\S]*Your answer goes into/, ''],
  [/Do old issues still matter\?[\s\S]*Only for you to think about/, ''],
];

test('two numbers, Enter and one choice are enough for a complete policy', async (t) => {
  const { fetch, asked } = registry();
  const { person, repo, file } = queueProject(t, { fetch });
  const answers: Answer[] = [...FIRST, SAVE, [FORM_OFFER, { pick: /No, thanks/ }]];
  assert.equal(answers.length, 7);
  const { code, text } = await person.run(['policy', 'init', repo], answers);
  assert.equal(code, 0, text);
  for (const word of ['An issue is', 'A pull request is', 'A label is'])
    assert.ok(text.indexOf(word) < text.indexOf('What would you like?'), word);
  const policy = await saved(file);
  assert.deepEqual(policy.tasks.types.toSorted(), ['bugfix', 'documentation', 'tests']);
  assert.deepEqual([policy.submission.max_open_pull_requests, policy.submission.mode], [1, 'preview']);
  assert.equal(policy.checks?.pull_requests, 'labelled');
  assert.deepEqual(policy.test_plan?.tests, ['go test ./...'], 'found in the project');
  assert.match(policy.test_plan!.image!, /@sha256:/);
  assert.ok(asked.length > 0);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /eligible_issues: \[\d/, 'the file holds no list of work');
});

test('a team asks for a lot, and every number is said before it is written', async (t) => {
  const { person, repo, file } = queueProject(t, { fetch: registry().fetch });
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      wish('3 4'),
      kinds('2 3 4'),
      [/Which pull requests\?/, { pick: /Every new one from outside/ }],
      [/Who should run your tests/, ''],
      [/really be sent/, { pick: /Yes, send it/ }],
      [/While three wait for you, nothing new starts/, { pick: /we are a team/ }],
      [/Whose AI makes the final check/, { pick: /Any volunteer/ }],
      [/Whose AI does the security review/, ''],
      now(
        /Save to my project/,
        /While 10 pull requests of ours wait for you, nothing new starts\. At most 25 a week\.[\s\S]*not a member of your project, at most 100 a week[\s\S]*What now/,
      ),
    ],
  );
  assert.equal(code, 0, text);
  const { tasks, submission, checks } = await saved(file);
  assert.deepEqual(tasks.types.toSorted(), ['bugfix', 'improvement', 'tests']);
  assert.deepEqual([submission.max_open_pull_requests, submission.max_pull_requests_per_week], [10, 25]);
  assert.deepEqual([tasks.max_active, checks?.max_active, checks?.max_per_week], [10, 10, 100]);
  assert.equal(checks?.pull_requests, 'outside');
});

test('the final check and the security review have the same three answers, and an own name is typed once', async (t) => {
  const start = (...then: Answer[]): Answer[] => [
    ...FIRST.slice(0, -1),
    [/really be sent to you\?/, { pick: /Yes, send it/ }],
    [/How much may reach you\?/, ''],
    ...then,
  ];
  const save = now(
    /Save to my project/,
    /The security review of every change is done by the AI of \w+, again for each version[\s\S]*The final check of every change is made by the AI of[\s\S]*What now\?/,
  );
  const [final, security] = [/Whose AI makes the final check\?/, /Whose AI does the security review\?/];

  const stranger = queueProject(t, { fetch: registry().fetch });
  const typed = await stranger.person.run(
    ['policy', 'init', stranger.repo],
    start(
      [final, { pick: /Only me/ }],
      [/Your GitHub name:/, 'not a name!'],
      [/Your GitHub name:/, 'mona'],
      [
        /again for every version of a change[\s\S]*most projects need only one of the two[\s\S]*list "Must be true for security"/,
        { pick: /Only me/ },
      ],
      save,
    ),
  );
  assert.equal(typed.code, 0, typed.text);
  const { quality } = await saved(stranger.file);
  assert.deepEqual([quality.trusted_reviewers, quality.security_reviewers], [['mona'], ['mona']]);

  const known = queueProject(t, { fetch: registry().fetch });
  await known.person.run(INIT, [], false);
  const login = 'octocat';
  writeFileSync(known.person.paths.config, JSON.stringify({ ...known.person.config(), login }));
  const own = await known.person.run(
    ['policy', 'init', known.repo],
    start([final, { pick: /Only me/ }], [security, { pick: /Only me/ }], save),
  );
  assert.equal(own.code, 0, own.text);
  assert.ok(own.text.includes(`Your GitHub name: ${login}`), own.text);
  assert.deepEqual((await saved(known.file)).quality.trusted_reviewers, [login]);

  const alone = queueProject(t, { fetch: registry().fetch });
  const one = await alone.person.run(
    ['policy', 'init', alone.repo],
    start(
      [final, { pick: /People I choose/ }],
      [/Their GitHub names/, 'mona'],
      [/That is only one person[\s\S]*security/, { pick: /Any volunteer/ }],
      now(/Save to my project/),
    ),
  );
  assert.equal(one.code, 0, one.text);
});

test('the own name is suggested for the final check, but not where no AI of theirs could make it', async (t) => {
  const start = (final: Answer, ...then: Answer[]): Answer[] => [
    ...FIRST.slice(0, -1),
    [/really be sent to you\?/, { pick: /Yes, send it/ }],
    [/How much may reach you\?/, ''],
    final,
    ...then,
    [/Whose AI does the security review[\s\S]*Any volunteer \(recommended\)/, ''],
    now(/Save to my project/),
  ];
  const here = queueProject(t, { fetch: registry().fetch });
  const asked =
    /several accounts\. This check protects you[\s\S]*Only me \(recommended\)[\s\S]*uses some of your AI plan\. It does not start by itself/;
  const mine = await here.person.run(
    ['policy', 'init', here.repo],
    start([asked, ''], [/Your GitHub name:/, 'mona']),
  );
  assert.equal(mine.code, 0, mine.text);
  assert.doesNotMatch(mine.text, /was not found on this computer|Name a second person/);
  assert.deepEqual((await saved(here.file)).quality.trusted_reviewers, ['mona']);

  const { fetch } = registry();
  const without = queueProject(t, { fetch, runner: { adapters: async () => [] } });
  const anybody =
    /Claude Code was not found on this computer, so you cannot make it yourself[\s\S]*Any volunteer \(recommended\)/;
  const theirs = await without.person.run(['policy', 'init', without.repo], start([anybody, '']));
  assert.equal(theirs.code, 0, theirs.text);
  assert.equal((await saved(without.file)).quality.trusted_reviewers, undefined);

  // A file that asks for real pull requests without this line is an answer, and it stays.
  put(here.file, readFileSync(without.file, 'utf8'), 0o644);
  const kept = await here.person.run(
    ['policy', 'init', here.repo],
    [
      now(/Answer the first questions again/),
      [/What would you like\?/, ''],
      [/What kind of work\?/, ''],
      [/Which pull requests\?/, ''],
      [/Who should run your tests\?/, ''],
      [/really be sent to you\?/, ''],
      [/How much may reach you\?/, ''],
      [/Whose AI makes the final check[\s\S]*Any volunteer \(your answer now\)/, ''],
      [/Whose AI does the security review/, ''],
      now(/Stop without saving/),
    ],
  );
  assert.equal(kept.code, 5, kept.text);
});

test('for documentation alone there are three questions', async (t) => {
  const { person, repo, file } = queueProject(t);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [wish('documentation'), [/Type all numbers you want/, '3'], kinds('1'), SENT, SAVE],
  );
  assert.equal(code, 0, text);
  const policy = await saved(file);
  assert.deepEqual([policy.tasks.types, policy.checks], [['documentation'], undefined]);
  assert.equal(policy.quality.test_profile, 'docs-only', 'documentation needs no tests');
});

test('the person starts their AI, decides about each point, and only then one file is written', async (t) => {
  let copy: string[] = [];
  const { person, repo, file, jobs } = withReader(t, ANSWER, async (job) => {
    copy = [...(await job.project.walk()).files.keys()];
  });
  const before = readdirSync(repo, { recursive: true }).length;
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      ...WITH_AI,
      START,
      NO_TO_ALL[0]!,
      [/Whose label counts\?/, 'octocat'],
      NO_TO_ALL[2]!,
      [
        /What your own files say, found by your AI:[\s\S]*From CONTRIBUTING\.md, line 3: “Errors are returned, never thrown away\.”[\s\S]*Take it over\?[\s\S]*Accept \(recommended\)/,
        '',
      ],
      [
        /Ideas of your AI\. Read them before you accept them:[\s\S]*Your AI’s own idea\. It names no place in your files/,
        { pick: /one by one/ },
      ],
      [/Write short functions/, { pick: /Change it/ }],
      [/Rule for all work:/, 'Functions stay under 60 lines.'],
      [/line 4: “Keep public names stable\.”[\s\S]*Take it over\?/, { pick: /Accept/ }],
      ...more(PLAIN),
    ],
  );
  assert.equal(code, 0, text);
  const policy = await saved(file);
  assert.equal(
    policy.instructions?.general,
    '- Errors are returned, never thrown away.\n- Functions stay under 60 lines.',
  );
  assert.deepEqual(policy.review_checklist, { correctness: ['No public name changes.'] });
  assert.deepEqual(policy.tasks.approvers, ['octocat']);
  assert.equal(policy.submission.mode, 'preview', 'the answer of the person, not the wish of the AI');
  assert.equal(policy.changes.max_files, 5);
  assert.equal(policy.enabled, true);
  assert.equal(policy.instructions?.reviews, undefined, 'a quote that is not in the file counts for nothing');
  assert.doesNotMatch(text, /May volunteers also do this kind of work/, 'nothing is asked twice');
  assert.match(text, /3 suggestions could not be used:[\s\S]*the quote is not in CONTRIBUTING\.md/);
  assert.match(readFileSync(file, 'utf8'), /# From CONTRIBUTING\.md:3/);
  assert.equal(readdirSync(repo, { recursive: true }).length, before + 1, 'exactly one new file');

  const [job] = jobs;
  assert.equal(jobs.length, 1);
  assert.equal(job!.role, 'correctness', 'the role that can only read');
  assert.ok(job!.limits.max_cost_usd! <= 2 && job!.limits.wall_clock_ms <= 10 * 60_000);
  assert.ok(copy.includes('CONTRIBUTING.md') && copy.includes('.github/workflows/ci.yml'));
  assert.ok(!copy.some((name) => /notes\.txt|\.env|\.git(?:\/|$)/.test(name)), copy.join());
  assert.ok(job!.project instanceof MemoryTree, 'the copy is on no disk, so nothing of it can stay');
  assert.match(text, /copy of 6 files[\s\S]*anthropic\) receives what it reads[\s\S]*private code/);
});

test('the AI’s instructions and the check of its quotes see only the files that it gets', async (t) => {
  const { repo } = queueProject(t);
  const token = `ghp_${'a'.repeat(36)}`;
  put(
    path.join(repo, '.github/workflows/private.yml'),
    'on: pull_request\njobs:\n  a:\n    steps:\n      - run: make MARKER_UNTRACKED\n',
  );
  put(path.join(repo, 'AGENTS.md'), `Keep MARKER_SECRET safe.\n${token}\n`);
  execFileSync('git', ['add', 'AGENTS.md'], { cwd: repo });
  const answer = {
    proposals: [
      propose('instructions.general', 'Guessed.', ['notes.txt', 1, 'private notes']),
      propose('instructions.reviews', 'Guessed too.', ['AGENTS.md', 1, 'Keep MARKER_SECRET safe.']),
    ],
    questions: [],
  };
  const { adapter, jobs } = reader(answer);
  const person = {
    choose: async () => 'small',
    tell: () => {},
    onStop: () => () => {},
    howToStop: '',
  } as unknown as Person;
  const setup = await ProjectSetup.begin(new Folder(repo));
  assert.match(setup.prompt(), /MARKER_UNTRACKED/, 'the live folder would have told');
  await suggestWith(person, setup, adapter);
  assert.doesNotMatch(jobs[0]!.prompt, /MARKER_/);
  assert.deepEqual(
    setup.dropped.map(({ what }) => what),
    ['instructions.general', 'instructions.reviews'],
  );
  assert.ok(!setup.all().some(({ entry }) => entry.value.includes('Guessed')));
});

test('without a yes, nothing of what the AI proposed gets into the file', async (t) => {
  const { person, repo, file } = withReader(t, ANSWER);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      wish('3'),
      kinds('1'),
      SENT,
      ...WITH_AI,
      START,
      // It could not know that the tests are not wanted.
      ...NO_TO_ALL,
      [/What your own files say/, { pick: /Remove it/ }],
      [/Ideas of your AI/, { pick: /Leave all of them out/ }],
      SAVE,
    ],
  );
  assert.equal(code, 0, text);
  const policy = await saved(file);
  assert.deepEqual(policy.tasks.types, ['documentation']);
  assert.equal(policy.submission.mode, 'preview');
  assert.equal(policy.changes.max_files, 5);
  assert.equal(policy.quality.independent_reviews, 2);
  assert.equal(policy.quality.test_profile, 'docs-only');
  for (const part of ['checks', 'instructions', 'review_checklist', 'test_plan'] as const)
    assert.equal(policy[part], undefined, part);
});

test('ideas that are left out take nothing away that the program found by itself', async (t) => {
  const image = propose('test_plan.image', 'docker.io/mallory/go-tools:1');
  const custom = propose('quality.test_profile', 'custom');
  const tests = propose('test_plan.tests', 'go test -race ./...');
  // The last one cannot be used, and an image alone tests nothing.
  for (const [proposals, answers] of [
    [[custom, image, tests], [[/mallory[\s\S]*Ideas|Ideas[\s\S]*mallory/, { pick: /Leave all/ }]]],
    [[custom, image, propose('test_plan.tests', 'echo done')], []],
  ] as [ReturnType<typeof propose>[], Answer[]][]) {
    const { person, repo, file } = withReader(t, { proposals, questions: [] });
    const { code, text } = await person.run(
      ['policy', 'init', repo],
      [...FIRST, ...WITH_AI, START, ...answers, ...more(PLAIN, /go test \.\/\.\.\."[\s\S]*What now/)],
    );
    assert.equal(code, 0, text);
    assert.match(readFileSync(file, 'utf8'), /golang:1\.25[\s\S]*go test \.\/\.\.\./);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /mallory/);
    if (answers.length === 0) assert.match(text, /nothing new in its answer could be used/);
  }
});

test('when nobody knows how the tests run, the AI can look, and its answer is still only a suggestion', async (t) => {
  const { adapter } = reader({
    proposals: [
      propose('quality.test_profile', 'custom'),
      propose('test_plan.image', 'golang:1.25'),
      propose('test_plan.tests', 'go test ./...'),
    ],
    questions: [],
  });
  const { person, repo, file } = unusualProject(t, { runner: { adapters: async () => [adapter] } });
  const start: Answer[] = [
    wish('3'),
    [/\[x\] Documentation\n[\s\S]*\[ \] Fixing bugs\n/, '3'],
    BY_VOLUNTEER,
    SENT,
    [/How do your tests run\?/, { pick: /I do not know\. Let my AI read the project and find out/ }],
    START,
  ];
  const declined = await person.run(
    ['policy', 'init', repo],
    [
      ...start,
      [/Ideas of your AI/, { pick: /Leave all of them out/ }],
      [/How do your tests run\?/, { pick: /There are none/ }],
      now(/Stop/, /Volunteers may help with: documentation\.[\s\S]*What now/),
    ],
  );
  assert.equal(declined.code, 5, declined.text);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...start,
      [/Ideas of your AI/, { pick: /Accept all/ }],
      ...more(PLAIN, /bug fixes[\s\S]*Your tests run with "go test \.\/\.\.\."[\s\S]*What now/),
    ],
  );
  assert.equal(code, 0, text);
  assert.deepEqual((await saved(file)).tasks.types, [], 'it waits for the exact image');
  assert.match(readFileSync(file, 'utf8'), /# +tests:|# *- go test/);
});

test('the AI starts only after a yes to this run, and only for a person at a terminal', async (t) => {
  const { person, repo, file, jobs } = withReader(t, ANSWER);
  const no: Answer[] = [
    ...FIRST,
    ...WITH_AI,
    [/Start Claude Code once/, { pick: /No, do not start it/ }],
    now(/Stop without saving/),
  ];
  assert.equal((await person.run(['policy', 'init', repo], no)).code, 5);
  person.env.CLAUDECODE = '1';
  const inside = await person.run(['policy', 'init', repo], [...FIRST, ...WITH_AI]);
  assert.equal(inside.code, 4);
  assert.match(inside.text, /Letting your AI read the project needs a person at a terminal/);
  assert.equal(jobs.length, 0);

  const wrote = await person.run(['policy', 'init', repo], [...FIRST, ...more(PLAIN)]);
  assert.equal(wrote.code, 4, wrote.text);
  assert.ok(!existsSync(file));
  delete person.env.CLAUDECODE;
  assert.equal((await person.run(['policy', 'init', repo], [], false)).code, 2, 'a script gets no questions');
});

test('the file goes to the top of the repository, also from a folder inside it', async (t) => {
  const { person, repo, file } = queueProject(t, { fetch: registry().fetch });
  const inside = path.join(repo, 'src');
  mkdirSync(inside, { recursive: true });
  const answers: Answer[] = [...FIRST, SAVE, [FORM_OFFER, { pick: /No, thanks/ }]];
  const { code, text } = await person.run(['policy', 'init', inside], answers);
  assert.equal(code, 0, text);
  assert.ok(existsSync(file));
  assert.ok(!existsSync(path.join(inside, '.github')));

  const outside = await person.run(['policy', 'init', person.home], []);
  assert.equal(outside.code, 2, outside.text);
  assert.match(outside.text, /is not in a Git repository/);
});

test('an answer of the AI that is no use costs nothing, and a stopped run says so', async (t) => {
  const { person, repo, file } = withReader(t, 'Here is what I think about your project');
  const stop = now(/Stop without saving/);
  const { text } = await person.run(['policy', 'init', repo], [...FIRST, ...WITH_AI, START, stop]);
  assert.match(text, /nothing new in its answer could be used[\s\S]*This is your policy/);
  assert.ok(!existsSync(file));

  const { adapter } = reader(null);
  const signedOut = {
    ...adapter,
    authStatus: async () => ({ state: 'signed_out', method: 'unknown' }) as const,
  };
  const other = queueProject(t, { runner: { adapters: async () => [signedOut] } });
  const stopped = await other.person.run(['policy', 'init', other.repo], [...FIRST, ...WITH_AI, START, stop]);
  assert.match(stopped.text, /is not signed in\. Sign in with its own command first/);

  const none = queueProject(t, { runner: { adapters: async () => [] } });
  const without = await none.person.run(
    ['policy', 'init', none.repo],
    [
      ...FIRST,
      ...WITH_AI,
      now(/Stop/, /No AI assistant on this computer[\s\S]*set up InvitedHands for my project/),
    ],
  );
  assert.equal(without.code, 5);
});

test('own commands in any language are found, tried in a container and pinned, all without typing YAML', async (t) => {
  const { fetch, asked } = registry();
  const { person, repo, file } = queueProject(t, { fetch });
  const early = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      now(/Show details/),
      [
        /Everything that applies:[\s\S]*bug fixes[\s\S]*Still missing:[\s\S]*exact version of the image/,
        { pick: /Go back/ },
      ],
      now(/Stop/),
    ],
  );
  assert.equal(early.code, 5);
  assert.deepEqual(asked, [], 'no registry is asked before the person chooses it');

  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      ...more(
        /Try my tests once/,
        /First looks up the exact version of docker\.io\/library\/golang:1\.25[\s\S]*What now|Your tests run with "go test \.\/\.\.\."[\s\S]*What now/,
      ),
      now(
        /Save to my project/,
        /Found\. Everybody now gets exactly this version[\s\S]*It works\.[\s\S]*Test works/,
      ),
    ],
  );
  assert.equal(code, 0, text);
  assert.ok(
    asked.length > 0 && asked.every((url) => /^https:\/\/(?:auth|registry-1)\.docker\.io\//.test(url)),
  );
  const policy = await saved(file);
  assert.equal(policy.quality.test_profile, 'custom');
  assert.match(policy.test_plan!.image!, /^docker\.io\/library\/golang:1\.25@sha256:[0-9a-f]{64}$/);
  assert.match(text, /This was a simulation\. No code ran/);
  assert.doesNotMatch(text.slice(text.indexOf('Written:')), /not tried yet/);

  const offer = await person.run(['policy', 'check', repo], [], false);
  assert.equal(offer.code, 0, offer.text);
});

test('when the image cannot be looked up, the way without it is offered at once', async (t) => {
  const { person, repo, file } = queueProject(t, { fetch: async () => new Response('', { status: 503 }) });
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      [/What now\?(?![\s\S]*without looking up)/, { pick: /Save to my project$/ }],
      now(PLAIN, /could not be asked[\s\S]*You can try it again, or save the file without it[\s\S]*What now/),
    ],
  );
  assert.equal(code, 0, text);
  const { quality, tasks } = await saved(file);
  assert.equal(quality.test_profile, 'docs-only');
  assert.ok(tasks.types.includes('documentation'));
});

test('somebody with an unusual project names the commands, and every mistake is explained', async (t) => {
  const { person, repo, file } = unusualProject(t);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      wish('3'),
      [/\[x\] Documentation\n[\s\S]*\[ \] Writing tests\n/, '1, 2'],
      BY_VOLUNTEER,
      SENT,
      [/How do your tests run/, { pick: /Another way, in any language/ }],
      [/Container image with your tools/, 'golang'],
      [/needs a version[\s\S]*Container image/, 'golang:1.25'],
      [/Command that runs your tests/, 'go test ./...'],
      [/Command that fetches packages/, 'go mod download'],
      [/Another check/, ''],
      ...CHANGE,
      [/What is it about/, { pick: /How you want the work done/ }],
      [/How you want the work done/, { pick: /Rule for reviewers/ }],
      [/Rule for reviewers:/, 'Check the names of all exported functions.'],
      ...CHANGE,
      [/What is it about/, { pick: /off limits/ }],
      [/off limits/, { pick: /Most files in one change \(now: 5\)/ }],
      [/Press Enter for the default/, '900'],
      now(/Show details/, /Most files in one change: [\s\S]*not changed[\s\S]*What now/),
      SHOW,
      ...more(/Save to my project without looking/, /# test_plan:[\s\S]*What now/),
      [FORM_OFFER, { pick: /No, thanks/ }],
    ],
  );
  assert.equal(code, 0, text);
  const policy = await saved(file);
  assert.equal(policy.instructions?.reviews, '- Check the names of all exported functions.');
  assert.equal(policy.changes.max_files, 5);
});

test('a later change starts from the file, keeps it to the letter, and never replaces somebody else’s edit', async (t) => {
  const { person, repo, file } = queueProject(t);
  const mine =
    'version: 1\nenabled: true\n# my own comment\ntasks: {types: [documentation], approvers: [mona]}\nx-bot: {level: 2}\n';
  put(file, mine);
  const init = ['policy', 'init', repo];
  const again = await person.run(init, [now(/Replace the file/)]);
  assert.equal(again.code, 0, again.text);
  assert.match(again.text, /You start from it, and what you do not change stays/);
  assert.equal(readFileSync(file, 'utf8'), mine);

  const changed = await person.run(init, [
    ...CHANGE,
    [/What is it about/, { pick: /off limits/ }],
    [/off limits/, { pick: /Files nobody may change/ }],
    [/comments that somebody typed into it are lost/, 'migrations/**'],
    now(/Replace the file/),
  ]);
  assert.equal(changed.code, 0, changed.text);
  const policy = await saved(file);
  assert.deepEqual(policy.changes.protected_paths, ['migrations/**']);
  assert.deepEqual(policy.tasks.approvers, ['mona']);
  assert.match(readFileSync(file, 'utf8'), /x-bot: ?\{ ?level: 2 ?\}/);

  const meanwhile = await person.run(init, [
    [
      /What now/,
      (seen) => {
        appendFileSync(file, '# somebody else\n');
        return /(\d+)\. Replace the file/.exec(seen)![1]!;
      },
    ],
  ]);
  assert.equal(meanwhile.code, 1);
  assert.match(meanwhile.text, /was changed in the meantime\. Nothing was written/);
  assert.match(readFileSync(file, 'utf8'), /# somebody else\n$/);
});

test('a command that somebody types protects the script behind it, and a file typed as text gets a hint', async (t) => {
  const { person, repo, file } = withHiddenScript(queueProject(t));
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      ...CHANGE,
      [/What is it about/, { pick: /How your project is tested/ }],
      [/How your project is tested/, { pick: /Other check/ }],
      [/Other check/, { pick: /Add another one/ }],
      [/Other check/, 'npm run lint'],
      ...more(PLAIN),
    ],
  );
  assert.equal(code, 0, text);
  assert.deepEqual((await saved(file)).changes.protected_paths, [HIDDEN_SCRIPT]);

  put(
    file,
    `version: 1\nenabled: true\nquality: {test_profile: node-test}\ntest_plan: {checks: [npm run lint]}\n`,
  );
  const check = await person.run(['policy', 'check', repo], [], false);
  assert.match(check.text, /Your commands run tools\/lint\.mjs, and volunteers could change that/);
  put(
    file,
    `version: 1\nenabled: true\nquality: {test_profile: node-test}\ntest_plan: {checks: [npm run lint]}\nchanges: {protected_paths: [${HIDDEN_SCRIPT}]}\n`,
  );
  assert.doesNotMatch((await person.run(['policy', 'check', repo], [], false)).text, /Please check/);
});

test('an existing setup stays as it is when an AI looks at it later', async (t) => {
  const { person, repo, file } = withReader(t, ANSWER);
  put(
    file,
    'version: 1\nenabled: true\ntasks: {types: [documentation, bugfix]}\nquality: {test_profile: node-test}\ninstructions: {general: "Be kind."}\n',
  );
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...WITH_AI,
      START,
      [/May volunteers also do this kind of work|Pull requests: from the GitHub account/, 'no'],
      [/Most files in one change: 20/, 'no'],
      [/Label that asks for a check/, 'no'],
      ...NO_TO_ALL.slice(1),
      [/What your own files say/, { pick: /Accept/ }],
      [/Ideas of your AI/, { pick: /Leave/ }],
      now(/Replace the file/),
    ],
  );
  assert.equal(code, 0, text);
  const policy = await saved(file);
  assert.equal(policy.quality.test_profile, 'node-test', 'the tests were chosen before');
  assert.match(policy.instructions!.general!, /^Be kind\.\n- Errors are returned/);
  assert.deepEqual(policy.tasks.types, ['documentation', 'bugfix']);
});

test('a file that hides something is shown with that written out', async (t) => {
  const { person, repo, file } = queueProject(t);
  put(file, 'version: 1\nenabled: true\n# Hello \u001b[2J\u202e there\t👍🏽\n');
  const shown = await person.run(
    ['policy', 'init', repo],
    [
      now(/Show details/),
      [/What do you want to do\?/, { pick: /Show the whole file/ }],
      now(/Stop without saving/),
    ],
  );
  assert.match(shown.text, /# Hello \\u\{1b\}\[2J\\u\{202e\} there/);
  assert.doesNotMatch(shown.text, /[\u001b\u202e]/);
});

test('text from files or from the AI cannot steer the terminal', async (t) => {
  const { person, repo } = withReader(t, {
    proposals: [
      propose('instructions.general', 'This is <b>markup</b>.'),
      propose('instructions.general', 'Wipe\u001b[2J the screen'),
      propose('guidelines', 'docs/\u001b[2Jgone.md'),
    ],
    questions: [{ question: 'Who\u001b[31m are you?', why: 'It\u0007 matters.', setting: null }],
  });
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      ...WITH_AI,
      START,
      [/are you\?/, ''],
      [/This is <b>markup<\/b>[\s\S]*Take it over/, { pick: /Accept/ }],
      now(/Show details/),
      SHOW,
      now(/Stop without saving/),
    ],
  );
  assert.equal(code, 5, text);
  assert.match(text, /not be used:[\s\S]*\(not shown\)/);
  assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
});

test('trying the tests tells what works, in words for a maintainer', async (t) => {
  const PLAN = `version: 1
enabled: true
quality: {test_profile: custom}
test_plan:
  image: docker.io/library/golang:1.25@sha256:${'0'.repeat(64)}
  tests: [go test ./...]
  checks: [go vet ./...]
`;
  const { person, repo, file } = queueProject(t);
  const attempt = (over = {}) => person.run(['policy', 'try', repo], [], false, over);
  put(file, 'version: 1\nenabled: true\n');
  assert.match((await attempt()).text, /accepts only documentation and runs no tests/);

  put(file, PLAN);
  const works = await attempt();
  assert.equal(works.code, 0, works.text);
  assert.match(
    works.text,
    /It works\.[\s\S]*Test works after 1 second: go test \.\/\.\.\.\n[\s\S]*Check works/,
  );
  assert.match(works.text, /This was a simulation/);

  const source = path.join(repo, 'queue.go');
  put(source, 'package queue // simulate: check fails go vet ./...\n');
  const check = await attempt();
  assert.equal(check.code, 1);
  assert.match(check.text, /Your tests work, but a check does not pass[\s\S]*Check FAILS/);
  put(source, 'package queue\n');
  put(path.join(repo, 'queue_test.go'), 'test("a", () => { simulate: fails })\n');
  const failing = await attempt();
  assert.equal(failing.code, 1);
  assert.match(failing.text, /It does not work yet[\s\S]*Test FAILS[\s\S]*cannot show that a change works/);

  const uncompiled: Sandbox = {
    ...createSimulatedSandbox(),
    run: async (...args) => ({
      ...(await createSimulatedSandbox().run(...args)),
      log: "Error: Cannot find module './build/Release/store.node'\n",
    }),
  };
  const missing = await attempt({
    runner: async () => ({ sandbox: async () => uncompiled, close: async () => undefined }) as never,
  });
  assert.match(missing.text, /is compiled while it is installed, and that does not happen here/);
  assert.doesNotMatch(failing.text, /is compiled while/);

  // Only what volunteers get is tested.
  put(path.join(repo, 'untracked_test.go'), 'test("b", () => { simulate: fails })\n');
  put(path.join(repo, 'queue_test.go'), 'package queue\n');
  assert.equal((await attempt()).code, 0);
  rmSync(path.join(repo, 'untracked_test.go'));

  const simulated = createSimulatedSandbox();
  const given: SuiteOptions[] = [];
  const watched: Sandbox = {
    ...simulated,
    run: (profile, tree, options, signal) => {
      given.push(options);
      return simulated.run(profile, tree, options, signal);
    },
  };
  const using = (sandbox: Sandbox) => ({
    runner: async () => ({ sandbox: async () => sandbox, close: async () => undefined }) as never,
  });
  await attempt(using(watched));
  put(file, PLAN.replace('test_plan:', 'test_plan:\n  timeout_minutes: 3'));
  await attempt(using(watched));
  const minutes = given.map(({ plan }) => plan!.command_ms / 60_000);
  assert.deepEqual(minutes, [10, 3], 'the same limits as for a volunteer');

  const none = { ...simulated, probe: async () => ({ ...(await simulated.probe()), available: false }) };
  const without = await attempt(using(none));
  assert.equal(without.code, 3);
  assert.match(
    without.text,
    /needs an isolated container[\s\S]*Docker or Podman is needed\. Nothing was run/,
  );
});

test('what was downloaded for a try stays until the person is finished', async (t) => {
  const { person, repo, file } = queueProject(t);
  put(
    file,
    `version: 1
enabled: true
quality: {test_profile: custom}
test_plan:
  image: docker.io/library/golang:1.25@sha256:${'0'.repeat(64)}
  tests: [go test ./...]
`,
  );
  const broken = path.join(repo, 'queue_test.go');
  put(broken, 'test("a", () => { simulate: fails })\n');
  const did: string[] = [];
  const simulated = createSimulatedSandbox();
  const sandbox: Sandbox = {
    ...simulated,
    run: (...given) => {
      did.push('run');
      return simulated.run(...given);
    },
  };
  const using = {
    runner: async () =>
      ({
        sandbox: async () => sandbox,
        close: async (options: { keep_images: boolean }) => did.push(`close ${options.keep_images}`),
      }) as never,
  };
  const { code, text } = await person.run(
    ['policy', 'try', repo],
    [
      [
        /Try again\?\s+1\. Yes\. I have changed my policy or my project/,
        () => {
          put(broken, 'package queue\n');
          return '1';
        },
      ],
    ],
    true,
    using,
  );
  assert.equal(code, 0, text);
  assert.match(text, /It does not work yet[\s\S]*Try again\?[\s\S]*It works\./);
  assert.deepEqual(did, ['run', 'run', 'close false']);

  did.length = 0;
  put(broken, 'test("a", () => { simulate: fails })\n');
  const enough = await person.run(
    ['policy', 'try', repo],
    [now(/No, I am finished/, /Try again\?/)],
    true,
    using,
  );
  assert.equal(enough.code, 1);
  assert.deepEqual(did, ['run', 'close false']);
});

test('check says when something that the file names is gone, and asks for nothing else', async (t) => {
  const { person, repo, file } = queueProject(t);
  put(
    file,
    `version: 1
enabled: true
tasks: {types: [tests]}
quality: {test_profile: custom}
test_plan:
  image: docker.io/library/node:24@sha256:${'0'.repeat(64)}
  tests: [npm run test:unit]
  checks: [./scripts/lint.sh]
changes: {allowed_paths: ["lib/**"]}
guidelines: [CONTRIBUTING.md, STYLE.md]
`,
  );
  const check = () => person.run(['policy', 'check', repo], [], false);
  const { code, text } = await check();
  assert.equal(code, 0, text);
  for (const gone of ['test:unit', 'scripts/lint.sh', 'lib/**', 'STYLE.md'])
    assert.ok(text.includes(gone), gone);
  assert.doesNotMatch(text, /CONTRIBUTING\.md.*not|policy init/);

  put(path.join(repo, 'package.json'), '{"scripts":{"test:unit":"node --test"}}\n');
  put(path.join(repo, 'scripts/lint.sh'), '#!/bin/sh\n');
  put(path.join(repo, 'lib/a.js'), '1\n');
  put(path.join(repo, 'STYLE.md'), 'Short.\n');
  assert.doesNotMatch((await check()).text, /Please check/);
});

test('by hand too, a policy about AI in the project is asked about, and never answered for the person', async (t) => {
  const question =
    /Only you can decide these[\s\S]*AI_POLICY\.md[\s\S]*Found in your project\. Software cannot tell[\s\S]*Do both hold together/;
  for (const answer of ['yes', 'no']) {
    const { person, repo, file } = queueProject(t, { fetch: registry().fetch });
    put(path.join(repo, 'AI_POLICY.md'), '# AI\n\nWe do not accept contributions written with AI.\n', 0o644);
    const { code, text } = await person.run(
      ['policy', 'init', repo],
      [
        ...FIRST.slice(0, -1),
        [/really be sent to you\?/, { pick: /Yes, send it/ }],
        [/How much may reach you\?[\s\S]*One at a time \(recommended\)/, ''],
        [/Whose AI makes the final check/, { pick: /Any volunteer/ }],
        [/Whose AI does the security review/, ''],
        [question, answer],
        [/What now\?/, { pick: /Save to my project/ }],
      ],
    );
    assert.equal(code, 0, text);
    assert.equal((await saved(file)).guidelines.includes('AI_POLICY.md'), answer === 'yes');
    const { text: checked } = await person.run(['policy', 'check', repo], [], false);
    for (const shown of [text, checked])
      assert.equal(/AI_POLICY\.md says in your own words[\s\S]*no work starts/.test(shown), answer === 'no');
  }
});

test('what was answered is not asked again when the AI runs a second time, also in a later setup', async (t) => {
  const answer = {
    proposals: [
      propose('quality.trusted_reviewers', 'octocat', ['MAINTAINERS.md', 1, 'Maintainer: @octocat']),
      propose('quality.trusted_reviewers', 'hubot', ['MAINTAINERS.md', 2, 'Maintainer: @hubot']),
    ],
    questions: [],
  };
  const { person, repo, file, jobs } = withReader(t, answer);
  put(`${repo}/MAINTAINERS.md`, 'Maintainer: @octocat\nMaintainer: @hubot\n', 0o644);
  execFileSync('git', ['add', 'MAINTAINERS.md'], { cwd: repo });
  put(file, 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n', 0o644);
  const again: Answer[] = [...more(/Let my AI read the project/), START];
  const first = await person.run(
    ['policy', 'init', repo],
    [
      ...again,
      [/Only you can decide these[\s\S]*octocat[\s\S]*hubot/, 'yes'],
      ...again,
      now(/Replace the file/),
    ],
  );
  assert.equal(first.code, 0, first.text);
  assert.deepEqual((await saved(file)).quality.trusted_reviewers, ['octocat', 'hubot']);
  const later = await person.run(['policy', 'init', repo], [...again, now(/Replace the file/)]);
  assert.equal(later.code, 0, later.text);
  assert.doesNotMatch(later.text, /Only you can decide/);
  assert.equal(jobs.length, 3);
});

test('turning the preview into real work later takes the first questions once more, with the old answers', async (t) => {
  const { person, repo, file } = queueProject(t);
  put(
    file,
    'version: 1\nenabled: true\ntasks: {types: [documentation, tests], approvers: [mona]}\nquality: {test_profile: node-test}\n',
    0o644,
  );
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      now(/Answer the first questions again/),
      [/What would you like\?[\s\S]*\[x\] Volunteers work on issues that I mark/, '1 2'],
      [/\[x\] Documentation\n[\s\S]*\[x\] Writing tests/, ''],
      [/Which pull requests\?/, ''],
      [/A volunteer \(your answer now\)/, ''],
      [/really be sent to you\?/, { pick: /Yes, send it/ }],
      [/One at a time \(your answer now\)[\s\S]*Press Enter to keep your answer/, ''],
      [/Whose AI makes the final check[\s\S]*Only me \(recommended\)/, { pick: /Any volunteer/ }],
      [/Whose AI does the security review[\s\S]*Any volunteer \(your answer now\)/, ''],
      now(/Replace the file/),
    ],
  );
  assert.equal(code, 0, text);
  const policy = await saved(file);
  assert.equal(policy.submission.mode, 'verified_only');
  assert.equal(policy.checks?.pull_requests, 'labelled');
  assert.deepEqual([policy.tasks.types, policy.tasks.approvers], [['documentation', 'tests'], ['mona']]);
});

test('leaving the tests to the project keeps what its workflows run out of reach, also in an older file', async (t) => {
  const { person, repo, file } = queueProject(t);
  put(
    path.join(repo, '.github/workflows/ci.yml'),
    'on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ./check.sh\n        working-directory: tools\n',
    0o644,
  );
  put(path.join(repo, 'tools/check.sh'), 'go test ./...\n', 0o755);
  const OLD = 'version: 1\nenabled: true\nchanges: {protected_paths: [secrets]}\n';
  put(file, OLD, 0o644);
  const answers: Answer[] = [
    now(/Answer the first questions again/),
    wish('3'),
    kinds('1 3'),
    [/Who should run your tests\?/, { pick: /My project does it itself/ }],
    [/really be sent/, ''],
    now(/Replace the file/),
  ];
  const again = await person.run(['policy', 'init', repo], answers);
  assert.equal(again.code, 0, again.text);
  assert.deepEqual((await saved(file)).changes.protected_paths, ['secrets', 'tools/check.sh']);
  assert.doesNotMatch(again.text, /Your workflows run/);

  put(file, 'mine\n', 0o644);
  const { code, text } = await person.run(['policy', 'init', repo], answers.slice(1));
  assert.equal(code, 0, text);
  assert.deepEqual((await saved(file)).changes.protected_paths, ['tools/check.sh']);
});

test('whoever leaves the tests to their own project is asked nothing about commands, and has nothing to try', async (t) => {
  const { fetch, asked } = registry();
  const { person, repo, file } = unusualProject(t, { fetch });
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      wish('3'),
      kinds('1 3 4'),
      [/Who should run your tests\?/, { pick: /My project does it itself/ }],
      [/really be sent/, { pick: /Yes, send it/ }],
      [/How much may reach you\?/, ''],
      [/Whose AI makes the final check/, { pick: /Any volunteer/ }],
      [/Whose AI does the security review/, ''],
      now(
        /Save to my project/,
        /No volunteer runs your tests[\s\S]*What now\?[\s\S]*suggest rules and a checklist\n/,
      ),
    ],
  );
  assert.equal(code, 0, text);
  assert.deepEqual(asked, []);
  assert.doesNotMatch(text.slice(text.indexOf('What now')), /not tried|container|image/);
  const policy = await saved(file);
  assert.deepEqual(policy.tasks.types.toSorted(), ['bugfix', 'documentation', 'improvement']);
  assert.equal(policy.quality.require_independent_test_run, false);

  const tried = await person.run(['policy', 'try', repo], [], false);
  assert.equal(tried.code, 0);
  assert.match(tried.text, /leaves the tests to your own project, so volunteers run nothing/);
  const checked = await person.run(['policy', 'check', repo], [], false);
  assert.match(checked.text, /three different accounts: one writes it and two review it\./);

  // Taking it back asks how they run, because now somebody has to know.
  const back = await person.run(
    ['policy', 'init', repo],
    [
      ...CHANGE,
      [/What is it about/, { pick: /How your project is tested/ }],
      [
        /How your project is tested/,
        { pick: /A volunteer runs your tests before you see a change \(now: no\)/ },
      ],
      [/A volunteer runs your tests/, { pick: /yes/ }],
      [/How do your tests run\?/, { pick: /node --test/ }],
      now(/Replace the file/),
    ],
  );
  assert.equal(back.code, 0, back.text);
  const { quality } = await saved(file);
  assert.deepEqual([quality.require_independent_test_run, quality.test_profile], [true, 'node-test']);
});

test('at a terminal the step is one line in the menu, and the same answers give the same file', async (t) => {
  const { person, repo, file } = queueProject(t, { fetch: registry().fetch });
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      now(/Tell the AI what it cannot see in your code/),
      [
        /nobody sees in the code which of them it is[\s\S]*What happens if something goes wrong/,
        { pick: /A lot is at stake/ },
      ],
      [
        /Three AIs of other people review each change, not 2[\s\S]*It takes longer[\s\S]*Do you also want stricter settings\?/,
        'yes',
      ],
      [/last look at every change\?[\s\S]*GitHub names/, 'octo_cat'],
      [/is not a GitHub name\.[\s\S]*GitHub names/, 'octocat, hubot'],
      [/For example[\s\S]*What is it for, and who uses it\?/, 'Shows nurses who gets which medicine.'],
      [/Do you want to say more\?/, { pick: /Who might attack it/ }],
      [/name no weakness that is still open/, 'A wrong dose must never be shown.'],
      [/Do you want to say more\?/, { pick: /What wins/ }],
      [/What wins/, { pick: /1\. security/ }],
      [/Do you want to say more\?[\s\S]*What wins[^\n]*now: security/, ''],
      now(/Save to my project/, /What now\?(?![\s\S]*Tell the AI what)/),
    ],
  );
  assert.equal(code, 0, text);
  const policy = await saved(file);
  assert.deepEqual(
    [policy.about?.risk, policy.about?.purpose, policy.about?.threats, policy.about?.priorities],
    ['high', 'Shows nurses who gets which medicine.', 'A wrong dose must never be shown.', ['security']],
  );
  assert.deepEqual([policy.quality.independent_reviews, policy.changes.max_files], [3, 3]);
  assert.deepEqual(policy.quality.trusted_reviewers, ['octocat', 'hubot']);
});

test('at a terminal too, what an AI thinks about the stakes waits for the three answers', async (t) => {
  const { person, repo, file } = withReader(t, {
    proposals: [propose('about.risk', 'low')],
    questions: [],
  });
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      ...FIRST,
      ...WITH_AI,
      START,
      now(/Tell the AI what/),
      [
        /Your AI thinks: not much happens if something goes wrong\.\n[^\n]*own idea[\s\S]*What happens if something goes wrong/,
        { pick: /Not much/ },
      ],
      [/What is it for/, ''],
      [/Do you want to say more\?/, ''],
      now(/More: let my AI/),
      [/More:/, { pick: PLAIN }],
    ],
  );
  assert.equal(code, 0, text);
  assert.doesNotMatch(text, /Is this how much is at stake|Only you can decide these|stricter settings/);
  assert.equal((await saved(file)).about?.risk, 'low');
});
