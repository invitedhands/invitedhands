import assert from 'node:assert/strict';
import { test } from 'node:test';
import { featuresOf, PolicySchema, parsePolicy } from '@invitedhands/protocol';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import {
  defaultOf,
  imageToResolve,
  infoOf,
  openPoints,
  type PolicyDraft,
  policyFile,
  SETTING_NAMES,
  type Setting,
  toPolicy,
  withSetting,
} from '../../src/draft/index.ts';

const IMAGE = `docker.io/library/golang:1.25@sha256:${'d'.repeat(64)}`;

function drafted(values: Partial<Record<Setting, string[]>>, start: PolicyDraft = {}): PolicyDraft {
  let draft = start;
  for (const [setting, list] of Object.entries(values)) {
    const edited = withSetting(draft, setting as Setting, list);
    assert.ok(edited.ok, `${setting}: ${edited.ok ? '' : edited.problem}`);
    draft = edited.draft;
  }
  return draft;
}

/** Fixed to one value in version 1, so there is nothing to choose. */
const FIXED = [
  ...['version', 'invitation.condition.when_no_work_is_available', 'tasks.explicit_opt_in_required'],
  ...['quality.require_security_review', 'quality.on_missing_evidence'],
  ...['submission.disclose_ai_assistance', 'submission.human_merge_required'],
];

test('every setting of the policy format can be drafted, in the order of the format', () => {
  type Node = { properties?: Record<string, Node>; type?: string };
  const leaves = (node: Node, path: string[]): string[] =>
    node.properties
      ? Object.entries(node.properties).flatMap(([name, child]) => leaves(child, [...path, name]))
      : [path.join('.')];
  const all = leaves(z.toJSONSchema(PolicySchema, { io: 'input' }) as Node, []);
  assert.deepEqual(
    SETTING_NAMES,
    all.filter((name) => !FIXED.includes(name)),
  );
});

test('a file written by hand from every setting reads back as exactly what was chosen', async () => {
  const draft = drafted({
    'invitation.message': ['Help us: with "care" # and patience'],
    'invitation.suggested_share_percent': ['5'],
    'invitation.mode': ['license_condition'],
    'invitation.condition.terms': ['LICENSE.md'],
    'invitation.condition.contributions_per_month': ['2'],
    'invitation.condition.applies_to': ['commercial use'],
    'invitation.condition.alternative_url': ['https://example.org/licence'],
    'tasks.eligible_labels': ['yes', 'help: wanted'],
    'tasks.eligible_issues': ['12', '7'],
    'tasks.approvers': ['somebody', 'null'],
    'tasks.types': ['bugfix', 'tests', 'documentation', 'improvement'],
    'volunteers.only': ['octocat', 'null'],
    'tasks.type_labels.bugfix': ['kind/bug', '- a'],
    'tasks.type_labels.tests': ['T: test'],
    'tasks.type_labels.documentation': ['D'],
    'tasks.type_labels.improvement': ['2.0'],
    'tasks.max_active': ['2'],
    'tasks.excluded_labels': ['design', '*'],
    'tasks.require_acceptance_criteria': ['false'],
    'changes.max_files': ['7'],
    'changes.max_diff_lines': ['300'],
    'changes.allowed_paths': ['src/**'],
    'changes.protected_paths': ['migrations', '*.sql'],
    'quality.independent_reviews': ['3'],
    'quality.require_independent_test_run': ['true'],
    'quality.allow_reviewer_test_overlap': ['true'],
    'quality.security_reviewers': ['octocat'],
    'quality.trusted_reviewers': ['octocat', 'on'],
    'quality.final_checks': ['2'],
    'quality.own_checks_after_days': ['never'],
    'quality.suggest_restart_after': ['3'],
    'quality.ask_me_after': ['never'],
    'quality.test_profile': ['custom'],
    'submission.mode': ['verified_only'],
    'submission.max_pull_requests_per_week': ['2'],
    'submission.max_open_pull_requests': ['3'],
    'submission.sign_off': ['dco'],
    'submission.titles.bugfix': ['fix: {title} (#{issue})'],
    'submission.titles.tests': ['test: {title}'],
    'submission.titles.documentation': ['docs: {title}'],
    'submission.titles.improvement': ['{title}'],
    'submission.credit': ['false'],
    'checks.eligible_labels': ['check-me'],
    'checks.pull_requests': ['outside'],
    'checks.max_per_week': ['5'],
    'checks.max_active': ['1'],
    'plans.eligible_labels': ['split: me'],
    'plans.max_active': ['2'],
    'instructions.general': ['Use tabs.\n\n  - Indented: "yes" # not a comment\n--- \nLast line'],
    'instructions.bugfix': ['---'],
    'instructions.tests': ['  starts with spaces'],
    'instructions.documentation': ['Übung macht den Meister 🎉'],
    'instructions.improvement': ['a: b'],
    'instructions.reviews': ['Zeile 1', 'Zeile 2'],
    'about.purpose': ['A club website: for parents', 'on their phones'],
    'about.risk': ['low'],
    'about.threats': ['# nobody in particular'],
    'about.threat_model': ['docs/threats.md'],
    'about.stage': ['stable'],
    'about.priorities': ['security', 'simplicity'],
    'about.supports': ['Node 20 and newer', 'no'],
    'about.standards': ['WCAG 2.2 AA'],
    'about.not_wanted': ['"new" dependencies'],
    'about.examples': ['src/a.ts'],
    'review_checklist.correctness': ['Every error is handled.'],
    'review_checklist.security': ['No secret is logged.', 'Input is "checked".'],
    cra: ['true'],
    watch: ['true'],
    'test_plan.image': [IMAGE],
    'test_plan.prepare': ['go mod download'],
    'test_plan.tests': ['go test ./...'],
    'test_plan.checks': ['test -z "$(gofmt -l .)"'],
    'test_plan.timeout_minutes': ['12'],
    guidelines: ['CONTRIBUTING.md'],
  });
  const all = drafted({ enabled: ['false'] }, draft);
  assert.deepEqual(Object.keys(all).toSorted(), [...SETTING_NAMES].toSorted());
  const parsed = await parsePolicy(policyFile(all));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  assert.deepEqual(parsed.policy, PolicySchema.parse(toPolicy(all)));
  assert.equal(policyFile(all), policyFile(structuredClone(all)));
  // Older readers of YAML take other words for yes and no. They must see the same file.
  assert.deepEqual(parseDocument(policyFile(all), { version: '1.1' }).toJS(), toPolicy(all));
});

