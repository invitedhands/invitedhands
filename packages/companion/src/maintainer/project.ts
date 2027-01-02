import path from 'node:path';
import { type Policy, PRODUCT } from '@invitedhands/protocol';
import { Folder } from '../discovery/folder.ts';
import {
  accept,
  type CheckedDraft,
  checkDraft,
  type Decision,
  type Dropped,
  defaultOf,
  draftPrompt,
  type Edited,
  type Entry,
  foundDecisions,
  imageToResolve,
  infoOf,
  manualDefaults,
  openPoints,
  type PolicyDraft,
  policyFile,
  type Question,
  resolveImage,
  SETTING_NAMES,
  type Setting,
  type Survey,
  survey,
  withDefaults,
  withImage,
  withProtectedScripts,
  withSetting,
  withWorkflowFiles,
} from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import { checkPolicyText, type PolicyProblem } from '../policy/check.ts';
import { allWarnings } from '../policy/other-rules.ts';
import { wrongNameHere } from '../policy/wrong-name.ts';
import { lstatOrNull } from '../state/files.ts';
import { safe } from '../terminal.ts';
import { draftOf } from './from-file.ts';
import { currentFile, endsWatch, keptSettings, type SwitchOff, writePolicy } from './save.ts';
import { TEST_PLAN, type Tried, titleOf } from './words.ts';

/**
 * One maintainer describes one project. The terminal, the local page and the tools for an agent all work on this object.
 *
 * What an assistant proposes is open until the person accepts it, and what is open never reaches the file. So nothing
 * that a model says can become a rule, or a setting that allows more, without an answer from the person.
 */

export interface Listed {
  setting: Setting;
  entry: Entry;
  /** Proposed by an assistant and not accepted yet. */
  open: boolean;
}

/**
 * `project`: a file of the project says exactly this. `idea`: everything else that an assistant suggests, also when it
 * names a source, because a source can be test data, or say something else.
 */
export type Whose = 'project' | 'idea';
export const WHOSE: readonly Whose[] = ['project', 'idea'];
const whose = (entry: Entry): Whose => (entry.literal === true ? 'project' : 'idea');

/** What the file would say now, or why it cannot work yet. */
export type Result =
  | {
      text: string;
      policy: Policy;
      /** What it says once the exact version of the image is known. The person chose this, so they should read it. */
      intended: Policy;
      points: string[];
      problems?: never;
    }
  | { text: string; problems: PolicyProblem[] };

export interface Saved {
  file: string;
  policy: Policy;
  tried: Tried;
  /** Allowed, but probably not what the maintainer wants. */
  warnings: string[];
  /** There was no file before. */
  is_first: boolean;
}

export const problemText = (problems: PolicyProblem[]): string =>
  `The file would not work yet. ${problems.map(({ where, what }) => `${safe(where, 200)}: ${safe(what, 500)}`).join('; ')}.`;

const TESTS: readonly Setting[] = ['quality.test_profile', ...TEST_PLAN];
/** `false` leaves the tests to the project itself, so no volunteer needs a command or an image. */
export const BY_VOLUNTEER: Setting = 'quality.require_independent_test_run';
/** The test profiles that bring their own image and commands do not go with these. */
const OWN_PLAN = TESTS.slice(1, 4);
const COMMANDS: readonly Setting[] = ['test_plan.prepare', 'test_plan.tests', 'test_plan.checks'];

const byProject = (draft: PolicyDraft): boolean => draft[BY_VOLUNTEER]?.[0]?.value === 'false';

const testsOf = ({ quality, test_plan }: Policy): string => JSON.stringify([quality.test_profile, test_plan]);

type Lists = { [S in Setting]?: readonly Entry[] };

const without = (draft: PolicyDraft, some: (entry: [setting: Setting, unknown]) => boolean): PolicyDraft =>
  Object.fromEntries(
    Object.entries(draft).filter(([setting, entries]) => !some([setting as Setting, entries])),
  );

