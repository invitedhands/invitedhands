import type { Finding, Predicate } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { hideFolder } from '../platform/index.ts';

/**
 * Nobody reads the result of a job that starts by itself before it is sent. So this program looks for the two things
 * that an assistant can know about the person: their own address and where their files are. One hit too many only costs
 * a job.
 */
export async function whyPrivate(ctx: Context, parts: unknown): Promise<string | null> {
  const strings: string[] = [];
  collect(parts, strings);
  const text = strings.join('\n');
  const { home } = ctx.deps;
  if (home && hideFolder(text, home, '') !== text) return 'it named a folder of this computer';
  const email = (await ctx.deps.gitIdentity())?.email;
  return email && text.toLowerCase().includes(email.toLowerCase()) ? 'it held your own address' : null;
}

const STAYS = 'The words of the reviewer stay on their computer.';

/** What a review says to everybody, and what only the maintainer reads. */
export interface Said {
  predicate: Predicate;
  aside: Finding[];
}

/**
 * The author of a bad change can write the public address of a volunteer into it, and the reviewer quotes that line. So
 * an objection always arrives, with its places and without its words. The names of files are public already.
 */
export function withoutWords({ predicate, aside }: Said): Said {
  const { findings, checklist } = predicate;
  const quiet = (finding: Finding): Finding => ({ ...finding, summary: STAYS });
  return {
    predicate: {
      ...predicate,
      summary: `The reviewer objects to this change. ${STAYS}`,
      findings: findings.map(quiet),
      ...(checklist ? { checklist: checklist.map(({ holds }) => ({ holds, note: STAYS })) } : {}),
    },
    aside: aside.filter(({ path }) => path !== null).map(quiet),
  };
}

/** As they are, because in JSON a folder of Windows would have two strokes for each one. */
function collect(value: unknown, into: string[]): void {
  if (typeof value === 'string') into.push(value);
  else if (Array.isArray(value)) for (const item of value) collect(item, into);
  else if (value && typeof value === 'object') collect(Object.values(value), into);
}
