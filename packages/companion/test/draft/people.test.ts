import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { parsePolicy } from '@invitedhands/protocol';
import {
  accept,
  type CheckedDraft,
  checkDraft,
  draftPrompt,
  foundDecisions,
  manualDefaults,
  PROPOSABLE,
  policyFile,
  type Setting,
  survey,
} from '../../src/draft/index.ts';
import { type Files, NPM, write } from './projects.ts';

/** Who may be named in a policy because of what a file says. All names are made up. */

type Named = [login: string, path: string, line: number, quote?: string];

function check(
  t: TestContext,
  files: Files,
  named: Named[],
  setting: Setting = 'quality.trusted_reviewers',
): CheckedDraft {
  const proposals = named.map(([value, path, line, quote]) => ({
    setting,
    value,
    reason: 'They look after it.',
    source: { path, line, quote: quote ?? files[path]!.split('\n')[line - 1]!.trim() },
  }));
  return checkDraft({ proposals, questions: [], ai_ban: null }, write(t, files));
}
const asked = ({ decisions }: CheckedDraft): string[] => decisions.map(({ value }) => value);
const whyNot = ({ dropped }: CheckedDraft): string[] => dropped.map(({ why }) => why);

const CODEOWNERS = `# @old-hand looked after this
* @alice @bob-2 # and @remark
/api/ @acme/api-team carol@example.org
/docs/ @renovate-bot @Dora
@folder @alice
`;

test('people whom a file names as owners are one question, never a silent entry', async (t) => {
  const files = { ...NPM, CODEOWNERS };
  const checked = check(t, files, [
    ['@alice', 'CODEOWNERS', 2],
    ['bob-2', 'CODEOWNERS', 2],
    ['dora', 'CODEOWNERS', 4],
  ]);
  assert.deepEqual([checked.dropped, checked.draft], [[], {}]);
  const [decision, ...others] = checked.decisions;
  assert.deepEqual(others, []);
  assert.equal(decision!.value, 'alice, bob-2, dora');
  assert.match(
    decision!.question,
    /the last look at every finished change\?.*work waits until they have time/,
  );
  const accepted = accept(checked.draft, decision!);
  assert.ok(accepted.ok);
  const entries = accepted.draft['quality.trusted_reviewers']!;
  assert.deepEqual(
    entries.map(({ value, by, source }) => [value, by, source?.line]),
    [
      ['alice', 'maintainer', 2],
      ['bob-2', 'maintainer', 2],
      ['dora', 'maintainer', 4],
    ],
  );
  const parsed = await parsePolicy(policyFile(accepted.draft));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.policy.quality.trusted_reviewers, ['alice', 'bob-2', 'dora']);
  const again = accept(accepted.draft, decision!);
  assert.ok(again.ok && again.draft === accepted.draft, 'a second yes changes nothing');
});

test('teams, bots, addresses and remarks in CODEOWNERS are not people who own something', (t) => {
  const checked = check(t, { ...NPM, CODEOWNERS }, [
    ['old-hand', 'CODEOWNERS', 1],
    ['remark', 'CODEOWNERS', 2],
    ['acme', 'CODEOWNERS', 3],
    ['@acme/api-team', 'CODEOWNERS', 3],
    ['carol@example.org', 'CODEOWNERS', 3],
    ['carol', 'CODEOWNERS', 3],
    ['example', 'CODEOWNERS', 3],
    ['api', 'CODEOWNERS', 3],
    ['renovate-bot', 'CODEOWNERS', 4],
    ['github-actions[bot]', 'CODEOWNERS', 4],
    ['folder', 'CODEOWNERS', 5],
    ['mallory', 'CODEOWNERS', 2],
  ]);
  assert.deepEqual([checked.draft, checked.decisions], [{}, []]);
  const no = 'this line does not say that the account looks after the project';
  assert.deepEqual(whyNot(checked), [
    ...[no, no, no],
    'this is a team, and only single people can be named',
    'this is not the name of a GitHub account',
    ...[no, no, no],
    ...['this is a bot, and only people can be named', 'this is a bot, and only people can be named'],
    no,
    'no quote from the project names this account',
  ]);
});

