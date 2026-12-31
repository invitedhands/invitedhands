import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFileChange,
  type Changeset,
  type CommandResult,
  type CountedAttestation,
  evaluateGate,
  type GateResult,
  generateKey,
  type Predicate,
  parsePolicy,
  plannedCommands,
  renderPullRequest,
  signAttestation,
  staticChecks,
  type TestRun,
  URI,
} from '@invitedhands/protocol';
import { BASE, digest, policyOf, scene, suite } from './fixtures.ts';

/**
 * Attacks on what a maintainer describes once: by a maintainer against volunteers, by a volunteer against the
 * maintainer, and by a contributor who changes what the commands run.
 */

const YAML = `version: 1
enabled: true
tasks: {types: [bugfix]}
quality: {test_profile: custom}
submission: {mode: verified_only}
review_checklist:
  correctness: ["Exported functions have a doc comment.", "Errors are wrapped."]
  security: ["No request leaves the host list."]
test_plan:
  image: docker.io/library/golang:1.25@${digest}
  tests: [go test ./...]
  checks: ["./scripts/lint.sh", "node tools/check.mjs"]
`;
const { policy } = await policyOf(YAML);
const plan = plannedCommands(policy);

async function changesetOf(...paths: string[]): Promise<Changeset> {
  const files = await Promise.all(paths.map((path) => buildFileChange(path, 'one\n', 'two\n')));
  return { schema: URI.candidate, baseline_commit: BASE, files: files.map((file) => file!) };
}
const s = await scene({ yaml: YAML, changeset: await changesetOf('slug.go', 'slug_test.go') });

type Outcomes = [CommandResult['baseline'], CommandResult['tests_only'], CommandResult['candidate']];
const FIXED: Outcomes = ['pass', 'fail', 'pass'];
const CLEAN: Outcomes = ['pass', 'pass', 'pass'];
const OLD_FAILURE: Outcomes = ['fail', 'fail', 'fail'];

/** What a truthful runner reports: the numbers count commands. */
function runOf(outcomes: Outcomes[], over: Partial<TestRun> = {}): TestRun {
  const count = (index: 0 | 1 | 2) => {
    const failed_tests = plan.filter((_, at) => outcomes[at]![index] !== 'pass').map(({ run }) => run);
    const failed = failed_tests.length;
    return suite({ exit_code: failed > 0 ? 1 : 0, passed: plan.length - failed, failed, failed_tests });
  };
  return {
    profile: 'custom',
    sandbox: { kind: 'docker', strength: 'container', network: 'none', image_digest: digest },
    baseline: count(0),
    tests_only: count(1),
    candidate: count(2),
    commands: plan.map((entry, at) => ({
      ...entry,
      baseline: outcomes[at]![0],
      tests_only: outcomes[at]![1],
      candidate: outcomes[at]![2],
    })),
    tool_versions: {},
    ...over,
  };
}
const HONEST = runOf([FIXED, CLEAN, CLEAN]);
const yes = { holds: 'yes', note: 'Looked at each.' } as const;
const skip = { holds: 'not_applicable', note: '' } as const;

function people(
  over: {
    implementer?: Partial<Predicate>;
    correctness?: Partial<Predicate>;
    test_run?: Partial<Predicate>;
  } = {},
  at = s,
): CountedAttestation[] {
  return [
    at.attest('ian', 'implementer', { test_run: HONEST, ...over.implementer }),
    at.attest('cora', 'correctness', { checklist: [yes, yes], ...over.correctness }),
    at.attest('sam', 'security', { checklist: [yes] }),
    at.attest('tess', 'test_run', { test_run: HONEST, ...over.test_run }),
  ];
}
const decide = (attestations: CountedAttestation[], at = s): GateResult =>
  evaluateGate(at.input(attestations));
const wrong = (result: GateResult): string =>
  result.checks
    .filter((check) => check.status !== 'pass')
    .map((check) => `${check.id}: ${check.detail}`)
    .join('; ');

test('control: an honest set with own commands and a checklist qualifies', () => {
  const result = decide(people());
  assert.equal(result.decision, 'qualified', wrong(result));
});

// ---------------------------------------------------------------- a volunteer against the maintainer

test('leaving out, renaming, repeating or reordering a command never qualifies', () => {
  const commands = HONEST.commands!;
  const [first, second, third] = commands as [CommandResult, CommandResult, CommandResult];
  for (const [name, changed] of Object.entries({
    none: undefined,
    empty: [],
    'one left out': [first, second],
    'another order': [second, first, third],
    'one twice': [first, second, second],
    'one more': [...commands, { ...third, run: 'true' }],
    'other words': [first, second, { ...third, run: 'node tools/check.mjs --quiet' }],
    'another kind': [first, second, { ...third, kind: 'test' as const }],
  })) {
    const test_run = { ...HONEST, commands: changed } as TestRun;
    assert.notEqual(decide(people({ test_run: { test_run } })).decision, 'qualified', name);
  }
});

