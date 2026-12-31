import { DEFAULT_LABEL, oneLine, PLATFORM_LIMITS, POLICY_PATH, shorten } from '@invitedhands/protocol';
import { byMaintainer, writable } from './edit.ts';
import { infoOf, SETTING_NAMES, type Setting } from './settings.ts';
import type { Entry, PolicyDraft } from './types.ts';

/**
 * Writes the policy file. Every text is quoted as JSON, which is also YAML, so nothing in it can become a setting. The
 * same draft always gives the same bytes. A comment says where a rule comes from, so that a maintainer can check it later.
 */

/** Said once at the setting itself, because this is where a maintainer reads the file. */
const NOTES: Partial<Record<Setting, string>> = {
  'volunteers.only': 'Nobody else can write, review or test for you. They have no other rights through this.',
  'tasks.eligible_labels': 'Putting this label on an issue approves that one issue. Nothing else is touched.',
  'tasks.approvers': 'Only labels applied by these accounts count.',
  'tasks.type_labels.bugfix': 'Your own labels, so that the kind of work is clear.',
  'about.purpose': 'Every AI that works for you gets this. It changes no other setting.',
  'changes.protected_paths':
    'Always protected, also without a line here: workflows, dependencies, build files, linter settings, licences.',
  'quality.require_independent_test_run':
    'true: a volunteer runs your tests before you see a change. false: no volunteer runs anything, and your own tests on the pull request are enough for you.',
  'quality.security_reviewers':
    'Only the AI of these accounts does the security review, again for every version. Work waits until they have time.',
  'quality.trusted_reviewers':
    'The AI of these accounts has the last look at every finished change. It becomes a pull request only after that, so work waits until they have time.',
  'quality.own_checks_after_days':
    'If no volunteer comes, your own AI may finish the checks after so many days. 0: right away. never: only volunteers check.',
  'quality.suggest_restart_after':
    'After so many reviews that found something serious, the reviewers may say that the change should begin again. never: they cannot.',
  'quality.ask_me_after':
    'After so many versions of one change, it waits for you. never: only you end such a change.',
  'submission.mode': 'preview: you receive nothing. verified_only: one checked pull request at a time.',
  'review_checklist.correctness': 'Reviewers answer each one. A "no" stops the change.',
  'review_checklist.security': 'The same for security.',
  cra: 'Seven more questions in every security review of code. This does not say that the law applies to you, or that you comply.',
  watch:
    'The computers of people who help you say when a new version of your packages looks unusual. Switching this off takes 14 days.',
  'test_plan.image': 'Pinned, so that everybody runs exactly the same tools.',
  'test_plan.prepare': 'Only these commands reach a network, and there only the public package registries.',
  'test_plan.checks': 'What passed before a change must pass after it.',
};

type Detail = 'full' | 'places' | 'none';

export function policyFile(draft: PolicyDraft): string {
  // Comments count towards the size limit of the file, and the rules matter more.
  for (const detail of ['full', 'places'] as const) {
    const text = render(draft, detail);
    if (Buffer.byteLength(text) <= PLATFORM_LIMITS.policyBytes) return text;
  }
  return render(draft, 'none');
}

function render(draft: PolicyDraft, detail: Detail): string {
  const { draft: now, plan_waits, waiting } = writable(draft);
  const lines = [
    `# What this project wants from volunteers and their AI. Lives in ${POLICY_PATH}.`,
    '# "enabled: false" stops all work by volunteers at once, and so does deleting this file.',
    'version: 1',
    `enabled: ${now.enabled?.[0]?.value === 'false' ? 'false' : 'true'}`,
  ];
  const work = waiting.length > 0 || (now['tasks.types']?.length ?? 0) > 0;
  const complete: PolicyDraft = {
    ...now,
    // The three choices that a maintainer looks for first are always visible, also when they are the default. A project
    // that wants no work from volunteers has no use for them.
    ...(work && {
      'tasks.eligible_labels': now['tasks.eligible_labels'] ?? [byMaintainer(DEFAULT_LABEL)],
      'tasks.types': now['tasks.types'] ?? [],
      'submission.mode': now['submission.mode'] ?? [byMaintainer('preview')],
    }),
  };
  const groups: string[] = [];
  for (const setting of SETTING_NAMES) {
    const entries = complete[setting];
    const waits = setting === 'tasks.types' && waiting.length > 0;
    if (setting === 'enabled' || !entries || (entries.length === 0 && !waits)) continue;
    const parts = setting.split('.');
    const name = parts.pop()!;
    let depth = 0;
    while (depth < parts.length && groups[depth] === parts[depth]) depth++;
    groups.length = depth;
    if (depth === 0) lines.push('');
    for (; depth < parts.length; depth++) {
      lines.push(`${'  '.repeat(depth)}${parts[depth]}:`);
      groups.push(parts[depth]!);
    }
    if (waits)
      lines.push(
        `${'  '.repeat(depth)}# ${entries.length > 0 ? 'Also wanted' : 'Wanted'}, once your tests can run here: ${waiting.join(', ')}.`,
      );
    // What the file does not name is off.
    if (entries.length === 0) lines.push(`${'  '.repeat(depth)}${name}: []`);
    else lines.push(...renderSetting(setting, name, entries, '  '.repeat(depth), detail));
  }
  if (plan_waits) lines.push('', ...waitingPlan(draft, detail));
  return `${lines.join('\n')}\n`;
}

