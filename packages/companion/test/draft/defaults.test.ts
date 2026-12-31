import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEligibility, type Policy, PolicySchema, parsePolicy } from '@invitedhands/protocol';
import { understoodAnyway } from '../../src/draft/already.ts';
import {
  imageToResolve,
  manualDefaults,
  openPoints,
  type PolicyDraft,
  policyFile,
  type Survey,
  survey,
  withDefaults,
  withImage,
  withSetting,
} from '../../src/draft/index.ts';
import { type Files, GO, NEARLY_NOTHING, NPM, PYTHON, RUST, write } from './projects.ts';

const DIGEST = `sha256:${'a'.repeat(64)}`;

async function policyOf(draft: PolicyDraft): Promise<Policy> {
  const parsed = await parsePolicy(policyFile(draft));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return parsed.policy;
}

/** The answer of a registry, made up here. */
function resolved(draft: PolicyDraft): PolicyDraft {
  const name = imageToResolve(draft);
  assert.ok(name);
  const edited = withImage(draft, { ok: true, image: `${name}@${DIGEST}`, platforms: [], notes: [] });
  assert.ok(edited.ok);
  assert.deepEqual(openPoints(edited.draft), []);
  return edited.draft;
}

const values = (draft: PolicyDraft, setting: keyof PolicyDraft): string[] =>
  (draft[setting] ?? []).map(({ value }) => value);

test('npm with ESLint: the built-in profile, and the checks that CI runs', async (t) => {
  const draft = manualDefaults(survey(write(t, NPM)));
  const policy = await policyOf(draft);
  assert.equal(policy.quality.test_profile, 'npm-test');
  assert.deepEqual(policy.test_plan, {
    checks: ['npm run lint', 'npm run format:check', 'npm run typecheck'],
  });
  assert.deepEqual(policy.tasks.type_labels, { bugfix: ['kind/bug'] });
  assert.deepEqual(policy.guidelines, ['CONTRIBUTING.md']);
  assert.deepEqual(openPoints(draft), []);
});

test('the profile npm-test is only suggested when the program that runs the tests accepts the project', (t) => {
  const manifest = (more: object): string =>
    JSON.stringify({ name: 'a', scripts: { test: 'node --test' }, ...more });
  const outside = { packages: { 'packages/a': {} }, lockfileVersion: 3 };
  const cases: [why: string, files: Files][] = [
    ['workspaces', { 'package.json': manifest({ workspaces: ['packages/*'] }) }],
    ['another test program', { 'package.json': manifest({ scripts: { test: 'vitest run' } }) }],
    [
      'a script before it',
      { 'package.json': manifest({ scripts: { test: 'node --test', pretest: 'tsc' } }) },
    ],
    ['a lock file with other places', { 'package-lock.json': JSON.stringify(outside) }],
  ];
  for (const [why, files] of cases) {
    const draft = manualDefaults(survey(write(t, { ...NPM, ...files })));
    assert.deepEqual(values(draft, 'quality.test_profile'), ['custom'], why);
    assert.deepEqual(values(draft, 'test_plan.prepare'), ['npm ci'], why);
    assert.deepEqual(values(draft, 'test_plan.tests'), ['npm test'], why);
  }
});

test('Python with ruff and bandit: own commands in the image of the fixed version', async (t) => {
  const draft = resolved(manualDefaults(survey(write(t, PYTHON))));
  const policy = await policyOf(draft);
  assert.equal(policy.quality.test_profile, 'custom');
  assert.deepEqual(policy.test_plan, {
    image: `docker.io/library/python:3.13@${DIGEST}`,
    prepare: ['pip install -r requirements-dev.txt'],
    tests: ['pytest'],
    checks: ['ruff check .', 'ruff format --check .', 'bandit -c pyproject.toml -r ledger'],
  });
  assert.equal(policy.submission.sign_off, 'dco');
  assert.deepEqual(policy.changes.protected_paths, ['ledger/migrations/**']);
});