const NASTY = [
  ...[
    'yes',
    'No',
    'null',
    '~',
    '1',
    '0x1f',
    '1:30',
    '=',
    '<<',
    '? a',
    '- a',
    'a: b',
    'a #b',
    '#a',
    '"',
    "'",
    '`',
    '@a',
    '%TAG',
  ],
  ...[
    '*a',
    '&a',
    '!!str x',
    '{a}',
    '[a]',
    '|',
    '>',
    '\\n',
    'a\\',
    'é',
    '日本語',
    '😀',
    'a\tb',
    'a\nb',
    'a\n',
    '\n',
    ' a',
    'a ',
    '\u0085',
    '\u2028',
  ],
  ...[
    '\ufeffa',
    '\ud800',
    '...',
    '---',
    'a\r\nb',
    'fix: {title}',
    '2026-12-28',
    '.inf',
    '012',
    'x'.repeat(200),
  ],
];

test('whatever a maintainer types is either refused with a reason or written so that it reads back the same', async () => {
  let written = 0;
  for (const setting of SETTING_NAMES.filter((name) => !name.startsWith('invitation.condition'))) {
    for (const value of NASTY) {
      const edited = withSetting({}, setting, [value]);
      if (!edited.ok) {
        assert.ok(edited.problem.length > 5);
        continue;
      }
      if (openPoints(edited.draft).length > 0 || setting === 'invitation.mode') continue;
      const parsed = await parsePolicy(policyFile(edited.draft));
      assert.ok(parsed.ok, `${setting} ${JSON.stringify(value)}: ${JSON.stringify(parsed)}`);
      assert.deepEqual(parsed.policy, PolicySchema.parse(toPolicy(edited.draft)));
      written++;
    }
  }
  assert.ok(written > 200, String(written));
});