test('a list of maintainers names people, and those who left are not proposed', (t) => {
  const files = {
    ...NPM,
    'MAINTAINERS.md': `# People

| Name | Account |
| --- | --- |
| Ada | [@ada](https://github.com/ada) |
| Ben | https://github.com/ben |
| Cleo | cleo |
| Dan | https://github.com/dan/tools |

## Emeritus

- Eva (@eva)
`,
    OWNERS: 'approvers:\n  - fay\nemeritus_approvers:\n  - gus\n',
    'README.md': `# Tidy

Maintained by @hana and written with help from many.
Thanks to @ivo for the logo.

## Maintainers

### Core

- Jo (@jo-k)

## Contributors

- @kim

Former maintainers
------------------

- @lea
`,
  };
  const at = (path: keyof typeof files, ...lines: [string, number][]): Named[] =>
    lines.map(([login, line]) => [login, path, line]);
  const yes = [
    ...at('MAINTAINERS.md', ['ada', 5], ['ben', 6]),
    ...at('OWNERS', ['fay', 2]),
    ...at('README.md', ['hana', 3], ['jo-k', 10]),
  ];
  const no = [
    ...at('MAINTAINERS.md', ['cleo', 7], ['dan', 8], ['eva', 12]),
    ...at('OWNERS', ['gus', 4]),
    ...at('README.md', ['ivo', 4], ['kim', 14], ['lea', 19]),
  ];
  const checked = check(t, files, [...no, ...yes]);
  assert.deepEqual(asked(checked), ['ada, ben, fay, hana, jo-k']);
  assert.equal(checked.dropped.length, no.length);
  assert.ok(whyNot(checked).every((why) => /does not say that the account looks after/.test(why)));
});

test('more people than the format can hold cost only the last ones', (t) => {
  const names = Array.from({ length: 52 }, (_, index) => `person-${index}`);
  const files = { ...NPM, CODEOWNERS: `* ${names.map((name) => `@${name}`).join(' ')}\n` };
  const checked = check(
    t,
    files,
    names.map((name): Named => [name, 'CODEOWNERS', 1, `@${name}`]),
  );
  assert.equal(checked.decisions[0]?.entries?.length, 50);
  assert.deepEqual(whyNot(checked), Array(2).fill('it is over the limit of 50'));
});

test('an account that only shares some letters with a word in the quote is not named by it', (t) => {
  const files = { ...NPM, 'MAINTAINERS.md': 'Only labels by alice-w count.\n' };
  const checked = check(
    t,
    files,
    ['lab', 'alice', 'Alice-W', 'dependabot'].map((login): Named => [login, 'MAINTAINERS.md', 1]),
    'tasks.approvers',
  );
  assert.deepEqual(asked(checked), ['Alice-W']);
});

test('somebody who fills in everything by hand is not asked for reviewers, and what only they can choose is never proposed', (t) => {
  const found = survey(write(t, { ...NPM, CODEOWNERS }));
  const draft = manualDefaults(found);
  assert.equal(draft['quality.trusted_reviewers'], undefined);
  assert.deepEqual(foundDecisions(found, draft), []);
  assert.ok(PROPOSABLE.includes('quality.trusted_reviewers'));
  assert.ok(!PROPOSABLE.some((setting) => setting.startsWith('plans.')));
  assert.doesNotMatch(draftPrompt(found), /plans\./);
  for (const [setting, value] of [
    ['plans.max_active', '1'],
    // Whoever is on this list decides nothing, but nobody else can help any more.
    ['volunteers.only', 'alice'],
    ['quality.final_checks', '2'],
    ['quality.security_reviewers', 'alice'],
  ]) {
    const source = { path: 'CODEOWNERS', line: 2, quote: '* @alice' };
    const answer = { proposals: [{ setting, value, reason: '', source }], questions: [] };
    const checked = checkDraft(answer, write(t, { ...NPM, CODEOWNERS }));
    assert.deepEqual([checked.draft, checked.decisions], [{}, []]);
    assert.deepEqual(whyNot(checked), ['only the maintainer can choose this'], setting);
  }
});
