import path from 'node:path';
import type { RepoRef } from '@invitedhands/protocol';
import { Folder } from '../discovery/folder.ts';
import { dayInWords, plural } from '../terminal.ts';
import { EXACT, OPEN } from './component-files.ts';
import { jsonFields, NOT_ITS_OWN, ProjectFiles, pageText, type ReadLimits } from './files.ts';
import { survey } from './survey.ts';
import type { Source, Survey } from './types.ts';

/**
 * Looks for what companies and the Cyber Resilience Act of the EU ask of a project, without an AI and without a network.
 * It states facts with their place and never judges: whether a project complies is not for a program to say.
 */

/**
 * `ask`: only the maintainer can know. Everything that is unclear ends there, because "missing" is said only about
 * something that has to be in the project itself.
 */
export type NeedState = 'there' | 'missing' | 'ask';

export interface FoundNeed {
  need: Need;
  state: NeedState;
  /** Null for a fact from GitHub, and when there is no place. A file as a whole has no line. */
  source: { path: string; line: number | null } | null;
  /** One sentence of ours. It repeats nothing from the project. */
  says: string;
  /** What a person still has to look at, although it is there. */
  check: string | null;
}

/** What GitHub tells everybody without a login. Null when it could not be asked. */
export interface OnGitHub {
  private_reports: boolean | null;
  /** `last`: the day of the newest one, such as `2026-12-03`. */
  releases: { count: number; last: string | null } | null;
}
const NOT_ASKED: OnGitHub = { private_reports: null, releases: null };

/** How much it matters to a free project of private people, to an organisation behind one, and to a seller. */
type Matters = 'needed' | 'useful' | 'skip';
interface NeedInfo {
  title: string;
  for: { free: Matters; steward: Matters; seller: Matters };
  /**
   * `file`: we have the text of a file. `issue`: volunteers can do it. `github`: a page there. `workflow`: a finished one
   * that the maintainer saves.
   */
  help: 'file' | 'issue' | 'github' | 'workflow' | null;
}
const info = (title: string, matters: [Matters, Matters, Matters], help: NeedInfo['help']): NeedInfo => ({
  title,
  for: { free: matters[0], steward: matters[1], seller: matters[2] },
  help,
});

/** In the order in which they are shown. The first four help companies most, and a maintainer can settle them at once. */
export const NEEDS = {
  private_reports: info('How to report a security hole in private', ['useful', 'needed', 'needed'], 'file'),
  repairs: info('For how long you fix holes, and in which versions', ['useful', 'useful', 'needed'], 'file'),
  changes: info('What changed in each version', ['useful', 'useful', 'needed'], 'github'),
  components: info('What it is built from', ['useful', 'useful', 'needed'], null),
  purpose: info('What it is for, and what it is not for', ['useful', 'useful', 'needed'], null),
  tests: info('Tests that run for each version', ['useful', 'useful', 'needed'], 'issue'),
  licence: info('A licence', ['useful', 'useful', 'useful'], null),
  guide: info('A guide for people who want to help', ['useful', 'useful', 'useful'], null),
  accounts: info(
    'Two-step login, and a main branch that nobody can change without a pull request',
    ['useful', 'useful', 'useful'],
    'github',
  ),
  security_rules: info('Written rules for security', ['skip', 'needed', 'needed'], 'file'),
  threat_model: info('A page about what could go wrong (a threat model)', ['skip', 'useful', 'needed'], null),
  separate_repairs: info(
    'Security fixes in a release of their own, without new features',
    ['skip', 'useful', 'needed'],
    null,
  ),
  setup: info('How to set it up safely', ['skip', 'useful', 'needed'], 'issue'),
  removal: info(
    'How to update it, and how to remove it with its data',
    ['skip', 'useful', 'needed'],
    'issue',
  ),
  release_list: info('A list of components with each version', ['skip', 'skip', 'needed'], 'workflow'),
} satisfies Record<string, NeedInfo>;
export type Need = keyof typeof NEEDS;

