import { setTimeout as wait } from 'node:timers/promises';
import {
  AttestationRequestSchema,
  CandidateRequestSchema,
  type Changeset,
  candidateDigest,
  type Envelope,
  objection,
  PRODUCT,
  signAttestation,
  type Work,
} from '@invitedhands/protocol';
import { BoardError, linesOf } from '../client.ts';
import { EXIT, messageOf } from '../errors.ts';
import { newestLine } from '../record/look.ts';
import { keepReceipt } from '../record/receipts.ts';
import type { JobResult } from '../runner-port.ts';
import { type HistoryEntry, pullRequestLink } from '../state/history.ts';
import { fullText, plural } from '../terminal.ts';
import { askForLease, giveBack, type Job, type JobReport, record } from './open-job.ts';
import { yesNo } from './person.ts';
import { type Said as Review, whyPrivate, withoutWords } from './private.ts';
import {
  describeAside,
  describeChange,
  described,
  describeResult,
  notTested,
  resultInARow,
} from './result-words.ts';
import { whyStopped } from './stop.ts';

const { bin } = PRODUCT;

/** The way of a finished result to the board. It leaves this computer only after a yes to exactly this result. */

/** By then the board was asked for the job, so "nothing was sent" would not be true. */
export const NOT_SENT = 'No result was sent.';

type Finished = Extract<JobResult, { outcome: 'finished' }>;

/** A finished result, and what is written down about it whatever becomes of it. */
interface Outgoing extends Review {
  changeset: Changeset | null;
  candidate: string;
  /** Why its words were left out of it. */
  left_out: string | null;
  facts: Partial<HistoryEntry>;
  /** Also when it is not taken any more. Then this computer has even more reason to look what becomes of the change. */
  against: Partial<HistoryEntry>;
}

export async function sendResult(job: Job, result: Finished, minutes: number): Promise<JobReport> {
  const { changeset, local_log_path: log } = result;
  const line = await newestLine(job.ctx);
  const predicate = { ...result.predicate, ...(line ? { record: line } : {}) };
  const written: Review = { predicate, aside: result.for_maintainer ?? [] };
  const unread = job.alone || job.agreed;
  const barred = unread ? await whyPrivate(job.ctx, { changeset, ...written }) : null;
  const objects = !changeset && objection(written.predicate) !== null;
  const candidate = changeset ? await candidateDigest(changeset) : job.work.candidate!.digest;
  const simulated = job.simulated || written.predicate.mode === 'simulated';
  const out: Outgoing = {
    ...(barred !== null && objects ? withoutWords(written) : written),
    ...{ changeset, candidate, left_out: barred },
    facts: { candidate, minutes, log, simulated },
    against: objects ? { objected: true } : {},
  };
  if (barred !== null && !objects) return holdsPrivateWords(job, out, barred);
  // The person gave this answer beforehand, for every job that starts by itself or for all checks of one change.
  const agreed = unread || (await askToSend(job, out, minutes));
  if (!agreed) return notAgreed(job, out, agreed);
  const still = await askForLease(job);
  const stopped = whyStopped(job.ctx, job.alone) ?? ('over' in still ? still.over : null);
  return stopped === null ? send(job, out) : tooLate(job, out, stopped);
}

async function holdsPrivateWords(job: Job, { facts }: Outgoing, barred: string): Promise<JobReport> {
  record(job, 'not_uploaded', barred, facts);
  await giveBack(job);
  return {
    ...{ exit: EXIT.problem, outcome: 'not_uploaded' },
    note: `The result was thrown away, because ${barred}. ${NOT_SENT}`,
    ended: { code: 'unsafe_change', reason: barred },
  };
}

async function notAgreed(job: Job, { facts }: Outgoing, answer: false | null): Promise<JobReport> {
  const why =
    answer === null ? 'the question whether to send it was not answered' : 'you chose not to send the result';
  record(job, 'not_uploaded', why, facts);
  await giveBack(job);
  return {
    ...{ exit: EXIT.declined, outcome: 'not_uploaded' },
    note: 'The result was thrown away. It was not sent.',
  };
}

async function tooLate(job: Job, { facts, against }: Outgoing, barred: string): Promise<JobReport> {
  record(job, 'not_uploaded', `${barred} before it was sent`, { ...facts, ...against });
  const note = `In the meantime ${barred}. ${NOT_SENT}`;
  job.person.tell(note);
  await giveBack(job);
  return { exit: EXIT.blocked, outcome: 'not_uploaded', note };
}

/** What goes up beside the change or the statement. */
const partsOf = ({ work }: Job, { aside }: Outgoing) => ({
  fence: work.lease.fence,
  ...(aside.length > 0 ? { for_maintainer: aside } : {}),
});

const inFull = (work: Work, { predicate, aside, changeset }: Outgoing, more: string[] = []): string[] => [
  ...describeResult(predicate),
  ...describeAside(aside),
  ...more,
  ...(changeset ? describeChange(work, changeset) : []),
];

