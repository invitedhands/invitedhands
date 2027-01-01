import {
  findSecrets,
  hidesProse,
  oneLine,
  pathProblem,
  protectedBy,
  redactSecrets,
  shorten,
} from '@invitedhands/protocol';
import { Folder } from '../discovery/folder.ts';
import { alwaysProtected, understoodAnyway } from './already.ts';
import { namedByCommand, protectedIn } from './behind.ts';
import { type CommandStage, commandProblem, ProjectCommands } from './commands.ts';
import { accept, valuesOf, withEntries } from './edit.ts';
import { assignsSecret, maySecret, ProjectFiles, sourceAt } from './files.ts';
import { type Drop, fitted } from './fit.ts';
import { imageName } from './image.ts';
import { withLiteral } from './literal.ts';
import { namesWord, personProblem, provesRole } from './people.ts';
import {
  type DraftAnswer,
  MAX_PROPOSALS,
  MAX_QUESTIONS,
  ProposalSchema,
  QuestionSchema,
  SourceSchema,
} from './prompt.ts';
import { infoOf, isSetting, type Setting } from './settings.ts';
import { npmTestProblem } from './survey.ts';
import type { CheckedDraft, Decision, Dropped, Entry, PolicyDraft, Question, Source } from './types.ts';
import { aboutWrittenPolicy, guidelineRoom, writtenPolicies } from './written-policy.ts';

/**
 * Decides what counts of an assistant's answer. The assistant has read files that anybody may have written, so its answer
 * is a proposal and nothing more: every source is looked up, every value is checked, and what allows more than our
 * defaults becomes a question. One bad entry never costs the good ones, and everything left out is listed with a reason.
 */

type Proposal = DraftAnswer['proposals'][number];
type Judged<T> = { ok: true; value: T } | { ok: false; why: string };

const no = (why: string): { ok: false; why: string } => ({ ok: false, why });
const yes = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

const NOT_SHOWN = '(not shown)';
const WRONG_FORM = 'it does not have the agreed form';

export function checkDraft(answer: unknown, named: string | Folder): CheckedDraft {
  const files = new ProjectFiles(typeof named === 'string' ? new Folder(named) : named);
  const project = new ProjectCommands(files);
  const dropped: Dropped[] = [];
  const drop = (what: string, value: unknown, why: string): void =>
    void dropped.push({ what, value: shown(value), why });
  const { proposals, questions, ai_ban } = parts(answer, drop);

  const entries = new Map<Setting, Entry[]>();
  const asked: Decision[] = [];
  for (const raw of proposals) {
    const what = nameOf(raw);
    const judged = judge(raw, files, project);
    if (!judged.ok) {
      drop(what, givenValue(raw), judged.why);
      continue;
    }
    const { setting, entry } = judged.value;
    const { form, question, allows_more } = infoOf(setting);
    const before = [...(entries.get(setting) ?? []), ...asked.filter((item) => item.setting === setting)];
    if (before.some(({ value }) => value.toLowerCase() === entry.value.toLowerCase())) {
      drop(what, entry.value, 'it was proposed twice');
    } else if (form === 'one' && before.length > 0) {
      drop(what, entry.value, 'only one value is possible, and another one came first');
    } else if (question && (allows_more?.(entry.value) ?? true)) {
      asked.push({
        setting,
        value: entry.value,
        now: [],
        question,
        by: 'assistant',
        reason: entry.reason,
        source: entry.source,
      });
    } else entries.set(setting, [...(entries.get(setting) ?? []), entry]);
  }

  let draft: PolicyDraft = {};
  for (const [setting, list] of entries) draft = withEntries(draft, setting, list);
  draft = withFittingTests(draft, files, project, drop);
  draft = withoutNamedByCommands(fitted(draft, drop), drop);
  draft = fitted(protectedIn(draft, project, drop), drop);
  const policies = writtenPolicies((path) => files.has(path));
  draft = withRoomFor(policies, draft, drop);
  const ban = ai_ban === null ? null : banIn(ai_ban, policies, files);
  if (ban && !ban.ok) drop('ai_ban', isRecord(ai_ban) ? ai_ban.quote : ai_ban, ban.why);
  const decisions = withPolicies(policies, together(asked, drop), ban?.ok ? ban.value : null, draft);
  return {
    draft: withLiteral(draft, project),
    decisions: possible(decisions, draft, drop),
    questions: checkQuestions(questions, drop),
    dropped,
  };
}