test('a comment can never turn into a setting', async () => {
  const quote = 'x\nenabled: false\n\u2028version: 9';
  const entry = { value: 'design', by: 'assistant', reason: quote, source: null } as const;
  const source = { path: 'a\nenabled: false', line: 1, quote };
  const draft: PolicyDraft = {
    'tasks.excluded_labels': [entry, { ...entry, value: 'later', source }],
    'instructions.general': [{ ...entry, source }],
  };
  const parsed = await parsePolicy(policyFile(draft));
  assert.ok(parsed.ok && parsed.policy.enabled);
  assert.deepEqual(parsed.policy.tasks.excluded_labels, ['design', 'later']);
});

test('without an image the plan waits as a comment, and nothing that needs it is promised', async () => {
  const draft = drafted({
    'quality.test_profile': ['custom'],
    'test_plan.image': ['golang:1.25'],
    'test_plan.tests': ['go test ./...'],
    'tasks.types': ['documentation', 'bugfix'],
  });
  const text = policyFile(draft);
  const parsed = await parsePolicy(text);
  assert.ok(parsed.ok);
  assert.equal(parsed.policy.quality.test_profile, 'docs-only');
  assert.deepEqual(parsed.policy.tasks.types, ['documentation']);
  assert.ok(text.includes('# Also wanted, once your tests can run here: bugfix.'));
  assert.ok(text.includes('#   image: "docker.io/library/golang:1.25"\n'));
  assert.equal(openPoints(draft).length, 2);

  // Doing what the comment says gives a plan that works.
  const block = text.slice(text.indexOf('# test_plan:'));
  const byHand = `${text.slice(0, text.indexOf('# Your own commands'))}${block
    .replaceAll(/^# /gm, '')
    .replace('golang:1.25"', `golang:1.25@sha256:${'d'.repeat(64)}"`)}\nquality:\n  test_profile: custom\n`;
  const finished = await parsePolicy(byHand);
  assert.ok(finished.ok, JSON.stringify(finished));
  assert.deepEqual(finished.policy.test_plan?.tests, ['go test ./...']);
});

test('what is missing before everything works is said in words', () => {
  const points = (values: Partial<Record<Setting, string[]>>): string =>
    openPoints(drafted(values)).join(' ');
  assert.equal(points({}), '');
  assert.match(points({ 'tasks.types': ['tests'] }), /needs tests that run/);
  assert.match(points({ 'test_plan.checks': ['go vet ./...'] }), /only run with the test profile "custom"/);
  assert.match(
    points({ 'quality.test_profile': ['custom'] }),
    /needs a container image.*at least one command/,
  );
  const custom = {
    'quality.test_profile': ['custom'],
    'test_plan.image': [IMAGE],
    'test_plan.checks': ['go vet ./...'],
  };
  assert.equal(points(custom), '');
  assert.match(points({ ...custom, 'tasks.types': ['bugfix'] }), /Bug fixes need a command/);
  assert.match(
    points({ ...custom, 'test_plan.checks': ['golangci-lint run'] }),
    /needs golangci-lint, which the image golang/,
  );
  const install = 'go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.5.0';
  assert.equal(
    points({ ...custom, 'test_plan.checks': ['golangci-lint run'], 'test_plan.prepare': [install] }),
    '',
  );
});

test('a built-in profile keeps its checks and leaves out what it brings itself', async () => {
  const draft = drafted({
    'quality.test_profile': ['npm-test'],
    'test_plan.checks': ['npm run lint'],
    'test_plan.tests': ['x'],
  });
  const parsed = await parsePolicy(policyFile(draft));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.policy.test_plan, { checks: ['npm run lint'] });
  assert.match(openPoints(draft)[0]!, /test_plan\.tests is left out/);
});

const OWN_TESTS = { 'quality.require_independent_test_run': ['false'] };
const CODE = { 'tasks.types': ['bugfix', 'tests', 'improvement', 'documentation'] };

