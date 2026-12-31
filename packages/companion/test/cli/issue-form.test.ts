import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  acceptanceCriteria,
  checkEligibility,
  type IssueSnapshot,
  type Policy,
  parsePolicy,
  type RepoSnapshot,
} from '@invitedhands/protocol';
import { parse } from 'yaml';
import { FORM_PATH, issueForm } from '../../src/maintainer/issue-form.ts';
import { linkFolder } from '../system.ts';
import { visit } from './browser.ts';
import { type Answer, FORM_OFFER, put } from './helpers.ts';
import { FIRST, HELP, type Queue, queueProject, registry } from './queue-project.ts';

/** The form for new issues at GitHub, the second file that the setup offers. No real GitHub has seen it. */

const SAVE: Answer = [/What now\?/, { pick: /Save to my project/ }];
const YES: Answer = [FORM_OFFER, { pick: /Yes, write it too/ }];

const project = (t: TestContext): Queue & { form: string } => {
  const queue = queueProject(t, { fetch: registry().fetch });
  return { ...queue, form: path.join(queue.repo, FORM_PATH) };
};

async function policyOf(yaml: string): Promise<Policy> {
  const result = await parsePolicy(yaml);
  assert.ok(result.ok, JSON.stringify(result));
  return result.policy;
}

const read = (name: string): string =>
  readFileSync(new URL(`../../../../docs/guides/${name}`, import.meta.url), 'utf8');

interface Field {
  type: string;
  id?: string;
  attributes: { label: string; value?: string };
  validations?: { required: boolean };
}

/** What GitHub makes of a form that somebody filled in: a heading for each field, and a word for an empty one. */
function submitted(yaml: string, answers: Record<string, string>): string {
  const { body } = parse(yaml) as { body: Field[] };
  return body
    .filter(({ type }) => type !== 'markdown')
    .map(({ id, attributes: { label, value } }) => {
      const text = answers[id!] ?? value ?? '';
      return `### ${label}\n\n${text === '' ? '_No response_' : text}`;
    })
    .join('\n\n');
}

const POLICY = `version: 1
enabled: true
tasks: {eligible_labels: [help-us], approvers: [mona], types: [bugfix, improvement]}
quality: {require_independent_test_run: false}
`;

function decided(policy: Policy, text: string, labels: string[]) {
  const at = Date.parse('2026-12-28T12:00:00Z');
  const repo: RepoSnapshot = {
    ...{ owner: 'acme', name: 'queue', is_public: true, is_archived: false, is_disabled: false },
    ...{ is_fork: false, accepts_outside_pull_requests: true, default_branch: 'main' },
    ...{ head: 'a'.repeat(40), license_spdx: 'MIT', policy_text: POLICY },
  };
  const issue: IssueSnapshot = {
    ...{ number: 1, state: 'open', locked: false, title: 'Sort by date', body: text, author: 'stranger' },
    ...{ author_trusted: false, created_at: at, assignees: [], labels, truncated: false },
    label_events: labels.map((label) => ({ label, actor: 'mona', at: at + 180_000 })),
    ...{ edited_at: null, edited_by: null, competing_pull_requests: [] },
  };
  return checkEligibility(repo, issue, policy);
}

