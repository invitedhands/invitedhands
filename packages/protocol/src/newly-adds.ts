/** Which packages a change adds, read from lines alone: the section of the file that they belong to is not in a change. */

export interface Added {
  does: 'adds_dependency' | 'starts_program';
  /** The same package in another version is no new one, but the same name from another place is. */
  key: string;
  index: number;
}

const PAIR = /"((?:[^"\\\n]|\\.)+)"\s*:\s*"((?:[^"\\\n]|\\.)*)"/g;
/** Who and what a package is, and which file somebody gets who loads it. */
const ABOUT = new RegExp(
  `^(?:${[
    'name|version|description|license|author|email|url|homepage|repository|bugs|directory|funding|access|tag',
    'displayName|publisher|icon|main|module|browser|type|types|typings|exports|import|require|default|style',
    'source|unpkg|jsdelivr|node|npm|yarn|pnpm|bun|vscode|packageManager|\\$schema|\\.{1,2}/.*|\\.|#.*',
  ].join('|')})$`,
);
/** From an address, a folder or under another name. */
const ODD_SOURCE = /^(?:[a-z+]{2,12}:|\w[\w.-]*\/[\w.-]+(?:#|$))|@\s*[a-z+]{3,12}:/i;
/** npm runs these by themselves, or everybody types them. */
const RUNS =
  /^(?:pre|post)?(?:install|uninstall|prepare|publish|publishOnly|prepublishOnly|pack|version|test|start|build|dev)$/;
/** A file that somebody gets, or the setting of a rule. */
const NO_SCRIPT = /^(?:\.?\/?[\w./*-]+\.(?:[cm]?[jt]sx?|json|css|node|wasm)|off|warn|error|always|never)$/;
const VERSION = /^(?:[\^~<>=*]|v?\d+(?:\.|$)|x$|latest$|next$)/;
/** All other words of `ABOUT` can be the name of a package too: `"url": "^0.11.0"`. */
const HAS_VERSION = /^(?:version|tag|node|npm|yarn|pnpm|bun|vscode)$/;

export function inPackageJson(text: string): Added[] {
  return [...text.matchAll(PAIR)].flatMap(({ 1: name = '', 2: value = '', index }): Added[] => {
    if (ABOUT.test(name) && (HAS_VERSION.test(name) || !VERSION.test(value))) return [];
    if (ODD_SOURCE.test(value)) return [{ does: 'adds_dependency', key: `${name} ${value}`, index }];
    if (VERSION.test(value)) return [{ does: 'adds_dependency', key: name, index }];
    // Whatever is left is nearly always a script.
    if (NO_SCRIPT.test(value) && !RUNS.test(name)) return [];
    return [{ does: 'starts_program', key: `${name}: ${value}`, index }];
  });
}

const NAME = String.raw`([A-Za-z0-9](?:[\w.-]{0,100}[A-Za-z0-9])?)(?:\s*\[[^\]\n]{0,200}\])?`;
/** One package in each line. An option can name another place where packages come from. */
const PLAIN_LINE = new RegExp(String.raw`^[^\S\n]*(?:${NAME}([^\n#]*)|(-[^\n#]*))`, 'gm');
/** `"requests>=2"` anywhere, or `"requests",` alone in its line. */
const QUOTED = new RegExp(
  String.raw`(?=['"])(?<=^[^\S\n]*)(['"])${NAME}\1(?=[^\S\n]*,?[^\S\n]*(?:#[^\n]*)?$)|(['"])${NAME}\s*((?:[<>=!~]=?|@)[^'"\n]{1,300})\3`,
  'gm',
);
/** `requests = "^2"` and `requests = { git = "…" }`, as Poetry and Pipenv write it. */
const TOML_PAIR = new RegExp(
  String.raw`(?=["A-Za-z0-9])(?<=^[^\S\n]*)"?${NAME}"?\s*=\s*(\{(?=[^\n]{0,300}\b(?:version|git|path|url|extras|index)\b)[^\n]{0,500}|['"](?:[\^~<>=*]|\d)[^'"\n]{0,200}['"])`,
  'gm',
);
/** `dependencies = ["requests", "flask"]`: names alone, and only where the line says what they are. */
const LIST_LINE = /^[^\S\n]*"?[\w-]{0,60}(?:dependencies|requires)"?\s*=\s*\[[^\n]{0,2000}/gm;
/** `"requests", "flask",`: a line in the middle of such a list, or its last one. */
const ROW =
  /^[^\S\n]*(?:(?:"[^"\n]{0,300}"|'[^'\n]{0,300}')[^\S\n]*(?:,[^\S\n]*|(?=[\]#]|$))){2,200}(?:\][^\S\n]*,?[^\S\n]*)?(?:#[^\n]*)?$/gm;
const NAME_IN_LIST = new RegExp(String.raw`(['"])${NAME}\1`, 'g');
/** One package in each line below a word such as `install_requires`, which may stand outside of the change. */
const INDENTED = new RegExp(
  String.raw`(?=[A-Za-z0-9])(?<=^[^\S\n]+)${NAME}[^\S\n]*([<>=!~;@][^\n]{0,300})?$`,
  'gm',
);
/** The same in the line of the word itself, with a semicolon between two packages. */
const REQUIRES = /^((?:install|setup|tests)_requires?\s*=)([^\n]{1,2000})$/gm;
const ONE_OF_THEM = new RegExp(
  String.raw`(?<=^|;)[^\S\n]*${NAME}[^\S\n]*([<>=!~@][^;\n'"]{0,300})?(?=;|$)`,
  'g',
);
const NO_PACKAGE = /^(?:python|requires-python|[a-z_-]*version|py\d[\d.]*|[A-Z]{1,5}\d*)$/;

export function inPythonList(path: string, text: string): Added[] {
  const found: Added[] = [];
  const add = (name: string, rest: string, index: number): void => {
    if (NO_PACKAGE.test(name)) return;
    const key = name.toLowerCase().replace(/[._-]+/g, '-');
    const odd = /@\s*\S|:\/\/|\b(?:git|path|url|file)\s*=/.test(rest);
    found.push({ does: 'adds_dependency', key: odd ? `${key} ${rest.replace(/\s+/g, '')}` : key, index });
  };
  if (/\.(?:txt|in)$/i.test(path)) {
    for (const { 1: name, 2: rest = '', 3: option = '', index } of text.matchAll(PLAIN_LINE))
      if (name) add(name, rest, index);
      else if (!/^(?:--hash|-[rc]\s+[\w./-]+\s*$)/.test(option)) add('option', `@${option}`, index);
    return found;
  }
  if (/(?:^|\/)setup\.cfg$/i.test(path)) {
    for (const { 1: name = '', 2: rest = '', index } of text.matchAll(INDENTED)) add(name, rest, index);
    for (const { 1: word = '', 2: line = '', index } of text.matchAll(REQUIRES))
      for (const one of line.matchAll(ONE_OF_THEM))
        add(one[1]!, one[2] ?? '', index + word.length + one.index);
  }
  for (const lines of [LIST_LINE, ROW])
    for (const { 0: line, index } of text.matchAll(lines))
      for (const one of line.matchAll(NAME_IN_LIST)) add(one[2]!, '', index + one.index);
  for (const { 2: alone, 4: name, 5: rest = '', index } of text.matchAll(QUOTED))
    add(alone ?? name!, rest, index);
  if (!path.endsWith('.py'))
    for (const { 1: name = '', 2: rest = '', index } of text.matchAll(TOML_PAIR)) add(name, rest, index);
  return found;
}