test('an answer that is missing, too much or "no" never counts as an approval', () => {
  const no = { holds: 'no', note: 'Slug has none.' } as const;
  for (const [name, checklist] of Object.entries({
    none: undefined,
    'too few': [yes],
    'too many': [yes, yes, yes],
    'a no': [yes, no],
  })) {
    const result = decide(people({ correctness: { checklist } }));
    assert.notEqual(result.decision, 'qualified', name);
  }
  // A "no" counts from everybody, also in a seat that has no checklist.
  assert.equal(
    decide(people({ test_run: { test_run: HONEST, checklist: [no] } })).decision,
    'changes_requested',
  );
});

test('an answer that sets a statement aside says why, and the maintainer can see which one it was', () => {
  const lazy = decide(people({ correctness: { checklist: [skip, skip] } }));
  assert.notEqual(lazy.decision, 'qualified', 'no reason was given');
  const reasoned = decide(
    people({ correctness: { checklist: [yes, { ...skip, note: 'It returns no error.' }] } }),
  );
  assert.equal(reasoned.decision, 'qualified', wrong(reasoned));
  const { body } = renderPullRequest({
    task: s.task,
    changeset: s.changeset,
    gate: reasoned,
    implementer_summary: 'Fixes it.',
    author: { owner: 'dana', agent: { adapter: 'claude-code', model: 'claude-opus-5-6' } },
    candidate_digest: digest,
    test_run: HONEST,
    evidence_url: 'https://verify.example/x',
    evidence_digest: `sha256:${'2'.repeat(64)}`,
    freshness: [],
  });
  assert.match(body, /Errors are wrapped/);
});

test('"it failed before, too" needs the agreement of everybody who ran the commands', () => {
  // The author ran everything honestly and saw the linter pass on the unchanged project.
  const result = decide(people({ test_run: { test_run: runOf([FIXED, OLD_FAILURE, CLEAN]) } }));
  assert.notEqual(result.decision, 'qualified');
});

test('results of commands that contradict the numbers next to them are not evidence', () => {
  const other = runOf([FIXED, OLD_FAILURE, CLEAN]);
  const accepted: string[] = [];
  for (const [name, test_run] of Object.entries({
    'the totals say that the linter fails': {
      ...HONEST,
      baseline: other.baseline,
      candidate: other.candidate,
    },
    'the totals count 57 passed tests': { ...HONEST, candidate: suite({ passed: 57 }) },
  }))
    if (decide(people({ test_run: { test_run } })).decision === 'qualified') accepted.push(name);
  assert.deepEqual(accepted, []);
});

test('a long command that fails can be reported', async () => {
  const run = `go vet ${'./internal/a-package '.repeat(18)}`.trim();
  assert.ok(run.length > 300 && run.length < 500);
  const text = YAML.replace('"./scripts/lint.sh"', JSON.stringify(run));
  assert.equal((await parsePolicy(text)).ok, true, 'control: the policy allows it');
  const failing = suite({ exit_code: 1, passed: 2, failed: 1, failed_tests: [run] });
  const { predicate } = s.attest('tess', 'test_run', {
    test_run: { ...HONEST, baseline: failing, candidate: failing },
  });
  const { key } = await generateKey();
  await assert.doesNotReject(signAttestation(key, digest, predicate));
});

// ---------------------------------------------------------------- a contributor who changes what a command runs

test('a change to the script that a command starts cannot be proven by that command', async () => {
  const accepted: string[] = [];
  for (const path of ['scripts/lint.sh', 'tools/check.mjs']) {
    const at = await scene({ yaml: YAML, changeset: await changesetOf('slug.go', 'slug_test.go', path) });
    if (decide(people({}, at), at).decision === 'qualified') accepted.push(path);
  }
  assert.deepEqual(accepted, []);
});

test('settings of linters and scanners are protected like those of the tests', async () => {
  const settings = [
    ...['ruff.toml', 'mypy.ini', 'pylintrc', 'bandit.yaml', 'biome.json', 'tslint.json', 'clippy.toml'],
    ...['rustfmt.toml', 'rust-toolchain.toml', 'deny.toml', 'golangci.yml', 'phpunit.xml', 'phpstan.neon'],
    ...['psalm.xml', 'phpcs.xml', 'checkstyle.xml', 'detekt.yml', 'build.xml', 'stack.yaml', 'project.clj'],
    ...['deps.edn', 'conanfile.py', 'vcpkg.json', 'dune-project'],
  ];
  const open = [];
  for (const path of settings) {
    const checks = staticChecks(policy, 'bugfix', await changesetOf(path));
    if (checks.find((check) => check.id === 'paths_allowed')?.status === 'pass') open.push(path);
  }
  assert.deepEqual(open, []);
});

