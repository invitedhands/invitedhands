import {
  DigestSchema,
  OwnerSchema,
  RepoNameSchema,
  RepoRefSchema,
  TaskIdSchema,
} from '@invitedhands/protocol';
import { z } from 'zod';
import { ensurePrivateDir, lstatOrNull, readPrivate, writePrivate } from './files.ts';
import { withLock } from './lock.ts';
import type { StatePaths } from './paths.ts';

/** What a maintainer said about their project. It is about money, so it never leaves this computer. */
const LawAnswersSchema = z.object({
  pays: z.enum(['nobody', 'some', 'earns', 'licence', 'unsure']),
  who: z.enum(['people', 'organisation']),
  /** The third question, which only organisations get. */
  more: z.enum(['yes', 'no', 'unsure']).nullable(),
});
export type LawAnswers = z.infer<typeof LawAnswersSchema>;

const OpenedForSchema = z.object({
  at: z.int(),
  board: z.string().max(300),
  owner: OwnerSchema,
  name: RepoNameSchema,
  issue: z.int().positive(),
  task_id: TaskIdSchema,
  candidate: DigestSchema,
  /** The account that wrote it. */
  written_by: OwnerSchema,
  number: z.int().positive(),
});
/** A pull request that this computer opened, and somebody else wrote the change. */

/** What the person has already been told and decided, so that nothing is said twice. Local only. */
const NoticesSchema = z.object({
  version: z.literal(1),
  /** Repository key to the last time an assistant brought it up. */
  invited: z.record(z.string().max(140), z.int()).default({}),
  /** Set by "never ask" and by `reminders off`. It also silences the plugins of agent programs. */
  never_ask: z.boolean().default(false),
  /** The last time an assistant brought up any project. */
  offered_at: z.int().nullable().default(null),
  /** The last session that an assistant asked about. */
  session: z.object({ at: z.int(), accepted: z.boolean() }).nullable().default(null),
  /**
   * The assistant did something that it must not be able to do. Everything is stopped until the person has seen this, and
   * `resume` takes it away.
   */
  alarm: z
    .object({ at: z.int(), text: z.string().max(400) })
    .nullable()
    .default(null),
  /** Jobs that start by themselves. */
  background: z
    .object({
      /** The last time the timer of the computer started us, and what came of it, in our own words. */
      looked_at: z.int().nullable().default(null),
      /** The last time the service was asked, which is less often. */
      asked_at: z.int().nullable().default(null),
      said: z.string().max(600).nullable().default(null),
      /** The first start after a yes only checks whether it works from there. It takes no job. */
      trial: z.enum(['waiting', 'works', 'fails']).nullable().default(null),
      /** Nothing more starts by itself until the person has seen this. */
      hold: z
        .object({ at: z.int(), text: z.string().max(600) })
        .nullable()
        .default(null),
      /** Why nothing can start by itself, although the person said yes. The plugin tells them once. */
      waits: z
        .object({ at: z.int(), text: z.string().max(600) })
        .nullable()
        .default(null),
      /** The last day on which the person was here, and how that was noticed. See `background/presence.ts`. */
      seen: z
        .object({ day: z.iso.date(), by: z.enum(['conversation', 'command']) })
        .nullable()
        .default(null),
      /** When it was switched off because this program had been gone from this computer. */
      left_at: z.int().nullable().default(null),
      /** Before this, asking again would lead to the same. */
      not_before: z.int().nullable().default(null),
      /** Jobs one after the other that ended without a result. */
      failed: z.int().min(0).default(0),
      /** Finished changes whose pull request was not opened from here, by their digest, and why. */
      not_opened: z
        .record(
          z.string().max(100),
          z.object({
            at: z.int(),
            why: z.string().max(400),
            /** Somebody else opened this one, so nothing waits any more. */
            pull_request: z.int().positive().optional(),
          }),
        )
        .default({}),
    })
    .prefault({}),
  /** Finished changes that somebody else wrote. */
  for_others: z
    .object({
      /** Their pull requests that this computer opened. No other list has them, because no job here made them. */
      opened: z.array(OpenedForSchema).default([]),
      /** The last one that could not be opened from here, and why. */
      failed: z
        .object({ at: z.int(), why: z.string().max(400) })
        .nullable()
        .default(null),
    })
    .prefault({}),
  /** Changes to which this person objected and which are at GitHub all the same, by their digest. */
  objections: z
    .record(
      z.string().max(100),
      z.object({
        at: z.int(),
        number: z.int().positive(),
        /** `hidden`: exactly this change, and nobody says that there was an objection. */
        how: z.enum(['hidden', 'said', 'changed']),
        seen: z.boolean(),
      }),
    )
    .default({}),
  /** The last time GitHub was asked for them. */
  objections_looked_at: z.int().nullable().default(null),
  /** What became of changes that this computer worked on, by the number of the job. The plugin says it once a month. */
  became: z
    .record(z.string().max(200), z.object({ state: z.enum(['submitted', 'merged', 'closed']), at: z.int() }))
    .default({}),
  /** The last time the background asked the board for that. */
  became_asked_at: z.int().nullable().default(null),
  /** The month that was last summed up for the person, such as `2026-11`. */
  month_told: z.string().max(7).nullable().default(null),
  conditions: z
    .record(
      z.string().max(140),
      z.object({
        digest: z.string().max(80),
        shown_at: z.int(),
        decision: z.enum(['accepted', 'alternative', 'remove', 'withdrawn']).nullable(),
      }),
    )
    .default({}),
  /** Projects whose policy was saved on this computer and names somebody for a check. `work` asks there first. */
  named_in: z.array(RepoRefSchema).max(100).default([]),
  /** The Cyber Resilience Act of the EU, for each project of the person. */
  eu_law: z
    .record(
      z.string().max(140),
      z.object({
        at: z.int(),
        /** Null: "No, thanks". Nobody brings it up again. */
        answers: LawAnswersSchema.nullable(),
        /** The month in the `SUPPORT.md` that we wrote, such as `2031-06`, until the person has seen that it is over soon. */
        repairs_until: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .nullable(),
      }),
    )
    .default({}),
});
export type Notices = z.infer<typeof NoticesSchema>;

