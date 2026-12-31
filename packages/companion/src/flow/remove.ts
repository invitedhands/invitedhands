import { readdirSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT } from '@invitedhands/protocol';
import { switchOff } from '../background/switch.ts';
import { Timer } from '../background/timer.ts';
import { BoardError } from '../client.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { isOwnFile, ownFolder } from '../maintainer/own-store.ts';
import type { ProgramPlace } from '../program/place.ts';
import { aboutProof } from '../record/look.ts';
import { isRecordFile, recordFolder } from '../record/store.ts';
import { BACKUP_NAME } from '../state/config-store.ts';
import { lstatOrNull, removePrivate } from '../state/files.ts';
import { SENT_NAME, sentFolder } from '../state/sent.ts';
import { plural } from '../terminal.ts';
import { IMAGES_UNKNOWN, imageSum, imagesIfKnown, removalLines, removeOurImages } from './images.ts';
import type { Person } from './person.ts';
import { disconnect, OPEN_WORK, runsTests } from './setup.ts';
import { jobRuns, pauseAll, untilOver } from './stop.ts';
import { filesToRead } from './to-read.ts';
import { isJobLog } from './work-log.ts';

/** Takes everything of ours off this computer again, and nothing else. */

export interface Plan {
  files: string[];
  /** Removed only when they are empty at that point. */
  directories: string[];
  /** In our directories, but not made by us. */
  foreign: string[];
  /** The copy of the program that the timer starts. */
  program: ProgramPlace | null;
}

const list = (dir: string): string[] => {
  const stats = lstatOrNull(dir);
  return stats?.isDirectory() ? readdirSync(dir).sort() : [];
};

/** Only names this program itself writes. Anything else in the same folder is reported and left alone. */
export function planUninstall(ctx: Context): Plan {
  const { paths } = ctx;
  const own = new Set([
    paths.config,
    paths.key,
    paths.history,
    paths.ledger,
    paths.notices,
    paths.lookups,
    paths.publicList,
    paths.saidAtStart,
    paths.elsewhere,
    paths.leadOn,
    ...filesToRead(paths),
    paths.splits,
    paths.watched,
    paths.versions,
    paths.stateLock,
    paths.workLock,
    paths.splitLock,
  ]);
  const [sent, own_project, record] = [sentFolder(paths), ownFolder(paths), recordFolder(paths)];
  const leftover = /\.(?:json|jsonl)\.\d+-[0-9a-f]{12}\.tmp$/;
  const folders = [paths.backups, paths.logs, sent, own_project, record];
  const directories = [...folders, paths.stateDir, paths.configDir].filter((dir) =>
    lstatOrNull(dir)?.isDirectory(),
  );
  const place = ctx.deps.system?.place;
  const program = place?.exists ? place : null;
  const files: string[] = [];
  const foreign: string[] = [];
  for (const dir of directories) {
    for (const name of list(dir)) {
      const file = path.join(dir, name);
      const stats = lstatOrNull(file);
      if (directories.includes(file) || file === program?.paths.folder || !stats) continue;
      const known =
        own.has(file) ||
        (dir === paths.backups && BACKUP_NAME.test(name)) ||
        (dir === paths.logs && isJobLog(name)) ||
        (dir === sent && SENT_NAME.test(name)) ||
        (dir === own_project && isOwnFile(name)) ||
        (dir === record && isRecordFile(name)) ||
        leftover.test(name);
      if (known && stats.isFile()) files.push(file);
      else foreign.push(file);
    }
  }
  return { files, directories, foreign, program };
}

/**
 * Files of ours only. A folder stays when something else is in it. This program can run from its own copy, and then
 * nothing more of it can be loaded afterwards.
 */
function removePlanned(plan: Plan): void {
  plan.program?.remove();
  for (const file of plan.files) removePrivate(file);
  for (const dir of plan.directories) {
    try {
      rmdirSync(dir);
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        throw new CliError(EXIT.problem, `${dir} could not be removed.`);
      }
    }
  }
}

/** Damaged settings say nothing, and then it is better to speak of it. */
export function mayHaveImages(ctx: Context): boolean {
  try {
    const config = ctx.configs.load();
    return config !== null && runsTests(config);
  } catch {
    return true;
  }
}

export const NOTHING_REMOVED = 'Nothing was removed.';
export const ENTRY_REMOVED = 'The entry in the timer is removed. Nothing starts by itself any more.';
/** The person removes the program where they installed it, because it cannot know where that was. */
const STAYS =
  'The program itself is still there. Remove it the way it came: the plugin, the npm package or the folder.';

