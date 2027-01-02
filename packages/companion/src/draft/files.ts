import { type Dirent, lstatSync, opendirSync, realpathSync, type Stats } from 'node:fs';
import path from 'node:path';
import { findSecrets, hidesText, pathProblem } from '@invitedhands/protocol';
import type { FileRead, Folder } from '../discovery/folder.ts';
import { HERE, isIn } from '../platform/index.ts';
import type { Source } from './types.ts';

/** Bounded reading of a whole checkout. No links are followed, and files that may hold secrets are never opened. */

export interface ReadLimits {
  files: number;
  depth: number;
  /** For one file. */
  file_bytes: number;
  /** For everything that is read. */
  total_bytes: number;
  ms: number;
}
const READ_LIMITS: ReadLimits = {
  files: 20_000,
  depth: 12,
  file_bytes: 256 * 1024,
  total_bytes: 8 * 1024 * 1024,
  ms: 5000,
};

const LOCK_BYTES = 32 * 1024 * 1024;

const SECRET_FILES = [
  /^\.env(?:\..*)?$/,
  /\.(?:pem|key|p8|der|p12|pfx|jks|keystore|kdbx|ovpn|tfstate|tfvars|agekey|gpg|asc)(?:\.backup)?$/,
  /^(?:auth|tokens?)\.json$/,
  /^api[-_]keys\./,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/,
  /^\.(?:npmrc|yarnrc|pypirc|netrc|pgpass|htpasswd|git-credentials|dockercfg|boto|s3cfg|my\.cnf)$/,
  /^\.yarnrc\.yml$/,
  /^_netrc$/,
  /^(?:.*[-_.])?(?:secrets?|credentials?|passwords?)(?:\.(?:json|ya?ml|toml|ini|txt|env|properties|xml|cfg|conf))?$/,
  /^(?:service[-_]?account|client_secret|google-services).*\.json$/,
];
const SECRET_FOLDERS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', 'secrets']);

/** Files that usually hold keys or passwords, judged by name alone. */
export function maySecret(relative: string): boolean {
  const parts = relative.toLowerCase().split('/');
  const name = parts.pop()!;
  return parts.some((part) => SECRET_FOLDERS.has(part)) || SECRET_FILES.some((pattern) => pattern.test(name));
}

