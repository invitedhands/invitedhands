import { isTestPath, protectedBy } from './paths.ts';
import { foldName } from './text.ts';

/**
 * Which files of the project a maintainer's command runs or takes its settings from. Nobody can tell that from the
 * text of a shell command for certain, so every file that it names counts, unless the program is known to only look at
 * its files. That way a new tool or an unusual spelling protects too much, never too little.
 */

export interface CommandFiles {
  /** Files by their name. */
  exact: Set<string>;
  /** Names without an ending, or folders with an index: `node tools/x` runs `tools/x.js` or `tools/x/index.js`. */
  script: Set<string>;
  /** Folders of which every file counts. */
  below: Set<string>;
  globs: string[];
  /** Folders and patterns whose files the command runs one by one, as in `for f in checks/*.sh; do sh $f; done`. */
  each: { below: Set<string>; globs: string[] };
  /** After "cd tools" the names are relative to a folder that we do not follow. */
  moves: boolean;
  /** Modules of Python, which can lie below any folder. */
  anywhere: Set<string>;
  /** Where the source of something in `dist/` or `target/` probably lies. It counts only for checks. */
  sources: { script: Set<string>; globs: string[] };
  /** Programs that the command builds. Whether something runs them, `countBuilds` finds out. */
  builds: { outputs: Set<string>; below: Set<string>; globs: string[] }[];
  /** Folders of the project that the command installs, by the name that the program in them probably has. */
  installs: { program: string; folder: string }[];
  /** The programs that the command starts. */
  programs: Set<string>;
  /** All names in the command, except in the part that builds. */
  mentions: Set<string>;
  /** Modules that are loaded before or around the tests. These are no tests, whatever their names say. */
  loaded: { names: Set<string>; globs: string[] };
}

