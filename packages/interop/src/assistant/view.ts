import {
  applyFileChange,
  type Changeset,
  ChangesetError,
  hidesText,
  pathProblem,
  revealLine,
  utf8,
} from '@invitedhands/protocol';
import { decode } from '../text.ts';

/** The public project as the functions see it: a list of names and what stands behind each. No disk, no network. */
export interface ProjectView {
  /** All files at the fixed commit. Not complete when GitHub cuts the list of a huge project. */
  names(): Promise<{ names: readonly string[]; complete: boolean }>;
  /** Null when there is no such file. Only asked for names from the list. */
  read(path: string): Promise<Uint8Array | null>;
}

export type Content =
  | { kind: 'text'; text: string }
  | { kind: 'missing' }
  | { kind: 'not_text' }
  | { kind: 'too_large' }
  /** It could give orders to an AI, so nobody who uses one gets it. */
  | { kind: 'orders' };

/** More than any file that a person wrote. Longer ones are made by programs. */
const SHOWN_BYTES = 2 * 1024 * 1024;

/** The new text of each file that was changed. Null for one that is gone. */
export type Edited = ReadonlyMap<string, string | null>;

/** The project with these texts laid over it. */
export const layOver = (before: ProjectView, edited: Edited): ProjectView => ({
  async names() {
    const { names, complete } = await before.names();
    const known = new Set(names);
    const added = [...edited].filter(([path, text]) => text !== null && !known.has(path));
    return {
      names: [...names.filter((name) => edited.get(name) !== null), ...added.map(([path]) => path)],
      complete,
    };
  },
  async read(path) {
    const text = edited.get(path);
    return text === undefined ? before.read(path) : text === null ? null : utf8.encode(text);
  },
});

/** What a finished change makes of the project. Throws when it does not fit exactly. */
export async function textsAfter(before: ProjectView, changeset: Changeset): Promise<Edited> {
  const edited = new Map<string, string | null>();
  for (const change of changeset.files) {
    const bytes = await before.read(change.path);
    const text = bytes === null ? null : decode(bytes);
    if (bytes !== null && text === null) throw new ChangesetError(`${change.path}: is not a text file`);
    edited.set(change.path, await applyFileChange(change, text));
  }
  return edited;
}

export interface Names {
  sorted: readonly string[];
  known: ReadonlySet<string>;
  complete: boolean;
  /** How many have a name that is no safe path. */
  unsafe: number;
}

/** One state of the project. A name is looked up in a list, so there is nothing that a strange name could reach. */
export class Side {
  readonly #view: ProjectView;
  readonly #leftOut: (path: string) => boolean;
  #names: Promise<Names> | null = null;

  constructor(view: ProjectView, leftOut: (path: string) => boolean) {
    this.#view = view;
    this.#leftOut = leftOut;
  }

  names(): Promise<Names> {
    this.#names ??= this.#list();
    return this.#names;
  }

  async #list(): Promise<Names> {
    const { names, complete } = await this.#view.names();
    const sorted = names.filter((name) => pathProblem(name) === null).sort();
    return { sorted, known: new Set(sorted), complete, unsafe: names.length - sorted.length };
  }

  async content(path: string): Promise<Content> {
    if (!(await this.names()).known.has(path)) return { kind: 'missing' };
    if (this.#leftOut(path)) return { kind: 'orders' };
    const bytes = await this.#view.read(path);
    if (bytes === null) return { kind: 'missing' };
    if (bytes.length > SHOWN_BYTES) return { kind: 'too_large' };
    const text = decode(bytes);
    return text === null ? { kind: 'not_text' } : { kind: 'text', text };
  }
}

/** The lines as an editor counts them: a line break at the end does not begin another line. */
export function linesOf(text: string): string[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** A line with everything invisible written out. Tabs stay, because an edit has to repeat them exactly. */
export function visible(line: string): string {
  const text = line.endsWith('\r') ? line.slice(0, -1) : line;
  return hidesText(text) ? text.split('\t').map(revealLine).join('\t') : text;
}
