import { jsonFields, NOT_ITS_OWN, type ProjectFiles, sourceAt, type Tree } from './files.ts';
import type { FoundCommand, Source, Survey } from './types.ts';

/** What a project has to keep working on, as its own settings and its CI say it. */

type Supported = Survey['supports'][number];

/** Signs that ranges of versions are written with. Everything else is a name or a variable, and no version. */
const RANGE = /^[\d.\sxX*^~<>=|,!-]{1,80}$/;
const LOWEST = /^>=\s*v?(\d{1,4}(?:\.\d{1,4}){0,2})$/;

/** `>=20.0.0` is "20 and newer". Any other range stays as the project wrote it. */
function inWords(name: string, range: string): string | null {
  const lowest = LOWEST.exec(range.trim())?.[1];
  if (lowest) return `${name} ${lowest.replace(/(?:\.0)+$/, '')} and newer`;
  return RANGE.test(range) && /\d/.test(range) ? `${name} ${range.trim().replace(/\s+/g, ' ')}` : null;
}

/** For lines that hold the version alone, where it is always the lowest one. */
const FILES: [file: string, name: string, line: RegExp, lowest: boolean][] = [
  ['pyproject.toml', 'Python', /^requires-python\s*=\s*["']([^"']{1,80})["']/, false],
  ['pyproject.toml', 'Python', /^python\s*=\s*["']([^"']{1,80})["']/, false],
  ['setup.cfg', 'Python', /^\s*python_requires\s*=\s*(\S.{0,79}?)\s*$/, false],
  ['setup.py', 'Python', /^\s*python_requires\s*=\s*["']([^"']{1,80})["']/, false],
  ['go.mod', 'Go', /^go (\d[\d.]{0,20})\s*$/, true],
  ['Cargo.toml', 'Rust', /^rust-version\s*=\s*["'](\d[\d.]{0,20})["']/, true],
];

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : {};

/** The line with a key inside of the part that another key opens. */
function lineIn(files: ProjectFiles, file: string, part: string, key: string): Source | null {
  const start = files.find(file, new RegExp(`^\\s*"${part}"\\s*:`));
  return start && files.find(file, new RegExp(`"${key}"\\s*:`), start.line);
}

function versions(files: ProjectFiles): Supported[] {
  const found: Supported[] = [];
  const add = (value: string | null, source: Source | null): void => {
    if (value && source) found.push({ value, source });
  };
  const jsonRange = (file: string, part: string, key: string, name: string): void => {
    const range = record(jsonFields(files.text(file))?.[part])[key];
    if (typeof range === 'string') add(inWords(name, range), lineIn(files, file, part, key));
  };
  jsonRange('package.json', 'engines', 'node', 'Node.js');
  jsonRange('composer.json', 'require', 'php', 'PHP');
  for (const [file, name, line, lowest] of FILES) {
    const source = files.find(file, line);
    const range = source && line.exec(source.quote)?.[1];
    if (range && !found.some(({ value }) => value.startsWith(`${name} `)))
      add(inWords(name, lowest ? `>=${range}` : range), source);
  }
  return found;
}

const BROWSERS = /^[\w\s.,<>=%()-]{2,120}$/;

function browsers(files: ProjectFiles): Supported[] {
  const own = (files.lines('.browserslistrc') ?? []).map((line) => line.replace(/#.*/, '').trim());
  const lines = own.filter((line) => line !== '' && !line.startsWith('['));
  const listed = jsonFields(files.text('package.json'))?.browserslist;
  const [queries, source] =
    lines.length > 0
      ? [lines, files.find('.browserslistrc', /^\s*[^#\s[]/)]
      : [[listed].flat(), files.find('package.json', /^\s*"browserslist"\s*:/)];
  const all = queries.filter((query) => typeof query === 'string').join(', ');
  return source && BROWSERS.test(all) ? [{ value: `Browsers: ${all}`, source }] : [];
}

const SYSTEMS: [name: string, runner: RegExp][] = [
  ['Linux', /\bubuntu-(?:latest|\d)/],
  ['Windows', /\bwindows-(?:latest|\d)/],
  ['macOS', /\bmacos-(?:latest|\d)/],
];

interface Line {
  text: string;
  number: number;
}
const indentOf = ({ text }: Line): number => /^\s*/.exec(text)![0].length;

/** The jobs of a workflow, each with its lines. */
function jobsOf(lines: readonly string[]): Line[][] {
  const all = lines
    .map((line, index) => ({ text: line.slice(0, 2000).replace(/(?:^|\s)#.*/, ''), number: index + 1 }))
    .filter(({ text }) => text.trim() !== '');
  const inside = all.slice(all.findIndex(({ text }) => /^jobs:\s*$/.test(text)) + 1);
  const jobs: Line[][] = [];
  for (const line of inside)
    if (indentOf(line) === indentOf(inside[0]!)) jobs.push([line]);
    else jobs.at(-1)!.push(line);
  return jobs;
}

/** Only when the tests run on several systems. On a single one, that is most often just what the CI offers. */
function systems(files: ProjectFiles, commands: readonly FoundCommand[]): Supported[] {
  const tested = commands.filter(({ kind, from }) => kind === 'test' && from === 'ci');
  for (const path of new Set(tested.map(({ source }) => source.path))) {
    const lines = files.lines(path) ?? [];
    const here = tested.filter(({ source }) => source.path === path);
    // A job that only builds says nothing about where the tests pass.
    const where = jobsOf(lines)
      .filter((job) =>
        job.some(({ text, number }) =>
          here.some(({ run, source }) => source.line === number || text.includes(run)),
        ),
      )
      .flat();
    const named = SYSTEMS.flatMap(([name, runner]) => {
      const line = where.find(({ text }) => runner.test(text));
      return line ? [{ name, line: line.number }] : [];
    });
    const [first, ...others] = named;
    const last = others.pop();
    const source = last && sourceAt(path, lines, last.line);
    if (first && last && source)
      return [{ value: `${[first, ...others].map(({ name }) => name).join(', ')} and ${last.name}`, source }];
  }
  return [];
}

export const supported = (files: ProjectFiles, commands: readonly FoundCommand[]): Supported[] => [
  ...versions(files),
  ...systems(files, commands),
  ...browsers(files),
];

const THREAT_MODEL = /(?:^|\/)threat[-_ ]?model(?:l?ing)?\.(?:md|rst|adoc|txt)$/i;

/** Judged by its name, and only when something stands in it. */
export const threatModel = (files: ProjectFiles, tree: Tree): string | null =>
  tree.files.find(
    (path) =>
      THREAT_MODEL.test(path) &&
      !NOT_ITS_OWN.test(path) &&
      (files.lines(path) ?? []).some((line) => line.trim() !== ''),
  ) ?? null;
