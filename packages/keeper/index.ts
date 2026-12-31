import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { keep } from './src/keep.ts';
import { named } from './src/words.ts';

/**
 * Runs inside the repository of the record, twice a day. It holds no key and no right to write: it changes the files, and
 * `keep.yml` uploads them and opens the issues.
 */

const { GITHUB_OUTPUT, GITHUB_REPOSITORY, RUNNER_TEMP } = process.env;
const tell = (name: string, value: string): void => appendFileSync(GITHUB_OUTPUT!, `${name}=${value}\n`);

try {
  const { added, says, problems } = await keep({
    folder: process.cwd(),
    repository: GITHUB_REPOSITORY!,
    now: Date.now(),
    fetch,
    pause,
  });
  console.log(`::${problems.length > 0 ? 'warning' : 'notice'}::${says}`);
  if (added.length > 0) tell('added', named(added));
  if (problems.length > 0) {
    const folder = path.join(RUNNER_TEMP!, 'problems');
    mkdirSync(folder);
    for (const [at, { title, text, red }] of problems.entries())
      writeFileSync(path.join(folder, `${at}.${red ?? 'news'}`), `${title}\n${text}`);
    tell('problems', folder);
  }
} catch (error) {
  console.log(`::error::${(error as Error).message.replace(/[\r\n%]/g, ' ')}`);
  process.exitCode = 1;
}
