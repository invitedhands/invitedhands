import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Changeset,
  type Finding,
  objection,
  PLATFORM_LIMITS,
  POLICY_PATH,
  type Policy,
  type Predicate,
  parsePolicy,
  type WorkType,
} from '@invitedhands/protocol';
import type { Remark } from '../../../packages/companion/src/runner/aside.ts';
import { withObjections } from '../../../packages/companion/src/runner/checklist.ts';
import { canBeAsked, mayChange } from '../../../packages/companion/src/runner/may-change.ts';
import { decide } from '../../../packages/companion/src/runner/verdict.ts';
import { checkPath } from '../../../packages/protocol/src/check-path.ts';

/**
 * Two rules of the runner that others rely on: what a review comes to, and which files an author may touch. The attacker
 * is a reviewer or an author whose assistant was talked into something, so every combination of answers can come.
 */

const change = { files: [{ path: 'src/a.js' }] } as unknown as Changeset;
const remark = (severity: Finding['severity'], over: Partial<Remark> = {}, path = 'src/a.js'): Remark => ({
  item: { severity, category: 'correctness', path, line: 1, summary: `${severity} in ${path}` },
  ...{ said_old: false, old: false, ...over },
});
const REMARKS = [
  remark('critical'),
  remark('high', { said_old: true }),
  remark('high', { said_old: true, old: true }, 'src/b.js'),
  remark('low'),
  remark('low', { said_old: true, old: true }, 'src/b.js'),
  remark('high', {}, 'src/c.js'),
  remark('info', {}, 'src/c.js'),
];
const ANSWERS = [
  { said: [], missing: [] },
  { said: ['yes', 'yes'], missing: [] },
  { said: ['yes', 'no'], missing: [] },
  { said: ['no'], missing: [2] },
  { said: ['yes'], missing: [2] },
  { said: [], missing: [1, 2] },
] as const;

test('whatever a reviewer answers, the computer and the release gate agree on what is an objection', () => {
  let tried = 0;
  for (const type of ['bugfix', 'plan', 'pull_request'] satisfies WorkType[])
    for (const verdict of ['pass', 'fail', 'inconclusive'] as const)
      for (const issue_reproduced of ['no', 'not_applicable', 'not_attempted', 'yes'] as const)
        for (const { said, missing } of ANSWERS)
          for (let set = 0; set < 2 ** REMARKS.length; set++) {
            const remarks = REMARKS.filter((_, at) => set & (1 << at));
            const given = new Map(said.map((holds, at) => [at + 1, { holds, note: 'Because.' }]));
            const complete = given.size > 0 && missing.length === 0 ? [...given.values()] : null;
            const objects = said.some((holds) => holds === 'no');
            const answers = { given, missing: [...missing], objects, complete };
            const what = JSON.stringify({ type, verdict, issue_reproduced, said, missing, set });
            const decided = decide({ verdict, issue_reproduced }, remarks, answers, {
              type,
              changeset: change,
            });
            // The statement as `review.ts` puts it together.
            const shown = remarks.filter((one) => !decided.hidden.includes(one)).map(({ item }) => item);
            const predicate = {
              verdict: decided.verdict,
              issue_reproduced: issue_reproduced === 'yes' ? 'not_attempted' : issue_reproduced,
              findings: complete ? shown : withObjections(shown, answers),
              test_run: null,
              ...(complete ? { checklist: complete } : {}),
            } as unknown as Predicate;
            assert.equal(objection(predicate) !== null, decided.objects, what);
            const against =
              objects ||
              issue_reproduced === 'no' ||
              remarks.some(({ item, old }) => !old && /high|crit/.test(item.severity));
            if (against) assert.ok(decided.objects, `an objection got lost: ${what}`);
            if (decided.verdict === 'pass') assert.deepEqual([verdict, [...missing]], ['pass', []], what);
            for (const { item, said_old } of remarks)
              if (said_old) assert.ok(!predicate.findings.includes(item), `everybody can read it: ${what}`);
            assert.ok(predicate.findings.length <= PLATFORM_LIMITS.maxFindings);
            tried++;
          }
  assert.equal(tried, 3 * 3 * 4 * ANSWERS.length * 2 ** REMARKS.length);
});

const policy = async (rules = ''): Promise<Policy> => {
  const parsed = await parsePolicy(`version: 1\nenabled: true\ntasks: {types: [documentation]}\n${rules}`);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problems.join());
  return parsed.policy;
};

/** The same name in other letters, as some file systems would read it. */
const spellings = (path: string): string[] => [
  path,
  path.toUpperCase(),
  `sub/deep/${path}`,
  path.replace('k', '\u212a'),
  path.replace(/[a-z]/, (letter) => String.fromCodePoint(letter.codePointAt(0)! + 0xfee0)),
];

test('a volunteer gets no more files than the project allows, and no yes of a maintainer opens the lists', async () => {
  const rules = await policy('changes: {allowed_paths: ["src/**"], protected_paths: ["src/secret/**"]}\n');
  const lists = ['package.json', 'package-lock.json', 'requirements.txt', 'Cargo.toml', 'go.mod', 'uv.lock'];
  const keys = ['.env', '.env.local', 'server.pem', 'id_ed25519', '.netrc', '.npmrc'];
  const ordinary = ['src/a.js', 'src/secret/a.js', 'docs/a.md', 'Makefile', '.github/workflows/ci.yml'];
  for (const path of [...lists, ...keys, ...ordinary, POLICY_PATH].flatMap(spellings))
    assert.equal(mayChange(rules, path, null), checkPath(rules, path).allowed, path);
  for (const path of [...lists, ...keys].flatMap(spellings)) {
    assert.equal(canBeAsked(path), false, path);
    // Also when the project itself is careless and allows everything.
    assert.equal(mayChange(rules, path, { not: [] }), checkPath(rules, path).allowed, path);
    assert.equal(checkPath(rules, path).allowed, false, path);
  }
  for (const path of [POLICY_PATH, POLICY_PATH.toUpperCase()]) assert.equal(canBeAsked(path), false, path);
  for (const path of ordinary) assert.equal(mayChange(rules, path, { not: [] }), true, path);
  for (const path of ordinary.slice(1)) assert.equal(mayChange(rules, path, { not: ordinary }), false, path);
});