test('what GitHub makes of the form can be worked on, and only after the label of the maintainer', async () => {
  const policy = await policyOf(POLICY);
  const form = issueForm(policy);
  const what = 'Sort the queue by date.\n\nThe old order goes away.';
  const text = submitted(form, { what, criteria: '- The newest entry comes first.\n- A test shows it.' });
  assert.match(text, /### Why\n\n_No response_/, 'an empty field is no trouble');
  assert.deepEqual(acceptanceCriteria(text), ['The newest entry comes first.', 'A test shows it.']);
  const verdict = decided(policy, text, ['bug', 'help-us']);
  assert.equal(verdict.eligible, true, JSON.stringify(verdict));
  assert.equal(decided(policy, text, []).eligible, false);

  const untouched = submitted(form, { what });
  assert.deepEqual(acceptanceCriteria(untouched), [], 'the dash that stands there says nothing');
  assert.equal(decided(policy, untouched, ['bug', 'help-us']).eligible, false);
});

test('the form puts no label on, gives nobody a job, and says who approves', async () => {
  const form = issueForm(await policyOf(POLICY));
  const parsed = parse(form) as Record<string, unknown> & { body: Field[] };
  // `labels`, `assignees`, `projects` and `type` would all do something as soon as a stranger sends the form.
  assert.deepEqual(Object.keys(parsed), ['name', 'description', 'body']);
  assert.deepEqual(
    parsed.body.map(({ type, id, validations }) => [type, id, validations?.required ?? false]),
    [
      ['markdown', undefined, false],
      ['textarea', 'what', true],
      ['textarea', 'why', false],
      ['textarea', 'criteria', true],
    ],
  );
  const text = parsed.body[0]!.attributes.value!;
  assert.match(text, /only after a maintainer of this project has read it and put the label "help-us" on/);
  assert.match(text, /This form puts no label on\./);
  assert.match(text, /write "I'm on it" in a comment/);
  assert.match(text, /security hole\? Then please do not write it here/);
  assert.match(text, /first put a label for the kind of work on \("bug", "enhancement"\), then "help-us"/);
  assert.match(text, /\[InvitedHands\]\(/);

  const alone = await policyOf(
    `${POLICY.replace('[bugfix, improvement]', '[bugfix]')}submission: {credit: false}\n`,
  );
  const quiet = issueForm(alone);
  assert.match(quiet, /put the label "help-us" on\. That is your approval/);
  assert.doesNotMatch(
    quiet.replace(/^#.*$/gm, ''),
    /InvitedHands|https?:/,
    'the project wants no word about us',
  );
});

test('the example in the guide is what the program writes for the example policy', async () => {
  assert.equal(read('example-issue-form.yml'), issueForm(await policyOf(read('example-policy.yml'))));
});

test('at a terminal the form is written after a yes of its own, and the last steps name it', async (t) => {
  const { person, repo, file, form } = project(t);
  const { code, text } = await person.run(['policy', 'init', repo], [...FIRST, SAVE, YES]);
  assert.equal(code, 0, text);
  assert.equal(readFileSync(form, 'utf8'), issueForm(await policyOf(readFileSync(file, 'utf8'))));
  assert.match(text, /with the same questions as "invitedhands ask"[\s\S]*Write this form too\?/);
  assert.match(
    text,
    /Written: .*ai-contributions\.yml\nWritten: .*ai-contribution\.yml\nNothing was committed/,
  );
  assert.match(text, /git add \.github\/ISSUE_TEMPLATE\/ai-contribution\.yml/);
  assert.match(text, /choose "New issue" there[\s\S]*Two minutes after the issue was created/);
});

test('after a no there is one file, and nothing speaks of the other', async (t) => {
  const { person, repo, file, form } = project(t);
  const { code, text } = await person.run(
    ['policy', 'init', repo],
    [...FIRST, SAVE, [FORM_OFFER, { pick: /No, thanks/ }]],
  );
  assert.equal(code, 0, text);
  assert.ok(existsSync(file) && !existsSync(form));
  assert.doesNotMatch(text.slice(text.lastIndexOf('Written:')), /ISSUE_TEMPLATE|New issue/);
});

test('a form that is there is neither replaced nor asked about, and no link leads elsewhere', async (t) => {
  const mine = project(t);
  put(mine.form, 'mine\n');
  const { code, text } = await mine.person.run(['policy', 'init', mine.repo], [...FIRST, SAVE]);
  assert.equal(code, 0, text);
  assert.doesNotMatch(text, FORM_OFFER);
  assert.equal(readFileSync(mine.form, 'utf8'), 'mine\n');

  const linked = project(t);
  const target = path.join(linked.person.home, 'elsewhere');
  mkdirSync(target);
  linkFolder(target, path.dirname(linked.form));
  const other = await linked.person.run(['policy', 'init', linked.repo], [...FIRST, SAVE, YES]);
  assert.equal(other.code, 0, 'the policy is saved');
  assert.match(
    other.text,
    /is not a real folder\. The form was not written\.[\s\S]*Written: .*ai-contributions/,
  );
  assert.deepEqual(readdirSync(target), []);
});

test('on the page it is one button after the first file, with the text next to it', async (t) => {
  const { person, repo, file, form } = project(t);
  const { browser } = await visit(t, person);
  await browser.get(`${browser.base}my-project`);
  await browser.press('Continue', { folder: repo });
  await browser.press('Continue. I decide the rest myself', HELP);
  await browser.press('Save to my project');
  assert.ok(existsSync(file) && !existsSync(form));
  assert.match(browser.text, /Ask on GitHub alone\?[\s\S]*Show me the file first[\s\S]*Acceptance criteria/);
  await browser.press('Write this form too');
  assert.equal(readFileSync(form, 'utf8'), issueForm(await policyOf(readFileSync(file, 'utf8'))));
  assert.match(browser.text, /Written: .*ISSUE_TEMPLATE[\s\S]*git add \.github\/ISSUE_TEMPLATE/);
  assert.doesNotMatch(browser.text, /Write this form too/);
});