/** The page on GitHub on which only the maintainer can do something about it. */
export function needPage(need: Need, { owner, name }: RepoRef): string | null {
  const project = `https://github.com/${owner}/${name}`;
  if (need === 'private_reports') return `${project}/settings/security_analysis`;
  if (need === 'changes') return `${project}/releases/new`;
  return need === 'accounts' ? `${project}/settings/branches` : null;
}

type Answer = Omit<FoundNeed, 'need'>;

const YEAR = /\b20\d\d\b/;
const DATE = 'Is the date still right?';
const NO_DATE =
  'It names no date. Whoever has the duties of a manufacturer needs one with a month and a year.';

/** What is enough for everybody else is not always enough for somebody with the duties of a manufacturer. */
export function forManufacturer(point: FoundNeed): FoundNeed {
  const { need, source, says } = point;
  if (need === 'repairs' && point.check === NO_DATE)
    return {
      ...point,
      ...missing(`\`${source?.path}\` names no date. You need one with a month and a year.`, source),
    };
  if (need === 'repairs' && point.check === DATE)
    return { ...point, check: `${DATE} It has to name a month and a year.` };
  if (need !== 'threat_model') return point;
  return {
    ...point,
    says: `It is a beginning for the assessment of the risks that the law asks for. ${says}`,
  };
}

const there = (says: string, source: Answer['source'], check: string | null = null): Answer => ({
  state: 'there',
  source,
  says,
  check,
});
const missing = (says: string, source: Answer['source'] = null): Answer => ({
  state: 'missing',
  source,
  says,
  check: null,
});
const ask = (says: string, source: Answer['source'] = null): Answer => ({
  state: 'ask',
  source,
  says,
  check: null,
});

export function needs(
  named: string | Folder,
  online: OnGitHub = NOT_ASKED,
  options: { limits?: Partial<ReadLimits>; clock?: () => number } = {},
): FoundNeed[] {
  const folder = typeof named === 'string' ? new Folder(named) : named;
  const facts = survey(folder, options);
  const files = new ProjectFiles(folder, options.limits, options.clock);
  const project = new Project(files, facts, online);
  const found = Object.keys(NEEDS).map((need) => ({
    need: need as Need,
    ...project[need as Need](),
  }));
  // What was not read cannot be called missing.
  if (facts.coverage.complete && files.complete) return found;
  return found.map((item) => (item.state === 'missing' ? { ...item, ...ask(NOT_ALL_READ) } : item));
}
const NOT_ALL_READ = 'The project is too large to be read completely, so this may have been overlooked.';

/** Folders in which GitHub looks for such pages as well. */
const page = (names: string): RegExp =>
  new RegExp(`^(?:\\.github/|docs?/)?(?:${names})(?:\\.(?:md|markdown|rst|adoc|txt))?$`, 'i');
const SECURITY = page('security');
const SUPPORT = page('support|supported[-_ ]versions|lifecycle|end[-_ ]of[-_ ]life');
const README = page('readme');
const CHANGES =
  /(?:^|\/)(?:change[-_ ]?log|changes|history|news|release[-_ ]?notes)(?:\.(?:md|markdown|rst|adoc|txt))?$/i;
const DOCS =
  /^(?:docs?|documentation|website|site|manual|guides?)\/.*\.(?:md|markdown|mdx|rst|adoc|txt|html)$/i;

const MOST_GUIDES = 100;

/** Sentences of the page that GitHub puts there when somebody starts a `SECURITY.md`. */
const TEMPLATE = /^Use this section to tell people (?:about which versions|how to report)/;
/** The form at GitHub. */
const FORM =
  /\/security\/advisories\/new\b|\bgithub\.com\/[\w.-]+\/[\w.-]+\/security\b(?!\/advisories\/GHSA)/i;
const FORM_NAME = /\bprivate vulnerability report/i;
const PLATFORM =
  /\b(?:hackerone|bugcrowd|intigriti)\.com\/|\bhuntr\.(?:com|dev)\b|\btidelift\.com\/security\b|\/\.well-known\/security\.txt\b/i;
