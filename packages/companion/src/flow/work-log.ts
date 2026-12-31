import { readdirSync } from 'node:fs';
import path from 'node:path';
import { ActivitySchema } from '@invitedhands/protocol';
import { z } from 'zod';
import type { Context } from '../context.ts';
import { logDigest, SIGNED } from '../runner/log.ts';
import { lstatOrNull, readPrivate, removePrivate } from '../state/files.ts';
import type { HistoryEntry } from '../state/history.ts';
import { fullText } from '../terminal.ts';
import { jobRuns } from './stop.ts';

/**
 * The private log of a job: what the assistant was told, what it asked for and what it answered. Only its fingerprint
 * leaves this computer, inside of the signed result. Whoever shows the log later can be believed because of that.
 */

const JOB_LOG = /^job-[\dT-]{19}-[0-9a-f]{8}(?:\.signed|\.after)?\.log$/;
export const isJobLog = (name: string): boolean => JOB_LOG.test(name);

const MAX_BYTES = 64 * 1024 * 1024;
const StatementSchema = z.object({ activity: ActivitySchema });

/** The fingerprint that went into the statement, or null when none did. */
function signedDigest(log: string): string | null {
  const text = readPrivate(log.replace(/\.log$/, SIGNED), MAX_BYTES);
  const statement = text === null ? null : /^== result\n([\s\S]*?)\n\n/.exec(text)?.[1];
  try {
    return statement ? StatementSchema.parse(JSON.parse(statement)).activity.log : null;
  } catch {
    return null;
  }
}

const GONE =
  'There is no log of this job any more. A log stays for a year if its fingerprint was signed, and for 30 days otherwise.';

/** The log in full, and below it, where a terminal shows it, what it is worth to somebody else. */
export async function logLines(ctx: Context, { log, outcome }: HistoryEntry): Promise<string[]> {
  if (log === null) return ['This job wrote no log.'];
  const file = path.join(ctx.paths.logs, path.basename(log));
  const text = isJobLog(path.basename(file)) ? readPrivate(file, MAX_BYTES) : null;
  if (text === null) return [GONE];
  const [now, signed] = [await logDigest(file), signedDigest(file)];
  return [
    fullText(text),
    '',
    `The file: ${file}`,
    ...(signed === null
      ? ['Its fingerprint is in no signed result, so it proves nothing to somebody else.']
      : signed !== now
        ? [
            'This file was changed after its fingerprint was signed, so it proves nothing any more.',
            `Signed: ${signed}`,
            `Now:    ${now}`,
          ]
        : outcome === 'uploaded'
          ? [
              `Its fingerprint was signed and sent with your result: ${now}`,
              'So if you show this file to somebody, they can check that nobody changed it since then. It does not prove that everything in it is true.',
              'You never have to show it. Read it first: the texts of the project and every answer of your assistant are in it.',
            ]
          : ['It is unchanged. Its fingerprint was not sent, because the result was not sent.']),
  ];
}

/** Leaves them all while a job is running, because it still writes into one. */
export function deleteLogs(ctx: Context): boolean {
  const { logs } = ctx.paths;
  if (!lstatOrNull(logs)?.isDirectory()) return true;
  if (jobRuns(ctx)) return false;
  for (const name of readdirSync(logs)) if (isJobLog(name)) removePrivate(path.join(logs, name));
  return true;
}
