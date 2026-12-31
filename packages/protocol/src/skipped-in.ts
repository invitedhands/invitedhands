/** How languages other than JavaScript and Python write a test, and how each of them switches one off. */

export interface Weakening {
  name: string;
  pattern: RegExp;
  /** What ordinary code also contains. People decide. */
  guess?: true;
  /** It stands in a comment. Everything else counts only outside of comments. */
  in_comment?: true;
  /** Matches the content inside string literals (comments are still stripped). */
  in_string?: true;
  /** Taking it away is what counts, and not adding it. */
  lost?: true;
}
interface Language {
  files: RegExp;
  /** Where its tests are, besides the folders that every project uses. */
  tests: RegExp;
  /** Its tests stand between the ordinary code, so these ways count in every file. */
  anywhere?: readonly Weakening[];
  in_tests: readonly Weakening[];
  /** The names of tests that are tests because of their name. */
  names?: RegExp;
  /** A line above a function makes it a test. Without that line it is still there and never runs. */
  marked?: { marker: RegExp; functions: RegExp };
  /** A line that begins with `#` is no comment. */
  hash_is_code?: true;
}

const SKIP_CALL = 'skip call';
const SKIP_MARKER = 'skip marker';
const FOCUS = 'skipped or focused test';
const EXIT = 'forced success exit';
const CONDITION = 'condition for running a test';