const EMAIL =
  /[\w.+-]{1,64}(?:@| ?(?:\[at\]|\(at\)) ?)[\w-]{1,63}(?:(?:\.| ?(?:\[dot\]|\(dot\)) ?)[\w-]{1,63}){1,4}/i;
const EXAMPLE = /@(?:[\w-]+\.)*example\.(?:com|org|net)\b/i;
const NOT = /\b(?:do not|don['’]t|never|no longer|not accepted)\b/i;
/** Followed by what to do instead: "Please do not open a public issue, but write to ..." */
const NOT_IN_PUBLIC =
  /\b(?:do not|don['’]t|never)\b[^,;.]{0,60}?\b(?:issues?|public(?:ly)?)\b(?=[\s\w]{0,30}(?:[,;]|\b(?:but|instead|rather)\b))/i;
/** An address in a copyright line is no invitation to write there. */
const WRITE = /\bsecurity[\w.-]*@|\b(?:report|contact|e-?mail|mail|send|write|reach|disclos)/i;

const NEWEST = '(?:latest|newest|most recent|current)';
const REPAIR = '(?:support|maintain|fix|repair|patch|security (?:update|release|fix))';
const REPAIRS = [
  new RegExp(`\\b${NEWEST}\\b.{0,40}\\b(?:version|release|major|minor)s?\\b.{0,60}\\b${REPAIR}`, 'i'),
  new RegExp(`\\b${REPAIR}\\w*\\b.{0,60}\\b${NEWEST}\\b.{0,40}\\b(?:version|release|major|minor)s?\\b`, 'i'),
  new RegExp(
    `\\b${REPAIR}\\w*\\b.{0,60}\\b(?:until|through|at least|for (?:\\w+ )?(?:\\d+|one|two|three|five))\\b`,
    'i',
  ),
  /\bend[- ]of[- ](?:life|support)\b.{0,60}\d/i,
  // The table of GitHub: a version, and a mark for yes.
  /^\s*\|\s*[<>=v]*\s*\d[\w.]*\s*\|.*(?::white_check_mark:|✅|✔|\byes\b)/i,
];
const VERSIONS = /\b(?:supported|versions?|maintained|end[- ]of[- ]life|LTS)\b/i;
/** A README talks about versions for many reasons. */
const SUPPORT_WORDS =
  /\bsupported versions\b|\bend[- ]of[- ](?:life|support)\b|\blong[- ]term support\b|\bsupport (?:policy|period|until)\b/i;

const NOT_FOR = [
  /\bnot (?:yet )?(?:intended|meant|designed|suitable|recommended|made)\b.{0,20}\b(?:for|to|as)\b/i,
  /\b(?:should|must) not be used (?:for|to|as|in)\b/i,
  /\bnon-goals?\b|\bout of scope\b/i,
  /^#{1,6}\s*(?:when not to use|what (?:it|this) is not)\b/i,
];
const VERSION_HEADING =
  /^\W{0,8}(?:version |release )?v?\d+\.\d+(?:\.\d+)?\b|^#{1,4}\s.{0,60}\bv?\d+\.\d+\.\d+\b/i;

const SETUP =
  /(?:^|\/)(?:install(?:ation|ing)?|set-?up|getting[-_ ]started|quick-?start|deploy(?:ment|ing)?|configuration)\.\w+$/i;
const SETUP_HEADING =
  /^#{1,6}\s*(?:install|set-?up|setting up|getting started|quick ?start|deploy|configur)/i;
const SAFE_SETUP =
  /(?:^|\/)(?:hardening|secur(?:e|ity)[-_ ](?:set-?up|installation|deployment|configuration))\.\w+$/i;
/** In the pages behind the README only whole headings count, because "Remove an entry" is about something else there. */
const SAFE_CHAPTER =
  /^#{1,6}\s*(?:(?:how to )?set(?:ting)? it up safely|safe set-?up|secure (?:set-?up|installation)|hardening)\s*$/i;
const UPDATE = /(?:^|\/)(?:updat|upgrad|migrat)\w*\.\w+$/i;
const UPDATE_HEADING = /^#{1,6}\s*(?:how to )?(?:updat|upgrad)/i;
const UPDATE_CHAPTER = /^#{1,6}\s*(?:how to )?(?:updat|upgrad)(?:e|ing)(?: it| the program)?\s*$/i;
const REMOVE = /(?:^|\/)(?:uninstall|remov)\w*\.\w+$/i;
const REMOVE_HEADING = /^#{1,6}\s*(?:how to )?(?:uninstall|remov(?:e|ing)\b)/i;
const REMOVE_CHAPTER =
  /^#{1,6}\s*(?:how to )?(?:uninstall(?:ing|ation)?|remov(?:e|ing))(?: it| the program| everything)?\s*$/i;
/** Documentation that stands somewhere else, where this program does not look. */
const ELSEWHERE =
  /\breadthedocs\.(?:io|org)\b|(?<![\w-])[\w-]+\.github\.io\b|https?:\/\/docs?\.[\w-]+\.|\bdocumentation\b.{0,40}https?:\/\/|https?:\/\/(?!github\.com\/)[\w.-]+\/docs\b/i;

/** `LICENSE-MIT` next to `LICENSE-APACHE` is usual for Rust, and a folder `LICENSES` for the rules of REUSE. */
const LICENCE = /^(?:(?:un)?licen[cs]e|copying)(?:[-_.][^/]*)?$|^licen[cs]es\/./i;
/** Next to the code, as in Go, or in a folder of any name. */
const TEST_FILE =
  /(?:^|\/)test_[^/]*\.py$|[^/]_(?:test|spec)\.(?:go|py|rb|dart|exs|cc|cpp|c)$|\.(?:test|spec)\.[cm]?[jt]sx?$|[a-z\d]Tests?\.(?:java|kt|cs|swift|php|scala)$/;

const RULES =
  /(?:^|\/)(?:security[-_ ](?:policy|policies|rules|process|handbook)|information[-_ ]security)\.(?:md|markdown|rst|adoc|txt|pdf)$/i;

/** Lists of components that a tool has written. */
const WRITTEN_LIST = /(?:^|\/)(?:[\w.-]*\.(?:spdx|cdx)\.(?:json|xml|ya?ml)|(?:s?bom)\.(?:json|xml|spdx))$/i;
const MAKES_LIST = /\bsbom\b|\bcyclonedx\b|\bspdx\b/i;

const place = (source: Source | null): Answer['source'] => source && { path: source.path, line: source.line };
const whole = (file: string): Answer['source'] => ({ path: file, line: null });

class Project implements Record<Need, () => Answer> {
  readonly #files: ProjectFiles;
  readonly #facts: Survey;
  readonly #online: OnGitHub;
  readonly #names: readonly string[];
  readonly #english: boolean;

  constructor(files: ProjectFiles, facts: Survey, online: OnGitHub) {
    this.#files = files;
    this.#facts = facts;
    this.#online = online;
    this.#names = files.walk().files.filter((name) => !NOT_ITS_OWN.test(name));
    this.#english = isEnglish(this.#pages(README).flatMap((name) => files.lines(name) ?? []));
  }

  private_reports(): Answer {
    const [file] = this.#pages(SECURITY);
    const { private_reports: open } = this.#online;
    if (!file)
      return missing(
        open
          ? 'Private reports are switched on at GitHub, but there is no `SECURITY.md` that says so.'
          : 'There is no `SECURITY.md` in this project. If your organisation has one for all its projects, that counts as well.',
      );
    const template = this.#files.find(file, TEMPLATE);
    if (template)
      return missing('`SECURITY.md` is still the page of GitHub that nobody filled in.', place(template));
    const found = (...patterns: RegExp[]): Source | null =>
      this.#line(file, (text) =>
        sentences(text).some(
          (sentence) =>
            patterns.every((pattern) => pattern.test(sentence)) &&
            !NOT.test(sentence.replace(NOT_IN_PUBLIC, '')) &&
            !EXAMPLE.test(sentence),
        ),
      );
    const other = found(PLATFORM) ?? found(EMAIL, WRITE);
    const form = found(FORM) ?? found(FORM_NAME);
    if (form && open !== false)
      return there(
        '`SECURITY.md` names the form at GitHub.',
        place(form),
        open ? null : 'The form opens only when private reports are switched on at GitHub.',
      );
    if (other)
      return there(
        '`SECURITY.md` names a way to report in private.',
        place(other),
        'Try it once. An address that nobody reads is worse than none.',
      );
    if (form)
      return missing(
        '`SECURITY.md` names the form at GitHub, but private reports are switched off there, so it does not open.',
        place(form),
      );
    return ask('There is a `SECURITY.md`. No way to report in private was recognised in it.', whole(file));
  }

  repairs(): Answer {
    const pages = [...this.#pages(SUPPORT), ...this.#pages(SECURITY)];
    const written = pages.filter((file) => !this.#files.find(file, TEMPLATE));
    const said = (text: string): boolean => REPAIRS.some((pattern) => pattern.test(visible(text)));
    const dated = this.#firstLine(written, (text) => YEAR.test(text) && said(text));
    if (dated) return there('It is written down.', place(dated), DATE);
    const line = this.#firstLine(written, said);
    if (line) return there('It is written down.', place(line), NO_DATE);
    const unclear = this.#first(pages, VERSIONS) ?? this.#first(this.#pages(README), SUPPORT_WORDS);
    if (unclear)
      return ask(
        'There is something about versions. Whether it says for how long you fix them, only you know.',
        place(unclear),
      );
    return this.#notFound('`SUPPORT.md`, `SECURITY.md` and the README say nothing about it.');
  }

  changes(): Answer {
    const { releases } = this.#online;
    const files = this.#names.filter((name) => CHANGES.test(name));
    if (releases && releases.count > 0) {
      const last = Date.parse(releases.last ?? '');
      const when = Number.isNaN(last) ? '' : `, the last on ${dayInWords(last, 'UTC')}`;
      return there(`${plural(releases.count, 'release')} at GitHub${when}.`, null, NAMES_REPAIRS);
    }
    const line = this.#first(files, VERSION_HEADING);
    if (line) return there('There is a list of changes with versions in it.', place(line), NAMES_REPAIRS);
    const [first] = files;
    if (first !== undefined)
      return ask(
        this.#files.lines(first) === null
          ? 'There is a page about changes. It could not be read here, for example because it is too large.'
          : 'There is a page about changes. No version was recognised in it.',
        whole(first),
      );
    return releases
      ? missing('There is no release at GitHub, and no list of changes in the project.')
      : ask(
          'There is no list of changes in the project. Whether there are releases at GitHub was not looked up.',
        );
  }

  components(): Answer {
    const named = (names: ReadonlySet<string>): string | undefined =>
      this.#names.find((name) => names.has(path.posix.basename(name)));
    const list = named(EXACT) ?? this.#names.find((name) => WRITTEN_LIST.test(name));
    if (list) return there('This file names the components with their versions.', whole(list));
    const open = named(OPEN);
    if (!open) return ask('No file was found that names components. Perhaps there are none.');
    if (path.posix.basename(open) === 'package.json' && !namesComponents(this.#files.text(open)))
      return there('This file names no components.', whole(open));
    return missing(
      'This file names components, but there is no list with their exact versions. Your package manager can write one.',
      whole(open),
    );
  }

  purpose(): Answer {
    const [file] = this.#pages(README);
    if (!file) return missing('There is no README.');
    const line = this.#line(
      file,
      (text, at) => at < BEGINNING && NOT_FOR.some((pattern) => pattern.test(visible(text))),
    );
    return line
      ? there(
          'The README says what something is not for.',
          place(line),
          'Is this sentence about the whole project?',
        )
      : ask('No sentence was recognised in the README that says what it is not for.', whole(file));
  }

  tests(): Answer {
    const { commands, test_folders } = this.#facts;
    const tests = commands.filter(({ kind }) => kind === 'test');
    const run = tests.find(({ from }) => from === 'ci');
    if (run) return there('A workflow runs tests.', place(run.source), 'Do they run for each release?');
    const [folder] = test_folders;
    const file = folder ?? this.#names.find((name) => TEST_FILE.test(name));
    const source = tests[0] ? place(tests[0].source) : file === undefined ? null : whole(file);
    if (source) return ask('There are tests. No workflow was recognised that runs them.', source);
    return missing('No tests were found.');
  }

  licence(): Answer {
    const { licence } = this.#facts;
    if (licence?.name) return there('There is a licence file.', whole(licence.path));
    const file = this.#names.find((name) => LICENCE.test(name));
    return file === undefined
      ? missing('There is no licence file.')
      : ask('There is a licence file. Which licence it is was not recognised.', whole(file));
  }

  guide(): Answer {
    const guide = this.#facts.documents.find(({ kind }) => kind === 'contributing');
    return guide ? there('There is a guide.', whole(guide.path)) : missing('There is no `CONTRIBUTING.md`.');
  }

  accounts(): Answer {
    return ask('GitHub shows these settings only to you.');
  }

  security_rules(): Answer {
    const file = this.#names.find((name) => RULES.test(name));
    if (!file)
      return ask(
        'We looked for a page such as `security-rules.md`. You can also keep them outside of the project.',
      );
    const says = (pattern: RegExp): boolean => this.#files.find(file, pattern) !== null;
    return says(/\b20\d\d\b/) && says(/\bresponsib|\bowner\b/i)
      ? there(
          'There is a page with a date that says who is responsible.',
          whole(file),
          'Do you really do what it says?',
        )
      : ask('This page may be it. It needs a date and an owner.', whole(file));
  }

  threat_model(): Answer {
    const { threat_model: file } = this.#facts;
    return file === null
      ? ask('We looked for a page such as `threat-model.md`. You can also keep it outside of the project.')
      : there(
          'There is a page with this name.',
          whole(file),
          'It needs a date and the name of a person who approved it. If you keep it in the project, everybody can read it, so do not name a hole that is not fixed yet.',
        );
  }

  separate_repairs(): Answer {
    return ask('No file shows how you publish fixes.');
  }

  setup(): Answer {
    const safe = this.#names.find((name) => SAFE_SETUP.test(name) && isPage(name));
    if (safe) return there('There is a page about setting it up safely.', whole(safe));
    const chapter = this.#chapter(SAFE_CHAPTER);
    if (chapter) return there('There is a chapter about setting it up safely.', chapter);
    const line = this.#about(SETUP, SETUP_HEADING);
    return line
      ? ask('It says how to set it up. Whether it says which settings are safe, only you know.', line)
      : this.#notFound('No page and no chapter about setting it up was found.');
  }

  removal(): Answer {
    const update = this.#about(UPDATE, UPDATE_HEADING) ?? this.#chapter(UPDATE_CHAPTER);
    const remove = this.#about(REMOVE, REMOVE_HEADING) ?? this.#chapter(REMOVE_CHAPTER);
    if (update && remove)
      return there(
        'It says how to update it and how to remove it.',
        remove,
        'Does it name the data that stays behind?',
      );
    if (update) return ask('It says how to update it. Nothing about removing it was recognised.', update);
    if (remove) return ask('It says how to remove it. Nothing about updating it was recognised.', remove);
    return this.#notFound('No page and no chapter about updating or removing it was found.');
  }

  release_list(): Answer {
    const workflows = this.#names.filter((name) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(name));
    for (const file of workflows) {
      const line = this.#line(file, (text) => MAKES_LIST.test(text.replace(/(?:^|\s)#.*/, '')));
      if (line) return there('A workflow makes such a list.', place(line), 'Does it run for each release?');
    }
    return ask('No workflow at GitHub was recognised that makes such a list.');
  }

  // ----------------------------------------------------------------

  #pages(pattern: RegExp): string[] {
    return this.#names.filter((name) => pattern.test(name) && this.#files.lines(name) !== null);
  }

  /** `at` counts from 0. Code and comments are left out, because they talk about something else. */
  #line(file: string, fits: (text: string, at: number) => boolean): Source | null {
    const lines = pageText(this.#files.lines(file) ?? [], { code: false });
    const at = lines.findIndex((text, index) => text.trim() !== '' && fits(text.slice(0, 2000), index));
    return at < 0 ? null : this.#files.find(file, /\S/, at + 1);
  }

  #first(files: readonly string[], pattern: RegExp): Source | null {
    return this.#firstLine(files, (text) => pattern.test(visible(text)));
  }

  #firstLine(files: readonly string[], fits: (text: string) => boolean): Source | null {
    for (const file of files) {
      const line = this.#line(file, fits);
      if (line) return line;
    }
    return null;
  }

  /** A page with this name, or a chapter in the README. */
  #about(name: RegExp, heading: RegExp): Answer['source'] {
    const file = this.#names.find((path) => name.test(path) && isPage(path));
    return file ? whole(file) : place(this.#first(this.#pages(README), heading));
  }

  #chapter(heading: RegExp): Answer['source'] {
    return place(this.#first([...this.#pages(README), ...this.#guides()], heading));
  }

  /** The first ones only, so that a large manual does not use up the time for everything else. */
  #guides(): string[] {
    return this.#names.filter((name) => DOCS.test(name)).slice(0, MOST_GUIDES);
  }

  /** The words above are English, and documentation can stand on a website. */
  #notFound(says: string): Answer {
    if (!this.#english) return ask('This program recognises it only in English pages.');
    const linked = this.#pages(README).some((file) => this.#line(file, (text) => ELSEWHERE.test(text)));
    if (linked) return ask(`${says} The README has links to documentation somewhere else.`);
    return this.#guides().length === MOST_GUIDES
      ? ask(`${says} Only the first ${MOST_GUIDES} pages of the documentation were read.`)
      : missing(says);
  }
}

/** Whether a `package.json` names any. One that cannot be read counts as one that does. */
export function namesComponents(text: string | null): boolean {
  const list = jsonFields(text);
  if (list === null) return true;
  return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some(
    (key) => Object.keys(list[key] ?? {}).length > 0,
  );
}

const NAMES_REPAIRS = 'Does it name the holes that were fixed? Do not name one that is not fixed yet.';

const isPage = (name: string): boolean =>
  DOCS.test(name) || /^[^/]+\.(?:md|markdown|rst|adoc|txt)$/i.test(name);

/** How far into a README somebody reads who only wants to know what it is. */
const BEGINNING = 150;

/** What a reader sees of a line: no pictures, no addresses behind links, no marks of HTML. */
const visible = (text: string): string =>
  text
    .replace(/!\[[^\]]{0,300}\]\([^)]{0,1000}\)/g, ' ')
    .replace(/\[([^\]]{0,300})\]\([^)]{0,1000}\)/g, '$1')
    .replace(/<[^<>]{0,1000}>/g, ' ')
    .replace(/\bhttps?:\/\/\S+/g, ' ');

const sentences = (text: string): string[] => text.split(/(?<=[.!?]\*{0,3})\s+/);

const ENGLISH = /\b(?:the|and|is|for|to|of|with|this|you|it)\b/gi;
/** A README of a few words says nothing about its language. */
function isEnglish(lines: readonly string[]): boolean {
  const text = pageText(lines, { code: false })
    .map((line) => visible(line.slice(0, 2000)))
    .join(' ')
    .slice(0, 20_000);
  const words = text.match(/\p{L}{2,}/gu)?.length ?? 0;
  const other = text.match(/[^\p{Script=Latin}\P{L}]/gu)?.length ?? 0;
  if (other > 100) return false;
  return words < 60 || (text.match(ENGLISH)?.length ?? 0) / words > 0.05;
}