// ---------------------------------------------------------------- a maintainer against volunteers

test('a policy cannot name an image from inside a volunteer’s network, or without a digest', async () => {
  const hosts = [
    '127.0.0.1:5000/a',
    'localhost/a',
    'registry.internal/a',
    'docker.io.evil.example/a',
    'docker.io@evil.example/a',
    'docker.io:80/a',
    'DOCKER.IO/a',
    'docker.io/../a',
    'docker.io//a',
    'docker.io/a b',
    '-v/:/host/docker.io/a',
  ];
  for (const host of hosts) {
    const text = YAML.replace('docker.io/library/golang:1.25', host);
    assert.equal((await parsePolicy(text)).ok, false, host);
  }
  for (const ending of ['@sha256:abc', '', `@${digest} --privileged`, `@${digest}\\n`])
    assert.equal(
      (await parsePolicy(YAML.replace(/image: .*/, `image: "docker.io/library/golang${ending}"`))).ok,
      false,
      ending,
    );
});

test('what a policy says to people and agents has no characters that they cannot see', async () => {
  const places = (text: string): string[] => [
    `instructions: {general: "a${text}b"}`,
    `instructions: {reviews: "a${text}b"}`,
    `review_checklist: {security: ["a${text}b"]}`,
    `submission: {titles: {documentation: "{title} a${text}b"}}`,
    `test_plan: {checks: ["a${text}b"]}\nquality: {test_profile: npm-test}`,
    `tasks: {type_labels: {bugfix: ["a${text}b"]}}`,
  ];
  const accepts = async (place: string) => (await parsePolicy(`version: 1\nenabled: true\n${place}\n`)).ok;
  for (const place of places('')) assert.equal(await accepts(place), true, `control: ${place}`);
  const codes = ['\\u001b[2K', '\\u202e', '\\u200b', '\\u2028', '\\r', '\\0', '\\U000E0041', '\\u3164'];
  for (const place of codes.flatMap(places)) assert.equal(await accepts(place), false, place);
});

test('a title that the maintainer chose does not make a volunteer call people or close issues elsewhere', async () => {
  const form = async (title: string) =>
    (
      await parsePolicy(
        `version: 1\nenabled: true\ntasks: {types: [documentation]}\nsubmission: {titles: {documentation: ${JSON.stringify(title)}}}\n`,
      )
    ).ok;
  assert.equal(await form('docs(api): {title} (#{issue})'), true, 'control');
  const accepted: string[] = [];
  for (const title of [
    '@somebody {title}',
    'Fixes other/project#1: {title}',
    'Closes https://github.com/other/project/issues/1 {title}',
    '{title} [skip ci]',
  ])
    if (await form(title)) accepted.push(title);
  assert.deepEqual(accepted, []);
});

// ---------------------------------------------------------------- pull requests that already exist

test('a finding of the automatic checks does not end the check of an existing pull request before people looked', async () => {
  const yaml = `${YAML}checks: {}\n`;
  const at = await scene({
    yaml,
    type: 'pull_request',
    changeset: await changesetOf('slug.go', '.github/workflows/ci.yml'),
  });
  const [, cora, sam, tess] = people({}, at) as [
    CountedAttestation,
    CountedAttestation,
    CountedAttestation,
    CountedAttestation,
  ];
  const bad = { id: 'no_secrets', status: 'fail', detail: 'npm token in slug.go' } as const;
  const run = (attestations: CountedAttestation[]) =>
    evaluateGate({ ...at.input(attestations), static_checks: [bad] }).decision;
  assert.equal(run([]), 'pending');
  assert.equal(run([cora, sam]), 'pending');
  // But it is never forgotten, and a person's objection still counts at once.
  assert.equal(run([cora, sam, tess]), 'changes_requested');
  const objecting = at.attest('sam', 'security', { verdict: 'fail', checklist: [yes] });
  assert.equal(run([cora, objecting]), 'changes_requested');
});

test('a report names the maintainer’s own protected files when an existing pull request changes them', async () => {
  const own = (await policyOf(`${YAML}changes: {protected_paths: [src/billing]}\nchecks: {}\n`)).policy;
  const checks = staticChecks(own, 'pull_request', await changesetOf('src/billing/charge.go'));
  assert.match(checks.find((check) => check.id === 'paths_allowed')!.detail, /src\/billing\/charge\.go/);
});
