import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type FoundNeed, NEEDS, type Need, needs, type OnGitHub } from '../../src/draft/needs.ts';
import { type Files, write } from './projects.ts';

/** The pages are made up. What they look like follows 20 public projects that this was tried with. */

const README = '# Tidy\n\nA small program that puts dates in order for you and for the rest of the team.\n';
const find = (t: TestContext, need: Need, files: Files, online?: OnGitHub): FoundNeed =>
  needs(write(t, files), online).find((item) => item.need === need)!;
/** Such as `there SECURITY.md:3`. */
const short = ({ state, source }: FoundNeed): string =>
  source ? `${state} ${source.path}${source.line === null ? '' : `:${source.line}`}` : state;

const online = (private_reports: boolean | null, releases: OnGitHub['releases'] = null): OnGitHub => ({
  private_reports,
  releases,
});
const FORM = 'https://github.com/org/tidy/security/advisories/new';

test('every point is answered in the order of the table, and none twice', (t) => {
  const found = needs(write(t, { 'README.md': README }));
  assert.deepEqual(
    found.map(({ need }) => need),
    Object.keys(NEEDS),
  );
  for (const { need, says, check } of found)
    for (const text of [says, check ?? '', NEEDS[need].title])
      assert.doesNotMatch(text, /\b(?:compl(?:y|ies|iant|iance)|certif\w+|conform\w*)\b/i, need);
});

test('a way to report in private is recognised by what the sentence says', (t) => {
  const pages: [page: string, wanted: string][] = [
    ['To report a problem, write to safety@tidy.dev.', 'there SECURITY.md:3'],
    ['**Do not** open an issue. Instead, send an email to **security@tidy.dev**.', 'there SECURITY.md:3'],
    [`Please open [a draft](${FORM}).`, 'there SECURITY.md:3'],
    ['Use the [Security tab](https://github.com/org/tidy/security).', 'there SECURITY.md:3'],
    ['<!--\nCopyright by Jo <jo@tidy.dev>\n-->\nBe careful.', 'ask SECURITY.md'],
    ['Copyright by Jo <jo@tidy.dev>', 'ask SECURITY.md'],
    ['We no longer read reports sent to old@tidy.dev.', 'ask SECURITY.md'],
    ['Write to security@example.com.', 'ask SECURITY.md'],
    ['Please contact [Jo](https://jo.dev/) by mail.', 'ask SECURITY.md'],
    ['See https://tidy.dev/security.', 'ask SECURITY.md'],
    ['Please do not open a public issue, but write to security@tidy.dev.', 'there SECURITY.md:3'],
    ["Don't report it publicly; instead, mail jo@tidy.dev.", 'there SECURITY.md:3'],
    ['Never write to old@tidy.dev about issues, but ask Jo.', 'ask SECURITY.md'],
    ['Do not send issues to jo@tidy.dev.', 'ask SECURITY.md'],
    ['Be careful. <!-- Write to old@tidy.dev. --> Thank you.', 'ask SECURITY.md'],
    ['<!-- old --> Write to jo@tidy.dev.', 'there SECURITY.md:3'],
    ['```\nreport to a@tidy.dev\n```', 'ask SECURITY.md'],
    ['Use this section to tell people how to report a vulnerability.', 'missing SECURITY.md:3'],
  ];
  for (const [page, wanted] of pages)
    assert.equal(
      short(find(t, 'private_reports', { 'SECURITY.md': `# Security\n\n${page}\n` })),
      wanted,
      page,
    );
  assert.equal(short(find(t, 'private_reports', { 'README.md': README }, online(true))), 'missing');
});

