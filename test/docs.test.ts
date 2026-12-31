import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { PRODUCT } from '@invitedhands/protocol';
import { parseCommandLine } from '../packages/companion/src/command.ts';
import { doCommands } from '../packages/companion/src/commands/do.ts';
import { WATCHING } from '../packages/companion/src/commands/watch.ts';
import { COMMANDS } from '../packages/companion/src/main.ts';

/**
 * Whether the documents still agree with the program: commands, links and headings, and the names of files and functions.
 * Reads files only. Links to other websites are opened by hand before a release.
 */

const TEXTS = ['**/*.md', '**/*.yml', '**/*.html'];
const pages = globSync(
  [
    '*.md',
    ...TEXTS.map((name) => `docs/${name}`),
    ...TEXTS.map((name) => `.github/${name}`),
    ...TEXTS.map((name) => `packages/{action,companion,board,keeper,plugins,web}/${name}`),
    'packages/README.md',
    'recipes/**/README.md',
  ],
  { exclude: (path) => /^(?:node_modules|test|dist)$/.test(posix.basename(path.replaceAll('\\', '/'))) },
)
  .map((path) => path.replaceAll('\\', '/'))
  .sort();
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const withoutCode = (text: string): string =>
  text.replace(/^ *```[\s\S]*?^ *```/gm, '').replace(/`[^`\n]*`/g, '');

/** Collects everything that is wrong, so that one run shows all of it. */
function findWrong(look: (text: string, page: string) => string[]): string[] {
  return pages.flatMap((page) => look(read(page), page).map((what) => `${page}: ${what}`));
}

const PROGRAM = `(?:${PRODUCT.bin}|node packages/companion/src/cli\\.ts)`;
const IN_BLOCK = new RegExp(`^ *(?:[\\w-]+\\$ )?${PROGRAM} (.+)$`, 'gm');
const IN_LINE = new RegExp(
  `(?:\`|<code>)${PROGRAM} ([^\`<]*(?:<[^/\`>][^\`>]*>[^\`<]*)*)(?:\`|</code>)`,
  'g',
);

/** Every command that a reader could copy, with the placeholders filled in. */
const commandsIn = (text: string): string[] =>
  [...text.matchAll(IN_BLOCK), ...text.matchAll(IN_LINE)].map(([, command]) =>
    command!
      .replace(/<(?:pull request )?link>/g, 'https://github.com/owner/name/pull/1')
      .replace(/<[^>]+>/g, 'owner/name')
      .replace(/ \.\.\.$/, '')
      .trim(),
  );

test('every command in the documents exists and is complete', () => {
  let count = 0;
  const wrong = findWrong((text) =>
    commandsIn(text).flatMap((command) => {
      count++;
      try {
        // `do` is described before it is switched on, and the guide says so.
        return parseCommandLine(command.split(/\s+/), [...COMMANDS, ...doCommands, ...WATCHING.commands])
          .kind === 'run'
          ? []
          : [command];
      } catch (error) {
        return [`${command}: ${(error as Error).message}`];
      }
    }),
  );
  assert.deepEqual(wrong, []);
  assert.ok(count >= 60, `only ${count} commands were found`);
});

test('every npm script in the documents exists', () => {
  const scriptsOf = (folder: string): string[] =>
    Object.keys(JSON.parse(readFileSync(posix.join(folder, 'package.json'), 'utf8')).scripts ?? {});
  const wrong = findWrong((text) =>
    [...text.matchAll(/\bnpm (?:run )?(test|(?<=run )[\w:-]+)(?: -w ([\w/-]+))?/g)]
      .filter(([, script, folder]) => !scriptsOf(folder ?? '.').includes(script!))
      // The name of a kind of tests in a policy, and an example of what somebody else's project may have.
      .filter(([all]) => all !== 'npm test' && all !== 'npm run lint')
      .map(([all]) => all),
  );
  assert.deepEqual(wrong, []);
});

