import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  acceptanceCriteria,
  asksForWatch,
  CODE_LABEL,
  checkPath,
  DEFAULT_CHECK_LABEL,
  DEFAULT_LABEL,
  DEFAULT_PLAN_LABEL,
  POLICY_PATH,
  parsePolicy,
  verificationCode,
} from '../src/index.ts';

/**
 * Repositories adopt the policy format once. These files stand for all of them, so they and the results next to them
 * are never edited or regenerated. If a test here fails, the change breaks existing repositories: make the new
 * setting optional without a default, or give it to version 2.
 */

const folder = new URL('frozen/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, folder), 'utf8');

for (const file of readdirSync(folder).filter((name) => name.endsWith('.yml'))) {
  test(`${file} means exactly what it meant when the format was published`, async () => {
    const { digest, policy } = JSON.parse(read(file.replace('.yml', '.json')));
    const now = await parsePolicy(read(file));
    assert.ok(now.ok, now.ok ? '' : now.problems.join());
    assert.deepEqual(now.policy, policy);
    assert.equal(now.digest, digest, 'a new digest would cancel work that is under way');
  });
}

test('the places a maintainer touches keep their names', () => {
  assert.equal(POLICY_PATH, '.github/ai-contributions.yml');
  assert.equal(DEFAULT_LABEL, 'ai-contribution-welcome');
  assert.equal(DEFAULT_CHECK_LABEL, 'ai-check-welcome');
  assert.equal(DEFAULT_PLAN_LABEL, 'ai-plan-welcome');
  assert.equal(CODE_LABEL, 'Verification code: ');
  assert.deepEqual(
    acceptanceCriteria('## Acceptance criteria\n\n- [ ] One\n* Two\n1. Three\n\n## Notes\n- no'),
    ['One', 'Two', 'Three'],
  );
  const code = `sha256:${'a'.repeat(64)}`;
  assert.equal(verificationCode(`Verification code: \`${code}\` ([check it](https://x.example)).`), code);
});

test('protected paths keep covering what they covered', async () => {
  const parsed = await parsePolicy(read('every-setting.yml'));
  assert.ok(parsed.ok);
  for (const path of ['src/migrations/1.py', 'src/legal/a.md', 'src/db/x.sql', 'src/package.json', 'top.py'])
    assert.equal(checkPath(parsed.policy, path).allowed, false, path);
  for (const path of ['src/a.py', 'docs/guide.md']) assert.ok(checkPath(parsed.policy, path).allowed, path);
});

test('other tools may keep settings under x-, while a misspelt or newer setting stops everything and says why', async () => {
  const head = 'version: 1\nenabled: true\n';
  const plain = await parsePolicy(head);
  const extended = await parsePolicy(`${head}x-other: {enabled: false}\n`);
  assert.ok(plain.ok && extended.ok);
  assert.equal(extended.digest, plain.digest);
  const typo = await parsePolicy(`${head}tasks: {max_actve: 1}\n`);
  assert.ok(!typo.ok);
  assert.match(typo.problems.join(), /tasks: unknown setting "max_actve"; check the spelling, or update/);
  assert.equal((await parsePolicy('version: 2\nenabled: true\n')).ok, false);
});

test('the line for the watch counts by itself, whatever stands around it', () => {
  const head = 'version: 1\nenabled: true\n';
  const on = [
    'watch: true',
    `${head}watch: true # since the first release\n`,
    `${head}watch: True\n`,
    `{version: 1, watch: true}`,
    `enabled: false\nwatch: true\n`,
    `${head}setting_of_next_year: 3\nwatch: true\n`,
    `${head}tasks: [broken\nwatch: true\n`,
    `${head}tasks: [broken\r\nwatch: true\r\n`,
    `${head}watch: true\nwatch: false\n`,
    `${head}watch: true\n${'# long\n'.repeat(4000)}`,
  ];
  for (const file of on) assert.equal(asksForWatch(file), true, file.slice(0, 80));
  const off = [
    null,
    '',
    head,
    `${head}watch: false\n`,
    `${head}# watch: true\n`,
    `${head}watch: "true"\n`,
    `${head}about: { purpose: "watch: true" }\n`,
    `${head}about:\n  purpose: |\n    watch: true\n`,
    `${head}about: [broken\n  watch: true\n`,
    `${head}rewatch: true\n`,
    '- watch: true\n',
  ];
  for (const file of off) assert.equal(asksForWatch(file), false, String(file).slice(0, 80));
});
