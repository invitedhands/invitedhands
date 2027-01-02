import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { POLICY_PATH, parsePolicy } from '@invitedhands/protocol';
import { Folder } from '../../src/discovery/folder.ts';
import { ProjectSetup } from '../../src/maintainer/project.ts';
import { checkPolicyText } from '../../src/policy/check.ts';
import { mit } from '../licence-text.ts';
import { linkFolder } from '../system.ts';
import { type Answer, offline, Person, put, ROOT } from './helpers.ts';

function maintainer(t: TestContext): { person: Person; repo: string; file: string } {
  const person = new Person(t, 'mona', { fetch: offline });
  const repo = path.join(person.home, 'repo');
  mkdirSync(path.join(repo, '.git'), { recursive: true });
  put(path.join(repo, '.git/config'), '[remote "origin"]\n\turl = https://github.com/mona/repo.git\n');
  return { person, repo, file: path.join(repo, POLICY_PATH) };
}

/** Comes once after the first saved file of a project. `cra.test.ts` has what follows a yes. */
const ASKS = 'version: 1\nenabled: true\ntasks: {types: [documentation]}\n';
/** From the first question to the last, for documentation and nothing else. */
const DOCS: Answer[] = [
  [/What would you like\?/, '3'],
  [/What kind of work\?/, '1'],
  [/really be sent to you\?/, ''],
];
const now = (pick: RegExp): Answer => [/What now/, { pick }];
const NO_LAW: Answer = [/The EU has a new law about the security of software/, { pick: /No, thanks/ }];

test('a few plain questions create a valid policy, explained before it is written', async (t) => {
  const { person, repo, file } = maintainer(t);
  const answers = (last: RegExp, ...then: Answer[]) =>
    person.run(
      ['policy', 'init', repo],
      [
        [/What would you like\?/, '3'],
        [/What kind of work\?/, '2 3'],
        [/Who should run your tests\?/, ''],
        [/really be sent to you\?/, { pick: /Yes, send it/ }],
        [/How much may reach you\?/, ''],
        [/Whose AI makes the final check[\s\S]*Only me \(recommended\)/, { pick: /Any volunteer/ }],
        [/Whose AI does the security review[\s\S]*Any volunteer \(recommended\)/, ''],
        [/How do your tests run/, { pick: /npm test/ }],
        [
          /This is your policy:[\s\S]*While 1 pull request of ours waits for you, nothing new starts[\s\S]*What now/,
          { pick: last },
        ],
        ...then,
      ],
    );
  assert.equal((await answers(/Stop without saving/)).code, 5);
  assert.ok(!existsSync(file));
  const { code, text } = await answers(/Save to my project/);
  assert.equal(code, 0, text);
  const result = await parsePolicy(readFileSync(file, 'utf8'));
  assert.ok(result.ok);
  assert.deepEqual(result.policy.tasks.types, ['tests', 'bugfix']);
  assert.equal(result.policy.quality.test_profile, 'npm-test');
  assert.equal(result.policy.submission.mode, 'verified_only');
  assert.equal(result.policy.checks, undefined, 'off, and not even mentioned');
  const written = text.slice(text.indexOf('Written:'));
  assert.doesNotMatch(readFileSync(file, 'utf8') + written, /ai-check-welcome/);
  assert.match(text, /no\s*package-lock\.json|needs a package-lock\.json/, 'a likely mistake is pointed out');
  assert.match(written, /Nothing was committed or pushed[\s\S]*1\. Your tests were not tried yet/);
  assert.match(
    written,
    /policy try\n {2}2\. Put the file on GitHub[\s\S]*git add \.github\/ai-contributions\.yml[\s\S]*git push/,
  );
  // The name comes from this checkout, so every command is complete. "ask" says when a label is needed, and which.
  assert.doesNotMatch(written, /ai-contribution-welcome|<owner/);
  assert.match(written, /invitedhands ask mona\/repo[\s\S]*invitedhands inbox mona\/repo/);
  assert.ok(
    written.includes('https://github.com/mona/repo/pulls?q=is%3Apr%20is%3Aopen%20head%3Aai-contribution%2F'),
  );
  const line = /Only if you like: [^\n]*README[^\n]*\n {2}(Do you pay for Claude\?.*supporters\.md\)\.)/;
  assert.match(written, line);
  const guide = readFileSync(`${ROOT}docs/guides/maintainers-reference.md`, 'utf8');
  assert.ok(guide.includes(line.exec(written)![1]!), 'the guide has the same line');
  const again = await person.run(
    ['policy', 'init', repo],
    [[/What would you like to do\?|Save/, { pick: /Save/ }]],
  );
  assert.doesNotMatch(again.text, /README/, 'offered once');
});