/** Stands in front of the real program, sometimes with options or a number of its own. */
const PREFIX =
  /^(?:!|\{|if|then|else|elif|do|while|until|env|exec|command|builtin|time|timeout|nice|nohup|sudo|xvfb-run|cross-env|npx|bunx|uvx|c8|nyc|\w+=.*)$/;
/** The same with two words, such as `uv run` and `bundle exec`. */
const RUNNER = /^(?:uv|pipx|poetry|pipenv|pdm|hatch|rye|pixi|bundle|npm|pnpm|yarn|bun|deno|mise|rtx)$/;
/** `npx -p typescript tsc` names a package first, and then the program in it. */
const INSTALLS = /^(?:npx|bunx|uvx|uv|npm|pnpm|yarn|bun)$/;
const PACKAGE = /^(?:-p|--(?:package|with|from|python|extra|group))$/;
/** Hands files that it found to the program behind it. */
const HANDS_OVER = /^(?:xargs|parallel|-exec|-execdir|-ok|-okdir)$/;
const SHELL = /^(?:(?:ba|z|da|k)?sh|pwsh|powershell)$/;
const PYTHON = /^(?:python|pypy)[\d.]*$/;
const INTERPRETER =
  /^(?:node|deno|bun|tsx|ts-node(?:-esm)?|jiti|vite-node|babel-node|esno|tsm|ruby|perl|php|lua|Rscript|julia|source|\.)$/;
const CODE = /\.(?:[cm]?[jt]sx?|py|rb|pl|php|lua|r|jl|(?:ba|z|k)?sh|ps1|bat|cmd)$/i;
/** Code that stands in the command itself, as in `node -e "…"`. No path looks like that. */
const CODE_TEXT = /[\s'"();]/;
/** `python -c "import app"` or `node -e "require('./dist/index.js')"`, and nothing else. A tool lies in a folder. */
const ONLY_LOADS =
  /^\s*(?:(?:import\s+[\w, ]+|from\s+\w+\s+import\s+[\w, ]+|require\(['"]\.?\.?\/?(?:(?:src|dist|lib|build)\/)?[\w-]*(?:\.\w+)?['"]\))\s*(?:;\s*|$))+$/;
const NAMES_TOOLS = /\b(?:tools?|scripts?|checks?|lint\w*|ci|dev|hack)\b/i;
/** A pattern for many files. */
const PATTERN = /[*?[{]/;
/** Pages of documentation. Only an interpreter would run one. */
const PAGE = /\.(?:md|markdown|rst|adoc)$/i;

/** Programs that read the files they are given and do not run them. */
const LOOKS = new RegExp(
  `^(?:${[
    'eslint|prettier|biome|oxlint|tslint|standard|xo|stylelint|jshint|vue-tsc|svelte-check|markdownlint\\S*',
    'cspell|codespell|typos|vale|yamllint|actionlint|hadolint|taplo|semgrep|clang-format|clang-tidy|cppcheck',
    'isort|black|ruff|flake8|pylint|mypy|pyright|bandit|pydocstyle|yapf|autopep8|py_compile|compileall',
    'pyflakes|pycodestyle|tabnanny|json\\.tool|luacheck',
    'gofmt|goimports|golangci-lint|staticcheck|rustfmt|ktlint|detekt|swiftlint|swiftformat|shellcheck|shfmt',
    'rubocop|standardrb|phpcs|phpstan|psalm|php-cs-fixer',
    'jq|grep|egrep|fgrep|rg|test|\\[|diff|cmp|wc|echo|printf|ls',
    // These two only list files. What happens to the files stands behind them.
    'for|find',
  ].join('|')})$`,
);
const GIT_LOOKS = /^(?:diff\S*|ls-files|ls-tree|status|grep|log|show|rev-parse|merge-base)$/;
/** These pass on what they read. That matters only when something behind them runs it or takes it for a list. */
const PASSES_ON = /^(?:cat|head|tail|awk|sed|sort|uniq|cut|tr|nl|file|stat|du|sha\d+sum|md5sum)$/;
/** Of these, no option names a file with settings: `test -f README.md`. */
const NO_SETTINGS = /^(?:git|test|\[|cmp|wc|echo|printf|ls|for|find)$/;
/** Programs that run tests. The tests they are given are for contributors to change, all other files are not. */
const TESTS =
  /^(?:jest|vitest|mocha|ava|tap|tape|qunit|uvu|jasmine|pytest|unittest|nose2|behave|rspec|phpunit|pest|playwright|cypress|cucumber(?:-js)?|bats|prove)$/;
/** Programs that make another program out of the files they are given. */
const BUILDS =
  /^(?:gcc|g\+\+|cc|c\+\+|clang(?:\+\+)?|tcc|javac|kotlinc|scalac|rustc|swiftc|ghc|tsc|esbuild|swc|babel)$/;
const BUILD_VERBS: Readonly<Record<string, RegExp>> = {
  go: /^(?:build|install)$/,
  cargo: /^(?:b|build|install)$/,
  dotnet: /^(?:build|publish)$/,
  zig: /^build-(?:exe|obj|lib)$/,
};
/** Programs that install packages, also from a folder: `pip install ./tools/lint`. */
const INSTALLERS = /^(?:pip[\d.]*|pipx|uv|npm|pnpm|yarn|bun|gem|composer)$/;
/** These only show or compare what an inner command wrote. All others run it or take it for a list of files. */
const KEEPS_TO_ITSELF = /^(?:!|if|while|until|test|\[\[?|echo|printf|cmp|wc|diff)$/;
/** The usual words behind `cargo`. Any other can be the name of a program in the project, such as `cargo xtask`. */
const CARGO_VERBS =
  /^(?:about|b|bench|build|c|check|clippy|deny|docs?|fix|fmt|install|make|nextest|package|report|run|r|search|t|test|tree|vendor)$/;

/** Options whose value is a file with settings or code. */
const SETTINGS =
  /^(?:-[cfpr]|--?(?!-?no-)[\w-]*(?:(?<!s)rc|(?:conf|file|project|settings|standard|rule|plugin|tool|preset|bootstrap)[\w-]*))$/i;
/** Those whose value can be a whole folder of settings. */
const FOLDER = /conf|standard|rule|plugin/i;
/** Those whose value is code, often without its ending. */
const LOADS = /^(?:-r|--?(?:require|import|loader|experimental-loader|setup\w*))$/i;
/** The same options anywhere in a command, also in `NODE_OPTIONS`, and `--test-reporter`. */
const PRELOADS =
  /(?<![\w-])(?:-r|--(?:require|import|loader|experimental-loader|test-reporter|test-global-setup|setup\w*))(?:[\s=]+|(?=\.{0,2}\/))["']?([^\s"'`;&|()]+)/gi;
/** Options in front of `exec` that say in which folder or package it happens, with the value in the next word. */
const PLACE = /^(?:-C|-F|--(?:dir|filter|prefix|cwd))$/;
const GLUED_PLACE = /^(?:-[CF].|--(?:dir|filter|prefix|cwd)=)/;
/** After one of these the names are relative to another folder. */
const MOVES =
  /(?:^|[\s;&|("'`])(?:cd|pushd)\s|\s(?:-C(?![\d-])|--(?:directory|dir|cwd|chdir|prefix|working-directory|filter)(?![\w-]))|\bpnpm\b[^;&|\n]*\s-F/;
/** For these programs the letter means something else, such as "check" or "package". */
const OTHER_MEANING =
  /^(?:(?:prettier|isort|node|perl|ruby|black|g?cc|[gc]\+\+|clang(?:\+\+)?|tcc) -c|mypy (?:-[mp]|--module|--package))$/;
/** Letters that stand for a file with settings only here. */
const OWN_LETTERS = /^(?:codespell -[Ix]|bandit -b|phpstan -a)$/;
/** Of a program that runs tests: the value of such an option decides what it says, also when it lies among the tests. */
const DECIDES =
  /report|runner|setup|teardown|format|exec|environment|transform|resolver|require|import|load|plugin/i;
/**
 * Options without a value, and those whose value names what is checked or written. The value of every other option
 * counts, because nobody knows all options of all programs.
 */
const NO_FILE_OF_ITS_OWN = new RegExp(
  `^--?(?:${[
    '(?:no|non|allow|show|only|pass|with|max|skip|report-un|list|name|external|quiet|dry|fail|error|install)-\\S+',
    '\\S+-only|statistics|count|preview|relative|dot|werror',
    'test|fix(?:-\\S+)?|check(?:-\\S+)?|diff|strict|write|quiet|verbose|silent|frail|exit(?:-\\S+)?|noemit|cached?',
    'colou?rs?|coverage|bail|ci|staged|recursive|all|debug|force|json|summary|watch|parallel|bundle|minify|version',
    '(?:extend-)?(?:ex|in)clude|ignore-pattern|ignore-missing-imports|ext|glob|input|src|source|stdin\\S*|paths?',
    'o|d|out\\S*',
  ].join('|')})$`,
  'i',
);

type Use = 'looks' | 'tests' | 'builds' | 'runs';

function useOf(name: string, rest: readonly string[]): Use {
  const [first = ''] = rest;
  if (TESTS.test(name)) return 'tests';
  if (BUILDS.test(name)) return rest.includes('--noEmit') ? 'looks' : 'builds';
  if (LOOKS.test(name)) return 'looks';
  // A project can name its command "constructor", which every object of JavaScript answers to.
  if (Object.hasOwn(BUILD_VERBS, name) && BUILD_VERBS[name]!.test(first)) return 'builds';
  // Behind the script an option belongs to the script.
  const script = rest.findIndex((word, index) => !word.startsWith('-') && !rest[index - 1]?.startsWith('-'));
  if (/^(?:node|tsx)$/.test(name) && (script < 0 ? rest : rest.slice(0, script)).includes('--test'))
    return 'tests';
  const word = rest.findIndex((entry) => !entry.startsWith('-'));
  const leading = word < 0 ? rest : rest.slice(0, word);
  const onlyReads =
    (name === 'node' && leading.some((option) => option === '--check' || option === '-c')) ||
    (name === 'php' && leading.includes('-l')) ||
    (name === 'perl' && leading.includes('-c')) ||
    (name === 'ruby' && leading.some((option) => /^-(?:w?c|cw)$/.test(option))) ||
    (SHELL.test(name) && leading.includes('-n')) ||
    (name === 'deno' && /^(?:check|lint|fmt)$/.test(first)) ||
    (name === 'go' && /^(?:vet|fmt|test|list)$/.test(first)) ||
    (name === 'zig' && /^(?:test|fmt|ast-check)$/.test(first)) ||
    (name === 'git' && GIT_LOOKS.test(first));
  if (onlyReads) return 'looks';
  return /^(?:deno|bun)$/.test(name) && first === 'test' ? 'tests' : 'runs';
}

/**
 * Takes out what stands in $(…), <(…) or in backticks, the first also between double quotes: these are commands of their own. In
 * their place stays the name of a variable, because that is what the outer command sees of them.
 */
function takeInner(run: string): { outer: string; inner: string[] } {
  const inner: string[] = [];
  let outer = '';
  let quoted = false;
  for (let at = 0; at < run.length; ) {
    const letter = run[at]!;
    const sign = letter === '$' || (letter === '<' && !quoted);
    const opens = letter === '`' ? 1 : sign && run[at + 1] === '(' ? 2 : 0;
    // Nothing between single quotes is a command, unless these stand between double quotes.
    const end =
      opens > 0
        ? endOfInner(run, at + opens, letter)
        : letter === "'" && !quoted
          ? run.indexOf("'", at + 1)
          : -1;
    if (opens > 0) {
      inner.push(run.slice(at + opens, end));
      outer += '$_';
      at = end + 1;
    } else if (end > at) {
      outer += run.slice(at, end + 1);
      at = end + 1;
    } else {
      if (letter === '"') quoted = !quoted;
      outer += letter;
      at++;
    }
  }
  return { outer, inner };
}

/** Where a command that began here ends. One that never ends reaches to the end of the text. */
function endOfInner(run: string, from: number, sign: string): number {
  let depth = 1;
  for (let at = from; at < run.length; at++) {
    if (sign === '`') {
      if (run[at] === '`') return at;
    } else if (run[at] === '(') depth++;
    else if (run[at] === ')' && --depth === 0) return at;
  }
  return run.length;
}

/** Programs that we know, except those whose name can also be a script of the project: `yarn test`. */
const isKnown = (name: string): boolean =>
  !NO_SETTINGS.test(name) &&
  [INTERPRETER, PYTHON, LOOKS, TESTS, BUILDS].some((programs) => programs.test(name));
/** `pnpm exec eslint` is the same as `pnpm eslint`. */
const skipRunner = (second: string): number =>
  /^(?:run|exec|x|dlx)$/.test(second) ? 2 : isKnown(baseName(second)) ? 1 : 0;

/** The words of a command, without quotes, in groups that stand between `;`, `|`, `&&` and the like. */
function groupsOf(run: string): string[][] {
  const groups: string[][] = [[]];
  for (const [word] of run.matchAll(/[;&|()`\n]+|(?:"[^"]*"|'[^']*'|[^\s"'`;&|()])+/g)) {
    if (/^[;&|()`\n]/.test(word)) groups.push([]);
    else if (HANDS_OVER.test(word)) groups.push([word]);
    else groups.at(-1)!.push(word.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'));
  }
  return groups.filter((words) => words.length > 0);
}

/** `python -m tools.check` runs a module, which is a program of its own. Behind a script, "-m" belongs to that. */
function asModule(words: readonly string[]): string[] | null {
  for (let at = 1; at < words.length; at++) {
    const word = words[at]!;
    if (word.startsWith('-m'))
      return word === '-m' ? words.slice(at + 1) : [word.slice(2), ...words.slice(at + 1)];
    if (/^(?:-[WX]|--(?:source|rcfile|include|omit))$/.test(word)) at++;
    else if (!word.startsWith('-')) return null;
  }
  return null;
}

/** Modules that come with Python or are installed. A file of the project with such a name is something else. */
const COMMON_MODULE =
  /^(?:build|pip|venv|http|json|doctest|unittest|pytest|coverage|sphinx|mkdocs|twine|mypy|black|ruff|isort|flake8|pylint|compileall|py_compile)\b/;
const asFile = (module: string): string => module.replaceAll('.', '/');
/** `tools.check`, the name of a module in Python. It can as well be the name of a file. */
const MODULE = /^\w+(?:\.\w+)+$/;

/** What a program that is no interpreter gets is hardly ever run: pages, and patterns for anything that is no code. */
const isOnlyRead = (word: string): boolean => PAGE.test(word) || (PATTERN.test(word) && !CODE.test(word));

/** The options with their values, which stand behind a "=" or are the next word. */
function* optionsOf(rest: readonly string[]): Generator<{ option: string; value: string; glued: boolean }> {
  for (const [index, word] of rest.entries()) {
    if (!/^--?[a-z]/i.test(word)) continue;
    const [option = '', own] = word.split(/=(.*)/s);
    yield { option, value: own ?? rest[index + 1] ?? '', glued: own !== undefined };
  }
}

class Reader {
  readonly files: CommandFiles;
  /** Whether some program takes its list of files from another one, or Python looks in other folders. */
  readonly #lists: boolean;
  readonly #paths: boolean;
  /** Whether what is read right now stands in $(…) and goes to a program that does something with it. */
  #handedOn = false;

  constructor(run: string) {
    this.files = {
      exact: new Set(),
      script: new Set(),
      below: new Set(),
      globs: [],
      each: { below: new Set(), globs: [] },
      moves: MOVES.test(run),
      anywhere: new Set(),
      sources: { script: new Set(), globs: [] },
      builds: [],
      installs: [],
      programs: new Set(),
      mentions: new Set(),
      loaded: { names: new Set(), globs: [] },
    };
    for (const [, value = ''] of run.matchAll(PRELOADS))
      this.name(value, this.files.loaded.names, this.files.loaded.globs);
    this.#lists = /\b(?:xargs|parallel|while)\b/.test(run);
    this.#paths = /\bPYTHONPATH\b|\bsys\.path\b/.test(run);
    this.read(run, 0);
  }

  /** Brings a word into the form of a path in the project, and puts it on a list. */
  private name(word: string, list: Set<string>, globs: string[]): void {
    let path = word
      .replace(/^\d*[<>]+/, '')
      .replace(/^@/, '')
      .replaceAll('\\', '');
    const varies = /[$*?[{]/.test(path);
    if (varies)
      path = path
        .replace(/^\$(?:\{[^}]*\}|\w+)(?=\/)/, '**')
        .replace(/\$\w+|\$?\{(?:[^}]{0,300}\}|[^}]{300})|\[(?:[^\]]{0,300}\]|[^\]]{300})/g, '*');
    const absolute = /^[/~]/.test(path);
    const segments: string[] = [];
    for (const segment of path.split('/')) {
      if (segment === '..') segments.pop();
      else if (segment !== '' && segment !== '.' && segment !== '~') segments.push(segment);
    }
    if (segments.length === 0) return;
    if (varies) {
      // A pattern without any letter stands for everything, so it says nothing.
      const glob = segments.join('/').replace(/\*{3,}/g, '**');
      if (/[^*?/.]/.test(path) && !globs.includes(glob)) globs.push(glob);
      return;
    }
    // Where the project lies on that computer is not known, so every ending of an absolute path counts.
    for (let from = 0; from < (absolute ? segments.length : 1); from++)
      list.add(foldName(segments.slice(from).join('/')));
  }

  private exact(word: string): void {
    const { exact, globs } = this.files;
    // A name can contain a space.
    if (/\s/.test(word) && CODE.test(word)) this.name(word, exact, globs);
    for (const piece of word.split(/[\s=:,;|&()]+/)) if (piece !== '') this.name(piece, exact, globs);
    // Such as "-r./setup.js".
    if (/^-[a-z][./\w]/i.test(word) && !word.startsWith('--')) this.name(word.slice(2), exact, globs);
  }

  private script(word: string): void {
    this.name(word, this.files.script, this.files.globs);
    this.exact(word);
  }

  private folder(word: string): void {
    this.name(word, this.files.below, this.files.globs);
  }

  /** Whatever this code loads counts, and so does every word in it that looks like a path or a module. */
  private code(text: string): void {
    // Whether the product can be loaded at all is a common check, and the product is for contributors to change.
    if (ONLY_LOADS.test(text) && !NAMES_TOOLS.test(text)) return;
    const loads =
      /\b(?:from|import|require(?:_relative)?|load|source|use)\b[\s'"(]*([\w./-]+)(?:\s+import\b)?/g;
    for (const [, name] of text.matchAll(loads)) {
      this.script(name!);
      if (this.#paths) this.files.anywhere.add(foldName(asFile(name!)));
    }
    for (const [, from = '', parts = ''] of text.matchAll(/\bfrom\s+([\w.]+)\s+import\s+([\w, ]+)/g))
      for (const part of parts.split(',')) this.script(`${asFile(from)}/${part.trim()}`);
    if (CODE.test(text)) this.name(text, this.files.exact, this.files.globs);
    for (const [piece] of text.matchAll(/[\w./@-]+/g)) {
      if (/[/.]\w/.test(piece)) this.script(piece);
      if (MODULE.test(piece)) this.script(asFile(piece));
    }
  }

  /** Returns whether some program gets its files from another one or from a loop. */
  private read(run: string, depth: number): boolean {
    const { outer, inner } = takeInner(run);
    const groups = groupsOf(outer);
    let runsEach = false;
    const handedOn = this.#handedOn;
    this.#handedOn = groups.some(
      (words) => words.join(' ').includes('$_') && !KEEPS_TO_ITSELF.test(words[0]!),
    );
    for (const text of depth < 3 ? inner : []) if (this.read(text, depth + 1)) runsEach = true;
    this.#handedOn = handedOn;
    for (const group of groups) if (this.readGroup(group, depth)) runsEach = true;
    if (!runsEach) return false;
    // All that is named anywhere here may be what it runs.
    const { each } = this.files;
    for (const word of [...groups, ...inner.flatMap(groupsOf)].flat()) {
      if (word.startsWith('-')) continue;
      this.name(word, each.below, each.globs);
    }
    return true;
  }

  /** Takes away what stands in front of the program. */
  private programOf(group: readonly string[]): string[] {
    const words = [...group];
    if (HANDS_OVER.test(words[0]!)) {
      words.shift();
      while (words[0] !== undefined && /^(?:-|\d+$|\{\}$)/.test(words[0]) && words.length > 1) words.shift();
    }
    for (;;) {
      this.skipPlace(words);
      const [first = '', second = ''] = words;
      const skip = PREFIX.test(first) ? 1 : RUNNER.test(first) ? skipRunner(second) : 0;
      if (skip === 0) return words;
      // An option in front of the program can name a file, too.
      for (const word of words.splice(0, skip)) this.exact(word);
      while (words[0] !== undefined && /^(?:-|\d+[smh]?$)/.test(words[0])) {
        const option = words.shift()!;
        this.exact(option);
        if (first === 'env' && /^(?:-C|--chdir)$/.test(option)) this.exact(words.shift() ?? '');
        if (!INSTALLS.test(first) || !PACKAGE.test(option)) continue;
        const from = words.shift() ?? '';
        if (from.includes('/')) this.folder(from);
      }
      // The values of their options stand between "nyc" and the program: nyc --reporter text mocha.
      const program = /^(?:c8|nyc)$/.test(first) ? words.findIndex((word) => isKnown(baseName(word))) : 0;
      for (const word of words.splice(0, Math.max(0, program))) this.exact(word);
    }
  }

  /** `pnpm --dir tools exec node x` runs the same as `pnpm exec node x`, only somewhere else. */
  private skipPlace(words: string[]): void {
    if (!RUNNER.test(words[0] ?? '')) return;
    let end = 1;
    while (PLACE.test(words[end] ?? '') || GLUED_PLACE.test(words[end] ?? ''))
      end += PLACE.test(words[end]!) ? 2 : 1;
    if (skipRunner(words[end] ?? '') === 0) return;
    for (const word of words.splice(1, end - 1)) this.exact(word);
  }

  /** Follows `python -m …` to the module. `coverage run` takes the place of Python, also as a module. */
  private moduleOf(words: string[]): { words: string[]; module: boolean } {
    let [left, module] = [words, false];
    for (let step = 0; step < 3; step++) {
      if (/^coverage3?$/.test(baseName(left[0])) && left[1] === 'run') {
        left = ['python', ...left.slice(2)];
        module = false;
      }
      // An installed program that is named by its file: "php vendor/bin/phpcs". Nobody may change that folder.
      if (INTERPRETER.test(baseName(left[0])) && /(?:^|\/)(?:node_modules|vendor)\//.test(left[1] ?? '')) {
        left = [stemOf(left[1]!), ...left.slice(2)];
        continue;
      }
      const next = PYTHON.test(baseName(left[0])) ? asModule(left) : null;
      if (!next?.length) break;
      this.script(asFile(next[0]!));
      if (!COMMON_MODULE.test(next[0]!)) this.files.anywhere.add(foldName(asFile(next[0]!)));
      left = next;
      module = true;
    }
    return { words: left, module };
  }

  /** Returns whether the program runs files that this group does not name. */
  private readGroup(group: readonly string[], depth: number): boolean {
    const { words, module } = this.moduleOf(this.programOf(group));
    const [program = '', ...rest] = words;
    if (program === '') return HANDS_OVER.test(group[0]!);
    const name = baseName(program);
    const use = useOf(name, rest);
    this.files.programs.add(plainName(name));
    if (INSTALLERS.test(name)) this.readInstall(rest);
    // The text after "sh -c" is a command of its own. Two levels are more than anybody needs.
    const text = SHELL.test(name) && depth < 2 ? rest.findIndex((word) => /^-[a-z]*c$/.test(word)) + 1 : 0;
    const inner = text > 0 && this.read(rest.splice(text, 1)[0] ?? '', depth + 1);
    if (program.includes('/') || use === 'runs') this.exact(program);
    if (!NO_SETTINGS.test(name)) this.readOptions(name, rest, use);
    if (use === 'builds') {
      this.readBuild(name, rest);
      return false;
    }
    for (const word of words) this.mention(word);
    if (use === 'looks') return false;
    if (use === 'tests') {
      const isTest = (word: string): boolean => isTestPath(word) || word.endsWith('.feature');
      for (const word of rest) if (!word.startsWith('-') && !isTest(word)) this.exact(word);
      return false;
    }
    this.readProject(name, rest);
    const operands = rest.filter((word) => !word.startsWith('-'));
    const interprets = SHELL.test(name) || INTERPRETER.test(name) || PYTHON.test(name);
    if (interprets) {
      for (const word of rest) if (CODE_TEXT.test(word)) this.code(word);
      this.readScript(rest);
    } else if (!PASSES_ON.test(name) || this.#lists || this.#handedOn) {
      for (const word of rest) if (module || !isOnlyRead(word)) this.exact(word);
    }
    if (/\$|^\{\}$/.test(program) || name === 'run-parts') return true;
    if (!interprets && !module) return false;
    const varies = (word: string): boolean => word === '{}' || /^\$\{?\w+\}?$/.test(word);
    return inner || operands.some(varies) || rest.every((word) => /^-(?:[abd-z]*)$/.test(word));
  }

  /**
   * What follows the script are its own arguments, often the files that it checks. Some options in front of it take a
   * value and nobody knows them all, so a file right behind an option counts and is not yet taken for the script.
   */
  private readScript(words: readonly string[]): void {
    for (const [index, word] of words.entries()) {
      if (CODE_TEXT.test(word)) continue;
      if (word.startsWith('-')) this.exact(word);
      else this.script(word);
      if (CODE.test(word) && !word.startsWith('-') && !words[index - 1]?.startsWith('-')) return;
    }
  }

  private readOptions(name: string, rest: readonly string[], use: Use): void {
    for (const { option, value, glued } of optionsOf(rest)) {
      if (OTHER_MEANING.test(`${name} ${option}`)) continue;
      if (LOADS.test(option) && (option !== '-r' || use !== 'looks' || name === 'rubocop')) {
        this.script(value);
        continue;
      }
      const settings = SETTINGS.test(option) || OWN_LETTERS.test(`${name} ${option}`);
      if (!settings && !this.mayDecide(name, option, value, glued, use)) continue;
      for (const piece of value.split(',')) {
        this.exact(piece);
        if (MODULE.test(piece)) this.script(asFile(piece));
        // A plugin in Python is named like a module.
        if (/plugin/i.test(option)) this.script(piece);
        if (/plugin/i.test(option) && this.#paths) this.files.anywhere.add(foldName(asFile(piece)));
      }
      if (
        option.startsWith('--')
          ? settings && FOLDER.test(option)
          : /\/|conf|rule/i.test(value) && use !== 'runs'
      )
        if (/^(?:--|-[cf]$)/.test(option)) this.folder(value);
    }
  }

  /** Whether the value of an option that we do not know can decide what this program says. */
  private mayDecide(name: string, option: string, value: string, glued: boolean, use: Use): boolean {
    if (use === 'runs' || /grep$|^(?:rg|diff)$/.test(name) || NO_FILE_OF_ITS_OWN.test(option)) return false;
    // Settings are one file. A pattern behind an option that we do not know names what is checked.
    if (PATTERN.test(value)) return false;
    if (use === 'tests') return DECIDES.test(option) || (glued && !isTestPath(value));
    return glued || option.startsWith('--');
  }

  /** `cargo run -p tools` and the like build a program from a whole folder and run it at once. */
  private readProject(name: string, rest: readonly string[]): void {
    const end = rest.indexOf('--');
    const own = (end < 0 ? rest : rest.slice(0, end)).filter((word) => !word.startsWith('+'));
    const [verb = '', ...more] = own;
    if (name === 'cargo') {
      const packages = CARGO_VERBS.test(verb) || verb.startsWith('-') ? [] : [verb];
      const runs = /^r(?:un)?$/.test(verb);
      if (runs && more.length === 0) this.script('src/main');
      for (const { option, value } of runs ? optionsOf(more) : []) {
        if (/^(?:-p|--package)$/.test(option)) packages.push(value);
        else if (option === '--manifest-path') this.folder(folderOf(value));
        else if (option === '--bin' || option === '--example')
          for (const end of ['', '/main'])
            this.script(`${option === '--bin' ? 'src/bin' : 'examples'}/${value}${end}`);
      }
      // A package can lie in any folder. By custom, that has the name of the package.
      for (const word of packages) this.files.globs.push(`**/${word}/**`);
    } else if (name === 'dotnet' && verb === 'run') {
      for (const { option, value } of optionsOf(more))
        if (/^(?:-p|--project)$/.test(option)) this.folder(/proj$/.test(value) ? folderOf(value) : value);
    } else if (name === 'swift' && verb === 'run') {
      const product = more.find((word) => !word.startsWith('-'));
      if (product !== undefined) this.folder(`Sources/${product}`);
    } else if (name === 'go' && verb === 'run') {
      for (const word of more) if (!word.startsWith('-')) this.script(word);
    } else if (/^inv(?:oke)?$/.test(name)) this.folder('tasks');
  }

  private readInstall(words: readonly string[]): void {
    // As in "uv pip install" and "uv tool install".
    const rest = /^(?:pip|tool)$/.test(words[0] ?? '') ? words.slice(1) : words;
    if (!/^(?:install|i|add|link|require)$/.test(rest.find((word) => !word.startsWith('-')) ?? '')) return;
    for (const word of rest) {
      const folder = /^(?:file:|link:)?(\.{0,2}\/?[\w.-]+(?:\/[\w.-]+)*)\/?(?:\[[\w,-]*\])?$/.exec(word)?.[1];
      if (folder?.includes('/')) this.files.installs.push({ program: plainName(lastOf(folder)), folder });
    }
  }

  private readBuild(name: string, rest: readonly string[]): void {
    const build: CommandFiles['builds'][number] = { outputs: new Set(), below: new Set(), globs: [] };
    const targets = new Set<string>();
    for (const { option, value, glued } of optionsOf(rest)) {
      if (!/^(?:-[od]|--?out\S*)$/i.test(option)) continue;
      build.outputs.add(lastOf(value));
      if (!glued) targets.add(value);
    }
    const inputs = rest
      .slice(name in BUILD_VERBS ? 1 : 0)
      .filter((word) => !word.startsWith('-') && !targets.has(word));
    for (const word of inputs) {
      this.name(word.replace(/\/?\.{3}$/, ''), build.below, build.globs);
      if (name === 'cargo' && /^[\w-]+$/.test(word)) build.globs.push(`**/${word}/**`);
    }
    // Without a name for the result it is called like what it was made of. TypeScript is looked up by its name.
    if (build.outputs.size === 0 && !/^(?:tsc|esbuild|swc|babel)$/.test(name))
      for (const word of ['a.out', ...inputs]) build.outputs.add(stemOf(lastOf(word)));
    this.files.builds.push(build);
  }

  private mention(word: string): void {
    if (CODE_TEXT.test(word)) return;
    const { script, globs } = this.files.sources;
    const [, before = '', result] =
      /^(?:\.\/)?((?:[^/]+\/)*)(?:dist|build|out|lib)\/(.+)\.[cm]?js$/.exec(word) ?? [];
    if (result) for (const folder of ['', 'src/']) script.add(foldName(before + folder + result));
    const crate = /(?:^|\/)target\/(?:debug|release)\/([\w-]+)$/.exec(word)?.[1];
    if (crate) globs.push(`**/${crate}/**`, `**/src/bin/${crate}.rs`, `**/src/bin/${crate}/**`);
    for (const piece of word.split(/[=:,/\\]+/)) {
      const name = foldName(piece);
      this.files.mentions.add(name).add(stemOf(name));
    }
  }
}

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const lastOf = (path: string): string =>
  foldName(
    path
      .replace(/(?<!\/)\/+$/, '')
      .split('/')
      .at(-1)!,
  );
const stemOf = (name: string): string => name.replace(/(?<=.)\.\w+$/, '');

/** Packages and the programs in them are often called the same, except for the sign between two words. */
const plainName = (name: string): string => foldName(name).replace(/[-_.]/g, '');

/** The program without its folder and version: `./node_modules/.bin/eslint@9` is `eslint`. */
const baseName = (program = ''): string =>
  program.slice(program.lastIndexOf('/') + 1).replace(/(?<=.)@.*$/, '');

/**
 * What one of the commands builds counts as soon as a check runs the result. Tests are different: most of them build
 * the product, which contributors are supposed to change.
 */
export function countBuilds(commands: readonly CommandFiles[], checks: readonly CommandFiles[]): void {
  for (const { builds, installs, below, globs } of commands) {
    for (const { program, folder } of installs)
      if (checks.some(({ programs }) => programs.has(program)))
        below.add(foldName(folder.replace(/^(?:\.{0,2}\/)+/, '')));
    for (const build of builds) {
      if (![...build.outputs].some((output) => checks.some(({ mentions }) => mentions.has(output)))) continue;
      for (const folder of build.below) below.add(folder);
      globs.push(...build.globs);
    }
  }
}

export const filesOf = (run: string): CommandFiles => new Reader(run).files;

/**
 * How a command uses this file: it names it, it runs it as one of many, or not at all. The path is looked up in the
 * lists, not compared with each entry, because this happens for every file of every change.
 */
export function useOfFile(files: CommandFiles, path: string): 'named' | 'one of many' | 'made of it' | null {
  const { exact, script, below, globs, each, moves, anywhere, sources } = files;
  const segments = foldName(path).split('/');
  const ends = moves ? segments.map((_, from) => segments.slice(from)) : [segments];
  const folders = (parts: readonly string[]): string[] =>
    parts.map((_, index) => parts.slice(0, index + 1).join('/'));
  for (const parts of ends) {
    const own = parts.join('/');
    if (exact.has(own) || script.has(own)) return 'named';
    // The command names what was made of this file.
    if (/\.[cm]?tsx?$/.test(own) && exact.has(own.replace(/tsx?$/, 'js'))) return 'named';
    if (scriptNames(parts).some((name) => script.has(name))) return 'named';
    if (below.size > 0 && folders(parts).some((folder) => below.has(folder))) return 'named';
  }
  if (globs.length > 0 && protectedBy(globs, path) !== null) return 'named';
  if (
    anywhere.size > 0 &&
    segments.some((_, from) => scriptNames(segments.slice(from)).some((name) => anywhere.has(name)))
  )
    return 'named';
  const many =
    (each.below.size > 0 && ends.some((parts) => folders(parts).some((folder) => each.below.has(folder)))) ||
    (each.globs.length > 0 && protectedBy(each.globs, path) !== null);
  if (many) return 'one of many';
  const made =
    (sources.script.size > 0 &&
      ends.some((parts) => scriptNames(parts).some((name) => sources.script.has(name)))) ||
    (sources.globs.length > 0 && protectedBy(sources.globs, path) !== null);
  return made ? 'made of it' : null;
}

/** Whether the command loads this file as a module of its own, and not as one of its tests. */
export function loadsFile({ loaded, moves }: CommandFiles, path: string): boolean {
  const segments = foldName(path).split('/');
  const ends = moves ? segments.map((_, from) => segments.slice(from)) : [segments];
  return (
    ends.some((parts) => [parts.join('/'), ...scriptNames(parts)].some((name) => loaded.names.has(name))) ||
    (loaded.globs.length > 0 && protectedBy(loaded.globs, path) !== null)
  );
}

/** The names under which a script or its folder can be started: `tools/x` for `tools/x.js` and `tools/x/index.js`. */
function scriptNames(parts: readonly string[]): string[] {
  const last = parts.at(-1)!;
  const folder = parts.slice(0, -1);
  const names: string[] = [];
  const stem = last.replace(/\.[a-z0-9]+$/, '');
  if (stem !== last && stem !== '') names.push([...folder, stem].join('/'));
  if (folder.length > 0 && (/^(?:index|__main__|__init__)$/.test(stem) || last.endsWith('.go')))
    names.push(folder.join('/'));
  return names;
}
