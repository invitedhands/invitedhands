import { repositoryFiles } from '@invitedhands/interop';
import { FakePublicIssues } from '@invitedhands/interop/fake';
import { POLICY_PATH } from '@invitedhands/protocol';
import { Projects } from '../src/consent.ts';
import { policyText, REPO, World } from '../test/world.ts';
import { cpu } from './meter.ts';

/**
 * CPU time for reading policy files that strangers wrote to be slow. It tries many shapes of text in every file that is
 * read, and prints the slowest for each size. `LIMITS.harmlessPolicyLength` follows from it: shorter files are read
 * without a note, so none of them may take longer than a request can last.
 *
 * Run it with `npm run measure:policy -w packages/board`, and with a size in bytes to measure only that one. Every
 * number is the fastest of several runs, because other programs only ever add time. With a size, a shape and the number
 * of a place, as they are printed, it reads one text once, in a program that has read nothing yet: that is what the
 * first request after a quiet time pays.
 */

const numbered = (size: number, piece: (n: number) => string): string => {
  let text = '';
  for (let n = 0; ; n++) {
    const next = piece(n);
    if (text.length + next.length > size) return text;
    text += next;
  }
};
const flow = (size: number, [open, close]: string, piece: (n: number) => string): string =>
  `${open}${numbered(size - 2, piece)}${close}`;
const nested = (size: number, open: string, middle: string, close: string): string => {
  const depth = Math.floor((size - middle.length) / (open.length + close.length));
  return open.repeat(depth) + middle + close.repeat(depth);
};
/** Short names, each only once. */
const name = (n: number): string => n.toString(36);

/** Text of this many bytes, as the content of a YAML file. */
const SHAPES: Record<string, (size: number) => string> = {
  'names in one line': (size) => flow(size, '{}', (n) => `${name(n)},`),
  'names with values in one line': (size) => flow(size, '{}', (n) => `${name(n)}: 1,`),
  'names with quotes': (size) => flow(size, '{}', (n) => `"${name(n)}":,`),
  'numbers as names': (size) => flow(size, '{}', (n) => `${n},`),
  'names on lines': (size) => numbered(size, (n) => `${name(n)}:\n`),
  'names with values on lines': (size) => numbered(size, (n) => `${name(n)}: 1\n`),
  'the same name again and again': (size) => 'a:\n'.repeat(size / 3),
  'one-letter entries': (size) => flow(size, '[]', () => 'a,'),
  'empty lists in a list': (size) => flow(size, '[]', () => '[],'),
  'empty maps in a list': (size) => flow(size, '[]', () => '{},'),
  'small maps in a list': (size) => flow(size, '[]', () => 'a: ,'),
  'list on lines': (size) => '-\n'.repeat(size / 2),
  'lists in lists': (size) => nested(size, '[', '', ']'),
  'lists that never end': (size) => '['.repeat(size),
  'maps in maps': (size) => nested(size, '{a: ', '', '}'),
  'maps that never end': (size) => '{'.repeat(size),
  'dashes in one line': (size) => '- '.repeat(size / 2),
  'question marks': (size) => '? '.repeat(size / 2),
  'question marks on lines': (size) => numbered(size, (n) => `? ${name(n)}\n`),
  'deeper with every line': (size) => {
    let text = '';
    for (let depth = 0; text.length + depth + 3 <= size; depth++) text += `${' '.repeat(depth)}a:\n`;
    return text;
  },
  'closing brackets': (size) => ']'.repeat(size),
  colons: (size) => ':'.repeat(size),
  'colons on lines': (size) => ':\n'.repeat(size / 2),
  commas: (size) => `[${','.repeat(size - 2)}]`,
  tabs: (size) => '\t'.repeat(size),
  'tabs on lines': (size) => 'a:\n\t'.repeat(size / 4),
  'empty lines': (size) => `a:${'\n'.repeat(size - 4)}b:`,
  comments: (size) => '#\n'.repeat(size / 2),
  'comments behind values': (size) => flow(size, '[]', () => 'a, #\n'),
  anchors: (size) => flow(size, '[]', (n) => `&${name(n)} a,`),
  aliases: (size) => `[&a a,${'*a,'.repeat((size - 8) / 3)}]`,
  'missing aliases': (size) => flow(size, '[]', () => '*a,'),
  tags: (size) => flow(size, '[]', () => '!a b,'),
  'many documents': (size) => '---\n'.repeat(size / 4),
  directives: (size) => '%a\n'.repeat(size / 3),
  'unknown escapes': (size) => `"${'\\q'.repeat(size / 2 - 1)}"`,
  escapes: (size) => `"${'\\n'.repeat(size / 2 - 1)}"`,
  'quotes on many lines': (size) => `"${'a\n'.repeat(size / 2 - 1)}"`,
  'spaces in quotes': (size) => `"a${' '.repeat(size - 4)}\n"`,
  'words on many lines': (size) => 'a\n'.repeat(size / 2),
  'folded text': (size) => `a: >\n${' b\n\n'.repeat((size - 5) / 4)}`,
  'text blocks': (size) => numbered(size, (n) => `${name(n)}: |\n`),
  'open quotes': (size) => '"'.repeat(size),
  'open quotes on lines': (size) => '"\n'.repeat(size / 2),
  'carriage returns': (size) => 'a:\r\n'.repeat(size / 4),
  stars: (size) => '*'.repeat(size),
  'code fences': (size) => '```\n'.repeat(size / 4),
  headings: (size) => '# a\n'.repeat(size / 4),
  'list items': (size) => '- a\n'.repeat(size / 4),
  links: (size) => '[a](b)'.repeat(size / 6),
  'open links': (size) => '[a]('.repeat(size / 4),
  spaces: (size) => `a${' '.repeat(size - 2)}a`,
  'open comments': (size) => '<!--'.repeat(size / 4),
};