test('checks of existing pull requests are one answer more, and the second label is not forgotten', async (t) => {
  const { person, repo, file } = maintainer(t);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      [/What would you like\?/, '3 4'],
      [/What kind of work\?/, '1'],
      [/Which pull requests\?/, ''],
      [/Who should run your tests\?/, ''],
      [/really be sent to you\?/, ''],
      [/How do your tests run\?[\s\S]*There are none/, { pick: /node --test/ }],
      [/volunteers check it once, whoever wrote it[\s\S]*What now/, { pick: /Save to my project/ }],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(
    text,
    /put the label "ai-check-welcome" on it\. One label asks for one check\. [^\n]*https:\/\/github\.com\/mona\/repo\/labels\n/,
  );
  const result = await parsePolicy(readFileSync(file, 'utf8'));
  assert.ok(result.ok);
  assert.deepEqual(result.policy.checks?.eligible_labels, ['ai-check-welcome']);
  assert.equal(result.policy.quality.test_profile, 'node-test');

  put(file, `${ASKS}checks: {}\n`, 0o644);
  const untested = await person.run(['policy', 'check', repo], [], false);
  assert.match(untested.text, /changes code cannot pass that check, because no tests are run/);
});

test('nothing is written without a yes, never through a link, and never from a script', async (t) => {
  const { person, repo, file } = maintainer(t);
  put(file, 'mine\n');
  const stopped = await person.run(['policy', 'init', repo], [...DOCS, now(/Stop without saving/)]);
  assert.match(stopped.text, /There is a \S+ already, but it does not work\.[^\n]*Saving would replace it/);
  assert.equal((await person.run(['policy', 'init', repo], [], false)).code, 2);
  assert.equal(readFileSync(file, 'utf8'), 'mine\n');
  assert.equal((await person.run(['policy', 'init', repo], [...DOCS, now(/Replace the file/)])).code, 0);

  const other = maintainer(t);
  const target = path.join(other.person.home, 'elsewhere');
  mkdirSync(target);
  linkFolder(target, path.join(other.repo, '.github'));
  assert.equal((await other.person.run(['policy', 'init', other.repo])).code, 1);
  assert.ok(!existsSync(path.join(target, 'ai-contributions.yml')));
});

test('replacing a file keeps the settings of other tools, and never drops them silently', async (t) => {
  const { person, repo, file } = maintainer(t);
  put(
    file,
    'version: 1\nenabled: maybe\ntasks:\n  max_active: 3\n# for the bot\nx-bot:\n  level: 2 # low\n  text: "a: b"\nx-other: [1]\n',
  );
  assert.equal((await person.run(['policy', 'init', repo], [...DOCS, now(/Replace the file/)])).code, 0);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /# for the bot\nx-bot:\n {2}level: 2 # low\n {2}text: "a: b"\nx-other: \[ ?1 ?\]\n$/);
  assert.doesNotMatch(text, /max_active: 3|^enabled: maybe/m);
  const result = await parsePolicy(text);
  assert.ok(result.ok, 'and the file is valid');

  put(file, 'version: 1\nx-bot: {level\n');
  const broken = await person.run(['policy', 'init', repo]);
  assert.equal(broken.code, 1);
  assert.match(broken.text, /settings of other tools[\s\S]*Nothing was written/);
  assert.equal(readFileSync(file, 'utf8'), 'version: 1\nx-bot: {level\n');
});

test('text typed into an answer stays text', async (t) => {
  const setup = await ProjectSetup.begin(new Folder(maintainer(t).repo));
  setup.change('tasks.types', ['documentation']);
  const label = 'ok"], types: [bugfix] #';
  setup.change('tasks.eligible_labels', [label]);
  const result = await parsePolicy(setup.fileText);
  assert.ok(result.ok);
  assert.deepEqual(
    [result.policy.tasks.eligible_labels, result.policy.tasks.types],
    [[label], ['documentation']],
  );
  for (const hidden of ['ok"]\n  types: [bugfix] #', 'ok\u3164'])
    assert.throws(
      () => setup.change('tasks.eligible_labels', [hidden]),
      /Label that approves an issue: must be one line without control or invisible/,
    );
});