/** Only what is not there yet. The person decided about the rest before. */
function added(base: PolicyDraft, more: PolicyDraft): PolicyDraft {
  const planned = byProject(base) || TESTS.some((setting) => base[setting]);
  let result = base;
  for (const setting of SETTING_NAMES) {
    if (planned && TESTS.includes(setting)) continue;
    for (const entry of more[setting] ?? []) {
      const own = result[setting] ?? [];
      const known = own.some(({ value }) => value.toLowerCase() === entry.value.toLowerCase());
      if (known || (infoOf(setting).form === 'one' && own.length > 0)) continue;
      const wider: PolicyDraft = { ...result, [setting]: [...own, entry] };
      const checked = withSetting(
        wider,
        setting,
        [...own, entry].map(({ value }) => value),
      );
      if (checked.ok) result = checked.draft;
    }
  }
  return result;
}

/** Everything that a question is about is there already. */
const holds = (draft: PolicyDraft, decision: Decision): boolean => {
  const same = accept(draft, decision);
  return same.ok && same.draft === draft;
};

/** What this program found by itself is not a suggestion, also when an assistant says the same. */
function foundFirst(draft: PolicyDraft, found: PolicyDraft): PolicyDraft {
  const known = (setting: Setting, entry: Entry): Entry =>
    found[setting]?.find(({ value }) => value === entry.value) ?? entry;
  return Object.fromEntries(
    SETTING_NAMES.flatMap((setting) =>
      draft[setting] ? [[setting, draft[setting].map((entry) => known(setting, entry))]] : [],
    ),
  );
}

/** An image without a command that could be used tests nothing, so what this program found by itself stays. */
function withWorkingTests(draft: PolicyDraft, found: PolicyDraft): PolicyDraft {
  const profile = draft['quality.test_profile']?.[0]?.value ?? 'custom';
  if (profile !== 'custom' || draft['test_plan.tests'] || !found['quality.test_profile']) return draft;
  return { ...draft, ...Object.fromEntries(TESTS.map((setting) => [setting, found[setting]])) };
}

export class ProjectSetup {
  readonly folder: Folder;
  readonly facts: Survey;
  /** The file as it was when we started, or null. */
  readonly before: string | null;
  /** The old file did not work, so it cannot be the start. */
  readonly broken: boolean;
  decisions: Decision[] = [];
  questions: Question[] = [];
  dropped: Dropped[] = [];
  draft: PolicyDraft;
  /** An assistant handed in something that was checked. */
  suggested = false;
  /** The file already asked for checks of pull requests. Its owner knows whether tests are run for them. */
  readonly checkedBefore: boolean;
  readonly #kept: string;
  /** What the person wrote as text. It is kept to the letter until something else changes. */
  #text: string | null = null;
  #open = new Set<Entry>();
  #tried: { tests: string; works: boolean } | null = null;
  /** The person chose or answered something here, so an assistant can only add to it. */
  #touched: boolean;
  /** The first questions were answered, here or in the file that is there now. */
  answered: boolean;
  /** What to do with a policy that nobody finds, because its file is called something else. */
  readonly wrong_name: string | null;
  /** They said how much is at stake. "As usual" leaves nothing in the file, so it is remembered here. */
  risk_answered = false;
  /** They want help with the law of the EU. Most of it is a page of its own and stands in no file. */
  asked_about_law = false;
  /** They saw the first question this time, so nobody asks them again about something that they left out there. */
  wished = false;
  readonly #hadLaw: boolean;
  /** Their answers. They stay when an assistant suggests everything else afterwards. */
  readonly #answers = new Map<Setting, string[]>();
  #settled: readonly Setting[] = [];

  private constructor(folder: Folder, before: string | null, works: boolean) {
    this.folder = folder;
    this.before = before;
    this.wrong_name = wrongNameHere(folder.root);
    this.broken = before !== null && !works;
    this.#kept = keptSettings(folder, before);
    this.facts = survey(folder);
    this.#touched = works;
    this.answered = works;
    this.draft = works ? draftOf(before!) : manualDefaults(this.facts);
    this.checkedBefore = works && Object.keys(this.draft).some((name) => name.startsWith('checks.'));
    this.#hadLaw = works && this.draft.cra?.[0]?.value === 'true';
    this.decisions = foundDecisions(this.facts, this.draft);
    if (works) this.#text = before;
  }

  static async begin(folder: Folder): Promise<ProjectSetup> {
    const before = currentFile(folder);
    return new ProjectSetup(folder, before, before !== null && (await checkPolicyText(before)).ok);
  }

