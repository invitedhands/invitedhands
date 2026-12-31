import {
  excludingLabel,
  globProblem,
  hidesText,
  oneLine,
  shorten,
  type TaskType,
} from '@invitedhands/protocol';
import { isMap, isScalar, isSeq, type Scalar } from 'yaml';
import { LICENCE_FILES } from '../policy/licence.ts';
import { NOTHING_EXTRA } from './already.ts';
import { VERSION } from './ci.ts';
import { COMPONENT_FILES } from './component-files.ts';
import { type ProjectFiles, sourceAt, type Tree } from './files.ts';
import type { CommitStyle, Survey } from './types.ts';
import { distinct } from './words.ts';
import { readYaml, under } from './workflows.ts';

/** Single facts about a project, each read from its files and none of them guessed. */

/** What the project is built from, and what runs its tasks. */
export const MANIFESTS = new Set([
  ...COMPONENT_FILES,
  ...['requirements-dev.txt', 'dev-requirements.txt', 'go.sum', 'Makefile', 'tox.ini'],
]);

const LANGUAGES: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  mts: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  go: 'Go',
  rs: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  kts: 'Kotlin',
  scala: 'Scala',
  rb: 'Ruby',
  php: 'PHP',
  cs: 'C#',
  fs: 'F#',
  swift: 'Swift',
  c: 'C',
  h: 'C',
  cc: 'C++',
  cpp: 'C++',
  hpp: 'C++',
  cxx: 'C++',
  ex: 'Elixir',
  exs: 'Elixir',
  erl: 'Erlang',
  hs: 'Haskell',
  dart: 'Dart',
  lua: 'Lua',
  zig: 'Zig',
  nim: 'Nim',
  jl: 'Julia',
  r: 'R',
  pl: 'Perl',
  clj: 'Clojure',
  ml: 'OCaml',
  sh: 'Shell',
  sql: 'SQL',
  vue: 'Vue',
  svelte: 'Svelte',
};

export function languages(tree: Tree): Survey['languages'] {
  const counts = new Map<string, number>();
  for (const path of tree.files) {
    const ending = /\.([a-z]{1,6})$/i.exec(path)?.[1]?.toLowerCase() ?? '';
    const name = Object.hasOwn(LANGUAGES, ending) ? LANGUAGES[ending]! : null;
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, files]) => ({ name, files }))
    .sort((a, b) => b.files - a.files || (a.name < b.name ? -1 : 1))
    .slice(0, 12);
}

export const TEST_FOLDER = /(?:^|\/)(?:tests?|specs?|__tests__|e2e|integration[-_]tests?)$/i;

const VERSION_FILES: [file: string, language: string, line: RegExp][] = [
  ['go.mod', 'Go', /^toolchain go(\d[\d.]*)\s*$/],
  ['go.mod', 'Go', /^go (\d[\d.]*)\s*$/],
  ['rust-toolchain.toml', 'Rust', /^\s*channel\s*=\s*"(\d[\d.]*)"/],
  ['rust-toolchain', 'Rust', /^(\d[\d.]*)\s*$/],
  ['.python-version', 'Python', /^(\d[\d.]*)\s*$/],
  ['.nvmrc', 'Node.js', /^v?(\d[\d.]*)\s*$/],
  ['.node-version', 'Node.js', /^v?(\d[\d.]*)\s*$/],
  ['.ruby-version', 'Ruby', /^(?:ruby-)?(\d[\d.]*)\s*$/],
];

/** Versions a project works with. A lowest supported version, such as `requires-python`, is something else. */
export function versionFiles(files: ProjectFiles): Survey['versions'] {
  return VERSION_FILES.flatMap(([path, language, line]) => {
    const source = files.find(path, line);
    const version = source && line.exec(source.quote)?.[1];
    return source && version && VERSION.test(version) ? [{ language, version, source }] : [];
  });
}