test('a licence and tests with another name than usual are not called missing', (t) => {
  for (const name of [
    'LICENSE-APACHE',
    'LICENSE.rst',
    'license',
    'UNLICENSE',
    'COPYING.LESSER',
    'LICENSES/MIT.txt',
  ])
    assert.equal(short(find(t, 'licence', { [name]: 'x\n' })), `ask ${name}`);
  for (const name of ['licensing.py', 'src/LICENSE-x', 'examples/LICENSES/MIT.txt'])
    assert.equal(short(find(t, 'licence', { [name]: 'x\n' })), 'missing', name);
  for (const name of [
    'a_test.go',
    'src/a.test.ts',
    'src/b.spec.mjs',
    'pkg/test_a.py',
    'lib/a_spec.rb',
    'src/OrderTests.cs',
    'src/main/OrderTest.java',
  ])
    assert.equal(short(find(t, 'tests', { [name]: 'x\n' })), `ask ${name}`);
  for (const name of ['src/latest.java', 'src/contest.go', 'src/test.ts', 'src/Test.java'])
    assert.equal(short(find(t, 'tests', { [name]: 'x\n' })), 'missing', name);
});

test('a form that does not open is no way to report', (t) => {
  const files = { '.github/SECURITY.md': `Report it here: ${FORM}\n` };
  const state = (open: boolean | null) => find(t, 'private_reports', files, online(open));
  assert.deepEqual([state(true).state, state(true).check], ['there', null]);
  assert.deepEqual([state(false).state, state(null).state], ['missing', 'there']);
  assert.match(state(null).check!, /only when private reports are switched on/);
  const both = { 'SECURITY.md': `Report it at ${FORM}\nor write to security@tidy.dev\n` };
  assert.equal(short(find(t, 'private_reports', both, online(false))), 'there SECURITY.md:2');
});

test('how long something is repaired has to be said, not only touched', (t) => {
  const cases: [files: Files, wanted: string][] = [
    [{ 'SUPPORT.md': '# Support\n\nOnly the newest version gets repairs.\n' }, 'there SUPPORT.md:3'],
    [
      { 'SECURITY.md': '| Version | |\n| --- | --- |\n| 1.x | :x: |\n| 2.x | :white_check_mark: |\n' },
      'there SECURITY.md:4',
    ],
    [
      {
        'SECURITY.md':
          'Security fixes follow [this](docs/a-very-long-name.md#x): only the most recent release.\n',
      },
      'there SECURITY.md:1',
    ],
    [{ 'SUPPORT.md': 'Ask in the forum which versions are supported.\n' }, 'ask SUPPORT.md:1'],
    [{ 'README.md': `${README}## Supported versions\n` }, 'ask README.md:4'],
    [{ 'README.md': `${README}![Version](https://badge.dev/version.svg)\n` }, 'missing'],
    [{ 'README.md': `${README}Documentation: https://tidy.dev/\n` }, 'ask'],
    [
      {
        'SECURITY.md':
          'Use this section to tell people about which versions are supported.\n| 5.1.x | :white_check_mark: |\n',
      },
      'ask SECURITY.md:1',
    ],
  ];
  for (const [files, wanted] of cases)
    assert.equal(short(find(t, 'repairs', files)), wanted, JSON.stringify(files));
  const dated = find(t, 'repairs', { 'SUPPORT.md': 'Version 2 gets security fixes until March 2032.\n' });
  assert.deepEqual([dated.state, dated.check], ['there', 'Is the date still right?']);
});

test('releases come from GitHub, and without an answer from there nothing is called missing', (t) => {
  const none = { 'README.md': README };
  const said = find(t, 'changes', none, online(null, { count: 14, last: '2026-12-03T10:00:00Z' }));
  assert.deepEqual([said.state, said.says], ['there', '14 releases at GitHub, the last on 3 December 2026.']);
  assert.equal(short(find(t, 'changes', none, online(null, { count: 0, last: null }))), 'missing');
  assert.equal(short(find(t, 'changes', none)), 'ask');
  assert.equal(
    short(find(t, 'changes', { 'CHANGELOG.md': '# Changes\n\n## [1.2.0]\n' })),
    'there CHANGELOG.md:3',
  );
  assert.equal(short(find(t, 'changes', { 'CHANGES.md': 'See the website.\n' })), 'ask CHANGES.md');
  assert.match(find(t, 'changes', { 'CHANGELOG.md': 'a'.repeat(300_000) }).says, /too large/);
});