test('Go and Rust: packages are fetched first, and what cannot run there is left out', async (t) => {
  const go = await policyOf(resolved(manualDefaults(survey(write(t, GO)))));
  assert.deepEqual(go.test_plan, {
    image: `docker.io/library/golang:1.25@${DIGEST}`,
    prepare: ['go mod download'],
    tests: ['make test'],
    checks: ['make lint'],
  });
  assert.deepEqual(go.changes.protected_paths, ['*.pb.go']);
  const rust = await policyOf(resolved(manualDefaults(survey(write(t, RUST)))));
  assert.deepEqual(rust.test_plan, {
    image: `docker.io/library/rust:1.90@${DIGEST}`,
    prepare: ['cargo fetch --locked'],
    tests: ['cargo test --all'],
  });
});

test('without CI the usual commands of the language are proposed, and say so', (t) => {
  const { '.github/workflows/checks.yml': _, 'requirements-dev.txt': __, ...rest } = PYTHON;
  const draft = manualDefaults(survey(write(t, rest as Files)));
  assert.deepEqual(values(draft, 'test_plan.tests'), ['python -m pytest']);
  assert.match(draft['test_plan.tests']![0]!.reason!, /the usual command for Python/);
  assert.deepEqual(values(draft, 'test_plan.checks'), ['ruff check .', 'bandit -r . -x ./tests']);
  assert.deepEqual(values(draft, 'test_plan.prepare'), ['python -m pip install . pytest ruff bandit']);
});

test('a project that lies in a folder of its own gets a plan for that folder', async (t) => {
  const job = (...runs: string[]): string =>
    `on: push\ndefaults: { run: { working-directory: web } }\njobs:\n  a:\n    steps:\n${runs.map((run) => `      - run: ${run}\n`).join('')}`;
  const files = {
    '.github/workflows/ci.yml': job('npm ci', 'npm run lint', 'npm test'),
    'web/package.json': '{"scripts":{"test":"node tools/run.js","lint":"eslint ."}}',
    'web/package-lock.json': '{}',
    'web/tools/run.js': '',
  };
  const draft = manualDefaults(survey(write(t, files)));
  assert.deepEqual(values(draft, 'quality.test_profile'), ['custom']);
  assert.deepEqual(values(draft, 'test_plan.prepare'), ['cd web && npm ci']);
  assert.deepEqual(values(draft, 'test_plan.tests'), ['cd web && npm test']);
  assert.deepEqual(values(draft, 'test_plan.checks'), ['cd web && npm run lint']);
  assert.ok(values(draft, 'changes.protected_paths').includes('web/tools/run.js'));
  await policyOf(resolved(draft));

  // Without a word in CI about fetching, the usual command is proposed for the same folder.
  const quiet = manualDefaults(survey(write(t, { ...files, '.github/workflows/ci.yml': job('npm test') })));
  assert.deepEqual(values(quiet, 'test_plan.prepare'), ['cd web && npm ci --ignore-scripts']);
});

test('nearly nothing: no commands, nothing opened, and no kind of work that nobody chose', async (t) => {
  const draft = manualDefaults(survey(write(t, NEARLY_NOTHING)));
  assert.deepEqual(draft, {});
  const { digest: _, ...policy } = { ...(await policyOf(draft)), digest: '' };
  assert.deepEqual(policy, PolicySchema.parse({ version: 1, enabled: true }));
  assert.doesNotMatch(policyFile(draft), /tasks|submission/, 'and the file does not speak about it');
});

const steps = (...runs: string[]): string =>
  `jobs:\n  a:\n    steps:\n${runs.map((run) => `      - run: ${run}\n`).join('')}`;