const GENERATED = [
  [/\.pb\.(?:go|cc|h|py|ts|js)$|_pb2(?:_grpc)?\.pyi?$/, 'code generated from Protocol Buffers'],
  [/\.(?:min|bundle)\.(?:js|css)$/, 'a bundled file'],
  [/(?:^|\/)(?:generated|__generated__|_generated)\//, 'a folder for generated files'],
  [
    /\.(?:generated|gen|g)\.(?:ts|js|go|cs|dart|py|rs)$|_generated\.go$/,
    'generated code, judged by the name',
  ],
] as const;

export function protect(files: ProjectFiles, tree: Tree): Survey['protect'] {
  const found: Survey['protect'] = tree.copied.map((path) => ({
    glob: `${path}/**`,
    reason: 'a folder with code that was copied from elsewhere',
    source: null,
  }));
  const attributes = files.lines('.gitattributes') ?? [];
  for (const [index, line] of attributes.entries()) {
    const [pattern = '', ...marks] = line.trim().split(/\s+/);
    // With `-` or `!` in front, or with `=false`, it says the opposite.
    const mark = marks
      .map((text) => /^linguist-(generated|vendored)(?!=false$)(?:=|$)/.exec(text))
      .find(Boolean);
    if (!mark || pattern.startsWith('#')) continue;
    const glob = pattern.replace(/^\//, '').replace(/\/$/, '');
    const reason = mark[1] === 'generated' ? 'marked as generated' : 'marked as copied from elsewhere';
    found.push({ glob, reason, source: sourceAt('.gitattributes', attributes, index + 1) });
  }
  for (const [pattern, reason] of GENERATED) {
    for (const path of tree.files) {
      const match = pattern.exec(path);
      if (!match) continue;
      const folder = match[0].endsWith('/') ? path.slice(0, match.index + match[0].length - 1) : null;
      found.push({ glob: folder ? `${folder}/**` : `*${match[0]}`, reason, source: null });
    }
  }
  for (const path of tree.folders)
    if (/(?:^|\/)migrations$/i.test(path))
      found.push({
        glob: `${path}/**`,
        reason: 'database migrations cannot be undone once they ran',
        source: null,
      });
  const usable = found.filter(({ glob, source }) => {
    if (globProblem(glob) === null) return true;
    const place = source ? `${source.path}:${source.line}` : 'A file';
    files.notes.push(
      `${place} has a pattern that a policy cannot hold: ${JSON.stringify(shorten(oneLine(glob), 80))}`,
    );
    return false;
  });
  return distinct(usable, ({ glob }) => glob.toLowerCase()).slice(0, 40);
}

const LABEL_WORDS: [TaskType, RegExp][] = [
  ['bugfix', /\b(?:bugs?|bug-?fix(?:es)?|defects?|regressions?)\b/],
  ['documentation', /\b(?:docs?|documentation)\b/],
  ['tests', /\b(?:tests?|testing|test-coverage)\b/],
  [
    'improvement',
    /\b(?:enhancements?|features?|improvements?|refactor(?:ing)?|performance|perf|clean-?up)\b/,
  ],
];
const LABEL_FILE = /^\.github\/(?:labels|settings)\.ya?ml$|^\.github\/issue_template\/[^/]+\.(?:md|ya?ml)$/i;

/** Labels that appear in files of the project. The list on GitHub itself is not read here. */
export function labels(files: ProjectFiles, tree: Tree): Survey['labels'] {
  return tree.files
    .filter((path) => LABEL_FILE.test(path))
    .flatMap((path) => {
      const lines = files.lines(path) ?? [];
      // A page can have settings at its top. They end at the second `---`, and so does the reader.
      if (path.endsWith('.md') && lines[0]?.trimEnd() !== '---') return [];
      const yaml = readYaml(lines.join('\n'));
      if (!yaml) return [];
      const list = isSeq(yaml.root) ? yaml.root : under(yaml.root, 'labels');
      const items = isSeq(list) ? list.items.map((item) => (isMap(item) ? under(item, 'name') : item)) : [];
      const single = isScalar(list) ? String(list.value ?? '').split(',') : [];
      const named = [
        ...items.filter(isScalar).map((node) => ({ name: String(node.value ?? ''), node })),
        ...single.map((name) => ({ name, node: list as Scalar })),
      ];
      return named.flatMap(({ name: text, node }) => {
        const name = text.trim();
        const source = sourceAt(path, lines, yaml.lineOf(node));
        if (name === '' || name.length > 100 || hidesText(name) || !source) return [];
        return [{ name, type: excludingLabel(NOTHING_EXTRA, [name]) ? null : typeOf(name), source }];
      });
    });
}

function typeOf(label: string): TaskType | null {
  const text = label.toLowerCase().replaceAll('_', '-');
  const types = LABEL_WORDS.filter(([, words]) => words.test(text)).map(([type]) => type);
  return types.length === 1 ? types[0]! : null;
}

export function unknownLicence(tree: Tree): { file: string; name: null } | null {
  const file = LICENCE_FILES.find((name) => tree.files.includes(name));
  return file ? { file, name: null } : null;
}

const CONVENTIONAL =
  /^(build|chore|ci|docs?|feat|fix|perf|refactor|revert|style|tests?)(?:\([^)]{1,60}\))?!?: \S/;

export function commitStyle(messages: string[]): CommitStyle | null {
  if (messages.length === 0) return null;
  const style: CommitStyle = { read: 0, conventional: 0, words: {}, signed_off: 0, examples: [] };
  for (const message of messages) {
    const subject = message.split('\n', 1)[0]!.trim();
    if (/^(?:Merge|Revert) /.test(subject)) continue;
    style.read++;
    if (/^signed-off-by: /im.test(message)) style.signed_off++;
    const word = CONVENTIONAL.exec(subject)?.[1];
    if (word) {
      style.conventional++;
      style.words[word] = (style.words[word] ?? 0) + 1;
    }
    const shown = sourceAt('', [subject], 1)?.quote;
    if (shown && style.examples.length < 5) style.examples.push(shown);
  }
  return style.read > 0 ? style : null;
}