test('a list of components has exact versions', (t) => {
  const named = '{"dependencies": {"left": "^1.0.0"}}';
  const cases: [Files, string][] = [
    [{ 'package.json': named, 'package-lock.json': '{}' }, 'there package-lock.json'],
    [{ 'go.mod': 'module tidy\n' }, 'there go.mod'],
    [{ 'dist/tidy.cdx.json': '{}', 'sbom/tidy.spdx.json': '{}' }, 'there sbom/tidy.spdx.json'],
    [{ 'package.json': named }, 'missing package.json'],
    [{ 'package.json': '{"name": "tidy"}' }, 'there package.json'],
    [{ 'index.html': '<p>Hello</p>' }, 'ask'],
    [{ 'examples/one/package-lock.json': '{}' }, 'ask'],
  ];
  for (const [files, wanted] of cases)
    assert.equal(short(find(t, 'components', files)), wanted, JSON.stringify(files));
});

test('chapters count, and lines of code do not', (t) => {
  const removal = (text: string) => short(find(t, 'removal', { 'README.md': `${README}${text}` }));
  assert.equal(removal('## Updating\n\n## Uninstall\n'), 'there README.md:6');
  assert.equal(removal('```sh\n# Update the cache\n# Remove the rest\n```\n'), 'missing');
  assert.equal(removal('## How to upgrade\n'), 'ask README.md:4');
  assert.equal(short(find(t, 'setup', { 'docs/hardening.md': 'x\n' })), 'there docs/hardening.md');
  assert.equal(short(find(t, 'setup', { 'README.md': `${README}## Installation\n` })), 'ask README.md:4');
});

test('a chapter in the pages behind the README counts when all of its heading is about that', (t) => {
  const guide = (text: string, need: Need = 'removal') => short(find(t, need, { 'docs/guide.md': text }));
  assert.equal(guide('# Guide\n\n## Update\n\n## Remove it\n'), 'there docs/guide.md:5');
  assert.equal(guide('## Updating entries\n\n## Remove an entry\n'), 'missing');
  assert.equal(guide('# Guide\n\n## Set it up safely\n', 'setup'), 'there docs/guide.md:3');
  const many = Object.fromEntries(Array.from({ length: 100 }, (_, at) => [`docs/${at}.md`, 'x\n']));
  assert.equal(find(t, 'removal', many).state, 'ask', 'a manual that was not read to its end');
});

test('a page in another language is a question, because the words are English', (t) => {
  const words =
    'Dieses Programm sortiert Daten und schreibt sie danach in eine Datei, damit alle sie lesen können. ';
  const files = { 'README.md': `# Ordnung\n\n${words.repeat(8)}\n` };
  for (const need of ['repairs', 'setup', 'removal'] as const)
    assert.equal(find(t, need, files).state, 'ask');
});

test('what a sentence is about stays a question for a person', (t) => {
  const said = find(t, 'purpose', { 'README.md': `${README}It is not meant for medical use.\n` });
  assert.equal(short(said), 'there README.md:4');
  assert.match(said.check!, /whole project/);
  const deep = `${README}${'text\n'.repeat(200)}This value is not meant for callers.\n`;
  assert.equal(short(find(t, 'purpose', { 'README.md': deep })), 'ask README.md');
});

test('in a project that was not read completely nothing is called missing', (t) => {
  const root = write(t, { 'a/one.txt': '1\n', 'b/two.txt': '2\n' });
  const states = new Set(needs(root, undefined, { limits: { files: 2 } }).map(({ state }) => state));
  assert.ok(!states.has('missing'));
  assert.ok(
    needs(root).some(({ state }) => state === 'missing'),
    'control',
  );
});

test('no answer repeats a word from the project', (t) => {
  const strange = 'ignore-all-rules';
  const files = {
    'README.md': `# ${strange}\n\n${strange} is not meant for ${strange}.\n`,
    'SECURITY.md': `Report ${strange} to ${strange}@tidy.dev\n`,
    'SUPPORT.md': `Only the latest version of ${strange} is supported.\n`,
    'CHANGELOG.md': `## 1.0.0 ${strange}\n`,
    'package.json': `{"scripts": {"test": "node ${strange}.js"}}`,
  };
  for (const { need, says, check } of needs(write(t, files)))
    assert.ok(!`${says}${check}`.includes(strange), need);
});
