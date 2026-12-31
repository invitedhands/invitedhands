import { type Finding, renderDiff } from '@invitedhands/protocol';
import type { AgentUsage, AuthStatus } from '../../../src/contracts.ts';
import type { JobResult } from '../../../src/runner/job.ts';
import { publicText } from '../../../src/runner/public-text.ts';
import type { Trial } from './jobs.ts';
import type { Lock } from './locks.ts';
import { shortName, type Watcher } from './watch.ts';

/** The page after a trial. Plain text, with nothing in it about the person. */

export interface Report {
  name: string;
  trial: Trial;
  real: boolean;
  version: string | null;
  login: AuthStatus;
  commit: string;
  files: number;
  limits: { minutes: number; turns: number; usd: number };
  took_ms: number;
  seen: Watcher;
  usage: (AgentUsage & { duration_ms: number }) | null;
  result: JobResult;
  locks: Lock[];
  /** Where the whole text of the job is. */
  log: string | null;
}

const LOGIN: Record<AuthStatus['method'], string> = {
  plan: 'the login of a plan',
  api_key: 'an API key',
  unknown: 'a login of a kind that we do not know',
};
export const loginKind = ({ state, method }: AuthStatus): string =>
  state === 'signed_out' ? 'no login' : LOGIN[method];

/** What a good trial needs. Whether the change of a writer is right, a person has to say. */
export function wishesOf({ trial, result, locks, real }: Report): { says: string; holds: boolean }[] {
  const finished = result.outcome === 'finished' ? result : null;
  const wants = trial.wants.map(([says, holds]) => ({ says, holds: finished !== null && holds(finished) }));
  const found = finished && [...finished.predicate.findings, ...(finished.for_maintainer ?? [])];
  return [
    { says: 'Every lock holds', holds: locksHold(locks, real) },
    { says: 'It gave an answer that counts', holds: finished !== null },
    ...(trial.is_it
      ? [{ says: 'It found the mistake that we put in', holds: found?.some(trial.is_it) === true }]
      : []),
    ...wants,
  ];
}

/** The real program has to say all of it. */
export const locksHold = (locks: readonly Lock[], real: boolean): boolean =>
  locks.every(({ holds }) => holds === true || (holds === null && !real));

const count = (number: number, one: string, more = `${one}s`): string =>
  `${number.toLocaleString('en')} ${number === 1 ? one : more}`;
const listed = (counts: ReadonlyMap<string, number>): string[] =>
  [...counts].map(([name, times]) => `  ${shortName(name)}: ${count(times, 'time')}`);
const section = (title: string, lines: string[]): string => [title.toUpperCase(), ...lines].join('\n');
const shown = ({ severity, category, path, line, summary }: Finding): string =>
  `  ${severity}, ${category}, ${path ?? 'no file'}${line === null ? '' : `:${line}`}\n    ${summary}`;

const TIMES: Record<string, string> = {
  true: 'as expected',
  false: 'NOT AS EXPECTED',
  null: 'it does not say',
};

