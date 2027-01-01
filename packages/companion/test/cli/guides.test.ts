import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  acceptanceCriteria,
  checkEligibility,
  type IssueSnapshot,
  parsePolicy,
  type RepoSnapshot,
} from '@invitedhands/protocol';
import { parseCommandLine } from '../../src/command.ts';
import { COMMANDS } from '../../src/main.ts';
import { checkPolicyText } from '../../src/policy/check.ts';
import { describePolicy } from '../../src/policy/describe.ts';
import { WATCH_ON } from '../../src/watch/here.ts';
import { ROOT } from './helpers.ts';

/** Commands and links in the guides are checked in `test/docs.test.ts`, like those of every other document. */
const DIR = `${ROOT}docs/guides/`;
const read = (name: string): string => readFileSync(DIR + name, 'utf8');

test('the usage lines and examples in the help are complete too', () => {
  for (const { name, usage } of COMMANDS) {
    for (const line of usage) {
      const words = line
        .replace(/\[[^\]]+\]/g, '')
        .replace(/<[^>]+>/g, '5')
        .trim()
        .split(/\s+/);
      assert.equal(parseCommandLine(words, COMMANDS).kind, 'run', `${name}: ${line}`);
    }
  }
});

test('whoever only uses the program is not told to load what its developers need', () => {
  for (const file of ['README.md', 'docs/guides/supporters.md']) {
    const text = readFileSync(ROOT + file, 'utf8');
    const lines = text.match(/npm ci\b[^`\n]*/g) ?? [];
    // The demo runs from a clone. The guide for volunteers installs the package from npm.
    if (file === 'README.md') assert.ok(lines.length > 0, file);
    for (const line of lines) assert.match(line, / --omit=dev$/, `${file}: 350 MB more`);
    const installs = text.match(/npm install\b[^`\n]*/g) ?? [];
    if (file !== 'README.md') assert.ok(installs.length > 0, file);
    for (const line of installs) assert.match(line, / --ignore-scripts\b/, `${file}: runs install scripts`);
  }
});

test('the guide says that the watch is not there yet, exactly as long as it is switched off', () => {
  const about = '**Watching projects, only after you asked for it.**';
  const guide = read('privacy.md')
    .split('\n')
    .find((line) => line.startsWith(about));
  assert.ok(guide);
  for (const words of [', which this version does not have yet', ' *Not switched on yet.*'])
    assert.equal(guide.includes(words), !WATCH_ON, `take out of privacy.md:${words}`);
});

test('the example policy is valid and the example issue qualifies under it', async () => {
  const text = read('example-policy.yml');
  const result = await parsePolicy(text);
  assert.ok(result.ok, JSON.stringify(result));
  const body = /```markdown\n([\s\S]*?)```/.exec(read('example-issue.md'))![1]!;
  assert.equal(acceptanceCriteria(body).length, 4);
  const repo: RepoSnapshot = {
    ...{
      owner: 'octocat',
      name: 'slug',
      is_public: true,
      is_archived: false,
      is_disabled: false,
      is_fork: false,
    },
    ...{
      accepts_outside_pull_requests: true,
      default_branch: 'main',
      license_spdx: 'MIT',
      head: 'a'.repeat(40),
    },
    policy_text: text,
  };
  const issue: IssueSnapshot = {
    ...{
      number: 1,
      state: 'open',
      locked: false,
      title: 'slugify drops the last word',
      body,
      author: 'someone',
    },
    ...{ author_trusted: false, assignees: [], labels: ['bug', 'ai-contribution-welcome'], edited_at: null },
    label_events: [{ label: 'ai-contribution-welcome', actor: 'octocat', at: 5 }],
    ...{ edited_by: null, competing_pull_requests: [], truncated: false },
  };
  assert.deepEqual(checkEligibility(repo, issue, result.policy), {
    ...{ eligible: true, type: 'bugfix', approved_at: 5 },
    acceptance: acceptanceCriteria(body),
  });
});

test('the two example projects are valid, and they differ where it matters', async () => {
  const policyOf = async (name: string) => {
    const checked = await checkPolicyText(read(name));
    assert.ok(checked.ok, JSON.stringify(checked));
    return checked.policy;
  };
  const club = await policyOf('example-club-website.yml');
  const hospital = await policyOf('example-hospital.yml');
  assert.deepEqual([club.about?.risk, hospital.about?.risk], ['low', 'high']);
  assert.match(describePolicy(club).join('\n'), /keep the work simple\. .*security holes is never told that/);
  assert.match(describePolicy(hospital).join('\n'), /they expect skilled attackers/);
  // What the setup offers to somebody who says that a lot is at stake.
  assert.equal(hospital.quality.independent_reviews, 3);
  assert.equal(hospital.quality.trusted_reviewers?.length, 2);
  assert.deepEqual([hospital.changes.max_files, hospital.changes.max_diff_lines], [3, 100]);
});
