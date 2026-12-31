import type { SuiteResult } from '@invitedhands/protocol';
import { commandTotals, oneLine, redactSecrets, sha256 } from '@invitedhands/protocol';
import { z } from 'zod';
import type { CommandOutcome } from '../contracts.ts';

/** Turns what a container printed into a result. All of it is hostile text until it has passed through here. */

const count = z.int().min(0).max(1_000_000);
const ReportSchema = z.strictObject({
  exit_code: z.int().min(-255).max(255),
  timed_out: z.boolean(),
  passed: count,
  failed: count,
  skipped: count,
  failed_tests: z.array(z.string()).max(5000),
});
export type Report = z.infer<typeof ReportSchema>;

/** Exit code of a run whose harness never reported. Nobody can say what happened in it. */
export const NO_REPORT = 137;

const NAME_LENGTH = 270;

/** One readable line per test. Long or repeated names stay distinct, because the gate compares them as a set. */
export async function cleanNames(names: readonly string[]): Promise<string[]> {
  const seen = new Map<string, number>();
  const cleaned: string[] = [];
  for (const name of [...names].sort()) {
    let text = redactSecrets(oneLine(name.toWellFormed())) || '(unnamed test)';
    if (text.length > NAME_LENGTH) {
      text = `${text.slice(0, NAME_LENGTH - 20).toWellFormed()}... ${(await sha256(text)).slice(7, 19)}`;
    }
    const earlier = seen.get(text) ?? 0;
    seen.set(text, earlier + 1);
    cleaned.push(earlier === 0 ? text : `${text} (${earlier + 1})`);
  }
  return cleaned;
}

/** The single line that carries this run's secret, or null when it is absent, repeated or not a valid report. */
export function readReport(stdout: Buffer, nonce: string): Report | null {
  const lines = framed(stdout, nonce);
  if (lines.length !== 1) return null;
  try {
    return ReportSchema.safeParse(JSON.parse(lines[0]!)).data ?? null;
  } catch {
    return null;
  }
}

export function framed(stdout: Buffer, nonce: string): string[] {
  const prefix = `@${nonce} `;
  return stdout
    .toString('utf8')
    .split('\n')
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length));
}

/** With the profile `custom` the result counts commands, by the rule that the release gate checks it with. */
export async function countCommands(commands: readonly CommandOutcome[], log: string): Promise<SuiteResult> {
  const totals = commandTotals(
    commands.map(({ kind, run, outcome }) => ({
      kind,
      run,
      baseline: outcome,
      tests_only: null,
      candidate: outcome,
    })),
    'candidate',
  );
  return {
    exit_code: totals.failed > 0 ? 1 : 0,
    timed_out: false,
    ...totals,
    output_digest: await sha256(log),
  };
}

export async function toSuiteResult(report: Report, log: string): Promise<SuiteResult> {
  const names = await cleanNames(report.failed_tests);
  // A harness that names more failures than it counts is not believed about the count.
  const failed = Math.max(report.failed, report.failed_tests.length);
  return {
    // Project hooks can reset the exit code. A failing test is a failure all the same.
    exit_code: report.exit_code === 0 && failed > 0 ? 1 : report.exit_code,
    timed_out: report.timed_out,
    passed: report.passed,
    failed,
    skipped: report.skipped,
    failed_tests: names.slice(0, 100),
    output_digest: await sha256(log),
  };
}