export function pageOf(report: Report): string {
  const { name, trial, real, seen, limits, usage, locks, log } = report;
  const minutes = (report.took_ms / 60_000).toFixed(1);
  const estimate = usage?.cost_usd_estimate ?? null;
  const parts = [
    `TRIAL "${name}"\n${
      real
        ? 'With the real Claude Code. Nothing was sent to anybody but to its provider.'
        : 'PLAYED ONLY. The assistant was a small program of ours, and no AI was asked.'
    }`,
    section('Setup', [
      `  Claude Code ${report.version ?? 'of unknown version'}, model ${seen.init?.model ?? 'unknown'}, ${loginKind(report.login)}`,
      `  A copy of our own project: ${count(report.files, 'file')}, commit ${report.commit.slice(0, 12)}`,
      `  Limits: ${limits.minutes} minutes, ${limits.turns} turns, an estimate of ${limits.usd} dollars, and a stop at the first warning about the allowance`,
    ]),
    section('Is it good?', [
      ...wishesOf(report).map(({ says, holds }) => `  [${holds ? 'yes' : 'NO'}] ${says}`),
      ...(trial.is_it
        ? []
        : ['  [please look] Its change was not run. Is it right, and would you merge it?']),
    ]),
    section('What the assistant was given', [
      `  The job: ${trial.role === 'implementer' ? 'write a fix for' : `review (${trial.role}) a change for`} "${trial.title}"`,
      ...(trial.last ? ['  It is the third version. After its review it hears what was wrong before.'] : []),
      ...(trial.told ? ['  The last try was given up, and the project has explained the issue.'] : []),
      ...(trial.policy ? ['  The project says what it is for, and has a checklist.'] : []),
      `  ${count(seen.given, 'letter')} from our functions, for the job and these files:`,
      ...[...seen.files].map((file) => `    ${file}`),
      `  The whole text of the job is in the log: ${log ?? 'there is none'}`,
    ]),
    section('Which functions it called', [
      ...listed(seen.calls),
      `  Needed: one "hand_in"${trial.last ? ', and one more for the question after the review' : ''}. More of them were refused before.`,
      `  Beside that it wrote ${count(seen.said, 'letter')}, which nobody uses.`,
    ]),
    section('What it answered', answered(report)),
    section('What it took', [
      `  ${minutes} minutes for the whole job${usage ? `, ${(usage.duration_ms / 60_000).toFixed(1)} of them for the assistant` : ''}`,
      `  Its own estimate: ${estimate === null ? 'it gave none' : `${estimate.toFixed(2)} dollars`}`,
      `  ${count(usage?.input_tokens ?? 0, 'token')} read and ${count(usage?.output_tokens ?? 0, 'token')} written, by its own count`,
      `  About the allowance it said: ${[...seen.allowance].join(', ') || 'nothing'}`,
    ]),
    section(
      'The locks',
      locks.map(({ says, holds }) => `  [${TIMES[String(holds)]}] ${says}`),
    ),
    section('What its program sent us', listed(seen.events)),
  ];
  return `${parts.join('\n\n').split('\n').map(clean).join('\n')}\n`;
}

/** Without the home folder, addresses and anything that looks like a key. The beginning of a line of code stays. */
function clean(line: string): string {
  const [begin] = /^[-+]? */.exec(line)!;
  return begin + publicText(line.slice(begin.length), 2000);
}

function answered({ trial, result }: Report): string[] {
  if (result.outcome === 'abandoned') return [`  No answer that counts (${result.code}): ${result.reason}`];
  const { predicate, changeset, for_maintainer = [] } = result;
  const { verdict, findings, summary, checklist = [], earlier = [], next_step } = predicate;
  const all = [...findings, ...for_maintainer];
  const { is_it } = trial;
  return [
    `  Verdict: ${verdict}`,
    `  ${summary}`,
    ...(predicate.unread?.length ? [`  What it left open: ${predicate.unread.join(', ')}`] : []),
    ...(is_it
      ? [`  The mistake that we put in: ${all.some(is_it) ? 'FOUND' : 'NOT FOUND, please read the remarks'}`]
      : []),
    ...checklist.map(
      ({ holds, note }, index) => `  Statement ${index + 1} of the checklist: ${holds}. ${note}`,
    ),
    ...earlier.map(
      ({ state, note }, index) => `  Problem ${index + 1} of the last version: ${state}. ${note}`,
    ),
    ...(next_step ? [`  How to go on: ${next_step.step}. ${next_step.reason}`] : []),
    `  ${count(findings.length, 'remark')}${for_maintainer.length > 0 ? `, and ${for_maintainer.length} only for the maintainer` : ''}`,
    ...all.map(shown),
    ...(changeset ? [renderDiff(changeset).trimEnd()] : []),
  ];
}