const LANGUAGES: readonly Language[] = [
  {
    files: /\.go$/i,
    tests: /_test\.go$/i,
    in_tests: [
      {
        name: SKIP_CALL,
        pattern: /(?:\b(?:t|tb|b|f)|\bT\(\))\s*\.\s*Skip\s*\(|\.\s*Skip(?:f|Now)\b|(?<!\w)Skip\s*\(\s*["`]/g,
      },
      // Other things in Go have a method `Skip` as well, and a test can call its first value anything.
      { name: 'something is skipped', pattern: /\.\s*Skip\b/g, guess: true },
      {
        name: FOCUS,
        pattern: /(?<![\w.])[PXF](?:It|Describe|DescribeTable|Context|When|Specify|Entry)\s*\(/g,
      },
      // Go calls `os.Exit(0)` in a test a failure, but it does not see the other one.
      { name: EXIT, pattern: /\b(?:os|syscall)\.Exit\s*\(\s*0\s*\)/g },
      // Without `m.Run()` in it, no test of the package runs, and Go says "ok".
      {
        name: 'no test is started',
        pattern: /^func\s+TestMain\s*\((?![\s\S]{0,2000}?\.Run\s*\()/gm,
        guess: true,
      },
      { name: 'no test is started', pattern: /\bm\.Run\s*\(\s*\)/g, guess: true, lost: true },
      {
        name: SKIP_MARKER,
        pattern: /^\/\/(?:go:build\s+ignore\b|\s*\+build\s+ignore\b)/gm,
        in_comment: true,
      },
      { name: CONDITION, pattern: /^\/\/(?:go:build|\s*\+build)\b/gm, guess: true, in_comment: true },
    ],
    names:
      /^func\s+(?:\([^)\n]{0,100}\)\s*)?((?:Test|Fuzz|Example|Benchmark)\w{0,200})|\b[tbs]\.Run\s*\(\s*"((?:[^"\\\n]|\\.){1,200})"/gm,
  },
  {
    files: /\.rs$/i,
    tests: /(?!)/,
    anywhere: [
      { name: SKIP_MARKER, pattern: /#\s*!?\[\s*(?:ignore\b|cfg_attr\s*\([^\n]{0,300}\bignore\b)/g },
      { name: CONDITION, pattern: /#\s*\[\s*cfg\s*\(\s*test\s*\)/g, guess: true, lost: true },
      { name: SKIP_MARKER, pattern: /#\s*!?\[\s*cfg\s*\(\s*(?:any\s*\(\s*\)|false\b)/gi },
    ],
    in_tests: [
      { name: EXIT, pattern: /\bprocess::exit\s*\(\s*0\s*\)/g },
      { name: CONDITION, pattern: /#\s*!?\[\s*cfg(?:_attr)?\s*\(/g, guess: true },
    ],
    marked: {
      marker: /#\s*\[\s*(?:\w{1,40}::){0,5}(?:test|rstest|test_case|quickcheck|wasm_bindgen_test)\b/g,
      functions: /\bfn\s+(\w{1,200})/g,
    },
    hash_is_code: true,
  },
  {
    files: /\.(?:java|kts?|groovy|scala)$/i,
    tests: /(?:Tests?|(?<![A-Z])IT|Spec)\.\w+$/,
    in_tests: [
      {
        name: SKIP_MARKER,
        pattern: /@\s*(?:\w{1,40}\.){0,9}(?:Disabled|Ignore)\b/g,
      },
      {
        name: SKIP_MARKER,
        pattern: /@\s*(?:\w{1,40}\.){0,9}(?:EnabledIf\s*\(\s*"false"|DisabledIf\s*\(\s*"true")/g,
        in_string: true,
      },
      {
        name: SKIP_MARKER,
        // A private JUnit test method is silently skipped.
        pattern:
          /@\s*(?:\w{1,40}\.){0,9}(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate|Property)\b[^;{}]{0,200}\bprivate\s+(?:static\s+)?(?:void|fun)\s+\w+/g,
      },
      {
        name: SKIP_MARKER,
        // The values in front of it can have brackets of their own. A function ends the search.
        pattern:
          /(?:@\s*(?:\w{1,40}\.){0,9}Test|\bconfig)\s*(?=\()(?:(?!\b(?:void|fun|public)\b)[^;]){0,300}?[(,]\s*enabled\s*=\s*false\b/g,
      },
      {
        // Kotest: `xtest("adds")`, `test("!adds")` and `test("f:adds")`.
        name: FOCUS,
        pattern:
          /(?<![.\w])[xf](?:test|context|describe|it|should|given|when|then)\s*\(\s*"|\b(?:test|context|describe|it|should)\s*\(\s*"(?:!|f:)/gi,
        in_string: true,
      },
      { name: CONDITION, pattern: /^[ \t]*enabled\s*=\s*false\b/gm, guess: true },
      {
        name: SKIP_CALL,
        pattern:
          /\bassume(?:True\s*\(\s*false|False\s*\(\s*true)\b|\bAssumptions\.abort\s*\(|\bnew\s+SkipException\b/g,
      },
      { name: EXIT, pattern: /\bSystem\.exit\s*\(\s*0\s*\)/g },
      {
        name: CONDITION,
        pattern:
          /@\s*(?:\w{1,40}\.){0,9}(?:Disabled|Enabled)(?:If|On|For)|\bassume(?:True|False|That|NoException)\s*\(/g,
        guess: true,
      },
    ],
    marked: {
      marker:
        /@\s*(?:\w{1,40}\.){0,9}(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate|Property)\b/g,
      functions: /\b(?:void|fun)\s+(\w{1,200}|`[^`\n]{1,200}`)\s*\(/g,
    },
  },
  {
    files: /\.(?:cs|fs|vb)$/i,
    tests: /(?:^|[./])[Tt]ests?\/|Tests?\.\w+$/,
    in_tests: [
      {
        name: SKIP_MARKER,
        pattern:
          /(?:^|[\]{;])[ \t]*\[(?:"(?:[^"\\\n]|\\.){0,200}"|[^\]\n{"]){0,300}?\bSkip\s*=(?!=)|(?:^|,)[ \t]*Skip\s*=\s*[@$]{0,2}"/gm,
      },
      {
        name: SKIP_MARKER,
        pattern:
          /(?:^|[\]{;])[ \t]*\[(?:[^\]\n]{0,200},)?\s*(?:\w{1,40}\.){0,9}(?:Ignore|Explicit|Skip)(?:Attribute)?\s*[\](,]/gm,
      },
      { name: SKIP_MARKER, pattern: /^[ \t]*#[ \t]*if[ \t]+(?:false|NEVER)\b/gm },
      { name: CONDITION, pattern: /^[ \t]*#[ \t]*if\b/gm, guess: true },
      { name: SKIP_MARKER, pattern: /^[ \t]*Skip\s*=(?!=)/gm, guess: true },
      {
        name: SKIP_CALL,
        // `Assert.Pass` ends a test before what follows it.
        pattern:
          /\bAssert\.(?:Ignore|Inconclusive|Pass|Skip\w{0,9})\s*\(|\bSkip\.(?:If|IfNot|When|Unless)\s*\(/g,
      },
      { name: EXIT, pattern: /\bEnvironment\.Exit\s*\(\s*0\s*\)/g },
    ],
    marked: {
      marker:
        /\[(?:[^\]\n]{0,200},)?\s*(?:Fact|Theory|Test|TestCase|TestCaseSource|TestMethod|DataTestMethod)(?:Attribute)?\s*[\](,]/g,
      functions: /\b(?:void|Task|ValueTask)\s+(\w{1,200})\s*\(/g,
    },
    hash_is_code: true,
  },
  {
    files: /\.(?:php|phpt)$/i,
    tests: /Test\.php$|\.phpt$/,
    in_tests: [
      {
        name: SKIP_CALL,
        // Laravel's lists have `skip(10)` and `only('id')`, which have nothing to do with tests.
        pattern:
          /\bmarkTest(?:Skipped|Incomplete)|\bnew\s+[\w\\]{0,200}?(?:Skipped|Incomplete)(?:Test|With)|->\s*(?:skip|todo)\s*\(\s*[)'"]|->\s*only\s*\(\s*\)|^[ \t]*\}\s*\)\s*->\s*(?:skip|todo|only)\w{0,20}\s*\(/gm,
      },
      // Pest calls a test without a function "todo".
      {
        name: SKIP_CALL,
        pattern: /^[ \t]*(?:it|test)\s*\(\s*(?:'[^'\n]{0,200}'|"[^"\n]{0,200}")\s*\)\s*;/gm,
      },
      { name: EXIT, pattern: /^[ \t]*(?:exit|die)\s*(?:\(\s*(?:0\s*)?\)\s*)?;|\b__halt_compiler\b/gim },
      // It can also have become `#[Test]`.
      {
        name: 'comment that makes a function a test',
        pattern: /@test\b/g,
        guess: true,
        in_comment: true,
        lost: true,
      },
      {
        name: 'test without an assertion',
        pattern:
          /\bexpectNotToPerformAssertions\s*\(|\[\s*\\?(?:\w{1,40}\\){0,9}DoesNotPerformAssertions\b/gi,
        guess: true,
      },
    ],
    names: /(?<!\b(?:private|protected)\s{1,9}(?:static\s{1,9})?)\bfunction\s+(test\w{0,200})/gi,
    marked: { marker: /#\[\s*(?:\w{0,40}\\){0,9}Test\b/g, functions: /\bfunction\s+(\w{1,200})/gi },
    hash_is_code: true,
  },
  {
    files: /\.rb$/i,
    tests: /_(?:spec|test)\.rb$/i,
    in_tests: [
      {
        name: FOCUS,
        pattern:
          /^[ \t]*[xf](?:it|describe|context|specify|example|scenario|feature)[ \t]*[ ('"{][ \t]*['"{:A-Z]/gm,
      },
      {
        name: 'skip option',
        // A list of orders can be `:pending` as well, so only the line that begins a test counts.
        pattern:
          /^[ \t]*(?:RSpec\.)?(?:it|test|describe|context|specify|example|scenario|feature)\b[^\n]{0,300}?(?:,\s*:(?:skip|pending|focus)\b|\b(?:skip|pending|focus):\s*(?:true\b|['"]))/gm,
      },
      {
        name: SKIP_CALL,
        pattern:
          /(?:^|[;{]|&&|\|\||\b(?:do|then|and|or)\b)[ \t]*(?:self\.)?(?:skip|pending|omit(?:_if|_unless)?)(?=[ \t]*(?:$|[;}#('"])|[ \t]+[\w%:@])|(?<![.\w])send[ (]{1,9}:(?:skip|pending|omit)\b/gm,
      },
      {
        name: 'test without code',
        pattern:
          /^[ \t]*(?:it|specify|example|scenario)[ \t]*\(?[ \t]*(?:'[^'\n]{1,200}'|"[^"\n]{1,200}")[ \t]*\)?[ \t]*$/gm,
        in_string: true,
      },
      {
        name: EXIT,
        pattern: /^[ \t]*(?:Kernel\.)?exit!?(?:[ \t]+|[ \t]*\([ \t]*)?(?:0|true)?[ \t]*\)?[ \t]*$/gm,
      },
      { name: 'comment around existing code', pattern: /^=begin\b/gm },
      { name: 'end of the program', pattern: /^__END__$/gm, guess: true },
      { name: 'early return', pattern: /^[ \t]*next[ \t]*$/gm, guess: true },
    ],
    names:
      /^[ \t]*(?:it|specify|example|scenario|test|should)\b[ \t]*\(?[ \t]*(?:'((?:[^'\\\n]|\\.){1,200})'|"((?:[^"\\\n]|\\.){1,200})")/gm,
  },
];

export const languageOf = (path: string): Language | null =>
  LANGUAGES.find(({ files }) => files.test(path)) ?? null;

/** Names of tests, and of the functions below a line that makes them one. */
export function namesIn(code: string, { names, marked }: Language): string[] {
  const found = names ? [...code.matchAll(names)].map((match) => match[1] ?? match[2]!) : [];
  if (!marked) return found;
  // The function that follows each marker, and not one after the next marker.
  const parts = code.split(new RegExp(marked.marker.source, marked.marker.flags)).slice(1);
  return [...found, ...parts.flatMap((part) => functionsIn(part, marked).slice(0, 1))];
}
const functionsIn = (code: string, { functions }: NonNullable<Language['marked']>): string[] =>
  [...code.matchAll(functions)].map((match) => match[1]!);

const count = (code: string, pattern: RegExp): number => code.match(pattern)?.length ?? 0;

/**
 * Tests that are gone with this block: more of the lines that make a function a test left than came. Those that are
 * somewhere else now do not count. A comparison can split it so that the line stands behind its function.
 */
export function unmarkedIn(
  { remove, add }: { remove: string; add: string },
  { marked }: Language,
  allAdded: ReadonlySet<string>,
): string[] {
  if (!marked) return [];
  const lost = count(remove, marked.marker) - count(add, marked.marker);
  const functions = functionsIn(remove, marked);
  if (lost <= 0 || functions.filter((name) => allAdded.has(name)).length >= lost) return [];
  const gone = functions.filter((name) => !allAdded.has(name));
  return gone.length > 0
    ? gone.slice(0, lost).map((name) => `removes or renames the test "${name.slice(0, 60)}"`)
    : ['takes away the line that makes a function a test'];
}
