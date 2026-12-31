import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { RecordRefSchema } from '../../protocol/src/primitives.ts';

/** `settings.json`. A person changes it, and never this program. */

const SettingsSchema = z.strictObject({
  /** Address of the noticeboard. */
  board: z.string().regex(/^https:\/\/[\w.-]+$/),
  /** Its keys, the newest one at the end. Each one before it names the last line that it signed. */
  keys: z
    .array(z.strictObject({ key: z.string().regex(/^[\w+/]{43}=$/), last: RecordRefSchema.optional() }))
    .min(1)
    .max(50)
    .refine((keys) => keys.every(({ last }, at) => (last === undefined) === (at === keys.length - 1))),
  /** The first repository of the record. Every other one is a copy, and compares itself with it. */
  first: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
});
export type Settings = z.infer<typeof SettingsSchema>;

export function readSettings(folder: string): Settings {
  const found: unknown = JSON.parse(readFileSync(path.join(folder, 'settings.json'), 'utf8'));
  if (z.looseObject({ board: z.null() }).safeParse(found).success)
    throw new Error('settings.json names no noticeboard yet, so there is nothing to keep.');
  const { data, error } = SettingsSchema.safeParse(found);
  if (data) return data;
  throw new Error(`settings.json is not right: look at "${error.issues[0]?.path.join('.')}".`);
}