/** A name that usually holds a password or a key, and what is given to it, in quotes or not. */
const ASSIGNMENT =
  /((?:password|passwd|pwd|secret[_-]?key|secret|(?<![a-z0-9])(?:passphrase|authorization|cookie)|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|access[_-]?token|refresh[_-]?token)["']?[ \t]*(?::=|=>|[:=])[ \t]*)(?:(["'])([^"'\r\n]{8,400}|[^\s"']{8,})\2|([^\s"',;]{8,}))/gi;
/** Starts like something else, or has a part in it that is filled in later. */
const STANDS_FOR = /^(?:[$<{[%*/~]|\.{1,2}\/|https?:)|\$\{|<[^<>]+>|\s\$[a-z_]\w*$/i;
/**
 * A word for the thing itself: the whole value is made of such words. No two of them can be read as another one, so
 * that a long value takes no long time.
 */
const PLACEHOLDER =
  /^(?:(?:true|false|null|none|undefined)|(?:(?:change|me|example|testing|test|dummy|fake|sample|placeholder|replace|with|your|my|the|this|here|password|passwd|pass|secret|token|key|api|auth|bearer|client|access|value|x{4,}(?!x))[-_. ]*)+)$/i;
/** Without quotes, a plain word can be prose or a name in code. */
const CODE = /[()[\]{}<>]|^[a-z_]\w*(?:\??\.[a-z_]\w*)+$/i;

/** Unquoted words can also be a sentence: one that ends there, or one that goes on after a colon. */
const isProse = (name: string, value: string, rest: string): boolean =>
  !/[\d!@#%^&*+]/.test(value) &&
  (/[.?:]$/.test(value) || (name.trimEnd().endsWith(':') && /^[ \t]+\p{L}/u.test(rest)));

/** The line or text without the passwords and keys that are written into it. */
const hideAssigned = (text: string): string =>
  text.replace(
    ASSIGNMENT,
    (all, name: string, quote: string, quoted: string, bare: string, at: number, whole: string) => {
      const value = quoted ?? bare;
      if (
        STANDS_FOR.test(value) ||
        PLACEHOLDER.test(value) ||
        (!quote && (CODE.test(value) || isProse(name, value, whole.slice(at + all.length))))
      )
        return all;
      return `${name}${NOT_SHOWN}`;
    },
  );

export const assignsSecret = (text: string): boolean => hideAssigned(text) !== text;

/** Short, so that it never counts as a value itself. */
const NOT_SHOWN = '(*)';

/** Folders with other people's code or with results of a build. Nothing in them describes the project. */
const NOT_OURS = new Set([
  ...[
    '.git',
    '.hg',
    '.svn',
    'node_modules',
    'bower_components',
    '.venv',
    'venv',
    '__pycache__',
    'site-packages',
  ],
  ...['.tox', '.nox', '.mypy_cache', '.ruff_cache', '.pytest_cache', '.eggs', '.gradle', '.next', '.nuxt'],
  ...['.turbo', '.cache', '.terraform', '.yarn', '.pnpm-store', 'dist', 'build', 'target', 'out', 'coverage'],
]);
/** Copied code. It is listed, because it needs protection, and not read. */
const COPIED = new Set([
  ...['vendor', 'vendors', 'third_party', 'third-party', 'thirdparty', '3rdparty'],
  ...['extern', 'external', 'externals'],
]);

export interface Tree {
  /** In a stable order: files near the top first. */
  files: string[];
  folders: string[];
  copied: string[];
}

export class ProjectFiles {
  readonly folder: Folder;
  readonly limits: ReadLimits;
  readonly notes: string[] = [];
  bytes = 0;
  complete = true;
  readonly #clock: () => number;
  readonly #started: number;
  readonly #known = new Map<string, readonly string[] | null>();
  readonly #there = new Map<string, Stats | null>();

  constructor(folder: Folder, limits: Partial<ReadLimits> = {}, clock: () => number = Date.now) {
    this.folder = folder;
    this.limits = { ...READ_LIMITS, ...limits };
    this.#clock = clock;
    this.#started = clock();
  }

  /** True once the time is over. Everything after that is skipped, and the notes say so once. */
  late(): boolean {
    if (this.#clock() - this.#started <= this.limits.ms) return false;
    this.stop(
      `Reading stopped after ${Math.round(this.limits.ms / 1000)} seconds, so something may be missing.`,
    );
    return true;
  }

  stop(note: string): void {
    this.complete = false;
    if (!this.notes.includes(note)) this.notes.push(note);
  }

  walk(): Tree {
    const tree: Tree = { files: [], folders: [], copied: [] };
    let links = 0;
    let level = [''];
    for (let depth = 0; level.length > 0; depth++) {
      if (depth > this.limits.depth) {
        this.stop(`Folders deeper than ${this.limits.depth} levels were not read.`);
        break;
      }
      const next: string[] = [];
      for (const parent of level) {
        const entries = this.#list(parent, this.limits.files - tree.files.length - tree.folders.length);
        if (entries === null) return tree;
        for (const entry of entries) {
          const relative = parent === '' ? entry.name : `${parent}/${entry.name}`;
          if (entry.isSymbolicLink()) links++;
          else if (entry.isDirectory() && COPIED.has(entry.name.toLowerCase())) tree.copied.push(relative);
          else if (entry.isDirectory() && !NOT_OURS.has(entry.name) && pathProblem(relative) === null) {
            tree.folders.push(relative);
            next.push(relative);
          } else if (entry.isFile() && pathProblem(relative) === null) tree.files.push(relative);
        }
      }
      level = next;
    }
    if (links > 0)
      this.notes.push(
        `${links} ${links === 1 ? 'link was' : 'links were'} not followed, because links can lead out of the folder.`,
      );
    return tree;
  }

  /** Sorted entries of one folder. Null when a limit was reached. */
  #list(relative: string, room: number): Dirent[] | null {
    if (this.late()) return null;
    const entries: Dirent[] = [];
    try {
      if (!this.#stillInside(relative)) throw new Error('not a folder of the project');
      const dir = opendirSync(path.join(this.folder.root, relative));
      try {
        for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
          if (entries.length >= room) {
            this.stop(`Only the first ${this.limits.files} files and folders were looked at.`);
            return null;
          }
          entries.push(entry);
        }
      } finally {
        dir.closeSync();
      }
    } catch {
      this.notes.push(`The folder ${relative || '.'} could not be read.`);
      return [];
    }
    return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** A folder can be replaced by a link after it was listed, so each step of the way is looked at again. */
  #stillInside(relative: string): boolean {
    let current = this.folder.root;
    for (const part of relative.split('/').filter(Boolean)) {
      current = path.join(current, part);
      if (!lstatSync(current).isDirectory()) return false;
    }
    return isIn(this.folder.root, realpathSync(current), HERE);
  }

  /** Whether the project has this file. Nothing is opened, so its size does not matter, and a link does not count. */
  has(relative: string): boolean {
    if (pathProblem(relative) !== null || this.late()) return false;
    // From the outside in, because most names that are asked for lie in no folder of the project.
    for (let end = relative.indexOf('/'); end >= 0; end = relative.indexOf('/', end + 1))
      if (this.#stats(relative.slice(0, end))?.isDirectory() !== true) return false;
    return this.#stats(relative)?.isFile() === true;
  }

  size(relative: string): number {
    return this.has(relative) ? (this.#stats(relative)?.size ?? 0) : 0;
  }

  /** Windows and macOS also find `Makefile` when somebody asks for `makefile`. The project has only the first one. */
  #otherwiseSpelled(relative: string): boolean {
    try {
      const file = realpathSync.native(path.join(this.folder.root, relative));
      const real = file.split(path.sep).slice(-relative.split('/').length).join('/');
      return real !== relative && real.toLowerCase() === relative.toLowerCase();
    } catch {
      return false;
    }
  }

  /** Null also for a name that no file can have, because such names stand in the files of others. */
  #stats(relative: string): Stats | null {
    let stats = this.#there.get(relative);
    if (stats !== undefined) return stats;
    try {
      stats = this.#otherwiseSpelled(relative) ? null : lstatSync(path.join(this.folder.root, relative));
    } catch {
      stats = null;
    }
    this.#there.set(relative, stats);
    return stats;
  }

  /** The lines of a text file. Null when it is missing, too large, secret, not text, or a limit was reached. */
  lines(relative: string): readonly string[] | null {
    const known = this.#known.get(relative);
    if (known !== undefined) return known;
    const lines = this.#read(relative);
    this.#known.set(relative, lines);
    return lines;
  }

  #read(relative: string): string[] | null {
    if (maySecret(relative) || this.late()) return null;
    if (this.bytes >= this.limits.total_bytes) {
      this.stop('The project has more text than can be read here, so something may be missing.');
      return null;
    }
    const read = this.#open(relative);
    if (!read.ok) {
      if (read.reason === 'refused') this.notes.push(`${relative} was not read: ${read.why}.`);
      return null;
    }
    this.bytes += Buffer.byteLength(read.text);
    return read.text.split(/\r?\n/).map(hideAssigned);
  }

  /** One folder without read rights, or one name that is too long, must not end the whole survey. */
  #open(relative: string, bytes = this.limits.file_bytes): FileRead {
    if (pathProblem(relative) !== null || this.#otherwiseSpelled(relative))
      return { ok: false, reason: 'missing' };
    try {
      return this.folder.read(relative, bytes);
    } catch {
      return { ok: false, reason: 'refused', why: 'it could not be opened' };
    }
  }

  text(relative: string): string | null {
    return this.lines(relative)?.join('\n') ?? null;
  }

  /** The lock file of a big project is larger than anything that somebody writes by hand. */
  lockFile(relative: string): string | null {
    const read = this.#open(relative, LOCK_BYTES);
    return read.ok ? read.text : null;
  }

  /** The first line from `from` on that matches. Very long lines are only searched at their start. */
  find(relative: string, pattern: RegExp, from = 1): Source | null {
    const lines = this.lines(relative);
    if (!lines) return null;
    for (let index = from - 1; index < lines.length; index++)
      if (pattern.test(lines[index]!.slice(0, 2000))) return sourceAt(relative, lines, index + 1);
    return null;
  }
}

const QUOTE_CHARS = 200;

/** A line as a source. Null for an empty line and for one that could show a secret or hides something. */
export function sourceAt(relative: string, lines: readonly string[], line: number): Source | null {
  const text = lines[line - 1]?.trim().slice(0, 2000) ?? '';
  if (text === '' || hidesText(text) || findSecrets(text).length > 0 || assignsSecret(text)) return null;
  return {
    path: relative,
    line,
    quote: text
      .slice(0, QUOTE_CHARS)
      .toWellFormed()
      .replace(/\ufffd$/, '')
      .trimEnd(),
  };
}

/** Not a part of what the project gives to others. */
export const NOT_ITS_OWN = /(?:^|\/)(?:tests?|examples?|fixtures?|templates?|samples?)\//i;

/** What a JSON file such as `package.json` holds. Null when it cannot be read as one. */
export function jsonFields(text: string | null): Record<string, unknown> | null {
  try {
    const content: unknown = JSON.parse(text ?? '');
    return typeof content === 'object' && !Array.isArray(content) ? { ...content } : null;
  } catch {
    return null;
  }
}

/** A block of code or a comment, to its end or to the end of the page. Whatever begins first counts. */
const NOT_SAID = /^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1.*|(?![\s\S]))|<!--[\s\S]*?(?:-->|(?![\s\S]))/gm;

/** A page without its comments, and without `code` when that is false. Their lines stay empty, so that the numbers fit. */
export const pageText = (lines: readonly string[], { code }: { code: boolean }): string[] =>
  lines
    .join('\n')
    .replace(NOT_SAID, (text, fence) => (fence && code ? text : text.replace(/[^\n]/g, '')))
    .split('\n');
