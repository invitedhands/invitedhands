import { z } from 'zod';
import { canonicalJson, sha256 } from './canonical.ts';
import { PRODUCT } from './constants.ts';
import type { Envelope } from './keys.ts';
import { CommitSchema, DigestSchema, type RepoRef, RepoRefSchema } from './primitives.ts';
import { openSigned } from './signed.ts';

/**
 * The signed lines about versions of this program. Whoever takes over our account at GitHub or npm cannot write one,
 * because the keys for them are on neither. One kind of line names a new version, and the other kind ends one.
 */

/** Two public keys, and null as long as there are none. Then nothing here does anything. */
export interface PublisherKeys {
  /** The usual one. It lies on the computer of whoever publishes, behind a passphrase. */
  daily: string;
  /** On paper, for the day when the usual one is lost or stolen. Only this one can end the other. */
  paper: string;
}
/** In a file of its own, so that nothing but the keys can change in it. */
export { PUBLISHER_KEYS } from './publisher-keys.ts';

export const VersionSchema = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/);

export function compareVersions(one: string, other: string): number {
  const [a, b] = [one, other].map((text) => text.split('.').map(Number)) as [number[], number[]];
  const at = a.findIndex((number, index) => number !== b[index]);
  return at < 0 ? 0 : a[at]! - b[at]!;
}

const FORM = 1;
export const VERSION_TYPE = 'application/vnd.invitedhands.version+json';
export const END_TYPE = 'application/vnd.invitedhands.end+json';

/** Everybody has to be able to make the version again from what stands here. */
export const VersionLineSchema = z.strictObject({
  form: z.literal(FORM),
  version: VersionSchema,
  commit: CommitSchema,
  /** Of the files that the package is made of. It does not depend on Node, so it has to fit everywhere. */
  source: DigestSchema,
  /** Of the finished package. Another Node can make other bytes, so the line names the one that was used. */
  package: DigestSchema,
  node: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/),
});
export type VersionLine = z.infer<typeof VersionLineSchema>;

/** Never changes its form. A program that does not understand this line can never learn it. */
export const EndLineSchema = z.strictObject({
  ended_versions: z.array(VersionSchema).max(50),
  /** Counts only when the key on paper signed it. */
  ended_keys: z.array(z.string().max(60)).max(5),
});
export type EndLine = z.infer<typeof EndLineSchema>;

const EnvelopeSchema = z.strictObject({
  payloadType: z.enum([VERSION_TYPE, END_TYPE]),
  payload: z.string().max(12_000),
  signatures: z.tuple([z.strictObject({ keyid: z.string().max(60), sig: z.string().max(100) })]),
});
/** Whatever was signed, also of a kind that comes later. What stands around it falls away, because nobody signed that. */
export const AnyLineSchema = z.object({
  payloadType: z.string(),
  payload: z.string(),
  signatures: z.array(z.object({ keyid: z.string(), sig: z.string() })).length(1),
});
/** Where the public source of this program lies. */
export function ourProject(): RepoRef {
  const [owner, name] = new URL(PRODUCT.home).pathname.slice(1).split('/');
  return RepoRefSchema.parse({ owner, name });
}
/** The file at its top. */
export const VERSIONS_FILE = 'versions.json';
export const MOST_LINES = 500;
/** Lines of a newer kind stay in the list and are passed over, so one of them never hides the others. */
export const VersionListSchema = z.object({ lines: z.array(z.unknown()).max(MOST_LINES) });

/** One line that counts. */
export interface SignedLine {
  envelope: Envelope;
  /** Stands for everything that the line says. Two lines with the same number can say different things. */
  id: string;
  /** Null for a line that ends something. */
  names: VersionLine | 'something newer' | null;
}