const holdsSecret = (text: string): boolean => findSecrets(text).length > 0 || assignsSecret(text);

/** A value for the list of what was left out. It never repeats a secret or hidden characters. */
function shown(value: unknown): string {
  const text = typeof value === 'string' ? value : value === undefined ? '' : (JSON.stringify(value) ?? '');
  if (!text.isWellFormed() || hidesProse(text) || holdsSecret(text)) return NOT_SHOWN;
  return shorten(oneLine(text), 200);
}

function parts(answer: unknown, drop: Drop): { proposals: unknown[]; questions: unknown[]; ai_ban: unknown } {
  const { proposals, questions, ai_ban = null } = isRecord(answer) ? answer : {};
  if (!Array.isArray(proposals)) drop('answer', undefined, WRONG_FORM);
  if (Array.isArray(proposals) && proposals.length > MAX_PROPOSALS)
    drop('answer', `${proposals.length - MAX_PROPOSALS} more proposals`, `only ${MAX_PROPOSALS} are read`);
  return {
    proposals: Array.isArray(proposals) ? proposals.slice(0, MAX_PROPOSALS) : [],
    questions: Array.isArray(questions) ? questions : [],
    ai_ban,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const givenValue = (raw: unknown): unknown => (isRecord(raw) ? raw.value : raw);
const nameOf = (raw: unknown): string =>
  isRecord(raw) && typeof raw.setting === 'string' && isSetting(raw.setting) ? raw.setting : 'proposal';

function judge(
  raw: unknown,
  files: ProjectFiles,
  project: ProjectCommands,
): Judged<{ setting: Setting; entry: Entry }> {
  const parsed = ProposalSchema.safeParse(raw);
  if (!parsed.success) return no(formProblem(raw));
  const proposal = parsed.data;
  const unsafe = unsafeText(proposal.value, proposal.reason);
  if (unsafe) return no(unsafe);
  const source = proposal.source && verified(proposal.source, files);
  if (source && !source.ok) return source;
  const value = checkedValue(proposal, source?.value ?? null, files, project);
  if (!value.ok) return value;
  const reason = shorten(oneLine(proposal.reason), 300) || null;
  const entry: Entry = { value: value.value, by: 'assistant', reason, source: source?.value ?? null };
  return yes({ setting: proposal.setting, entry });
}

function unsafeText(...all: string[]): string | null {
  if (all.some((text) => !text.isWellFormed() || hidesProse(text)))
    return 'it contains characters that nobody can see';
  return all.some(holdsSecret) ? 'it looks like it contains a password or a key' : null;
}

function formProblem(raw: unknown): string {
  if (!isRecord(raw) || typeof raw.setting !== 'string') return WRONG_FORM;
  if (!isSetting(raw.setting)) return `there is no setting "${shown(raw.setting)}"`;
  return infoOf(raw.setting).ask ? WRONG_FORM : 'only the maintainer can choose this';
}

/** The quote must be in this file, on one line. A wrong line number is a slip and gets corrected. */
function verified(source: NonNullable<Proposal['source']>, files: ProjectFiles): Judged<Source> {
  const unsafe = unsafeText(source.path, source.quote);
  if (unsafe) return no(unsafe);
  const path = source.path.replace(/^\.\//, '');
  if (pathProblem(path) !== null) return no('its source is not a file of this project');
  if (maySecret(path)) return no('its source is a file that may hold secrets');
  const lines = files.lines(path);
  if (!lines) return no(`its source ${path} does not exist or cannot be read`);
  const quote = source.quote.trim();
  const there = lines.flatMap((text, index) => (quote !== '' && text.includes(quote) ? [index + 1] : []));
  if (there.length === 0) return no(`the quote is not in ${path}`);
  const line = there.reduce((best, next) =>
    Math.abs(next - source.line) < Math.abs(best - source.line) ? next : best,
  );
  // A few letters are in almost every file, so they prove nothing.
  if (quote.replace(/[^\p{L}\p{N}]/gu, '').length < 6 && lines[line - 1]!.trim() !== quote)
    return no('the quote is too short to show anything');
  if (!sourceAt(path, lines, line)) return no(`line ${line} of ${path} cannot be shown`);
  return yes({ path, line, quote: quote.length > 200 ? sourceAt(path, [quote], 1)!.quote : quote });
}

const STAGES: Partial<Record<Setting, CommandStage>> = {
  'test_plan.prepare': 'prepare',
  'test_plan.tests': 'tests',
  'test_plan.checks': 'checks',
};

/** What the format itself cannot know about a value. */
function checkedValue(
  proposal: Proposal,
  source: Source | null,
  files: ProjectFiles,
  project: ProjectCommands,
): Judged<string> {
  const { setting } = proposal;
  // A rule is one line in the file, so that its place there can be found and it can be deleted alone.
  const value =
    infoOf(setting).form === 'lines'
      ? `- ${oneLine(proposal.value).replace(/^[-*•](?:\s+|$)/, '')}`
      : proposal.value.trim();
  if (value === '' || value === '- ') return no('it is empty');
  const stage = STAGES[setting];
  if (stage) {
    const problem = commandProblem(value, stage, project);
    return problem ? no(problem) : yes(value);
  }
  if (setting === 'test_plan.image') {
    const image = imageName(value);
    return image.ok ? yes(image.name) : no(image.problem);
  }
  if (setting.startsWith('tasks.type_labels.') && understoodAnyway(value))
    return no('this label is understood without a line in the file');
  if (setting === 'quality.require_independent_test_run' && value === 'true')
    return no('this is so in every project, also without a line in the file');
  if (setting === 'test_plan.timeout_minutes' && !/\d/.test(proposal.source?.quote ?? ''))
    return no('no quote from the project names a time');
  if (setting === 'tasks.approvers' || setting === 'quality.trusted_reviewers') {
    const login = value.replace(/^@/, '');
    const problem = personProblem(login);
    if (problem) return no(problem);
    if (!source || !namesWord(source.quote, login)) return no('no quote from the project names this account');
    return setting === 'tasks.approvers' || provesRole(login, source, files.lines(source.path) ?? [])
      ? yes(login)
      : no('this line does not say that the account looks after the project');
  }
  if (setting === 'changes.protected_paths' || setting === 'changes.allowed_paths')
    return pattern(setting, value);
  if (setting === 'guidelines' || setting === 'about.examples' || setting === 'about.threat_model') {
    const path = value.replace(/^\.\//, '');
    return pathProblem(path) === null && !maySecret(path) && files.lines(path)
      ? yes(path)
      : no('there is no such file that can be read');
  }
  return yes(value);
}

function pattern(setting: Setting, value: string): Judged<string> {
  const glob = value.replace(/^\.?\//, '').replace(/\/$/, '');
  if (
    glob === '' ||
    (setting === 'changes.protected_paths' && protectedBy([glob], 'any folder/any file.any'))
  )
    return no('it would stop every change');
  if (alwaysProtected(glob)) return no('this is protected in every project, also without a line in the file');
  return yes(glob);
}

const PLAN_OF_THEIR_OWN = ['test_plan.image', 'test_plan.prepare', 'test_plan.tests'] as const;

/** Makes the test profile and the commands fit together. */
function withFittingTests(
  draft: PolicyDraft,
  files: ProjectFiles,
  project: ProjectCommands,
  drop: Drop,
): PolicyDraft {
  let result = draft;
  const remove = (setting: Setting, why: string): void => {
    for (const { value } of result[setting] ?? []) drop(setting, value, why);
    result = withEntries(result, setting, []);
  };
  if (valuesOf(result, 'quality.test_profile')[0] === 'npm-test') {
    const problem = npmTestProblem(files) ?? commandProblem('npm test', 'tests', project);
    if (problem) remove('quality.test_profile', problem);
  }
  const own = PLAN_OF_THEIR_OWN.filter((setting) => result[setting]);
  const profile = result['quality.test_profile']?.[0]?.value;
  if (profile === 'custom' && own.length === 0 && !result['test_plan.checks'])
    remove('quality.test_profile', 'it needs an image and at least one command');
  else if (own.length > 0 && profile === undefined) {
    const reason = 'needed for the commands in test_plan';
    result = withEntries(result, 'quality.test_profile', [
      { value: 'custom', by: 'files', reason, source: null },
    ]);
  } else if (own.length > 0 && profile !== 'custom')
    for (const setting of own) remove(setting, `the test profile ${profile} brings its own`);
  return result;
}

/** Such a file is protected as long as the command is there, so a line for it would only repeat that. */
function withoutNamedByCommands(draft: PolicyDraft, drop: Drop): PolicyDraft {
  const setting = 'changes.protected_paths';
  const kept = (draft[setting] ?? []).filter(({ value }) => {
    const named = !/[*?]/.test(value) && namedByCommand(draft, value);
    if (named) drop(setting, value, 'a command in test_plan runs this file, so it is protected already');
    return !named;
  });
  return withEntries(draft, setting, kept);
}

/** The line that forbids contributions made with AI. A quote that is not there would accuse the project of a ban. */
function banIn(raw: unknown, policies: string[], files: ProjectFiles): Judged<Source> {
  const parsed = SourceSchema.safeParse(raw);
  if (!parsed.success) return no(WRONG_FORM);
  const source = verified(parsed.data, files);
  if (!source.ok || policies.includes(source.value.path)) return source;
  return no(`${source.value.path} is not one of the files for a written AI policy`);
}

/** The maintainer is asked about each written policy, whatever the assistant said or left out. */
function withPolicies(
  policies: string[],
  asked: Decision[],
  ban: Source | null,
  draft: PolicyDraft,
): Decision[] {
  const about = policies.map((path) => {
    const proposed = asked.find(({ setting, value }) => setting === 'guidelines' && value === path);
    return aboutWrittenPolicy(path, draft, ban?.path === path ? { forbids: ban } : proposed);
  });
  const others = asked.filter(({ setting, value }) => setting !== 'guidelines' || !policies.includes(value));
  return [...about, ...others];
}

/** Values that only make sense together become one question. */
function together(asked: Decision[], drop: Drop): Decision[] {
  const result: Decision[] = [];
  for (const decision of asked) {
    const { setting, value, reason, source } = decision;
    if (!infoOf(setting).together) {
      result.push(decision);
      continue;
    }
    const entry: Entry = { value, by: 'assistant', reason, source };
    const at = result.findIndex((item) => item.setting === setting);
    if (at < 0) result.push({ ...decision, entries: [entry] });
    else {
      const entries = [...result[at]!.entries!, entry];
      const joined = { ...result[at]!, entries, value: entries.map((item) => item.value).join(', ') };
      // Too many of them must not cost the others.
      const fits = accept({}, joined);
      if (fits.ok) result[at] = joined;
      else drop(setting, value, fits.problem);
    }
  }
  return result;
}

function withRoomFor(policies: string[], draft: PolicyDraft, drop: Drop): PolicyDraft {
  const own = draft.guidelines ?? [];
  const room = guidelineRoom(policies.length);
  for (const { value } of own.slice(room))
    drop('guidelines', value, 'the last place is kept for your written AI policy');
  return withEntries(draft, 'guidelines', own.slice(0, room));
}

/** Only what the format would accept after a yes is worth a question. */
function possible(asked: Decision[], draft: PolicyDraft, drop: Drop): Decision[] {
  return asked.flatMap((decision) => {
    const accepted = accept(draft, decision);
    if (accepted.ok) return [{ ...decision, now: valuesOf(draft, decision.setting) }];
    drop(decision.setting, decision.value, accepted.problem);
    return [];
  });
}

function checkQuestions(raw: unknown[], drop: Drop): Question[] {
  const questions: Question[] = [];
  for (const item of raw.slice(0, 50)) {
    const parsed = QuestionSchema.safeParse(item);
    const text = isRecord(item) ? item.question : item;
    if (!parsed.success) drop('question', text, WRONG_FORM);
    else if (questions.length >= MAX_QUESTIONS)
      drop('question', text, `there are at most ${MAX_QUESTIONS} questions`);
    else {
      const clean = (words: string): string => oneLine(redactSecrets(words));
      const question = clean(parsed.data.question);
      if (question === '') drop('question', text, 'it is empty');
      else questions.push({ question, why: clean(parsed.data.why), setting: parsed.data.setting });
    }
  }
  return questions;
}
