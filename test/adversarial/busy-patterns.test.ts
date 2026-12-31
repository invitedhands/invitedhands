import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * Projects, issues and packages are texts from strangers, and our patterns read them. A pattern that starts at every
 * place and looks from there to the end keeps a computer busy for minutes when somebody writes the right long line. So
 * every pattern in the code meets many long lines here, also those that a file puts together when it is loaded.
 */

const LENGTH = 40_000;
/** To the end from every place takes a second or more, a thousand characters from every place a sixth of one. */
const TOO_LONG_MS = 400;

/** How they begin, and why nobody from outside can choose how long the text is. */
const MAY_BE_SLOW: Record<string, string> = {
  '^(["\'“‘(]*)(.*?)': 'one line of a plan, which is at most a few hundred characters',
  '(?::[^/@]*)?@.*$': 'the name of an image, which the policy limits',
  '[.,;:!?*_\'"`)\\]}\\\\|]+$': 'an address, of which it takes at most 400 characters',
  '(:\\d+(-\\d+)?)*[.:!?]*$': 'a note in a review, at most 1200 characters',
};

const PATTERN =
  /(?:^|[=(,:[!&|?{};\n]|=>|return|\.\.\.)[ \t\n]*(\/(?![*/])(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[dgimsuvy]*)(?=[\s,;.)\]}:]|$)/g;

function patternsIn(file: string): { pattern: RegExp; at: string }[] {
  const code = readFileSync(file, 'utf8');
  return [...code.matchAll(PATTERN)].flatMap(({ 1: found = '', index }) => {
    const end = found.lastIndexOf('/');
    try {
      const pattern = new RegExp(found.slice(1, end), found.slice(end + 1).replace('y', ''));
      return [{ pattern, at: `${file}:${code.slice(0, index).split('\n').length}` }];
    } catch {
      return []; // Two slashes in a text or a comment.
    }
  });
}

const PIECES = [
  ...[
    ' ',
    '\t',
    '\n',
    ' \n',
    '\r\n',
    '\n\n ',
    'a',
    'a ',
    'Aa',
    'é',
    '1',
    '1.',
    'a.',
    'a-',
    'a/',
    'a:',
    'a=',
    'a,',
  ],
  ...[
    '- ',
    '(',
    '[',
    '<',
    '{',
    '![',
    '"',
    "'",
    '`',
    '\\',
    '#',
    '=',
    '_',
    '*',
    '|',
    ' |',
    '//',
    '/*',
    '@',
    '@a',
  ],
  ...[
    '&',
    '%',
    '$',
    '!',
    '.',
    ':',
    '<a ',
    '<!--',
    ':1',
    '&&',
    '{a',
    '[a',
    '$a',
    '"a',
    '=a ',
    'a@',
    '**a',
    '](',
    '`a',
  ],
];
const long = (piece: string): string[] => {
  const text = piece.repeat(Math.ceil(LENGTH / piece.length));
  return [`${text}\u0001`, `x${text}x`];
};
const LINES = PIECES.map((piece) => ({ piece, texts: long(piece) }));

/** Of the processor and not of the clock, because other programs run at the same time. */
function millisecondsOf(pattern: RegExp, text: string): number {
  const before = process.cpuUsage();
  text.replace(pattern, '');
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000;
}

/**
 * Everything that `new RegExp` makes while these files are loaded. What a function makes later is not among it. The end
 * of the address loads them once more, because another test in this process may have loaded them before.
 */
async function putTogether(files: string[]): Promise<{ pattern: RegExp; at: string }[]> {
  const made: { pattern: RegExp; at: string }[] = [];
  const real = globalThis.RegExp;
  let at = '';
  globalThis.RegExp = new Proxy(real, {
    construct(target, args) {
      const pattern = Reflect.construct(target, args) as RegExp;
      made.push({ pattern, at });
      return pattern;
    },
  });
  try {
    for (const file of files) {
      at = file;
      await import(new URL(`../../${file}?again`, import.meta.url).href);
    }
  } finally {
    globalThis.RegExp = real;
  }
  return made.map((one) => ({
    ...one,
    pattern: new RegExp(one.pattern, one.pattern.flags.replace('y', '')),
  }));
}

/** At the top of a file. */
const MAKES = /^(?:export )?const .*= new RegExp\(|^ {2,4}(?:pattern: )?new RegExp\(/m;

test('no long line from a stranger keeps one of our patterns busy', async () => {
  const files = globSync('packages/*/src/**/*.{ts,mjs}').map((file) => file.replaceAll('\\', '/'));
  const written = files.flatMap(patternsIn);
  assert.ok(written.length > 300, `only ${written.length} patterns were found`);
  const making = files.filter((file) => file.endsWith('.ts') && MAKES.test(readFileSync(file, 'utf8')));
  const made = await putTogether(making);
  assert.ok(made.length > 40, `only ${made.length} patterns were put together`);

  const exceptions = new Set(Object.keys(MAY_BE_SLOW));
  const seen = new Set<string>();
  const slow: string[] = [];
  for (const { pattern, at } of [...written, ...made]) {
    if (seen.has(String(pattern))) continue;
    seen.add(String(pattern));
    const begin = Object.keys(MAY_BE_SLOW).find((one) => pattern.source.startsWith(one));
    if (begin !== undefined) {
      exceptions.delete(begin);
      continue;
    }
    const words = [...new Set(pattern.source.match(/[A-Za-z]{2,}/g))].slice(0, 5);
    const own = words.flatMap((word) => [word, `${word} `]).map((piece) => ({ piece, texts: long(piece) }));
    const found = [...LINES, ...own].find(({ texts }) =>
      texts.some((text) => millisecondsOf(pattern, text) > TOO_LONG_MS),
    );
    if (found) slow.push(`${at} is slow with many ${JSON.stringify(found.piece)}: ${pattern}`);
  }
  assert.deepEqual(slow, []);
  assert.deepEqual([...exceptions], [], 'these patterns do not exist any more');
});

test('control: it finds a pattern that begins again at every space', () => {
  assert.ok(millisecondsOf(/\s+$/, long(' ')[1]!) > TOO_LONG_MS);
  assert.ok(millisecondsOf(/(?<!\s)\s+$/, long(' ')[1]!) < TOO_LONG_MS);
});