test('pnpm is installed first, tests that need a browser are left out, one workflow is followed', (t) => {
  const scripts = { test: 'vitest run', 'test:e2e': 'playwright test', lint: 'eslint .' };
  const root = write(t, {
    'package.json': JSON.stringify({ scripts }, null, 1),
    'pnpm-lock.yaml': '',
    'AGENTS.md': 'Use pnpm.\n',
    'CLAUDE.md': '@AGENTS.md\n',
    'docs/architecture.md': 'Two parts.\n',
    '.nvmrc': '24\n',
    '.github/workflows/ci.yml': steps(
      ...['corepack enable', 'pnpm install --frozen-lockfile', 'pnpm test', 'pnpm test:e2e', 'pnpm lint'],
    ),
    '.github/workflows/deploy.yml': steps('pnpm install --prod', 'pnpm run deploy'),
  });
  const draft = resolved(manualDefaults(survey(root)));
  assert.deepEqual(values(draft, 'test_plan.prepare'), [
    'npm install --global --prefix "$HOME/.local" pnpm',
    'pnpm install --frozen-lockfile',
  ]);
  assert.deepEqual(values(draft, 'test_plan.tests'), ['pnpm test']);
  assert.deepEqual(values(draft, 'test_plan.checks'), ['pnpm lint']);
  assert.deepEqual(values(draft, 'guidelines'), ['AGENTS.md']);
});

test('starting values never allow more than the careful defaults', async (t) => {
  const careful = PolicySchema.parse({ version: 1, enabled: true });
  for (const files of [NPM, PYTHON, GO, RUST]) {
    const policy = await policyOf(manualDefaults(survey(write(t, files))));
    assert.deepEqual(policy.tasks.types, careful.tasks.types);
    assert.deepEqual(policy.tasks.eligible_labels, careful.tasks.eligible_labels);
    assert.equal(policy.submission.mode, 'preview');
    assert.equal(policy.submission.max_pull_requests_per_week, 1);
    assert.equal(policy.changes.max_files, careful.changes.max_files);
    assert.equal(policy.checks, undefined);
  }
});

test('what is protected in every project is not repeated', (t) => {
  const root = write(t, {
    ...GO,
    'vendor/x/y.go': 'package y\n',
    'third_party/z/z.go': 'package z\n',
    'ruff.toml': '',
    'biome.json': '{}',
    '.gitattributes':
      'package-lock.json linguist-generated\n/src/tables.go linguist-generated=true\n*.svg linguist-vendored=false\n',
  });
  assert.deepEqual(values(manualDefaults(survey(root)), 'changes.protected_paths'), [
    'third_party/**',
    'src/tables.go',
    '*.pb.go',
  ]);
});

test('titles follow the commits only when most of them look alike', (t) => {
  const facts = survey(write(t, NEARLY_NOTHING));
  const style = (conventional: number): Survey => ({
    ...facts,
    commits: {
      read: 20,
      conventional,
      words: { fix: 9, feat: 5, refactor: 1, docs: 2 },
      signed_off: 19,
      examples: [],
    },
  });
  const draft = manualDefaults(style(17));
  assert.deepEqual(values(draft, 'submission.titles.bugfix'), ['fix: {title}']);
  assert.deepEqual(values(draft, 'submission.titles.improvement'), ['feat: {title}']);
  assert.deepEqual(values(draft, 'submission.sign_off'), ['dco']);
  assert.deepEqual(values(manualDefaults(style(5)), 'submission.titles.bugfix'), []);
});

const jobs = (...limits: (string | null)[]): string =>
  `jobs:\n${limits
    .map((limit, index) => {
      const run = ['go test ./...', 'go vet ./...'][index];
      return `  j${index}:\n${limit ? `    timeout-minutes: ${limit}\n` : ''}    steps:\n      - run: ${run}\n`;
    })
    .join('')}`;