test('a condition in the licence comes with a clear notice and can still be dropped', async (t) => {
  const { person, repo } = maintainer(t);
  // It is one of the details, because hardly any project wants it.
  const start: Answer[] = [
    [/What would you like\?/, '3'],
    [/What kind of work\?/, '1'],
    [/really be sent to you\?/, ''],
    [/What now/, { pick: /Show details/ }],
    [/What do you want to do/, { pick: /Change or add/ }],
    [/What is it about/, { pick: /What you tell people/ }],
    [/What you tell people/, { pick: /How you ask for help \(now: as a voluntary invitation\)/ }],
  ];
  const notice =
    /does not create the condition[\s\S]*probably no longer open source[\s\S]*Ask a lawyer[\s\S]*want to announce such a condition/;
  const dropped = await person.run(
    ['policy', 'init', repo],
    [
      ...start,
      [notice, 'no'],
      now(/Show details/),
      [/What do you want to do/, { pick: /Show the whole file/ }],
      now(/Stop/),
    ],
  );
  assert.match(dropped.text, /\nversion: 1\n/);
  assert.doesNotMatch(dropped.text, /license_condition/);
  const kept = await person.run(
    ['policy', 'init', repo],
    [
      ...start,
      [notice, 'yes'],
      [/Licence file/, 'LICENSE'],
      [/jobs a month/, '2'],
      [/Who must contribute/, 'commercial use'],
      [/another way/, ''],
      [
        /your licence asks for contributions\. This program enforces nothing[\s\S]*What now/,
        { pick: /Save/ },
      ],
    ],
  );
  assert.equal(kept.code, 0, kept.text);
});

test('check warns when a standard licence contradicts the condition', async (t) => {
  const { person, repo } = maintainer(t);
  put(
    path.join(repo, POLICY_PATH),
    `${ASKS}invitation:\n  mode: license_condition\n  condition: {terms: LICENSE, contributions_per_month: 1, applies_to: all use}\n`,
  );
  assert.match(
    (await person.run(['policy', 'check', repo], [], false)).text,
    /LICENSE is named as the licence, but it is not here/,
  );
  put(path.join(repo, 'LICENSE'), mit());
  const { code, text } = await person.run(['policy', 'check', repo], [], false);
  assert.equal(code, 0);
  assert.match(text, /looks like the unchanged MIT License, which already allows use without contributing/);
  put(
    path.join(repo, 'LICENSE'),
    `${mit()}Additional terms: commercial users contribute two reviews a month.`,
  );
  assert.doesNotMatch((await person.run(['policy', 'check', repo], [], false)).text, /unchanged MIT/);
});

test('mistakes are explained with line, place and fix', async () => {
  const cases: [string, number | null, string, RegExp][] = [
    ['version: 1\nenabled: true\ntask:\n  max_active: 1\n', 3, 'task', /Did you mean "tasks"\?/],
    ['version: 1\nenabled: true\nmax_files: 3\n', 3, 'max_files', /It belongs under "changes:"/],
    [
      'version: 1\nenabled: true\nchanges:\n  max_files: 900\n',
      4,
      'changes.max_files',
      /most that is possible is 20/,
    ],
    ['version: 1\nenabled: yes please\n', 2, 'enabled', /true or false/],
    ['version: 1\nx-other-tool: {a: 1}\nenabled: yes please\n', 3, 'enabled', /true or false/],
    [
      'version: 1\nenabled: true\nchanges:\n  protected_paths:\n    - migrations/\n',
      5,
      'changes.protected_paths.0',
      /without a slash at the end/,
    ],
    ['version: 2\nenabled: true\n', 1, 'version', /version: 1/],
    ['enabled: true\n', 1, 'version', /version: 1/],
    ['version: 1\nenabled: true\ntasks:\n\tmax_active: 1\n', 4, 'YAML', /spaces instead of tabs/],
    [
      'version: 1\nenabled: true\nquality:\n  require_security_review: false\n',
      4,
      'quality.require_security_review',
      /cannot be changed/,
    ],
    [
      'version: 1\nenabled: true\ntasks:\n  types: [bugfix]\n',
      null,
      'quality.test_profile',
      /Choose another test_profile/,
    ],
  ];
  for (const [text, line, where, fix] of cases) {
    const result = await checkPolicyText(text);
    assert.ok(!result.ok, text);
    const [problem] = result.problems;
    assert.equal(problem!.where, where);
    assert.match(problem!.fix, fix);
    if (line !== null) assert.equal(problem!.line, line, where);
  }
});

