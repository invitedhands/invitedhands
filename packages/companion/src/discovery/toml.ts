/**
 * The part of TOML that lockfiles and pyproject.toml use: tables, arrays of tables, dotted and quoted keys, all
 * four string forms, arrays and inline tables. Numbers and dates are kept as text because nothing here needs their
 * value. Anything else is an error with a line number rather than a guess.
 */

export type TomlValue = string | boolean | TomlRaw | TomlValue[] | TomlTable;
interface TomlRaw {
  raw: string;
}
/** A Map, so that keys such as `__proto__` are only data. */
export type TomlTable = Map<string, TomlValue>;

class TomlError extends Error {}

const MAX_DEPTH = 32;
const ESCAPES: Record<string, string> = {
  b: '\b',
  t: '\t',
  n: '\n',
  f: '\f',
  r: '\r',
  e: '\u001b',
  '"': '"',
  '\\': '\\',
};

class Parser {
  readonly #text: string;
  #at = 0;

  constructor(text: string) {
    this.#text = text.replaceAll('\r\n', '\n');
  }

  #fail(what: string): never {
    const line = this.#text.slice(0, this.#at).split('\n').length;
    throw new TomlError(`line ${line}: ${what}`);
  }

  #peek(): string {
    return this.#text[this.#at] ?? '';
  }

  /** Skips spaces, and with `lines` also comments and line breaks. */
  #skip(lines: boolean): void {
    for (;;) {
      const char = this.#peek();
      if (char === ' ' || char === '\t' || (lines && char === '\n')) this.#at++;
      else if (char === '#' && lines) this.#comment();
      else return;
    }
  }

  #comment(): void {
    const end = this.#text.indexOf('\n', this.#at);
    this.#at = end < 0 ? this.#text.length : end;
  }

  #endOfLine(): void {
    this.#skip(false);
    if (this.#peek() === '#') this.#comment();
    if (this.#peek() !== '\n' && this.#peek() !== '') this.#fail('unexpected text after a value');
  }

  #keyPart(): string {
    const char = this.#peek();
    if (char === '"' || char === "'") {
      if (this.#text.startsWith(char.repeat(3), this.#at)) this.#fail('a key cannot be a multi-line string');
      return this.#string();
    }
    const match = /[A-Za-z0-9_-]+/y;
    match.lastIndex = this.#at;
    const found = match.exec(this.#text);
    if (!found) this.#fail('a key was expected');
    this.#at = match.lastIndex;
    return found[0];
  }

  #key(): string[] {
    const parts: string[] = [];
    for (;;) {
      this.#skip(false);
      parts.push(this.#keyPart());
      if (parts.length > MAX_DEPTH) this.#fail('too many key parts');
      this.#skip(false);
      if (this.#peek() !== '.') return parts;
      this.#at++;
    }
  }

  #string(): string {
    const quote = this.#peek();
    const literal = quote === "'";
    const long = this.#text.startsWith(quote.repeat(3), this.#at);
    this.#at += long ? 3 : 1;
    if (long && this.#peek() === '\n') this.#at++;
    const parts: string[] = [];
    for (;;) {
      const stop = this.#next(literal ? quote : `${quote}\\`, long);
      parts.push(this.#text.slice(this.#at, stop));
      this.#at = stop;
      if (this.#peek() === '\\') parts.push(this.#escape(long));
      else if (!long) {
        this.#at++;
        return parts.join('');
      } else {
        // Up to two quotes may stand directly before the closing three.
        let run = 0;
        while (this.#text[this.#at + run] === quote) run++;
        if (run > 5) this.#fail('too many quotes');
        this.#at += run;
        if (run >= 3) {
          parts.push(quote.repeat(run - 3));
          return parts.join('');
        }
        parts.push(quote.repeat(run));
      }
    }
  }

  #next(stops: string, long: boolean): number {
    for (let at = this.#at; at < this.#text.length; at++) {
      const char = this.#text[at]!;
      if (stops.includes(char)) return at;
      if (char === '\n' && !long) break;
    }
    return this.#fail('a string is not closed');
  }

  #escape(long: boolean): string {
    const char = this.#text[this.#at + 1] ?? '';
    if (Object.hasOwn(ESCAPES, char)) {
      this.#at += 2;
      return ESCAPES[char]!;
    }
    const unicode = /\\(?:u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|x([0-9A-Fa-f]{2}))/y;
    unicode.lastIndex = this.#at;
    const found = unicode.exec(this.#text);
    if (found) {
      const code = Number.parseInt(found[1] ?? found[2] ?? found[3]!, 16);
      if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) this.#fail('invalid character number');
      this.#at = unicode.lastIndex;
      return String.fromCodePoint(code);
    }
    const fold = /\\[ \t]*\n[ \t\n]*/y;
    fold.lastIndex = this.#at;
    if (long && fold.test(this.#text)) {
      this.#at = fold.lastIndex;
      return '';
    }
    return this.#fail('unknown escape');
  }

  #value(depth: number): TomlValue {
    if (depth > MAX_DEPTH) this.#fail('nested too deeply');
    const char = this.#peek();
    if (char === '"' || char === "'") return this.#string();
    if (char === '[') return this.#array(depth);
    if (char === '{') return this.#inline(depth);
    const word = /[A-Za-z0-9_+.:-]+(?: \d{2}:[0-9:.Z+-]+)?/y;
    word.lastIndex = this.#at;
    const found = word.exec(this.#text);
    if (!found) this.#fail('a value was expected');
    this.#at = word.lastIndex;
    if (found[0] === 'true') return true;
    if (found[0] === 'false') return false;
    if (!/^(?:[+-]?(?:\d|inf$|nan$)|0[xob])/.test(found[0])) this.#fail('unquoted text is not a value');
    return { raw: found[0] };
  }

  #array(depth: number): TomlValue[] {
    this.#at++;
    const items: TomlValue[] = [];
    for (;;) {
      this.#skip(true);
      if (this.#peek() === ']') break;
      items.push(this.#value(depth + 1));
      this.#skip(true);
      if (this.#peek() === ',') this.#at++;
      else if (this.#peek() !== ']') this.#fail('"," or "]" was expected');
    }
    this.#at++;
    return items;
  }

  #inline(depth: number): TomlTable {
    this.#at++;
    const table: TomlTable = new Map();
    for (;;) {
      this.#skip(true);
      if (this.#peek() === '}') break;
      this.#assign(table, depth + 1);
      this.#skip(true);
      if (this.#peek() === ',') this.#at++;
      else if (this.#peek() !== '}') this.#fail('"," or "}" was expected');
    }
    this.#at++;
    return table;
  }

  #assign(table: TomlTable, depth: number): void {
    const key = this.#key();
    if (this.#peek() !== '=') this.#fail('"=" was expected');
    this.#at++;
    this.#skip(false);
    const value = this.#value(depth);
    const target = this.#descend(table, key.slice(0, -1));
    if (target.has(key.at(-1)!)) this.#fail(`${key.join('.')} is set twice`);
    target.set(key.at(-1)!, value);
  }

  /** Walks to a table, creating it, and entering the last element of an array of tables. */
  #descend(root: TomlTable, path: string[]): TomlTable {
    let table = root;
    for (const part of path) {
      let next = table.get(part);
      if (next === undefined) {
        next = new Map();
        table.set(part, next);
      }
      if (Array.isArray(next)) next = next.at(-1);
      if (!(next instanceof Map)) this.#fail(`${path.join('.')} is not a table`);
      table = next;
    }
    return table;
  }

  parse(): TomlTable {
    const root: TomlTable = new Map();
    const defined = new Set<TomlTable>();
    let current = root;
    for (;;) {
      this.#skip(true);
      if (this.#peek() === '') return root;
      if (this.#peek() !== '[') {
        this.#assign(current, 0);
        this.#endOfLine();
        continue;
      }
      const many = this.#text[this.#at + 1] === '[';
      this.#at += many ? 2 : 1;
      const path = this.#key();
      if (!this.#text.startsWith(many ? ']]' : ']', this.#at)) this.#fail('a table header is not closed');
      this.#at += many ? 2 : 1;
      this.#endOfLine();
      if (many) {
        const parent = this.#descend(root, path.slice(0, -1));
        const list = parent.get(path.at(-1)!) ?? [];
        if (!Array.isArray(list)) this.#fail(`${path.join('.')} is not an array of tables`);
        current = new Map();
        list.push(current);
        parent.set(path.at(-1)!, list);
      } else {
        current = this.#descend(root, path);
        if (defined.has(current)) this.#fail(`[${path.join('.')}] is defined twice`);
        defined.add(current);
      }
    }
  }
}

export function parseToml(text: string): TomlTable {
  return new Parser(text).parse();
}

export const asTable = (value: TomlValue | undefined): TomlTable | null =>
  value instanceof Map ? value : null;
export const asString = (value: TomlValue | undefined): string | null =>
  typeof value === 'string' ? value : null;
export const asArray = (value: TomlValue | undefined): TomlValue[] => (Array.isArray(value) ? value : []);
