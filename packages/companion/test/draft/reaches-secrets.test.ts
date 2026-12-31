import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type WayToSecrets, waysToSecrets } from '../../src/policy/reaches-secrets.ts';

const READS = 'permissions:\n  contents: read\n';
const JOB = 'jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n';
const GOOD = `on: [push, pull_request]\n${READS}${JOB}`;

test('a workflow that only reads the code reaches no secret', () => {
  const matrix = (more: string): string =>
    `on: push\n${READS}jobs:\n  a:\n    strategy:\n      matrix:\n        ${more}\n    runs-on: \${{ matrix.os }}\n`;
  for (const text of [
    GOOD,
    `# It has no secrets.\n${GOOD}`,
    `on: push\npermissions: {}\n${JOB}`,
    `on: push\njobs:\n  a:\n    runs-on: [windows-2025]\n    permissions: { contents: read, issues: none }\n`,
    `on: push\n${READS}jobs:\n  a:\n    uses: ./.github/workflows/b.yml\n`,
    matrix('os: [ubuntu-24.04, macos-15-intel, windows-11-arm]'),
    matrix('include: [{ os: ubuntu-24.04-arm }]'),
  ])
    assert.deepEqual(waysToSecrets(text), [], text);
});

test('each way to a secret is found, and only that one', () => {
  const job = (more: string): string => `on: push\n${READS}${JOB}${more}`;
  const cases: [text: string, way: WayToSecrets][] = [
    [`on: push\n${JOB}`, 'permissions'],
    [`on: push\npermissions: read-all\n${JOB}`, 'permissions'],
    [`on: push\npermissions:\n  contents: write\n${JOB}`, 'permissions'],
    [`on: push\npermissions:\n  contents: read\n  id-token: write\n${JOB}`, 'permissions'],
    [`on: push\npermissions: "\${{ vars.x }}"\n${JOB}`, 'permissions'],
    [job('    permissions: write-all\n'), 'permissions'],
    [job(`      - run: echo \${{ secrets.KEY }}\n`), 'names_secrets'],
    [job(`      - run: echo \${{ toJSON(secrets) }}\n`), 'names_secrets'],
    [job(`      - run: |\n          # \${{ Secrets[matrix.name] }}\n`), 'names_secrets'],
    [job('    environment: release\n'), 'environment'],
    ...['pull_request_target', 'workflow_run', 'create', 'deployment', 'status', 'check_suite'].map(
      (event): [string, WayToSecrets] => [`on: [push, ${event}]\n${READS}${JOB}`, 'its_start'],
    ),
    [`on:\n  workflow_run:\n    workflows: [ci]\n${READS}${JOB}`, 'its_start'],
    [job('  b:\n    uses: other/project/.github/workflows/x.yml@main\n'), 'workflow_of_others'],
    [job('      - uses: actions/download-artifact@v8\n        with: { run-id: 7 }\n'), 'files_of_others'],
    [job('      - uses: someone/action-download-artifact@v1\n'), 'files_of_others'],
    [job('      - run: gh run download 7\n'), 'files_of_others'],
  ];
  for (const [text, way] of cases) assert.deepEqual(waysToSecrets(text), [way], text);
});

test('only computers of GitHub that are written out count', () => {
  const on = (where: string, more = ''): string =>
    `on: push\n${READS}jobs:\n  a:\n${more}    runs-on: ${where}\n`;
  for (const text of [
    on('self-hosted'),
    on('[ubuntu-latest, gpu]'),
    on('{ group: ubuntu-latest }'),
    on(`\${{ vars.RUNNER }}`),
    on('ubuntu-24.04-16core'),
    on(`\${{ matrix.os }}`),
    on(`\${{ matrix.os }}`, '    strategy: { matrix: { os: [ubuntu-latest, self-hosted] } }\n'),
    on(`\${{ matrix.os }}`, '    strategy: { matrix: { os: [ubuntu-latest], include: [{ os: mine }] } }\n'),
    on(`\${{ matrix.os }}`, '    strategy: { matrix: { os: [ubuntu-latest], include: [{ OS: mine }] } }\n'),
    on(`\${{ matrix.OS }}`, '    strategy: { matrix: { os: [ubuntu-latest], Os: [mine] } }\n'),
    on(`\${{ matrix.os }}`, `    strategy: { matrix: { os: "\${{ fromJSON(vars.x) }}" } }\n`),
    on(`\${{ matrix.os }}`, `    strategy: { matrix: "\${{ fromJSON(vars.x) }}" }\n`),
    `on: push\n${READS}jobs:\n  a:\n    steps: []\n`,
  ])
    assert.deepEqual(waysToSecrets(text), ['computer'], text);
});

test('what cannot be read counts as if it reached them', () => {
  for (const text of [
    '',
    'on: [',
    '- a\n',
    `${READS}${JOB}`,
    `on: push\n${READS}`,
    `on: push\non: push\n${JOB}`,
  ])
    assert.deepEqual(waysToSecrets(text), ['unreadable'], JSON.stringify(text));
  assert.deepEqual(waysToSecrets(null), ['unreadable']);
  assert.deepEqual(waysToSecrets(`${GOOD}#${'x'.repeat(300_000)}`), ['unreadable']);
  assert.deepEqual(waysToSecrets('../../a.yml'), ['unreadable'], 'a link, as GitHub shows it');
});
