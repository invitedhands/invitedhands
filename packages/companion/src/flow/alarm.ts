import { type LeaseActionSchema, PRODUCT, type RepoRef } from '@invitedhands/protocol';
import type { z } from 'zod';
import type { Context } from '../context.ts';
import { goOnAllTheSame, recordAlarm } from '../record/look.ts';
import { refuseProject } from '../repositories.ts';
import type { JobResult } from '../runner-port.ts';
import { localTime } from '../terminal.ts';

/** What follows from a job that ended in a way that must not simply happen again. */

type Reason = NonNullable<z.infer<typeof LeaseActionSchema>['reason']>;
type Code = Extract<JobResult, { outcome: 'abandoned' }>['code'];

const REASONS: ReadonlySet<string> = new Set<Reason>([
  ...(['whole_unreadable', 'provider_refused', 'suspicious_project', 'tests_do_not_work'] as const),
]);
/** What the board has to know about the end of a job, or undefined when anybody can simply take it. */
export const reasonFor = (code: Code): Reason | undefined =>
  code !== undefined && REASONS.has(code) ? (code as Reason) : undefined;

const BECAUSE: Partial<Record<Reason, string>> = {
  provider_refused:
    'Asking your provider for something that it does not allow can cost you your account there.',
  suspicious_project: 'It may be harmless, but a trick can start like this.',
};

/** Everything stops after the one thing that no assistant of ours can do. Only the person can start it again. */
const ALARM =
  'Your assistant did something that it must not be able to do. Its work was thrown away. Perhaps its program has a mistake or was changed.';

/** Does it, and says what was done. Empty after an ordinary end. */
export function takeCare(ctx: Context, repo: RepoRef, code: Code): string[] {
  const { bin } = PRODUCT;
  const name = `${repo.owner}/${repo.name}`;
  if (code === 'agent_broke_rules') {
    // First, so that everything is stopped even when the alarm cannot be written.
    ctx.configs.update((config) => ({ ...config, paused: true }));
    ctx.notices.update((notices) => {
      notices.alarm = { at: ctx.deps.now(), text: `${ALARM} It worked for ${name}.` };
    });
    return [`Everything is stopped now, until you say: ${bin} resume`];
  }
  const why = BECAUSE[reasonFor(code) ?? 'whole_unreadable'];
  if (why === undefined) return [];
  ctx.configs.update((config) => refuseProject(config, repo));
  return [
    `This computer takes no more jobs from ${name}. ${why}`,
    `If you want to help it all the same: ${bin} projects add ${name}`,
  ];
}

/** Why everything is stopped, when it was not the person who did it. */
export function alarmText(ctx: Context): string | null {
  const { alarm } = ctx.notices.load();
  const both = [alarm && `Alarm, ${localTime(alarm.at)}: ${alarm.text}`, recordAlarm(ctx)].filter(Boolean);
  return both.length > 0 ? both.join(' ') : null;
}

/** Called by the person's own button or command, never by a program. */
export function resume(ctx: Context): void {
  goOnAllTheSame(ctx);
  ctx.configs.update((config) => ({ ...config, paused: false }));
  ctx.notices.update((notices) => {
    notices.alarm = null;
    Object.assign(notices.background, { hold: null, seen: null, not_before: null, failed: 0 });
  });
}
