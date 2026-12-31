// Volunteers may change one source file, and it runs on the computer of everybody who uses this. It can do little,
// because whatever starts or ends a program or reads the disk is in a file next to it that stays closed. This program
// makes sure that it does not reach past that file. It reads comments like code, so nothing can hide in them.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const OPEN_FILE = 'packages/companion/src/platform/processes.ts';

/** The only import, and what it may name. */
const IMPORT =
  /^import \{((?: (?:type )?(?:Lifetime|Running|SYSTEM|SystemPrograms),?)+) \} from '\.\/system-programs\.ts';\n/;
/** What JavaScript brings along. Whoever replaces a part of it changes our whole program, so all of it is refused. */
const BROUGHT_ALONG = [...Object.getOwnPropertyNames(globalThis), 'EventSource']
  .filter((name) => /^[A-Za-z]\w*$/.test(name) && name !== 'undefined')
  .join('|');

const DETOURS: readonly [why: string, pattern: RegExp][] = [
  ['the only import is the one that is there', /\b(?:import|require|module|exports)\b|\bexport\s*[*{]/],
  [
    'of everything that JavaScript brings along, only undefined is needed here',
    new RegExp(`\\b(?:${BROUGHT_ALONG})\\b`),
  ],
  ['it leads from any value to what JavaScript brings along', /\b(?:constructor|prototype|__\w+)\b/],
  ['square brackets may hold only a plain number or nothing', /\[(?!\s*(?:\d+\s*)?\])/],
  ['functions are only called with (…)', /\b(?:call|apply|bind)\b/],
  ['logins can stand in the environment', /\benv\b/],
  [
    'starting programs and reading files stays in system-programs.ts',
    /\b(?:HERE|partOfWindows|spawn\w*|execFile\w*|execSync|fork|readFile\w*|readdir\w*|writeFile\w*)\b/,
  ],
  ['nobody can read a name that is written with numbers', /\\[ux]/],
];

/** What is wrong with the text of the file, in words for a person. */
export function problemsIn(source: string): string[] {
  const rest = source.replace(IMPORT, '');
  return DETOURS.flatMap(([why, pattern]) => {
    const found = pattern.exec(rest)?.[0];
    return found === undefined ? [] : [`uses "${found}", but ${why}`];
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const source = readFileSync(new URL(`../${OPEN_FILE}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const problems = problemsIn(source);
  for (const problem of problems) console.error(`${OPEN_FILE} ${problem}. This counts for comments too.`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