const NOT_READ =
  'A part of what this program noted could not be read, so it does not know whether something waited for you.';

/**
 * Each part is read alone, because a newer version may know one word more. What cannot be read counts as the more careful
 * answer: nobody is asked, and nothing starts by itself before the person has seen it.
 */
function readParts(text: string, at: number): Notices {
  const parts = partsIn(text);
  const lost = Object.entries(NoticesSchema.shape)
    .filter(([name, part]) => parts === null || !part.safeParse(parts[name]).success)
    .map(([name]) => name);
  const kept = Object.entries(parts ?? {}).filter(([name]) => !lost.includes(name));
  const notices = NoticesSchema.parse({ ...Object.fromEntries(kept), version: 1 });
  if (lost.includes('never_ask')) notices.never_ask = true;
  if (lost.includes('background') || lost.includes('alarm'))
    notices.background.hold ??= { at, text: NOT_READ };
  return notices;
}

function partsIn(text: string): Record<string, unknown> | null {
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export class NoticeStore {
  readonly #paths: StatePaths;

  constructor(paths: StatePaths) {
    this.#paths = paths;
  }

  load(): Notices {
    const text = readPrivate(this.#paths.notices);
    if (text === null) return NoticesSchema.parse({ version: 1 });
    return readParts(text, Math.trunc(lstatOrNull(this.#paths.notices)?.mtimeMs ?? 0));
  }

  update(change: (notices: Notices) => void): void {
    ensurePrivateDir(this.#paths.stateDir);
    withLock(this.#paths.stateLock, () => {
      const notices = this.load();
      change(notices);
      writePrivate(this.#paths.notices, `${JSON.stringify(NoticesSchema.parse(notices), null, 2)}\n`);
    });
  }
}
