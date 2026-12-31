import { DENIED, hasRules } from './documents.ts';
import { withEntries } from './edit.ts';
import { pageText } from './files.ts';
import { imageName } from './image.ts';
import { headingsAbove } from './people.ts';
import type { ProjectCommands } from './project.ts';
import { SETTING_NAMES, type Setting } from './settings.ts';
import { requiredRuns } from './survey.ts';
import type { PolicyDraft, Source } from './types.ts';
import { CI_FILE } from './workflows.ts';

/**
 * Whether the project itself says what an assistant proposes. That a quote exists proves little: it can stand in test
 * data, or say something else. Only what is found here word for word may be shown as the word of the project.
 */

export function withLiteral(draft: PolicyDraft, project: ProjectCommands): PolicyDraft {
  let result = draft;
  for (const setting of SETTING_NAMES) {
    const entries = draft[setting]?.map((entry) =>
      entry.by === 'assistant' && entry.source && says(setting, entry.value, entry.source, project)
        ? { ...entry, literal: true }
        : entry,
    );
    if (entries) result = withEntries(result, setting, entries);
  }
  return result;
}

const FOR_OTHERS =
  /^(?:tests?|specs?|__\w+__|test[-_]?data|fixtures?|examples?|samples?|demos?|snapshots?|mocks?|stubs?|templates?|e2e|vendor|third[-_]?party|node_modules)$/i;
const FOR_OTHERS_BY_NAME =
  /.\.(?:example|sample|template|test|spec|fixture|mock|snap)(?:\.|$)|_(?:test|spec)\.\w+$|^test_|^(?:example|sample)s?(?:\W|$)/i;

/** Pages are for people. Other files, such as `package.json`, `Makefile` and `CODEOWNERS`, are for programs. */
const PAGE = /\.(?:md|mdc|mdx|markdown|rst|adoc|asciidoc|org|txt|text|html?)$/i;
const PAGE_BY_NAME = /(?:^|\/)(?!CODEOWNERS$)[A-Z_]+$|(?:^|\/)\.(?:cursor|windsurf)rules$/;
const isPage = (path: string): boolean => PAGE.test(path) || PAGE_BY_NAME.test(path);

/** Test data, examples, posts and code from elsewhere say nothing about how this project works. */
function speaksForProject(path: string): boolean {
  const folders = path.split('/');
  const name = folders.pop()!;
  if (CI_FILE.test(path)) return true;
  if (isPage(path)) return hasRules(path);
  return !folders.some((folder) => FOR_OTHERS.test(folder)) && !FOR_OTHERS_BY_NAME.test(name);
}

/** Another name for the usual way to run tests. */
const PROFILE_RUNS: Readonly<Record<string, readonly string[]>> = {
  'npm-test': ['npm test'],
  'node-test': ['node --test'],
  'python-unittest': ['python -m unittest', 'python3 -m unittest'],
  'python-pytest': ['pytest', 'python -m pytest', 'python3 -m pytest'],
};