export interface KnownVersions {
  /** Only with a valid signature, and only while there is one line for this version. */
  versions: ReadonlyMap<string, VersionLine>;
  /** What stands for the line of each of these versions. */
  ids: ReadonlyMap<string, string>;
  /** Two different lines were signed for the same version. Somebody has the key who should not, or cheats. */
  twice: ReadonlySet<string>;
  ended: ReadonlySet<string>;
  /** What was signed in a form that this program does not know. It is too old to update itself. */
  has_newer_form: boolean;
  /** Each line that counts, once. What ends something comes first, then the key on paper before the usual one. */
  valid: readonly SignedLine[];
}

/** What a list says. Whatever has no valid signature is passed over, as if it were not there. */
export async function readLines(list: readonly unknown[], keys: PublisherKeys): Promise<KnownVersions> {
  const envelopes = list.flatMap((one) => {
    const parsed = EnvelopeSchema.safeParse(one);
    return parsed.success ? [parsed.data as Envelope] : [];
  });
  const endsOf = (key: string): Promise<[Envelope, EndLine][]> =>
    openAll(EndLineSchema, envelopes, END_TYPE, key);
  const byPaper = await endsOf(keys.paper);
  const daily = byPaper.some(([, line]) => line.ended_keys.includes(keys.daily)) ? [] : [keys.daily];
  const ends = [...byPaper, ...(await Promise.all(daily.map(endsOf))).flat()];

  const all: SignedLine[] = [];
  for (const [envelope, line] of ends) all.push({ envelope, id: await idOf(line), names: null });
  for (const key of [keys.paper, ...daily])
    for (const [envelope, content] of await openAll(z.unknown(), envelopes, VERSION_TYPE, key)) {
      const names = nameIn(content);
      if (names) all.push({ envelope, id: await idOf(content), names });
    }
  const once = new Map<string, SignedLine>();
  for (const one of all) if (!once.has(one.id)) once.set(one.id, one);
  const valid = [...once.values()];

  const versions = new Map<string, VersionLine>();
  const ids = new Map<string, string>();
  const twice = new Set<string>();
  for (const { id, names } of valid) {
    if (names === null || names === 'something newer') continue;
    if (versions.has(names.version)) twice.add(names.version);
    versions.set(names.version, names);
    ids.set(names.version, id);
  }
  for (const version of twice) for (const map of [versions, ids]) map.delete(version);
  return {
    ...{ versions, ids, twice, valid },
    ended: new Set(ends.flatMap(([, line]) => line.ended_versions)),
    has_newer_form: valid.some(({ names }) => names === 'something newer'),
  };
}

const idOf = (content: unknown): Promise<string> => sha256(canonicalJson(content));

function nameIn(content: unknown): SignedLine['names'] {
  const parsed = VersionLineSchema.safeParse(content);
  if (parsed.success) return parsed.data;
  const form = z.object({ form: z.int().min(FORM + 1) }).safeParse(content);
  return form.success ? 'something newer' : null;
}

/**
 * When there are more lines than somebody can keep. Nobody can push out a line that was there before with new ones,
 * because those from before stand first in what was read. Versions that are older than the own one go first.
 */
export function toKeep(
  { valid }: KnownVersions,
  own: string,
): { kept: readonly SignedLine[]; is_full: boolean } {
  const isOld = ({ names }: SignedLine): boolean =>
    names !== null && names !== 'something newer' && compareVersions(names.version, own) < 0;
  const matters = valid.filter((line) => !isOld(line));
  return {
    kept: [...matters, ...valid.filter(isOld)].slice(0, MOST_LINES),
    is_full: matters.length > MOST_LINES,
  };
}

async function openAll<T>(
  schema: z.ZodType<T>,
  envelopes: readonly Envelope[],
  type: string,
  key: string,
): Promise<[Envelope, T][]> {
  const all = await Promise.all(envelopes.map((one) => openSigned(schema, one, type, key)));
  return all.flatMap((content, at) => (content === null ? [] : [[envelopes[at]!, content] as [Envelope, T]]));
}
