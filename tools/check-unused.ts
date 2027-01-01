// Finds what nothing but a test needs any more: an export, a file, a helper that no test loads, a switch that is off
// without being listed. It compares names and not types, so a name that stands twice can hide something from it. In
// return it hardly ever calls anything unused that is used.
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Meant for tests or for people outside. Each needs its reason, and an entry that is no longer needed is a problem. */
export const ON_PURPOSE: Readonly<Record<string, string>> = {
  'packages/interop/src/conformance.ts#checkAdapter': 'for whoever writes an adapter for another platform',
  'packages/protocol/src/refused.ts#REASON_CODES': 'tests go through every code',
  'packages/protocol/src/sentences.ts#SENTENCE_CODES':
    'page-words.ts in the tests writes words.js of the website from it',
};
/** Switched off until the security review. The tests keep what is behind them working. */
export const OFF: Readonly<Record<string, string>> = {
  'packages/companion/src/background/ready.ts#OFFERED': 'jobs without a person',
  'packages/companion/src/maintainer/cra.ts#OFFERS_WORKFLOW': 'the finished workflow for those who sell',
};
/** The names above would count as a use of what they name. */
const ITSELF = 'tools/check-unused.ts';
/** What starts by itself, or is read as a file and not imported. */
const STARTS = [
  /^packages\/(?:action|keeper)\/index\.ts$/,
  /^packages\/board\/src\/(?:node|worker|admin|keygen)\.ts$/,
  /^packages\/companion\/src\/(?:start\.mjs|cli\.ts|runner\/functions\/program\.ts|sandbox\/guest\/[\w-]+\.mjs)$/,
  /^packages\/[^/]+\/src\/index\.ts$/,
  /^packages\/(?:board|interop)\/(?:measure|examples)\//,
  /^packages\/(?:web|plugins)\//,
  /^(?:tools|demo)\//,
];
const DECLARED = /^export (?:async )?(?:function\*?|class|const|let|enum|type|interface) ([\w$]+)/gm;
const SWITCH = /^export const ([A-Z][A-Z_]+)(?:: boolean)? = false;/gm;
const COMMENT = /^\s*(?:\/\/|\/\*|\*).*$/gm;
/** Handing a name on is no use of it. An import is one, because TypeScript refuses an import that nothing needs. */
const HANDED_ON = /^export (?:type )?\{[^}]*\} from '[^']+';$/gm;
const NAMED = /(?:from|import|import\(|resolve\()\s*'([^']+)'/g;

const isTest = (file: string): boolean => /(?:^|\/)test\//.test(file);

export function problemsIn(
  sources: ReadonlyMap<string, string>,
  packages: ReadonlyMap<string, string>,
): string[] {
  const code = new Map([...sources].map(([file, text]) => [file, text.replace(COMMENT, '')]));
  const product = [...code].filter(([file]) => !isTest(file) && file !== ITSELF);
  const times = new Map<string, number>();
  for (const [, text] of product)
    for (const [word] of text.replace(HANDED_ON, '').matchAll(/[\w$]+/g))
      times.set(word, (times.get(word) ?? 0) + 1);

  const problems: string[] = [];
  const [needed, off] = [new Set<string>(), new Set<string>()];
  for (const [file, text] of product) {
    if (!/^packages\/[^/]+\/src\//.test(file)) continue;
    for (const [, name] of text.matchAll(DECLARED)) {
      if (times.get(name!)! > 1 || STARTS.some((start) => start.test(file))) continue;
      const key = `${file}#${name}`;
      needed.add(key);
      if (!(key in ON_PURPOSE)) problems.push(`${key} is used by nothing but tests, or by nothing at all`);
    }
    for (const [, name] of text.matchAll(SWITCH)) {
      off.add(`${file}#${name}`);
      if (!(`${file}#${name}` in OFF))
        problems.push(`${file}#${name} is off, and the list OFF does not say why`);
    }
  }
  for (const key of Object.keys(ON_PURPOSE))
    if (!needed.has(key)) problems.push(`${key}: take it out of ON_PURPOSE`);
  for (const key of Object.keys(OFF)) if (!off.has(key)) problems.push(`${key}: take it out of OFF`);

  const links = new Map<string, string[]>();
  for (const [file, text] of code)
    links.set(
      file,
      [...text.matchAll(NAMED)].map(([, to]) =>
        to!.startsWith('.') ? path.posix.join(path.posix.dirname(file), to!) : (packages.get(to!) ?? ''),
      ),
    );
  const reached = (from: string[]): Set<string> => {
    const seen = new Set(from);
    for (const file of seen) for (const to of links.get(file) ?? []) if (code.has(to)) seen.add(to);
    return seen;
  };
  const live = reached([
    ...[...code.keys()].filter((file) => STARTS.some((start) => start.test(file))),
    ...packages.values(),
  ]);
  for (const [file] of product)
    if (!live.has(file) && !/\.d\.m?ts$/.test(file)) problems.push(`${file} is loaded by nothing`);

  const tests = [...code.keys()].filter((file) => /\.(?:test|docker|workerd)\.ts$/.test(file));
  const loaded = reached([...live, ...tests]);
  for (const file of tests) if (!isTest(file)) problems.push(`${file} is in no folder whose tests are run`);
  const all = [...sources].filter(([file]) => isTest(file));
  for (const [file] of all) {
    // Some are started as a program of their own, by their name.
    const name = path.posix.basename(file);
    const isNamed = (text: string): boolean =>
      text.includes(name) || text.includes(`'${path.parse(name).name}'`);
    if (!loaded.has(file) && !all.some(([other, text]) => other !== file && isNamed(text)))
      problems.push(`${file} is loaded by no test`);
  }
  return problems;
}

/** The files to look at, and which file each name that a package exports stands for. */
export function readAll(root: string): [Map<string, string>, Map<string, string>] {
  const files = globSync(['packages/**/*.{ts,mts,mjs,js}', '{test,tools,demo}/**/*.{ts,mjs}'], {
    cwd: root,
    exclude: ['**/node_modules/**', '**/dist/**', 'packages/keeper/repository/**'],
  }).map((file) => file.replaceAll('\\', '/'));
  const packages = new Map<string, string>();
  for (const file of globSync('packages/*/package.json', { cwd: root })) {
    const { name, exports = {} } = JSON.parse(readFileSync(path.join(root, file), 'utf8'));
    for (const [as, to] of Object.entries<string>(exports))
      packages.set(name + as.slice(1), path.posix.join(path.dirname(file).replaceAll('\\', '/'), to));
  }
  return [new Map(files.map((file) => [file, readFileSync(path.join(root, file), 'utf8')])), packages];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = problemsIn(...readAll(process.argv[2] ?? process.cwd()));
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