const FILES = repositoryFiles();
/** Where a text goes, and what has to stand around it so that it is read as YAML. */
const PLACES: { path: string; around: (text: string) => string }[] = [
  { path: POLICY_PATH, around: (text) => text },
  ...FILES.map((path) => ({ path, around: (text: string) => text })),
  { path: 'AGENTS-CONTRIBUTING.md', around: (text) => `---\n${text}\n---\n` },
];

const world = await World.create();
const repo = world.github.repo(REPO);

/** Everything that a claim does with the policy files, without the request to GitHub. */
async function read(files: Record<string, string>, runs: number): Promise<number> {
  repo.files = { [POLICY_PATH]: policyText(), ...files };
  let best = Number.POSITIVE_INFINITY;
  for (let run = 0; run < runs; run++) {
    const projects = new Projects(world.github, new FakePublicIssues());
    const before = process.cpuUsage();
    await projects.read(REPO);
    best = Math.min(best, cpu(before));
  }
  return best;
}

const [size, shape, place] = process.argv.slice(2);
if (shape && place) {
  const { path, around } = PLACES[Number(place)]!;
  console.log((await read({ [path]: around(SHAPES[shape]!(Number(size))) }, 1)).toFixed(1));
} else {
  // Without this, the first shapes would pay for the start of the program.
  for (const make of Object.values(SHAPES)) await read({ [POLICY_PATH]: make(500) }, 5);
  for (const bytes of size ? [Number(size)] : [1024, 2048, 4096, 16_000]) {
    const found: { shape: string; place: number; ms: number }[] = [];
    const measure = (shape: string, place: number, runs: number) => {
      const { path, around } = PLACES[place]!;
      return read({ [path]: around(SHAPES[shape]!(bytes)) }, runs);
    };
    const slowestFirst = () => found.sort((a, b) => b.ms - a.ms);
    for (const place of PLACES.keys())
      for (const shape of Object.keys(SHAPES))
        found.push({ shape, place, ms: await measure(shape, place, 1) });
    // One run finds the candidates. Only these are worth an exact number.
    slowestFirst().length = 10;
    for (const one of found) one.ms = await measure(one.shape, one.place, 8);
    slowestFirst();
    console.log(`${bytes} bytes`);
    for (const { shape, place, ms } of found.slice(0, 4))
      console.log(`  ${ms.toFixed(1).padStart(7)} ms  ${shape}, in ${PLACES[place]!.path} (${place})`);
    const text = SHAPES[found[0]!.shape]!(bytes);
    const all = Object.fromEntries(PLACES.map(({ path, around }) => [path, around(text)]));
    console.log(
      `  ${(await read(all, 2)).toFixed(1).padStart(7)} ms  the first of these in every file at once`,
    );
  }
}
