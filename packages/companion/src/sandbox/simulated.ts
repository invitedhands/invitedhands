import { isTestPath, sha256, TEST_PROFILES } from '@invitedhands/protocol';
import type { CommandOutcome, Sandbox, SuiteOutcome } from '../contracts.ts';
import { asText } from '../workspace/files.ts';
import { countCommands } from './result.ts';

/**
 * For demos and tests. It executes nothing: it reads the test files and works out what they claim, so baseline,
 * tests-only and candidate runs differ in a believable way. Everything built on it is marked `simulated`.
 *
 * Each `test('name'` or `def test_name` counts as one test. It passes, unless a comment before the next test says
 * `simulate: fails` or names a file and text that must be there: `simulate: needs src/sum.js "a + b"`.
 *
 * Of the maintainer's commands, a test passes when all tests found this way pass, and a check passes unless some file
 * says `simulate: check fails` or `simulate: check hangs`, followed by the command.
 */
export function createSimulatedSandbox(): Sandbox {
  return {
    probe: async () => ({
      available: true,
      kind: 'simulated',
      strength: 'none',
      notes: ['This is a simulation. No code is executed and nothing is isolated.'],
      profiles: TEST_PROFILES,
    }),
    run: async (profile, tree, { plan }) => {
      const texts = new Map<string, string>();
      for (const path of (await tree.walk()).files.keys()) {
        const text = asText(await tree.read(path));
        if (text !== null) texts.set(path, text);
      }
      let passed = 0;
      const failed: string[] = [];
      for (const [path, text] of texts) {
        if (!isTestPath(path)) continue;
        const tests = [...text.matchAll(/\b(?:test|it)\(\s*(['"`])(.+?)\1|\bdef (test_\w+)/g)];
        for (const [index, test] of tests.entries()) {
          const body = text.slice(test.index, tests[index + 1]?.index);
          if (holds(body, texts)) passed++;
          else failed.push(`${path} > ${test[2] ?? test[3]}`);
        }
      }
      const log = `Simulated run: ${passed} passed, ${failed.length} failed. Nothing was executed.\n`;
      const all = [...texts.values()].join('\n');
      const commands = (plan?.commands ?? []).map(({ kind, run }): CommandOutcome => {
        const says = (what: string): boolean => all.includes(`simulate: check ${what} ${run}`);
        const fails = kind === 'test' ? failed.length > 0 : says('fails');
        const outcome = kind === 'check' && says('hangs') ? 'timeout' : fails ? 'fail' : 'pass';
        const exit_code = { pass: 0, fail: 1, timeout: null }[outcome];
        return { kind, run, outcome, exit_code, duration_ms: 0 };
      });
      const tests = {
        exit_code: failed.length > 0 ? 1 : 0,
        timed_out: false,
        passed,
        failed: failed.length,
        skipped: 0,
        failed_tests: failed.slice(0, 100),
        output_digest: await sha256(log),
      };
      return {
        commands,
        result: profile === 'custom' ? await countCommands(commands, log) : tests,
        network: 'none',
        image_digest: null,
        tool_versions: { simulated: '1' },
        log,
      } satisfies SuiteOutcome;
    },
  };
}

function holds(body: string, texts: ReadonlyMap<string, string>): boolean {
  if (/simulate: fails/.test(body)) return false;
  const need = /simulate: needs (\S+) "([^"\n]+)"/.exec(body);
  return !need || (texts.get(need[1]!)?.includes(need[2]!) ?? false);
}