/** Null when the board does not answer and the person wants to wait for it. */
export async function leaveBoard(ctx: Context, person: Person): Promise<string[] | null> {
  try {
    return await disconnect(ctx);
  } catch (error) {
    if (!(error instanceof BoardError) && !(error instanceof CliError)) throw error;
    const answer = await person.choose({
      facts: [
        'The board could not delete this computer from its list right now.',
        'If you go on, the key that is saved here is gone, and then it can never be deleted there.',
      ],
      brief: [
        'The board does not answer now. If you go on, the key that is saved here is gone, and this computer can never be taken off its list.',
      ],
      ask: 'Remove everything here all the same?',
      choices: [
        { value: 'wait', label: 'No, I try again later' },
        { value: 'remove', label: 'Yes, remove it here' },
      ],
    });
    return answer === 'remove' ? ['This computer may still be in the list of the board.'] : null;
  }
}

/** False for settings that are gone or damaged. They can be removed, but nothing in them can be changed. */
function hasSettings(ctx: Context): boolean {
  try {
    return ctx.configs.load() !== null;
  } catch {
    return false;
  }
}

/** After the person's yes. `leave` comes first and says null when they would rather wait for the board. */
export async function removeNow(
  ctx: Context,
  leave: () => Promise<string[] | null>,
): Promise<{ removed: boolean; lines: string[] }> {
  const known = hasSettings(ctx);
  // From here on nothing new can start, and the job that runs gives its work back. Without settings it ends as well.
  if (known) pauseAll(ctx);
  const ended = await untilOver(ctx);
  const kept = `${NOTHING_REMOVED}${known ? ' Volunteer work is paused.' : ''}`;
  if (jobRuns(ctx)) return { removed: false, lines: [...ended, `${kept} Try again in a minute.`] };
  const left = await leave();
  if (left === null) return { removed: false, lines: [kept] };
  const timer = new Timer(ctx);
  const entry = timer.on;
  await (known ? switchOff(ctx, true) : timer.remove());
  // This can fail, and then everything else is still there for another try. Without an answer nobody knows of any.
  const gone = (await imagesIfKnown(ctx))?.length ? removalLines(await removeOurImages(ctx)) : [];
  const plan = planUninstall(ctx);
  removePlanned(plan);
  return {
    removed: true,
    lines: [
      ...ended,
      ...left,
      ...(entry ? [ENTRY_REMOVED] : []),
      ...gone,
      `Removed ${plural(plan.files.length, 'file')}: your settings, the list of your jobs and their logs.`,
      ...(plan.foreign.length > 0
        ? [
            `${plural(plan.foreign.length, 'file')} in the same folders stay, because this program did not make them.`,
          ]
        : []),
      STAYS,
    ],
  };
}

/** For the form of an assistant. The command shows every file, and this one how many there are and where. */
export async function removeAsking(
  ctx: Context,
  person: Person,
): Promise<{ removed: boolean; lines: string[]; closed?: boolean }> {
  const before = planUninstall(ctx);
  const timer = new Timer(ctx);
  const entry = timer.on;
  const images = await imagesIfKnown(ctx);
  const connected = (await ctx.keys.load().catch(() => null))?.enrolled != null;
  if (before.files.length === 0 && !before.program && !entry && !images?.length) {
    // The timer can still know an entry whose files somebody deleted by hand.
    return (await timer.remove())
      ? { removed: true, lines: [ENTRY_REMOVED] }
      : { removed: false, lines: ['There is nothing to remove.'] };
  }
  const answer = await person.choose({
    facts: [
      'This would be removed, and it cannot be undone:',
      `- ${plural(before.files.length, 'file')} with your settings, the list of your jobs and their logs, in ${ctx.paths.configDir} and ${ctx.paths.stateDir}`,
      ...(connected ? ['- this computer from the list of the board, with what is saved about it there'] : []),
      ...(entry ? [`- the entry in ${timer.where}, so that nothing starts any more`] : []),
      ...(before.program ? [`- the copy of the program that the timer starts`] : []),
      ...(images?.length ? [`- ${imageSum(images)}`] : []),
      ...(images === null && mayHaveImages(ctx) ? [IMAGES_UNKNOWN] : []),
      ...(connected ? [OPEN_WORK] : []),
      ...aboutProof(ctx, false),
      'What is at GitHub already stays there. Your assistant and your projects are not touched.',
      `To see every file first, in a terminal: ${PRODUCT.bin} uninstall`,
    ],
    brief: [
      `${[
        `${plural(before.files.length, 'file')} with your settings, your jobs and logs`,
        ...(connected ? ['this computer in the list of the board'] : []),
        ...(entry ? ['the entry in the timer'] : []),
        ...(images?.length ? ['what was downloaded for tests'] : []),
      ].join(
        '; ',
      )}. It cannot be undone. ${connected ? 'The code of a change that is still open ends.' : 'What is at GitHub stays there.'}`,
      ...aboutProof(ctx, false),
    ],
    ask: `Remove everything of ${PRODUCT.name} here?`,
    choices: [
      { value: 'no', label: 'No, keep everything' },
      { value: 'yes', label: 'Yes, remove all of it' },
    ],
  });
  if (answer !== 'yes') return { removed: false, lines: [NOTHING_REMOVED], closed: true };
  return removeNow(ctx, async () => (connected ? leaveBoard(ctx, person) : []));
}