function says(setting: Setting, value: string, source: Source, project: ProjectCommands): boolean {
  if (!speaksForProject(source.path)) return false;
  // Whoever writes these decides how others judge a change. That is never taken over without a look.
  if (setting === 'instructions.reviews' || setting.startsWith('review_checklist.')) return false;
  const lines = pageText(project.files.lines(source.path) ?? [], { code: true });
  if (setting.startsWith('instructions.')) return isSentence(value.replace(/^- /, ''), source.line, lines);
  if (setting === 'test_plan.image') return isImage(value, source, lines, project);
  if (setting === 'quality.test_profile')
    return (Object.hasOwn(PROFILE_RUNS, value) ? PROFILE_RUNS[value]! : []).some((run) =>
      isCommand(run, source, lines, project),
    );
  if (setting === 'test_plan.prepare' || setting === 'test_plan.tests' || setting === 'test_plan.checks')
    return isCommand(value, source, lines, project);
  if (setting === 'guidelines' && value === source.path) return true;
  const line = lineOf(source, lines);
  if (setting === 'changes.allowed_paths' && DENIED.test(line)) return false;
  // `fix: {title}` is what a project means when it writes `fix:`, and `docs/**` when it writes `docs/`.
  const parts = setting.startsWith('submission.titles.')
    ? value.split(/#?\{\w+\}/).map((part) => part.trim())
    : [value.replace(/\/\*\*$/, '')];
  const words = parts.filter((part) => /\w/.test(part));
  return words.length > 0 && words.every((word) => hasWord(source.quote, word) && hasWord(line, word));
}

const lineOf = ({ line }: Source, lines: readonly string[]): string => lines[line - 1]?.slice(0, 2000) ?? '';

/** `bug` does not stand in `kind/bug`, and `10` not in `3.10` or `10,000`. */
const hasWord = (text: string, word: string): boolean =>
  new RegExp(`(?<![\\w./@-])${word.replace(/[^\w\s]/g, '\\$&')}(?![\\w-]|[/:.]\\w|,\\d)`, 'i').test(text);

/** An official one, or one that CI uses already. Whoever makes the image decides what every command in it does. */
function isImage(value: string, source: Source, lines: readonly string[], project: ProjectCommands): boolean {
  const image = imageName(value);
  if (!image.ok) return false;
  const names = [
    image.name,
    image.name.replace('docker.io/', ''),
    image.name.replace('docker.io/library/', ''),
  ];
  const isNamed = (text: string): boolean => names.some((name) => hasWord(text, name));
  if (!isNamed(source.quote) || !isNamed(lineOf(source, lines))) return false;
  const inCi = (): boolean =>
    project.tree.files
      .filter((path) => CI_FILE.test(path))
      .some((path) =>
        project.files.lines(path)?.some((line) => isNamed(line.slice(0, 2000).replace(/(?:^|\s)#.*$/, ''))),
      );
  return image.name.startsWith('docker.io/library/') || inCi();
}

// ---------------------------------------------------------------- commands

/** `npm run lint` and `npm lint` name the same script. */
const plainRun = (run: string): string => run.replace(/^(npm|pnpm|yarn|bun) run /, '$1 ');

function isCommand(
  value: string,
  source: Source,
  lines: readonly string[],
  project: ProjectCommands,
): boolean {
  const { path, line, quote } = source;
  const known = requiredRuns(project).some(
    (run) => run.source.path === path && run.source.line === line && plainRun(run.run) === plainRun(value),
  );
  if (known) return true;
  // CI was read completely above. A step that may fail, or that runs in another folder, does not say this.
  if (CI_FILE.test(path) || !quote.includes(value)) return false;
  const text = lineOf(source, lines);
  const page = isPage(path);
  const spans = page ? [...text.matchAll(/(?<!`)`+([^`]{1,500})`+/g)].map((match) => match[1]!) : [];
  if (page && (DENIED.test(text) || isDoubted(line, lines))) return false;
  return [...spans, bareCommand(text)].some((run) => partsOf(run).includes(value));
}

/** Without what stands around a command in a list, a script or a settings file: `$ make`, `test = "make"`. */
const bareCommand = (line: string): string =>
  line
    .trim()
    .replace(/^(?:[-*$>] +|\d{1,3}[.)] +|@)+/, '')
    .replace(/^"?[\w.:-]{1,80}"?(?: *= +|: +)/, '')
    .replace(/,$/, '')
    .replace(/^(["'])(.*)\1$/, '$2');

/** `go vet ./... && go test ./...` says both. After a `cd`, the same words would run something else. */
function partsOf(run: string): string[] {
  const parts = run.split('&&').map((part) => part.trim());
  return parts.some((part) => /^(?:cd|pushd|export|set)\b/.test(part))
    ? [run.trim()]
    : [run.trim(), ...parts];
}

// ---------------------------------------------------------------- sentences

const DOUBT =
  /\b(?:avoid|bad|wrong|examples?|samples?|old|obsolete|deprecated|former(?:ly)?|anti-?patterns?)\b/i;
const indentOf = (text: string): number => /^\s*/.exec(text)![0].length;

/** Under "Never:" or "Example" the same words mean something else. */
function isDoubted(line: number, lines: readonly string[]): boolean {
  const own = indentOf(lines[line - 1] ?? '');
  const parent =
    lines.slice(0, line - 1).findLast((text) => text.trim() !== '' && indentOf(text) < own) ?? '';
  const above = headingsAbove(lines, line);
  if (ITEM.test(parent) || parent.trimEnd().endsWith(':')) above.push(parent);
  return above.some((text) => DENIED.test(text) || DOUBT.test(text));
}

/** In a block of code, where it is not read as a rule. */
const isCode = (line: number, lines: readonly string[]): boolean =>
  lines.slice(0, line - 1).filter((item) => /^\s*(?:```|~~~)/.test(item)).length % 2 === 1;

const ITEM = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;
/** An empty line, a heading, a table or a code block. */
const APART = /^\s*(?:$|#{1,6}\s|```|~~~|\||={3,}|-{3,})/;
const MOST_LINES = 20;

/** Text as it is read: no marks of Markdown, and no difference between upper and lower case. */
const spoken = (text: string): string =>
  text
    .replace(/\[([^\]]{1,200})\]\([^)]{0,300}\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const same = (text: string): string =>
  spoken(text)
    .toLowerCase()
    .replace(/(?<![.!:;,])[.!:;,]+$/, '');

/** Whether these words are one or more whole sentences, of which at least one stands in this line. */
function isSentence(value: string, line: number, lines: readonly string[]): boolean {
  if (isCode(line, lines) || isDoubted(line, lines)) return false;
  let first = line - 1;
  let last = line - 1;
  while (
    first > 0 &&
    line - first < MOST_LINES &&
    !ITEM.test(lines[first]!) &&
    !APART.test(lines[first - 1]!)
  )
    first--;
  while (
    last + 1 < lines.length &&
    last - line < MOST_LINES &&
    !ITEM.test(lines[last + 1]!) &&
    !APART.test(lines[last + 1]!)
  )
    last++;
  const part = (from: number, to: number): string =>
    spoken(
      lines
        .slice(from, to)
        .map((text) => text.slice(0, 2000).replace(ITEM, ''))
        .join(' '),
    );
  const text = part(first, last + 1);
  const start = part(first, line - 1).length;
  const end = part(first, line).length;
  const stops = [0, ...[...text.matchAll(/[.!?](?=\s[^\sa-z])/g)].map(({ index }) => index + 1), text.length];
  const wanted = same(value);
  return stops.some(
    (from, index) =>
      from < end && stops.slice(index + 1).some((to) => to > start && same(text.slice(from, to)) === wanted),
  );
}
