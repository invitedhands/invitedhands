import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRODUCT } from '@invitedhands/protocol';
import { browserCommand } from '../packages/companion/src/platform/index.ts';
import { practiceServer } from './practice-assistant.ts';
import { practiceCommands } from './practice-commands.ts';
import { PracticePage } from './practice-page.ts';
import { Village } from './village.ts';

/**
 * The real program with made-up people, for whoever wants to try it before they use it: `npm run practice`.
 * No model is called, nothing leaves this computer, and everything is deleted at the end.
 *
 *   npm run practice                 the page of a maintainer
 *   npm run practice -- commands     a volunteer who types commands
 *   practice.ts assistant            started by an assistant: a volunteer who talks to it
 */

const [way = 'page'] = process.argv.slice(2).filter((word) => word !== '--no-browser');
if (!['page', 'commands', 'assistant'].includes(way)) {
  console.error(
    'Write "npm run practice" for a maintainer, or "npm run practice -- commands" for a volunteer.',
  );
  process.exit(2);
}
/** An assistant reads what we print as answers, so there it goes elsewhere. */
const say = (text: string): void => (way === 'assistant' ? console.error(text) : console.log(text));

function openBrowser(link: string): void {
  // Everything here is made up, so nobody has to hide the address from other users of this computer.
  const command = browserCommand(link, (same) => same);
  if (!command) return;
  const child = spawn(command[0], command[1], { stdio: 'ignore', detached: true, cwd: tmpdir() });
  child.on('error', () => undefined);
  child.unref();
}

async function showPage(village: Village): Promise<void> {
  const page = await PracticePage.open(village);
  say(`\nIt is ready. Open this address in your browser:\n\n  ${page.link}\n`);
  say('To end it, press Ctrl+C here, or use the last button on that page.');
  if (!process.argv.includes('--no-browser')) openBrowser(page.link);
  await Promise.race([page.ended, stopped]);
  await page.close();
}

const PREFIX = `${PRODUCT.slug}-practice-`;
const remove = (folder: string): void => rmSync(folder, { recursive: true, force: true, maxRetries: 5 });

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What an earlier practice left, because its assistant ended it in the middle. The number in the name is its process. */
for (const name of readdirSync(tmpdir())) {
  const [, pid] = name.startsWith(PREFIX) ? (/^(\d+)-/.exec(name.slice(PREFIX.length)) ?? []) : [];
  if (!pid || isRunning(Number(pid))) continue;
  try {
    remove(join(tmpdir(), name));
  } catch {
    // It belongs to somebody else who uses this computer.
  }
}
const folder = mkdtempSync(join(tmpdir(), `${PREFIX}${process.pid}-`));
const stopped = new Promise<void>((resolve) => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.once(signal, () => {
      // An assistant gives us only a moment.
      if (way === 'assistant') {
        remove(folder);
        process.exit(0);
      }
      resolve();
    });
});
say(`${PRODUCT.name}: the practice world is being prepared. This takes a few seconds.`);
try {
  const village = await Village.create(folder);
  if (way === 'assistant')
    await Promise.race([practiceServer(village, process.stdin, process.stdout), stopped]);
  else if (way === 'commands')
    await Promise.race([practiceCommands(village, process.stdin, process.stdout), stopped]);
  else await showPage(village);
  await village.close();
} finally {
  remove(folder);
}
say('The practice world is over, and its folder is deleted.');
process.stdin.pause();