  get name(): string {
    return path.basename(this.folder.root);
  }

  // ---------------------------------------------------------------- what an assistant may do

  /** `seen` is what the assistant gets to read. Nothing that is not in it may reach the assistant. */
  prompt(seen: Folder = this.folder): string {
    return draftPrompt(seen === this.folder ? this.facts : survey(seen));
  }

  /** Quotes are looked up in `seen` only, or the answer would tell what stands in files that stay private. */
  check(answer: unknown, seen: Folder = this.folder): CheckedDraft {
    return checkDraft(answer, seen);
  }

  /** Takes over the checked answer of an assistant. A second one replaces what is still open from the first. */
  suggest({ draft: all, decisions, questions, dropped }: CheckedDraft): void {
    // Whoever wants no work, for example, gets no documentation as a suggestion.
    const draft = without(all, ([setting]) => this.#settled.includes(setting));
    const base = this.#touched ? this.counted() : {};
    const found = manualDefaults(this.facts);
    const more = this.#touched
      ? added(base, draft)
      : withWorkingTests(foundFirst(withDefaults(draft, found), found), found);
    const before = new Set(Object.values(base).flat());
    this.#set(more);
    if (!this.#touched) for (const [setting, values] of this.#answers) this.#put(setting, values);
    this.#open = new Set(
      this.all().flatMap(({ setting, entry }) =>
        entry.by === 'assistant' && !before.has(entry) && !defaultOf(setting).includes(entry.value)
          ? [entry]
          : [],
      ),
    );
    this.decisions = decisions.filter(
      (decision) => !this.#settled.includes(decision.setting) && !holds(base, decision),
    );
    this.questions = questions.filter(({ setting }) => !setting || !this.#settled.includes(setting));
    const [image] = draft['test_plan.image'] ?? [];
    const why = 'it needs a command that runs your tests, and none of the suggested ones can be used';
    const useless = image && !more['test_plan.image']?.some(({ value }) => value === image.value);
    this.dropped =
      useless && !this.#touched
        ? [...dropped, { what: 'test_plan.image', value: image.value, why }]
        : [...dropped];
    this.suggested = true;
    if (this.testedByProject) this.#leaveTestsOut();
  }

  // ---------------------------------------------------------------- answers of the person

  #set(draft: PolicyDraft): void {
    this.draft = draft;
    this.#text = null;
    const all = new Set(Object.values(draft).flat());
    this.#open = new Set([...this.#open].filter((entry) => all.has(entry)));
    // Whoever wrote the value down has answered the question about it.
    this.decisions = this.decisions.filter((decision) => !holds(draft, decision));
  }

  #edit(edited: Edited, setting: Setting): void {
    if (!edited.ok)
      throw new CliError(
        EXIT.usage,
        `${titleOf(setting)}: ${edited.problem.replace(/\.$/, '')}. This was not changed.`,
      );
    this.#set(edited.draft);
    this.#touched = true;
  }