/** Null when nobody answered. */
async function askToSend(job: Job, out: Outgoing, minutes: number): Promise<boolean | null> {
  const { person, work, client, identity } = job;
  const { predicate, changeset, candidate, facts } = out;
  const { login } = identity.enrolled!;
  const signed = `It is signed by this computer for ${login}, and its words become public under that name.`;
  const upload = {
    ...partsOf(job, out),
    ...(changeset ? { changeset } : {}),
    statement: { candidate, ...predicate },
  };
  const what = changeset
    ? `this ${work.task.type === 'plan' ? 'suggestion' : 'change'} and the statement about it`
    : 'this result';
  const answer = await person.choose({
    facts: [
      '',
      `Finished after ${plural(minutes, 'minute')}. The result:`,
      ...inFull(work, out, changeset ? notTested(work, predicate) : []),
      ...(facts.log ? [`  Full log, only on this computer: ${facts.log}`] : []),
      `  ${signed}`,
    ],
    // First what follows from the yes, because a long address or name pushes the last row onto the next page.
    brief: [`Its words become public, signed for ${login}.`, resultInARow(work, changeset, out)],
    ask: `Send ${what} to ${client.origin}?`,
    choices: [
      { value: 'yes', label: 'Yes, send it' },
      { value: 'no', label: 'No, throw it away and give the job back' },
    ],
    details: {
      label: 'First show exactly what would be sent',
      text: fullText(JSON.stringify(upload, null, 2)),
    },
    expires: work.lease.expires_at,
  });
  return answer === null ? null : answer === 'yes';
}

const PAUSES_MS = [5_000, 20_000, 60_000];

/** Returns what the board gave as a receipt. When it says that it could not ask GitHub, it has taken nothing yet. */
async function handIn(job: Job, out: Outgoing, attestation: Envelope): Promise<unknown> {
  const { ctx, client } = job;
  const { id, fence } = job.work.lease;
  const { changeset } = out;
  const { sleep = wait } = ctx.deps;
  for (let tries = 0; ; tries++) {
    try {
      return changeset
        ? await client.uploadCandidate(id, CandidateRequestSchema.parse({ fence, changeset, attestation }))
        : await client.uploadAttestation(
            id,
            AttestationRequestSchema.parse({ ...partsOf(job, out), attestation }),
          );
    } catch (error) {
      const isForNow = error instanceof BoardError && error.code === 'upstream_unavailable';
      const pause = PAUSES_MS[tries];
      if (!isForNow || pause === undefined) throw error;
      await sleep(pause);
      if (whyStopped(ctx, job.alone) !== null) throw error;
    }
  }
}

async function send(job: Job, out: Outgoing): Promise<JobReport> {
  const { ctx, person, client, work, identity } = job;
  const { changeset, candidate, predicate, facts, against, left_out } = out;
  const { lease } = work;
  const attestation = await signAttestation(identity.key, candidate, predicate);
  let receipt: unknown;
  // Kept before it is sent, so that the person can read it whatever happens to the answer.
  const keep = (...notes: string[]): void =>
    ctx.sent.save(
      { board: client.origin, task_id: work.task_id, role: lease.role, candidate },
      { kind: 'result', text: inFull(work, out).join('\n'), notes },
    );
  keep('The answer to this never came, so it may not have arrived.');
  for (;;) {
    try {
      receipt = await handIn(job, out, attestation);
      break;
    } catch (error) {
      const unclear = error instanceof BoardError && error.status === 0;
      const note = unclear
        ? 'Sending the result was interrupted, so it may or may not have arrived.'
        : 'The result could not be sent.';
      person.tell(note, ...linesOf(error).map((line) => `  ${line}`));
      // Never repeated silently: after a lost connection the first attempt may have arrived.
      if (unclear && ctx.deps.now() < lease.expires_at) {
        const choices = yesNo('Yes, try again', 'No');
        const again = { facts: [], brief: [note], ask: 'Try again?', choices };
        if ((await person.choose(again)) === 'yes') continue;
      }
      if (!unclear) keep('The service did not take this.');
      record(job, 'upload_failed', messageOf(error), { ...facts, ...against });
      return { exit: EXIT.network, outcome: 'upload_failed', note };
    }
  }
  const left = left_out && `Its words were left out, because ${left_out}.`;
  const sent = described(work, changeset, predicate);
  record(job, 'uploaded', left ? `${sent}. ${left}` : sent, { ...facts, ...against });
  keep(...(left ? [left] : []));
  try {
    await keepReceipt(ctx, { task_id: work.task_id, role: lease.role }, attestation, receipt);
  } catch {
    // The result has arrived. Only the proof of that is not kept, and nothing has to be sent again.
    person.tell('Your result arrived, but this computer could not keep the receipt for it.');
  }
  // Whoever finishes a change reads at the end what comes next.
  person.tell('', ...(job.agreed ? ['Sent.'] : ['Sent. Thank you.', ...whatFollows(work, changeset)]));
  return { exit: EXIT.ok, outcome: 'uploaded', note: 'The job is finished, and its result was sent.' };
}

function whatFollows({ task, lease }: Work, changeset: Changeset | null): string[] {
  if (changeset && task.type === 'plan') {
    return [
      'Two other people read it now. Then the maintainers see it with their objections and decide about every part.',
      'If the readers want something changed, "work" may offer it to you again. To see how it goes:',
      `  ${bin} status`,
    ];
  }
  if (changeset) {
    return [
      'Other people now review and test it. You see the outcome once they are done:',
      `  ${bin} status`,
      'If they agree with it, you decide whether to open a pull request in your name.',
      'If somebody finds something serious, whoever helps next can fix it. Nobody waits for you.',
    ];
  }
  if (task.pull_request) {
    return [
      'You do not see what the others say before everyone is done, so that every review stays independent.',
      'After that this shows the public report, as long as nobody pushes another commit:',
      `  ${bin} check ${pullRequestLink(task.repository, task.issue.number)}`,
    ];
  }
  if (lease.role === 'final') {
    return [
      'If your assistant agreed, nothing is missing any more and its author can open the pull request.',
      'Otherwise whoever helps next can fix it, and gets the reasons.',
    ];
  }
  return ['You will not see what other reviewers said, so that every review stays independent.'];
}
