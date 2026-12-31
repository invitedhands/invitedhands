import { z } from 'zod';

/**
 * The board changes at once for everybody, a program days later, and a check in a project perhaps after years. So whoever
 * reads something has to get along with what came later.
 */

type Path = readonly PropertyKey[];
interface Later {
  at: Path;
  key: string;
  value: unknown;
}

const holderOf = (document: unknown, at: Path): Record<string, unknown> =>
  at.reduce((held, key) => (held as Record<PropertyKey, unknown>)[key], document) as Record<string, unknown>;

/**
 * Reads a document that is signed or has a fingerprint, also when it has fields that this version does not know. They
 * stay where they are, because the signature and the fingerprint count for them as well, and nobody looks at them.
 *
 * A field that nobody may skip is therefore none of these. It needs a new `schema`, or a new `predicateType`.
 *
 * `within` names the parts in which something new can stand, and `''` is the document itself. Everywhere else an
 * unknown field is a no: in the task, because it says what somebody agreed to, and in the change.
 */
export function withLater<T>(schema: z.ZodType<T>, within: readonly string[]): z.ZodType<T> {
  const mayStand = (at: Path, key: string): boolean =>
    within.includes(String(at[0] ?? '')) && key !== '__proto__';
  return z.unknown().transform((document, ctx): T => {
    const later: Later[] = [];
    let known = document;
    for (;;) {
      const parsed = schema.safeParse(known);
      if (parsed.success) {
        for (const { at, key, value } of later) holderOf(parsed.data, at)[key] = value;
        return parsed.data;
      }
      const wrong: { path: PropertyKey[]; message: string }[] = [];
      const found: Omit<Later, 'value'>[] = [];
      for (const issue of parsed.error.issues) {
        const keys = issue.code === 'unrecognized_keys' ? issue.keys : [];
        if (keys.length > 0 && keys.every((key) => mayStand(issue.path, key)))
          found.push(...keys.map((key) => ({ at: issue.path, key })));
        else wrong.push(issue);
      }
      if (wrong.length > 0) {
        for (const { path, message } of wrong)
          ctx.issues.push({ code: 'custom', path, message, input: document });
        return z.NEVER;
      }
      if (known === document) known = structuredClone(document);
      for (const { at, key } of found) {
        const holder = holderOf(known, at);
        later.push({ at, key, value: holder[key] });
        delete holder[key];
      }
    }
  });
}

/** The names of the fields that this version does not know, so nobody here looked at them. Words from outside. */
export const laterFields = (schema: z.ZodType, document: unknown): string[] =>
  (schema.safeParse(document).error?.issues ?? []).flatMap((issue) =>
    issue.code === 'unrecognized_keys' ? issue.keys.map((key) => [...issue.path, key].join('.')) : [],
  );

/** A list from the board without the entries that this version cannot read. One of them must not hide all others. */
export const readable = <T>(schema: z.ZodType<T>, most = Number.MAX_SAFE_INTEGER) =>
  z
    .array(z.unknown())
    .max(most)
    .transform((all): T[] =>
      all.flatMap((one) => {
        const { success, data } = schema.safeParse(one);
        return success ? [data] : [];
      }),
    );