function renderSetting(
  setting: Setting,
  name: string,
  entries: readonly Entry[],
  indent: string,
  detail: Detail,
): string[] {
  const { form } = infoOf(setting);
  const note = NOTES[setting];
  const lines = note && detail === 'full' ? [`${indent}# ${note}`] : [];
  if (form === 'lines') return [...lines, ...renderText(name, entries, indent, detail)];
  const comments = entries.map((entry) => commentOn(entry, detail));
  if (form === 'one')
    return [
      ...lines,
      ...(comments[0] ? [`${indent}# ${comments[0]}`] : []),
      `${indent}${name}: ${scalar(setting, entries[0]!)}`,
    ];
  if (
    comments.every((comment) => comment === null) &&
    entries.length <= 6 &&
    !setting.startsWith('review_checklist')
  )
    return [...lines, `${indent}${name}: [${entries.map((entry) => scalar(setting, entry)).join(', ')}]`];
  lines.push(`${indent}${name}:`);
  for (const [index, entry] of entries.entries()) {
    // The same reason for several values in a row is said once.
    if (comments[index] && comments[index] !== comments[index - 1])
      lines.push(`${indent}  # ${comments[index]}`);
    lines.push(`${indent}  - ${scalar(setting, entry)}`);
  }
  return lines;
}

const WORDS = /^[a-z][a-z_-]*$/;
/** YAML 1.1 readers, which other tools may use, take these for yes and no. */
const SWITCHES = new Set(['yes', 'no', 'on', 'off', 'true', 'false', 'null', 'y', 'n']);

function scalar(setting: Setting, { value }: Entry): string {
  const { holds } = infoOf(setting);
  if (holds === 'number' && /^\d{1,9}$/.test(value)) return String(Number(value));
  if (holds === 'yes_no' && (value === 'true' || value === 'false')) return value;
  return WORDS.test(value) && !SWITCHES.has(value) ? value : JSON.stringify(value);
}

/** Several lines as a block. JSON is the way out for a text that a block would change. */
function renderText(name: string, entries: readonly Entry[], indent: string, detail: Detail): string[] {
  const text = entries.map(({ value }) => value).join('\n');
  const places = distinct(entries.flatMap(({ source }) => (source ? [`${source.path}:${source.line}`] : [])));
  const own = entries.filter(({ by, source }) => by === 'assistant' && !source).length;
  const from = [
    ...(places.length > 0 ? [`From ${places.map((place) => oneLine(place)).join(', ')}.`] : []),
    ...(own > 0
      ? [
          `${own} of ${entries.length} ${entries.length === 1 ? 'rule was' : 'rules were'} suggested by your assistant without a source.`,
        ]
      : []),
  ];
  const lines = text.split('\n');
  const block =
    lines[0]!.trim() !== '' &&
    !/^\s/.test(lines[0]!) &&
    lines.at(-1)!.trim() !== '' &&
    !/[ \t]$/m.test(text) &&
    !/^\t/m.test(text);
  return [
    ...(from.length > 0 && detail !== 'none' ? [`${indent}# ${shorten(from.join(' '), 400)}`] : []),
    ...(block
      ? [`${indent}${name}: |-`, ...lines.map((line) => (line === '' ? '' : `${indent}  ${line}`))]
      : [`${indent}${name}: ${JSON.stringify(text)}`]),
  ];
}

const distinct = (items: string[]): string[] => [...new Set(items)];

/** Where a value comes from, on one line. Everything in it was written by others, so nothing invisible gets through. */
function commentOn({ by, reason, source }: Entry, detail: Detail): string | null {
  if (detail === 'none') return null;
  const said = reason && detail === 'full' ? shorten(oneLine(reason), 200) : '';
  const why = said === '' ? null : said[0]!.toUpperCase() + said.slice(1);
  if (source) {
    const place = `${oneLine(source.path)}:${source.line}`;
    // Our own reason says more than the line that it follows from.
    if (by === 'files' && why) return `${why} (${place})`;
    return detail === 'full' ? `From ${place}: ${shorten(oneLine(source.quote), 100)}` : `From ${place}`;
  }
  if (by === 'assistant') return why ? `Suggested by your assistant: ${why}` : 'Suggested by your assistant.';
  return by === 'files' ? why : null;
}

/** A plan that cannot run yet is kept as a comment, so that nothing gets lost and the file still works. */
function waitingPlan(draft: PolicyDraft, detail: Detail): string[] {
  const plan = SETTING_NAMES.filter((name) => name.startsWith('test_plan.'));
  const lines = plan.flatMap((setting) => {
    const entries = draft[setting];
    return entries && entries.length > 0
      ? renderSetting(setting, setting.slice('test_plan.'.length), entries, '  ', detail)
      : [];
  });
  if (lines.length === 0) return [];
  return [
    '# Your own commands are ready, but the container image is not. Until then no work that needs them is accepted.',
    '# Add the image with its digest, remove the "# " in front of these lines, and write "test_profile: custom" under "quality:".',
    '# test_plan:',
    ...(draft['test_plan.image'] ? [] : ['#   image: "docker.io/library/<name>:<version>@sha256:<digest>"']),
    ...lines.map((line) => `# ${line}`.trimEnd()),
  ];
}
