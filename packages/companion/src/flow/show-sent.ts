import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { subjectOf } from '../state/history.ts';
import { fullText, localDay, localTime } from '../terminal.ts';
import { type Job, jobsWithEnd } from './outcomes.ts';
import type { Person } from './person.ts';
import { roleText } from './setup.ts';
import { openToRead } from './to-read.ts';

/** Word for word what was sent, for the person and not for their assistant, because strangers wrote parts of it. */

const MOST_JOBS = 20;
const CLOSE = 'close';

function sentLines(ctx: Context, job: Job): string[] {
  return job.sent
    .flatMap((id) => ctx.sent.byId(id) ?? [])
    .flatMap(({ kind, text, at, notes }) => [
      `${kind === 'result' ? 'Result' : 'Pull request'}, sent ${localTime(at)}:`,
      ...notes,
      fullText(text),
      '',
    ]);
}

/** How many of them the person has read, or null when there is nothing to read. */
export async function showSent(ctx: Context, person: Person): Promise<number | null> {
  // The number is the one that `history` shows, where the newest is 1.
  const jobs = jobsWithEnd(ctx, 50)
    .reverse()
    .map((job, index) => ({ job, number: String(index + 1) }))
    .filter(({ job }) => job.sent.length > 0)
    .slice(0, MOST_JOBS);
  if (jobs.length === 0) return null;
  for (let read = 0; ; read++) {
    const picked = await person.choose({
      facts: [],
      ask: 'What was sent for which job?',
      choices: [
        ...jobs.map(({ job: { entry }, number }) => ({
          value: number,
          label: `${localDay(entry.at)}, ${subjectOf(entry)}`,
          hint: roleText(entry.role, entry.plan),
        })),
        { value: CLOSE, label: 'None, close this' },
      ],
    });
    const found = jobs.find(({ number }) => number === picked);
    if (!found) return read;
    const { said, forget } = await openToRead(ctx, sentLines(ctx, found.job).join('\n'));
    const next = await person.choose({
      facts: [...said.split('\n'), `In a terminal: ${PRODUCT.bin} history --sent ${found.number}`],
      ask: 'Do you want to look at another job?',
      choices: [
        { value: 'more', label: 'Yes, another one' },
        { value: CLOSE, label: 'No, close this' },
      ],
    });
    forget();
    if (next !== 'more') return read + 1;
  }
}