/** The names that GitHub gives to the headings of a page. */
function headingsOf(page: string): Set<string> {
  const names = new Set<string>();
  for (const [, title] of read(page)
    .replace(/^ *```[\s\S]*?^ *```/gm, '')
    .matchAll(/^#{1,6} +(.+?)[ #]*$/gm)) {
    const name = title!
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    let copy = 0;
    let unique = name;
    while (names.has(unique)) unique = `${name}-${++copy}`;
    names.add(unique);
  }
  return names;
}

test('every link inside the project leads to a file and a heading that exist', () => {
  let count = 0;
  const wrong = findWrong((text, page) =>
    [...withoutCode(text).matchAll(/\]\(<?([^)\s>]+)|\b(?:href|src|srcset)="([^"]+)"/g)].flatMap(
      ([, inText, inTag]) => {
        const link = (inText ?? inTag)!;
        if (/^[a-z]+:/.test(link)) return [];
        count++;
        const [file = '', heading] = decodeURIComponent(link).split('#');
        const target = file === '' ? page : posix.join(posix.dirname(page), file);
        if (!existsSync(target)) return [`${link} does not exist`];
        return heading && target.endsWith('.md') && !headingsOf(target).has(heading)
          ? [`${link}: there is no such heading`]
          : [];
      },
    ),
  );
  assert.deepEqual(wrong, []);
  assert.ok(count >= 100, `only ${count} links were found`);
});

/** Plans may leave out `packages/`. Other projects have folders called `docs` as well. */
const OUR_FILE =
  /^(?:packages\/|test\/adversarial\/|recipes\/|(?:protocol|github|interop|board|companion)\/src\/|docs\/(?:adr|guides|interop|launch|operations|protocol|research|security)\/)[\w./-]+$/;
const whereIs = (path: string): string | undefined => [path, `packages/${path}`].find((at) => existsSync(at));

test('every file and function that a document names is where it says', () => {
  const wrong = findWrong((text) =>
    text
      .split('\n')
      // An issue can ask for a file that nobody has written yet.
      .filter((line) => !/\bnew (?:page|test file)\b/.test(line))
      .flatMap((line) => [
        ...[...line.matchAll(/`([^`]+)`/g)]
          .map(([, path]) => path!)
          .filter((path) => OUR_FILE.test(path) && !whereIs(path)),
        ...[...line.matchAll(/`(\w+)\(\)`(?: and `(\w+)\(\)`)? (?:in|from) `([^`]+\.ts)`/g)].flatMap(
          ([, one, two, path]) =>
            [one, two]
              .filter((name) => name !== undefined && whereIs(path!))
              .filter((name) => !new RegExp(`\\b(?:function|const) ${name}\\b`).test(read(whereIs(path!)!)))
              .map((name) => `${name}() is not in ${path}`),
        ),
      ]),
  );
  assert.deepEqual(wrong, []);
});

test('the map of the code names every package and every folder of the program', () => {
  const map = read('packages/README.md');
  const folders = [...globSync('packages/*/'), ...globSync('packages/companion/src/*/')].map((path) =>
    posix.basename(path.replaceAll('\\', '/')),
  );
  assert.ok(folders.length > 20);
  assert.deepEqual(
    folders.filter((name) => !map.includes(`\`${name}\``)),
    [],
  );
});

test('the examples in TypeScript import only what exists', async () => {
  const imports = pages.flatMap((page) =>
    [...read(page).matchAll(/^import \{([^}]+)\} from '(@[\w-]+\/[\w/-]+)';$/gm)].map(([, names, from]) => ({
      ...{ page, from: from! },
      names: names!
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    })),
  );
  assert.ok(imports.length >= 3, `only ${imports.length} imports were found`);
  for (const { page, from, names } of imports) {
    const module: Record<string, unknown> = await import(from);
    for (const name of names) assert.ok(name in module, `${page}: ${from} has no ${name}`);
  }
});

test('the page about privacy says for every command what it sends', () => {
  const table = read('docs/guides/privacy.md')
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|')[1]!)
    .join();
  const missing = COMMANDS.map(({ name }) => name).filter((name) => !table.includes(`\`${name}`));
  assert.deepEqual(missing, []);
});
