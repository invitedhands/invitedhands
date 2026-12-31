import { BLOCK, directivesIn, linesOf, mystDirective, width, withoutTabs } from './doc-files.ts';

/**
 * Sphinx can show objects of Python: their descriptions, and also their values as they are on the computer that builds
 * the website. For the modules of the project that is what these directives are for. `os.environ` holds the logins of
 * that computer.
 */

export interface ShownObject {
  /** With its module, as far as the page says it. */
  name: string;
  /** Modules that it can come from. Nothing is found, and nothing shown, when the page names none. */
  modules: string[];
}

const SHOWS = /^(?:py:)?auto(\w+)$/i;
const MODULE = /^(?:py:)?(?:current)?module$/i;
/** For all others, a name with a point in it begins with the module. */
const HAS_CLASS = /^(?:method|attribute|property|summary)$/;

/** Holds the logins, under whatever module it is found. */
const LOGINS = /\benvironb?\b/;

const top = (name: string): string => name.split('.')[0]!;

/** Reads the directives of a page in their order, because one can set the module for those after it. */
class Objects {
  readonly found: ShownObject[] = [];
  #module: string | null = null;
  /** The directive whose lines come next, until all of its names are known. */
  #open: { kind: string; named: boolean } | null = null;

  begin(directive: string, argument: string): void {
    this.#open = null;
    const name = argument.trim();
    if (MODULE.test(directive)) this.#module = name === '' || name === 'None' ? null : name;
    const kind = SHOWS.exec(directive)?.[1]?.toLowerCase();
    if (kind === undefined) return;
    this.#open = { kind, named: false };
    if (name !== '' && kind !== 'summary') this.#name(name);
  }

  /** A line below a directive, without the space before it. */
  line(text: string): void {
    const open = this.#open;
    if (!open) return;
    // A summary has a list of names after an empty line. For the others, only text follows there.
    const isList = open.kind === 'summary';
    if (text === '') {
      if (open.named && !isList) this.#open = null;
    } else if (LOGINS.test(text)) this.found.push({ name: text, modules: [] });
    else if (!text.startsWith(':') && (isList || !open.named)) this.#name(text);
  }

  end(): void {
    this.#open = null;
  }

  #name(text: string): void {
    const { kind } = this.#open!;
    this.#open!.named = true;
    const [, name = ''] = /^[~!]?([\w.:]+)/.exec(text) ?? [];
    const plain = name.replace('::', '.');
    const around = this.#module === null ? [] : [top(this.#module)];
    if (kind === 'module') this.#module = plain;
    const alone = kind !== 'module' && !plain.includes('.');
    this.found.push({
      name: alone && this.#module !== null ? `${this.#module}.${plain}` : plain || text,
      modules: alone ? around : [top(plain), ...(HAS_CLASS.test(kind) ? around : [])],
    });
  }
}

export function sphinxObjects(text: string): ShownObject[] {
  const objects = new Objects();
  let column = 0;
  for (const line of linesOf(text).map(withoutTabs)) {
    const directives = directivesIn(line);
    if (directives.length > 0) column = directives[0]!.column;
    else if (line.trim() !== '' && width(line) <= column) objects.end();
    else objects.line(line.trim());
    for (const { name, argument } of directives) objects.begin(name, argument);
  }
  return objects.found;
}

export function markdownObjects(text: string): ShownObject[] {
  const objects = new Objects();
  for (const line of linesOf(text)) {
    const [, , info] = BLOCK.exec(line) ?? [];
    if (info === undefined) {
      objects.line(line.replace(/^[\s>]+/, '').trimEnd());
      continue;
    }
    const directive = mystDirective(info);
    if (directive) objects.begin(directive.name, directive.argument);
    else objects.end();
  }
  return objects.found;
}

/** Whether a page that shows this object would show something that is not of the project. */
export const isForeign = ({ name, modules }: ShownObject, own: ReadonlySet<string>): boolean =>
  LOGINS.test(name) || (modules.length > 0 && !modules.some((module) => own.has(module)));

/** The names under which Python can find something of the project: its files, and the folders that hold them. */
export function modulesIn(paths: Iterable<string>): Set<string> {
  const names = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/');
    const [, name] = /^(\w+)(?:\.[\w-]+)*\.(?:pyi?|pyx|pyd|so)$/.exec(parts.pop()!) ?? [];
    if (name === undefined) continue;
    for (const part of [...parts, name]) names.add(part);
  }
  return names;
}