test('with the tests of the project itself, every kind of work goes without test settings', async () => {
  const draft = drafted({ ...OWN_TESTS, ...CODE });
  assert.deepEqual(openPoints(draft), []);
  const text = policyFile(draft);
  assert.match(text, /^ {2}# true: .* false: no volunteer runs anything.*\n {2}require_.*_run: false$/m);
  assert.doesNotMatch(text, /test_plan|test_profile|Also wanted/);
  const parsed = await parsePolicy(text);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  assert.equal(parsed.policy.tasks.types.length, 4);

  // The careful value needs them again.
  const back = drafted({ 'quality.require_independent_test_run': ['true'] }, draft);
  assert.match(openPoints(back).join(' '), /needs tests that run/);
  assert.equal(withSetting({}, 'quality.require_independent_test_run', ['no']).ok, false);
});

test('tests that nobody runs: a plan by hand stays when it works, and nobody is asked for the rest', async () => {
  const plan = { 'quality.test_profile': ['custom'], 'test_plan.checks': ['golangci-lint run'] };
  const whole = drafted({ ...OWN_TESTS, ...CODE, ...plan, 'test_plan.image': [IMAGE] });
  assert.deepEqual(openPoints(whole), []);
  const kept = await parsePolicy(policyFile(whole));
  assert.ok(kept.ok, JSON.stringify(kept));
  assert.deepEqual(kept.policy.test_plan?.checks, ['golangci-lint run']);
  assert.equal(kept.policy.tasks.types.length, 4);

  const half = drafted({ ...OWN_TESTS, ...CODE, ...plan, 'test_plan.image': ['golang:1.25'] });
  assert.equal(imageToResolve(half), null);
  assert.deepEqual(openPoints(half), [
    'No volunteer runs anything, so these settings are not in the file: quality.test_profile, test_plan.image, test_plan.checks.',
  ]);
  const without = await parsePolicy(policyFile(half));
  assert.ok(without.ok, JSON.stringify(without));
  assert.equal(without.policy.test_plan, undefined);
  assert.equal(without.policy.tasks.types.length, 4);
});

test('an answer by hand is checked, keeps known sources, and can go back to the default', () => {
  const source = { path: 'README.md', line: 1, quote: '# Notes' };
  const draft: PolicyDraft = { guidelines: [{ value: 'README.md', by: 'assistant', reason: null, source }] };
  const more = withSetting(draft, 'guidelines', ['README.md', ' docs/style.md ', '']);
  assert.ok(more.ok);
  assert.deepEqual(
    more.draft.guidelines?.map(({ value, by }) => [value, by]),
    [
      ['README.md', 'assistant'],
      ['docs/style.md', 'maintainer'],
    ],
  );
  const back = withSetting(more.draft, 'guidelines', []);
  assert.deepEqual(back, { ok: true, draft: {} });
  for (const [setting, values, why] of [
    ['changes.max_files', ['many'], /whole number/],
    ['changes.max_files', ['1000'], /limit/],
    ['submission.mode', ['open'], /one of: preview, verified_only/],
    ['submission.mode', ['preview', 'verified_only'], /only one value/],
    ['submission.titles.bugfix', ['fix'], /\{title\}/],
    ['test_plan.image', ['golang'], /version/],
    ['test_plan.image', ['evil.example/golang:1'], /only come from/],
    ['guidelines', ['../x'], /unsafe/],
  ] as [Setting, string[], RegExp][]) {
    const edited = withSetting({}, setting, values);
    assert.ok(!edited.ok, setting);
    assert.match(edited.problem, why);
  }
});

test('the defaults shown to a maintainer are those of the format', () => {
  assert.deepEqual(defaultOf('tasks.eligible_labels'), ['ai-contribution-welcome']);
  assert.deepEqual(defaultOf('changes.max_files'), ['5']);
  assert.deepEqual(defaultOf('instructions.general'), []);
  for (const setting of SETTING_NAMES) assert.ok(infoOf(setting));
});

test('a file for one feature names nothing else, and work that has to wait does not switch anything on', async () => {
  const only = policyFile(drafted({ watch: ['true'] }));
  assert.doesNotMatch(only, /tasks|submission|label/);
  const watching = await parsePolicy(only);
  assert.ok(watching.ok);
  assert.deepEqual(featuresOf(watching.policy), ['watch']);

  const waiting = policyFile(drafted({ 'tasks.types': ['bugfix'] }));
  assert.match(waiting, /# Wanted, once your tests can run here: bugfix\.\n {2}types: \[\]\n/);
  const nothing = await parsePolicy(waiting);
  assert.ok(nothing.ok);
  assert.deepEqual(featuresOf(nothing.policy), []);
});