test('a time limit is only proposed when CI names one for every command', async (t) => {
  const minutes = (...limits: (string | null)[]): string[] =>
    values(
      manualDefaults(
        survey(write(t, { 'go.mod': 'go 1.25\n', '.github/workflows/ci.yml': jobs(...limits) })),
      ),
      'test_plan.timeout_minutes',
    );
  assert.deepEqual(minutes('12', '8'), ['20']);
  assert.deepEqual(minutes('25', '60'), ['30']);
  assert.deepEqual(minutes('12', null), []);
  assert.deepEqual(minutes('2', '3'), []);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: this is how a workflow writes it.
  for (const odd of ['0', '-5', '1e99', '"12"', '${{ matrix.minutes }}'])
    assert.deepEqual(minutes('12', odd), [], odd);
  const root = write(t, { 'go.mod': 'go 1.25\n', '.github/workflows/ci.yml': jobs('12', '8') });
  const draft = resolved(manualDefaults(survey(root)));
  assert.equal((await policyOf(draft)).test_plan?.timeout_minutes, 20);
  assert.ok(
    policyFile(draft).includes('# CI allows 20 minutes for the same commands (.github/workflows/ci.yml:3)'),
  );
  const other = withDefaults(
    { 'test_plan.checks': [{ ...draft['test_plan.checks']![0]!, value: 'make' }] },
    draft,
  );
  assert.equal(other['test_plan.timeout_minutes'], undefined);
});

test('with the tests of the project itself, the commands that were found are neither written nor added', async (t) => {
  for (const files of [NPM, GO]) {
    const found = manualDefaults(survey(write(t, files)));
    const run = 'quality.require_independent_test_run';
    const answered = withSetting(found, run, ['false']);
    assert.ok(answered.ok);
    assert.equal(imageToResolve(answered.draft), null);
    assert.deepEqual(openPoints(answered.draft), []);
    const policy = await policyOf(answered.draft);
    assert.equal(policy.quality.require_independent_test_run, false);
    assert.equal(policy.quality.test_profile, 'docs-only');
    assert.equal(policy.test_plan, undefined);
    // Nothing is lost for somebody who changes their mind.
    const back = withSetting(answered.draft, run, []);
    assert.deepEqual(back, { ok: true, draft: found });

    const filled = withDefaults({ [run]: answered.draft[run]! }, found);
    assert.deepEqual(
      Object.keys(filled).filter((name) => /test_p/.test(name)),
      [],
    );
    assert.deepEqual(filled['changes.protected_paths'], found['changes.protected_paths']);
  }
});

test('labels that count as understood really are understood by the protocol', () => {
  const policy = PolicySchema.parse({
    version: 1,
    enabled: true,
    tasks: {
      types: ['bugfix', 'tests', 'documentation', 'improvement'],
      eligible_issues: [1],
      require_acceptance_criteria: false,
    },
    quality: { test_profile: 'npm-test' },
  });
  const typeOf = (label: string): string | null => {
    const issue = {
      ...{
        number: 1,
        title: 'A title',
        body: 'A text',
        state: 'open',
        locked: false,
        assignees: [],
        author: 'a',
      },
      ...{
        author_trusted: true,
        labels: [label],
        label_events: [],
        competing_pull_requests: [],
        truncated: false,
      },
    } as unknown as Parameters<typeof checkEligibility>[1];
    const repo = {
      ...{ is_public: true, is_archived: false, is_disabled: false, is_fork: false },
      accepts_outside_pull_requests: true,
    } as unknown as Parameters<typeof checkEligibility>[0];
    const result = checkEligibility(repo, issue, policy);
    return result.eligible ? result.type : null;
  };
  for (const label of [
    'bug',
    'Docs',
    'testing',
    'improvement',
    'enhancement',
    'feature',
    'refactor',
    'cleanup',
    'performance',
    'refactoring',
  ]) {
    assert.ok(understoodAnyway(label), label);
    assert.notEqual(typeOf(label.toLowerCase()), null, label);
  }
  assert.ok(!understoodAnyway('kind/bug'));
  assert.equal(typeOf('kind/bug'), null);
});