  /** The new values of a setting, together with what cannot stay next to them. */
  #put(setting: Setting, values: readonly string[]): void {
    this.#edit(withSetting(this.draft, setting, values), setting);
    if (setting === 'quality.test_profile' && values[0] !== 'custom')
      for (const own of OWN_PLAN) if (this.draft[own]) this.#edit(withSetting(this.draft, own, []), own);
    if (setting !== BY_VOLUNTEER || values[0] !== 'false') return;
    this.#leaveTestsOut();
    // Nothing else says now whether a change is good.
    this.#set(withWorkflowFiles(this.draft, this.facts.workflow_files));
  }

  #leaveTestsOut(): void {
    this.#set(without(this.draft, ([setting]) => TESTS.includes(setting)));
    this.decisions = this.decisions.filter(({ setting }) => !TESTS.includes(setting));
    this.questions = this.questions.filter(({ setting }) => !setting || !TESTS.includes(setting));
  }

  /** The answers to the first questions. `about` is everything that these questions decide. */
  settle(answers: readonly [Setting, string[]][], about: readonly Setting[]): void {
    const touched = this.#touched;
    for (const [setting, values] of answers) {
      this.change(setting, values);
      if (values.length === 0 && TESTS.includes(setting)) this.#answers.delete(setting);
      else this.#answers.set(setting, values);
    }
    this.#touched = touched;
    this.answered = true;
    this.#settled = about;
    this.decisions = this.decisions.filter(({ setting }) => !about.includes(setting));
    this.questions = this.questions.filter(({ setting }) => !setting || !about.includes(setting));
  }

  /**
   * What this program or an assistant found in the project is about work with its code. For somebody who wants nothing of
   * that, it would only fill the file. What the person wrote themselves stays.
   */
  keepFound(wanted: boolean): void {
    const touched = this.#touched;
    if (wanted) {
      this.#set(added(this.draft, manualDefaults(this.facts)));
      this.decisions = foundDecisions(this.facts, this.draft);
    } else {
      const own = (entry: Entry): boolean => entry.by === 'maintainer';
      this.#set(
        Object.fromEntries(
          Object.entries(this.draft).flatMap(([setting, entries]) =>
            entries.some(own) ? [[setting, entries.filter(own)]] : [],
          ),
        ),
      );
      [this.decisions, this.questions, this.dropped] = [[], [], []];
    }
    this.#touched = touched;
  }

  #find(setting: Setting, value: string): Entry {
    const entry = this.draft[setting]?.find((item) => item.value === value);
    if (entry) return entry;
    throw new CliError(EXIT.usage, 'This is not in the list any more. Nothing was changed.');
  }

  /** The new values of a setting. None means that the careful default applies again. */
  change(setting: Setting, values: readonly string[]): void {
    // What the project is for is a text and no list of rules.
    const lines = infoOf(setting).form === 'lines' && !setting.startsWith('about.');
    const known = this.draft[setting] ?? [];
    // A new rule becomes a point of a list, also when the person typed it without the dash.
    const wanted = values.map((value) =>
      lines && !/^\s*(?:[-*#]|$)/.test(value) && !known.some((entry) => entry.value === value)
        ? `- ${value.trim()}`
        : value,
    );
    if (JSON.stringify(wanted) === JSON.stringify(known.map(({ value }) => value))) return;
    this.#put(setting, wanted);
    if (COMMANDS.includes(setting)) this.#set(withProtectedScripts(this.draft, this.folder));
    if (
      setting === 'test_plan.tests' &&
      wanted.some((value) => !known.some((entry) => entry.value === value))
    )
      this.#useOwnCommands();
  }

  /** Whoever wants a command to run the tests wants the tests to run that way. It is not a second question. */
  #useOwnCommands(): void {
    const [profile] = this.draft['quality.test_profile'] ?? [];
    if (profile?.value === 'custom') this.#open.delete(profile);
    else this.#edit(withSetting(this.draft, 'quality.test_profile', ['custom']), 'quality.test_profile');
  }

  /** Adds to a list, or replaces a single value. */
  add(setting: Setting, value: string): void {
    const own = this.draft[setting]?.map((entry) => entry.value) ?? [];
    this.change(setting, infoOf(setting).form === 'one' ? [value] : [...own, value]);
  }

  /** Puts something else in the place of one value. Writing it makes it the answer of the person. */
  replace(setting: Setting, old: string, value: string): void {
    this.#find(setting, old);
    const values = this.draft[setting]!.map((entry) => entry.value);
    if (value.trim() === '') throw new CliError(EXIT.usage, 'The new text is empty. Nothing was changed.');
    this.change(
      setting,
      values.map((item) => (item === old ? value : item)),
    );
  }

  remove(setting: Setting, value: string): void {
    this.#find(setting, value);
    const known = this.#knownInstead(setting);
    const rest = this.draft[setting]!.filter((entry) => entry.value !== value);
    if (known && rest.length === 0) {
      this.#set({ ...this.draft, [setting]: known });
      this.#touched = true;
    } else
      this.change(
        setting,
        rest.map((entry) => entry.value),
      );
  }

  accept(setting: Setting, value: string): void {
    this.#open.delete(this.#find(setting, value));
    if (setting === 'test_plan.tests') this.#useOwnCommands();
    this.#text = null;
    this.#touched = true;
  }

  acceptAll(which: Whose): void {
    for (const { setting, entry } of this.waiting(which)) this.accept(setting, entry.value);
  }

  removeAll(which: Whose): void {
    for (const item of this.waiting(which))
      if (this.isWaiting(item)) this.remove(item.setting, item.entry.value);
  }

  /** An answer about one suggestion can settle another one, such as the image of commands that are not wanted. */
  isWaiting({ entry }: Listed): boolean {
    return this.#open.has(entry);
  }

  waiting(which: Whose): Listed[] {
    return this.all().filter(({ entry, open }) => open && whose(entry) === which);
  }

  /** The answer to something that would allow more than the careful defaults. */
  decide(setting: Setting, value: string, yes: boolean): void {
    const decision = this.decisions.find((item) => item.setting === setting && item.value === value);
    if (!decision) throw new CliError(EXIT.usage, 'That question was answered already. Nothing was changed.');
    if (yes) this.#edit(accept(this.draft, decision), setting);
    this.decisions = this.decisions.filter((item) => item !== decision);
  }

  /** `null` means that the person does not want to answer. */
  answer(asked: string, text: string | null): void {
    const question = this.questions.find((item) => item.question === asked);
    if (!question) throw new CliError(EXIT.usage, 'That question was answered already. Nothing was changed.');
    if (question.setting && text !== null && text.trim() !== '') this.add(question.setting, text.trim());
    this.questions = this.questions.filter((item) => item !== question);
  }

  /** The file as text, written by the person. Returns what is wrong with it, or null after it was taken over. */
  async write(text: string): Promise<PolicyProblem[] | null> {
    const checked = await checkPolicyText(text);
    if (!checked.ok) return checked.problems;
    const open = [...this.#open];
    const waiting: Lists = Object.fromEntries(
      SETTING_NAMES.map((setting) => [setting, this.draft[setting]?.filter((entry) => open.includes(entry))]),
    );
    this.#set(added(draftOf(text, this.counted()), waiting));
    this.#open = new Set(this.all().flatMap(({ entry }) => (open.includes(entry) ? [entry] : [])));
    this.#text = text;
    this.#touched = true;
    return null;
  }

  /** How this program would run the tests, from the files of the project. Null when it found nothing. */
  get foundTests(): PolicyDraft | null {
    const found = manualDefaults(this.facts);
    const tests = Object.fromEntries(
      TESTS.flatMap((setting) => (found[setting] ? [[setting, found[setting]]] : [])),
    ) as PolicyDraft;
    return tests['quality.test_profile'] ? tests : null;
  }

  /** Somebody knows how the tests run, or an assistant suggested it and the person can still accept that. */
  get testsKnown(): boolean {
    const profile = this.draft['quality.test_profile']?.[0]?.value ?? 'docs-only';
    return profile !== 'docs-only' || this.draft['test_plan.tests'] !== undefined;
  }

  /** No volunteer runs anything. The person said so, and an open suggestion does not count. */
  get testedByProject(): boolean {
    return byProject(this.counted());
  }

  /** `chosen` by the person, and not only because nothing else is known. */
  useFoundTests(chosen = true): void {
    const { foundTests } = this;
    if (!foundTests) return;
    this.#set({ ...without(this.draft, ([setting]) => TESTS.includes(setting)), ...foundTests });
    this.#touched ||= chosen;
  }

  // ---------------------------------------------------------------- what comes out

  all(): Listed[] {
    return SETTING_NAMES.flatMap((setting) =>
      (this.draft[setting] ?? [])
        .filter(({ value }) => value.trim() !== '')
        .map((entry) => ({ setting, entry, open: this.#open.has(entry) })),
    );
  }

  /** Everything that the person or their files said. Only this goes into the file. */
  counted(): PolicyDraft {
    return this.#those((entry) => !this.#open.has(entry));
  }

  /** How this program would run the tests, while an assistant has another idea that nobody accepted. */
  #knownInstead(setting: Setting): readonly Entry[] | undefined {
    const entries = this.draft[setting] ?? [];
    const onlyIdeas = entries.length > 0 && entries.every((entry) => this.#open.has(entry));
    return onlyIdeas && TESTS.includes(setting) ? this.foundTests?.[setting] : undefined;
  }

  #those(wanted: (entry: Entry) => boolean): PolicyDraft {
    const counted: Lists = {};
    for (const setting of SETTING_NAMES) {
      const own = this.draft[setting]?.filter(wanted) ?? [];
      const entries = own.length > 0 ? own : (this.#knownInstead(setting) ?? []);
      if (entries.length > 0) counted[setting] = entries;
    }
    return counted;
  }

  /** The person's own words are in it, and a change to a setting would write it anew. */
  get hasOwnText(): boolean {
    return this.#text !== null;
  }

  get fileText(): string {
    return this.#text ?? policyFile(this.counted()) + this.#kept;
  }

  async result(): Promise<Result> {
    const text = this.fileText;
    const checked = await checkPolicyText(text);
    if (!checked.ok) return { text, problems: checked.problems };
    const { policy } = checked;
    const points = openPoints(this.counted());
    return { text, policy, intended: await this.#intended(policy), points };
  }

  async #intended(policy: Policy): Promise<Policy> {
    if (this.image === null) return policy;
    const image = `${this.image}@sha256:${'0'.repeat(64)}`;
    const known = withImage(this.counted(), { ok: true, image, platforms: [], notes: [] });
    const checked = known.ok ? await checkPolicyText(policyFile(known.draft)) : null;
    return checked?.ok ? checked.policy : policy;
  }

  /** Remembers what a test run showed, for exactly these tests. */
  recordTry(policy: Policy, works: boolean): void {
    this.#tried = { tests: testsOf(policy), works };
  }

  triedState(policy: Policy): Tried {
    if (this.#tried?.tests !== testsOf(policy)) return 'not_tried';
    return this.#tried.works ? 'works' : 'fails';
  }

  get image(): string | null {
    return imageToResolve(this.counted());
  }

  /** The same, when what the files of the project say were accepted as well. */
  get imageOfProject(): string | null {
    return imageToResolve(this.#those((entry) => !this.#open.has(entry) || whose(entry) === 'project'));
  }

  /** One anonymous request to the registry of the image. Ask the person first. Returns what they should know. */
  async pinImage(fetcher: typeof fetch): Promise<string[]> {
    const name = this.image;
    if (name === null) return [];
    const found = await resolveImage(name, fetcher);
    const counted = this.counted()['test_plan.image'];
    this.#edit(withImage({ ...this.draft, 'test_plan.image': counted }, found), 'test_plan.image');
    return found.ok ? found.notes : [];
  }

  /** What comes after the file: that help because they want it since just now, one question about it, or nothing. */
  get law(): 'begin' | 'offer' | null {
    if (this.asked_about_law && !this.#hadLaw) return 'begin';
    return this.wished ? null : 'offer';
  }

  /** Saving takes the watch out of a file that asked for it. */
  get endsWatch(): boolean {
    return endsWatch(this.before, this.fileText);
  }

  /** The person thinks better of it. */
  keepWatch(): void {
    this.change('watch', ['true']);
  }

  /** Only after the person pressed the button or chose it at a terminal. `off` is what `endsWatch` needs. */
  async save(off: SwitchOff | null = null): Promise<Saved> {
    const result = await this.result();
    if (result.problems) throw new CliError(EXIT.problem, problemText(result.problems));
    const { policy } = result;
    return {
      file: writePolicy(this.folder, result.text, this.before, off),
      policy,
      tried: this.triedState(policy),
      warnings: await allWarnings(policy, result.text, this.folder),
      is_first: this.before === null,
    };
  }
}

/** Opens exactly the folder that a person or their agent program named. */
export function namedFolder(cwd: string, named: string | undefined): Folder {
  const target = path.resolve(cwd, named ?? '.');
  try {
    return new Folder(target);
  } catch {
    throw new CliError(
      EXIT.usage,
      `${target} is not a folder.`,
      `Go to your project first, or name it: ${PRODUCT.bin} policy init <folder>`,
    );
  }
}

/** The same, but from inside a Git repository its top. A file for GitHub would never be found anywhere else. */
export function projectFolder(cwd: string, named: string | undefined): Folder {
  const folder = namedFolder(cwd, named);
  for (let top = folder.root; ; top = path.dirname(top)) {
    if (lstatOrNull(path.join(top, '.git'))) return new Folder(top);
    if (top === path.dirname(top)) return folder;
  }
}
