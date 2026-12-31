import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Detection } from '../contracts.ts';
import { bareEnvironment, findProgram, HERE, whyMissing } from '../platform/index.ts';
import { runManaged } from '../runner/process.ts';
import { createTempRoot } from '../workspace/temp.ts';

interface VersionRule {
  name: string;
  /** Lowest version with every flag we use. */
  minimum: readonly [number, number, number];
  /** Must appear in the tool's own help text. */
  required_flags: readonly string[];
  help: readonly string[];
}

/**
 * Asks a tool for its version and help, in an empty folder with an empty home, so that it cannot read a login,
 * a session or a setting even if it tried.
 */
export async function detectExecutable(rule: VersionRule, override?: string): Promise<Detection> {
  const found = override ?? findProgram(rule.name);
  if (!found) return { installed: false, version: null, executable: null, problems: [whyMissing(rule.name)] };
  const executable = await realpath(found);
  const temp = await createTempRoot();
  try {
    const home = await temp.directory('home');
    const ask = async (args: readonly string[]): Promise<string | null> => {
      const answer = await runManaged({
        file: executable,
        args,
        cwd: home,
        env: bareEnvironment(home, HERE, [dirname(process.execPath)]),
        timeout_ms: 20_000,
        max_stdout: 1024 * 1024,
      });
      return answer.reason === 'exited' && answer.code === 0 ? answer.stdout.toString('utf8') : null;
    };
    const version = /(?<!\d)(\d+)\.(\d+)\.(\d+)/.exec((await ask(['--version'])) ?? '');
    if (!version)
      return { installed: true, version: null, executable, problems: ['it does not report a version'] };
    const problems: string[] = [];
    if (isOlder(version.slice(1).map(Number), rule.minimum))
      problems.push(`version ${version[0]} is too old; ${rule.minimum.join('.')} or newer is needed`);
    if (rule.required_flags.length > 0) {
      const help = (await ask(rule.help)) ?? '';
      const missing = rule.required_flags.filter(
        (flag) => !new RegExp(`(?:^|[\\s,])${flag}(?![\\w-])`, 'm').test(help),
      );
      if (missing.length > 0) problems.push(`it does not support ${missing.join(', ')}`);
    }
    return { installed: true, version: version[0], executable, problems };
  } finally {
    await temp.dispose();
  }
}

function isOlder(version: number[], minimum: readonly number[]): boolean {
  for (const [index, wanted] of minimum.entries()) {
    if (version[index] !== wanted) return version[index]! < wanted;
  }
  return false;
}