test('reviewers that the maintainer trusts are shown with their price, and one alone is a risk', async (t) => {
  const { person, repo, file } = maintainer(t);
  const check = async (more: string) => {
    put(file, `${ASKS}${more}\n`, 0o644);
    const { code, text } = await person.run(['policy', 'check', repo], [], false);
    assert.equal(code, 0, text);
    return text;
  };
  const two = await check('quality: {trusted_reviewers: [octocat, hubot]}');
  assert.match(
    two,
    /The final check of every change is made by the AI of one of these people: octocat and hubot, after everything else has passed\.[\s\S]*Work waits until one of them has time/,
  );
  assert.doesNotMatch(two, /Only octocat can make/);
  assert.match(
    await check('quality: {trusted_reviewers: [octocat]}'),
    /Only octocat can make the final check that every change needs[\s\S]*changes that they write themselves need a second person under trusted_reviewers/,
  );
  assert.match(
    await check('quality: {trusted_reviewers: [ada, bob, eve], final_checks: 2}'),
    /made by the AI of 2 of these people: ada, bob and eve[\s\S]*until 2 of them have time/,
  );
  assert.match(
    await check('quality: {trusted_reviewers: [ada, bob], own_checks_after_days: 1}'),
    /within 1 day, your own AI may finish the checks[\s\S]*The final check stays with those whom you named for it/,
  );
  const both = await check('quality: {security_reviewers: [octocat], trusted_reviewers: [octocat, hubot]}');
  assert.match(
    both,
    /The security review of every change is done by the AI of octocat, again for each version\. Work waits until that person has time/,
  );
  assert.match(both, /The security review and the final check stay with those whom you named for them/);
  assert.match(both, /Only octocat can do the security review[\s\S]*second person under security_reviewers/);
  assert.doesNotMatch(both, /Only octocat can make/);
  const more = await check('quality: {independent_reviews: 4, security_reviewers: [octocat]}');
  assert.match(
    more,
    /With 4 reviews, every change needs a security review by 2 different people\. You named 1/,
  );
  assert.doesNotMatch(more, /Only octocat can do/);
  const few = await check('volunteers: {only: [ada, bob]}');
  assert.match(few, /Only people whom you named may help: ada and bob\. Everybody can read these names/);
  assert.match(
    few,
    /One change needs 3 different people\. Your list has 2, so nothing would ever be finished/,
  );
  for (const enough of [
    'volunteers: {only: [ada, bob, eve]}',
    'volunteers: {only: [ada, bob]}\nquality: {security_reviewers: [eve]}',
  ])
    assert.doesNotMatch(await check(enough), /nothing would ever be finished/);
  assert.doesNotMatch(
    (await check('')).split('It means:')[1]!,
    /trust|split large work/,
    'nothing is said about what nobody chose',
  );
  assert.match(
    await check('plans: {}'),
    /label "ai-plan-welcome" on an issue that is too large for one change, volunteers suggest how to split it/,
  );
});

test('changing one thing keeps everything else in the file, also groups with nothing below them', async (t) => {
  const { person, repo, file } = maintainer(t);
  const before =
    'version: 1\nenabled: true\nquality: {trusted_reviewers: [octocat, hubot]}\nchecks: {}\nplans: {max_active: 2}\n';
  put(file, before, 0o644);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [
      [/What now\?/, { pick: /Show details/ }],
      [/What do you want to do\?/, { pick: /Change or add/ }],
      [/What is it about\?/, { pick: /What stays off limits/ }],
      [/What stays off limits/, { pick: /Files nobody may change/ }],
      [/Files nobody may change/, 'secrets'],
      [/What now\?/, { pick: /Replace the file/ }],
      NO_LAW,
    ],
  );
  assert.equal(code, 0, text);
  const [old, now] = [await parsePolicy(before), await parsePolicy(readFileSync(file, 'utf8'))];
  assert.ok(old.ok && now.ok);
  assert.deepEqual(now.policy.changes.protected_paths, ['secrets']);
  assert.deepEqual({ ...now.policy, changes: old.policy.changes }, old.policy);
});

