import { globProblem, oneLine, pathProblem, readYaml, shorten } from '@invitedhands/protocol';
import type { z } from 'zod';

/** Reading files that strangers wrote: size caps first, then a strict parser, then a schema. */

const MAX_TEXT = 64 * 1024;
const MAX_STRUCTURED = 16 * 1024;

export type Parsed<T> = { ok: true; value: T } | { ok: false; problem: string };

/** The GitHub reader marks a file it could not read with a NUL, so that it does not look absent. */
export function textProblem(text: string, max = MAX_TEXT): string | null {
  if (text.includes('\u0000')) return 'could not be read as text';
  if (text.length > max) return `is larger than ${max / 1024} KiB`;
  return null;
}

/** Some editors on Windows begin a file with an invisible sign. It says nothing, and only a few parsers pass over it. */
export const withoutMark = (text: string): string => text.replace(/^\ufeff/, '');

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Null when it is not text in UTF-8. */
export function decode(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

export function parseYaml(text: string): Parsed<unknown> {
  const problem = textProblem(text, MAX_STRUCTURED);
  if (problem) return { ok: false, problem };
  const read = readYaml(text);
  return read.ok ? read : { ok: false, problem: `is not plain YAML (${plain(read.problems[0]!, 120)})` };
}

export function parseJson(text: string): Parsed<unknown> {
  const problem = textProblem(text, MAX_STRUCTURED);
  if (problem) return { ok: false, problem };
  // JSON.parse silently keeps the last of two equal keys. The YAML reader refuses duplicates, and JSON is YAML.
  const strict = parseYaml(text);
  if (!strict.ok) return { ok: false, problem: 'is not valid JSON' };
  try {
    return { ok: true, value: JSON.parse(withoutMark(text)) };
  } catch {
    return { ok: false, problem: 'is not valid JSON' };
  }
}

export function checkShape<T>(schema: z.ZodType<T>, value: unknown): Parsed<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  const where = issue?.path.map(String).join('.') || 'the file';
  return { ok: false, problem: `has a problem at ${plain(where, 80)}: ${plain(issue?.message ?? '', 160)}` };
}

/** One line of untrusted text for display: nothing that a reader cannot see, no Markdown, no mentions. */
export function plain(text: string, max: number): string {
  const flat = oneLine(text.slice(0, max * 4)).replace(/[`<>[\]@*_|~\\]/g, '');
  return shorten(oneLine(flat), max);
}

/** `dir/` covers the directory; a name without a slash may be a file or a directory, so it covers both. */
export function pathToGlobs(entry: string): string[] | null {
  const trimmed = entry.replace(/^\.?\//, '').replace(/\/$/, '');
  if (pathProblem(trimmed) !== null || /[[\]{}!]/.test(trimmed)) return null;
  return entry.endsWith('/') ? [`${trimmed}/**`] : [trimmed, `${trimmed}/**`];
}

/**
 * For paths nobody may touch, in the reading of `protectedBy`. A plain entry counts from the top folder: `name/**` says
 * exactly that, for a file and for a folder, while a bare `name` would apply in every folder. An entry with wildcards
 * stays as it is and so covers every depth, because covering too much is safe here. Null means there is no safe
 * equivalent: the caller must refuse, since a protected path that is silently dropped is an unprotected path.
 */
export function protectedGlob(entry: string): string | null {
  const trimmed = entry.replace(/^\.?\//, '').replace(/\/$/, '');
  if (!/[*?]/.test(entry) && pathToGlobs(entry) === null) return null;
  const glob = /[*?]/.test(entry) ? trimmed : `${trimmed}/**`;
  return globProblem(glob) === null ? glob : null;
}