test('check says when the tests are left to the project and nothing there runs them', async (t) => {
  const { person, repo, file } = maintainer(t);
  const check = async (types: string) => {
    put(
      file,
      `version: 1\nenabled: true\ntasks: {types: [${types}]}\nquality: {require_independent_test_run: false}\n`,
      0o644,
    );
    const { code, text } = await person.run(['policy', 'check', repo], [], false);
    assert.equal(code, 0, text);
    return text;
  };
  const NOBODY =
    /I found no tests in \.github\/workflows that run on pull requests[\s\S]*nobody runs any tests/;
  assert.match(await check('bugfix'), NOBODY);
  assert.doesNotMatch(await check('documentation'), NOBODY);
  put(
    path.join(repo, '.github/workflows/ci.yml'),
    'on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: go test ./...\n',
  );
  const text = await check('bugfix');
  assert.doesNotMatch(text, NOBODY);
  // Its steps are out of our sight, so nothing may be said that could be wrong.
  put(
    path.join(repo, '.github/workflows/ci.yml'),
    'on: pull_request\njobs:\n  test:\n    uses: acme/shared/.github/workflows/test.yml@v1\n',
  );
  assert.match(await check('bugfix'), /such as a ready-made step or another service/);
  assert.match(text, /No volunteer runs your tests\. Your project does it itself/);
  assert.match(text, /Each change needs three different accounts/);
});

test('check names scripts that decide the tests of the project, and workflows that trust strangers', async (t) => {
  const { person, repo } = maintainer(t);
  const add = (name: string, text: string): string => put(path.join(repo, name), text, 0o644);
  const workflow = (name: string, text: string): string => add(`.github/workflows/${name}`, text);
  const job = (where: string, ...steps: string[]): string =>
    `jobs:\n  test:\n    runs-on: ${where}\n    steps:\n${steps.map((step) => `      - ${step}\n`).join('')}`;
  const TARGET = 'on: pull_request_target\n';
  const checkout = (ref: string): string => `{uses: actions/checkout@v4, with: {ref: "${ref}"}}`;
  add('scripts/test.sh', 'npm test\n');
  add('test/run.js', '');
  add('package.json', '{"scripts": {"verify": "node test/run.js"}}');
  workflow(
    'ci.yml',
    `on: pull_request\n${job('ubuntu-latest', 'run: bash scripts/test.sh', 'run: npm run verify')}`,
  );
  const policy = (settings: string): string => add(POLICY_PATH, `version: 1\nenabled: true\n${settings}\n`);
  const check = async (): Promise<string> => (await person.run(['policy', 'check', repo], [], false)).text;
  const OWN = 'quality: {require_independent_test_run: false}';

  policy(OWN);
  assert.match(
    await check(),
    /Your workflows run scripts\/test\.sh, test\/run\.js, and volunteers could change/,
  );
  policy(`${OWN}\nchanges: {protected_paths: [scripts/test.sh, test/run.js]}`);
  const closed = await check();
  assert.doesNotMatch(closed, /Your workflows run|secure-use/);
  policy('quality: {test_profile: npm-test}');
  assert.doesNotMatch(await check(), /Your workflows run/, 'a volunteer runs the tests of the policy');

  workflow('head.yml', TARGET + job('ubuntu-latest', checkout(`\${{ github.event.pull_request.head.sha }}`)));
  workflow('merge.yml', TARGET + job('ubuntu-latest', 'run: git fetch origin "refs/pull/$N/merge"'));
  const theirs = `{repository: "\${{ github.event.pull_request.head.repo.full_name }}"}`;
  workflow('fork.yml', TARGET + job('ubuntu-latest', `{uses: actions/checkout@v4, with: ${theirs}}`));
  workflow('own.yml', `on: [push, pull_request]\n${job('[self-hosted, linux]', 'run: npm test')}`);
  workflow('group.yml', `on: {pull_request: {}}\n${job('{labels: self-hosted}', 'run: npm test')}`);
  workflow(
    'matrix.yml',
    `on: pull_request\njobs:\n  test:\n    strategy: {matrix: {os: [ubuntu-latest, self-hosted]}}\n    runs-on: \${{ matrix.os }}\n    steps: [{run: npm test}]\n`,
  );
  // Nothing of the change runs in these.
  workflow(
    'label.yml',
    TARGET + job('ubuntu-latest', 'uses: actions/labeler@v5', 'uses: actions/checkout@v4'),
  );
  const base = checkout(`\${{ github.event.pull_request.base.sha }}`);
  workflow('base.yml', TARGET + job('ubuntu-latest', base, 'run: git fetch --tags && npm test'));
  workflow('release.yml', `on: {push: {tags: ['v*']}}\n${job('self-hosted', 'run: npm publish')}`);
  workflow('broken.yml', 'on: [pull_request_target\n');
  const said = await check();
  for (const name of ['head', 'merge', 'fork'])
    assert.match(said, new RegExp(`${name}\\.yml starts on pull_request_target and seems to fetch`));
  for (const name of ['own', 'group', 'matrix'])
    assert.match(said, new RegExp(`${name}\\.yml runs pull requests on a computer`));
  assert.doesNotMatch(said, /(?:ci|label|base|release|broken)\.yml/);
});

test('check and save say what the files of other tools mean, as the board reads them', async (t) => {
  const { person, repo } = maintainer(t);
  const theirs = path.join(repo, 'ai-policy.yaml');
  const check = async (submission: string): Promise<string> => {
    put(path.join(repo, POLICY_PATH), `${ASKS}submission: {${submission}}\nguidelines: []\n`);
    return (await person.run(['policy', 'check', repo], [], false)).text;
  };
  const file = (name: string): string =>
    readFileSync(new URL(`../../../interop/test/fixtures/ai-policy/${name}.yaml`, import.meta.url), 'utf8');
  const SEND = 'mode: verified_only';

  put(theirs, file('ai-allowed'));
  assert.doesNotMatch(await check(SEND), /another file about AI/i);

  put(theirs, file('ai-disallowed'));
  for (const submission of [SEND, 'mode: preview'])
    assert.match(
      await check(submission),
      /No work can start here, because of another file about AI: ai-policy\.yaml sets/,
    );
  put(path.join(repo, POLICY_PATH), 'version: 1\nenabled: true\ntasks: {types: []}\nwatch: true\n');
  const { text } = await person.run(['policy', 'check', repo], [], false);
  assert.doesNotMatch(
    text,
    /another file about AI/,
    'whoever only wants to be protected asks nobody for work',
  );

  put(theirs, file('ai-allowed').replace('  stance: generated', '$&\n  humanReview: required'));
  const asks = await check(SEND);
  assert.match(
    asks,
    /wants a person who confirms this about each change: "[^"]+"[^\n]*there will be less of it/,
  );
  assert.doesNotMatch(await check('mode: preview'), /another file about AI/i, 'nothing is submitted there');

  // Our own file says it first, so it stands there once.
  const own = await check(`${SEND}, sign_off: dco`);
  assert.equal(own.split('there will be less of it').length, 2, own);
  assert.match(own, /certifies the Developer Certificate of Origin\. Only a person can do that/);
});

test('check looks for a script in the folder in which the command runs', async (t) => {
  const { person, repo } = maintainer(t);
  put(path.join(repo, 'web/tools/check.js'), '', 0o644);
  put(path.join(repo, 'tools/top.js'), '', 0o644);
  const plan = (...tests: string[]): string =>
    `quality: {test_profile: custom}\ntest_plan:\n  image: docker.io/library/node:24@sha256:${'a'.repeat(64)}\n  tests: ${JSON.stringify(tests)}`;
  put(
    path.join(repo, POLICY_PATH),
    `version: 1\nenabled: true\n${plan('cd web && node tools/check.js', 'node tools/top.js', 'cd web && node tools/top.js')}\n`,
    0o644,
  );
  const { text } = await person.run(['policy', 'check', repo], [], false);
  assert.deepEqual(
    [...text.matchAll(/starts (\S+), which is not here/g)].map(([, script]) => script),
    ['web/tools/top.js'],
    text,
  );
});

test('check writes out no control characters from the names of settings', async (t) => {
  const text = 'version: 1\nenabled: true\n"color\\u001b[31m": 1\n';
  const control = /[^\P{Cc}\n]/u;
  const result = await checkPolicyText(text);
  assert.ok(!result.ok);
  assert.equal(result.problems[0]!.where, 'color[31m');
  assert.doesNotMatch(Object.values(result.problems[0]!).join('\n'), control);
  const { person, repo, file } = maintainer(t);
  put(file, text);
  const printed = await person.run(['policy', 'check', repo]);
  assert.equal(printed.code, 1, printed.text);
  assert.match(printed.text, /this setting does not exist/);
  assert.doesNotMatch(printed.text, control);
});
