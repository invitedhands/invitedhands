import { POLICY_PATH, PRODUCT, type TaskType } from '@invitedhands/protocol';
import { z } from 'zod';
import type { Condition, Interpretation, Rules, SourceAdapter } from '../contract.ts';
import { checkShape, parseYaml, plain } from '../text.ts';

/** ai-policy.yaml (github.com/cedricbonhomme/ai-policy): what a project asks of AI contributions. A guard only. */

const FILES = ['ai-policy.yaml', 'ai-policy.yml', '.well-known/ai-policy.yaml', '.well-known/ai-policy.yml'];
/** Written for people. Software cannot tell a ban in them from a welcome. */
export const PROSE_FILES: readonly string[] = ['AI_POLICY.md', '.github/AI_POLICY.md'];

const text = z.string().max(4000);
const REQUIREMENTS = [
  'tests-pass',
  'new-tests-required',
  'ci-green',
  'type-check',
  'no-generated-in-security-paths',
  'provenance-attested',
  'prompt-logs-retained',
  'no-sensitive-data-to-3p',
  'reproduced',
] as const;
const stanceFields = {
  stance: z.enum(['disallowed', 'assisted', 'generated']).optional(),
  disclosure: z.enum(['prohibited', 'none', 'encouraged', 'required']).optional(),
  humanReview: z.enum(['none', 'required']).optional(),
  accountability: z.literal('contributor').optional(),
  requirements: z.array(z.enum(REQUIREMENTS)).max(20).optional(),
  notes: text.optional(),
};
const StanceSchema = z.strictObject(stanceFields);
const ScopeSchema = z.enum([
  'code',
  'docs',
  'tests',
  'comments',
  'issue-descriptions',
  'pull-request-descriptions',
  'commit-messages',
  'translations',
  'media',
  'security-reports',
]);
type Stance = z.output<typeof StanceSchema>;
type ContentScope = z.output<typeof ScopeSchema>;

/** Parts that cannot change what we may do. Their inside is not checked. */
const informational = z.unknown().optional();

/** Strict on purpose: a field we do not know might be a ban. */
const FileSchema = z.strictObject({
  version: z.literal(1),
  summary: z.enum(['neutral', 'permissive', 'mixed', 'restrictive', 'disallowed']).optional(),
  statement: text.optional(),
  guardrailsRef: text.optional(),
  status: z.enum(['adopted', 'draft', 'under-discussion']).optional(),
  since: text.optional(),
  undecided: z.array(z.string().max(60)).max(40).default([]),
  exceptions: z.boolean().optional(),
  concerns: informational,
  defaults: StanceSchema.optional(),
  assertions: z
    .array(z.strictObject({ ...stanceFields, scope: ScopeSchema }))
    .max(40)
    .default([]),
  allowedUses: informational,
  review: z
    .strictObject({
      aiAssist: z.enum(['disallowed', 'permitted']).optional(),
      humanDecision: z.enum(['none', 'required']).optional(),
      notes: text.optional(),
    })
    .optional(),
  newContributors: z
    .strictObject({
      stance: z.enum(['disallowed', 'assisted']).optional(),
      issuesHumanOnly: z.boolean().optional(),
      notes: text.optional(),
    })
    .optional(),
  autonomousAgents: z
    .strictObject({ allowed: z.boolean().optional(), attestation: informational, notes: text.optional() })
    .optional(),
  priorArrangement: z
    .strictObject({
      appliesTo: z.array(z.enum(['agent-submissions', 'bulk-changes', 'ai-generated-prs'])).optional(),
      basis: z.enum(['accepted-issue', 'reviewer-agreement', 'governance-body', 'discussion']).optional(),
      notes: text.optional(),
    })
    .optional(),
  actorExceptions: z
    .array(
      z.strictObject({
        actor: z.string().max(100),
        autonomousAgentsAllowed: z.boolean().optional(),
        notes: text.optional(),
      }),
    )
    .max(50)
    .default([]),
  disclosureFormat: z.looseObject({}).optional(),
  enforcement: informational,
  signoff: z.enum(['none', 'dco', 'cla']).optional(),
  models: z
    .strictObject({
      policy: z
        .strictObject({ openness: z.record(z.string(), z.string()).optional(), notes: text.optional() })
        .optional(),
    })
    .optional(),
});
type AiPolicy = z.output<typeof FileSchema>;

const SUMMARY_STANCE = {
  permissive: 'generated',
  mixed: 'generated',
  restrictive: 'assisted',
  disallowed: 'disallowed',
} as const;

/** Every scope in which our work contains AI-written content. A change to code comes with its tests. */
const CONTENT: Record<TaskType, ContentScope[]> = {
  bugfix: ['code', 'tests'],
  tests: ['tests'],
  documentation: ['docs'],
  improvement: ['code', 'tests'],
};
/** Each pull request contains a summary the agent wrote, whatever the task type. */
const EVERY_PULL_REQUEST: ContentScope[] = ['pull-request-descriptions', 'commit-messages'];
const TYPES = Object.keys(CONTENT) as TaskType[];

/** What a person must confirm. Null means our gate already proves it for work with code. */
const CONFIRM: Record<(typeof REQUIREMENTS)[number], string | null> = {
  'tests-pass': null,
  'new-tests-required': null,
  'no-sensitive-data-to-3p': null,
  'ci-green': "The project's own CI passes with this change.",
  'type-check': "The project's type check passes with this change.",
  'no-generated-in-security-paths':
    'This change touches no code that the project calls security-sensitive in its AI policy.',
  'provenance-attested': "I have the right to submit every part of this change under the project's licence.",
  'prompt-logs-retained':
    'I have kept the prompts and outputs behind this change and can show them on request.',
  reproduced: 'I have reproduced the reported problem myself.',
};

/** Nobody on our side reads a change before the maintainer does, so only a person can make these two true. */
const REVIEWED = 'I have personally reviewed, understood and tested this change.';
const ANSWERS = 'I answer for all of this change, including every part that AI wrote.';

function inconsistent(policy: AiPolicy): boolean {
  if (policy.summary === undefined) return false;
  if (policy.summary !== 'neutral') return policy.defaults?.stance !== SUMMARY_STANCE[policy.summary];
  return Boolean(
    policy.defaults ||
      policy.assertions.length ||
      policy.undecided.length ||
      policy.review ||
      policy.newContributors ||
      policy.autonomousAgents ||
      policy.priorArrangement ||
      policy.actorExceptions.length ||
      policy.models,
  );
}

/** What the file says about us by name. With two entries for us, a no counts. */
function saidAboutUs({ actorExceptions }: AiPolicy): boolean | undefined {
  const said = actorExceptions
    .filter(({ actor }) => actor.toLowerCase() === PRODUCT.slug)
    .map(({ autonomousAgentsAllowed }) => autonomousAgentsAllowed);
  return said.includes(false) ? false : said.find((one) => one !== undefined);
}

/** A ban that applies to all our work, as the end of a sentence that starts with the file name. */
function ban(policy: AiPolicy): string | null {
  const open = (field: string): boolean => policy.undecided.includes(field);
  const own = saidAboutUs(policy);
  if (own === false) return `does not allow the actor ${PRODUCT.slug}`;
  const agents = policy.autonomousAgents?.allowed;
  if (!own && (agents === false || (agents === undefined && open('autonomousAgents')))) {
    const why =
      agents === false ? 'sets autonomousAgents.allowed: false' : 'leaves autonomousAgents undecided';
    return `${why}. If you do want this work, add an actorExceptions entry with actor: ${PRODUCT.slug} and autonomousAgentsAllowed: true`;
  }
  const gated = policy.priorArrangement?.appliesTo?.filter((kind) => kind !== 'bulk-changes') ?? [];
  if (gated.length > 0 && policy.priorArrangement?.basis !== 'accepted-issue') {
    return `asks for agreement before ${gated.join(' and ')}. Use basis: accepted-issue if your label on an issue is that agreement`;
  }
  const openness = Object.values(policy.models?.policy?.openness ?? {});
  if (openness.some((value) => value !== 'any'))
    return 'limits which models may be used, and nothing can prove which model did the work';
  if (policy.newContributors?.stance)
    return 'has a rule of its own for new contributors (newContributors.stance), and this tool cannot see who is new. Take that line out if new contributors may do the same as everybody else';
  return null;
}

/** The stricter reading of one content scope: a scope's own fields replace the defaults, field by field. */
function resolved(policy: AiPolicy, scope: ContentScope): Stance {
  let result: Stance = { ...policy.defaults };
  for (const { scope: name, ...fields } of policy.assertions)
    if (name === scope) result = { ...result, ...fields };
  return result;
}

function scopeProblem(policy: AiPolicy, scope: ContentScope): string | null {
  const { stance, disclosure } = resolved(policy, scope);
  if (disclosure === 'prohibited')
    return `forbids disclosing AI use for ${scope}, and this tool always discloses it`;
  if (stance === 'disallowed') return `does not accept AI-written ${scope}`;
  if (stance === 'assisted') return `accepts only minor AI help with ${scope}, and here an agent writes it`;
  if (stance === undefined && policy.undecided.includes('defaults.stance'))
    return `has not decided yet whether AI may write ${scope}`;
  return null;
}

/** `guidelines`: what our own policy file names there. Null when the project has no policy file of ours. */
function interpretPolicyFile(
  path: string,
  content: string,
  guidelines: readonly string[] | null,
): Interpretation {
  const forbid = (what: string): Interpretation => ({ kind: 'forbids', reason: `${path} ${what}.` });
  const yaml = parseYaml(content);
  if (!yaml.ok)
    return forbid(`${yaml.problem}. It may contain a ban, so nothing starts until it is corrected`);
  const parsed = checkShape(FileSchema, yaml.value);
  if (!parsed.ok)
    return forbid(`${parsed.problem}. It may contain a ban, so nothing starts until it is corrected`);
  const policy = parsed.value;
  if (inconsistent(policy)) return forbid('has a summary that contradicts its other fields');

  const general = ban(policy) ?? EVERY_PULL_REQUEST.map((scope) => scopeProblem(policy, scope)).find(Boolean);
  if (general) return forbid(general);
  const problems = new Map(
    TYPES.map((type) => [type, CONTENT[type].map((scope) => scopeProblem(policy, scope)).find(Boolean)]),
  );
  const types = TYPES.filter((type) => !problems.get(type));
  if (types.length === 0) return forbid([...new Set(problems.values())].join('; it also '));

  const rules: Rules = { limits: {}, conditions: [] };
  if (types.length < TYPES.length) rules.limits.types = types;
  if (policy.signoff === 'dco' || policy.signoff === 'cla') rules.limits.sign_off = policy.signoff;
  if (policy.newContributors?.issuesHumanOnly)
    rules.limits.excluded_labels = ['good first issue', 'good-first-issue', 'first-timers-only'];
  // Software enforces our own file, and the assistants get the text of the files that it names.
  const known = guidelines !== null && [POLICY_PATH, ...guidelines].includes(statementFile(policy));
  rules.conditions.push(...confirmations(policy, path, types, known));
  return { kind: 'restricts', ...rules };
}

/** Such as `CONTRIBUTING.md` for `./CONTRIBUTING.md#ai`. An address on the web stays what it is. */
const statementFile = ({ statement = '' }: AiPolicy): string =>
  statement.replace(/^\.\//, '').replace(/#.*$/, '');

/** Whether the file says that nobody has to write and post each action: to all agents, or to us by name. */
const mayActAlone = (policy: AiPolicy): boolean =>
  policy.autonomousAgents?.allowed === true || saidAboutUs(policy) === true;

/** The file itself says that its fields are not the whole policy. `known`: we know what the rest says. */
function needsReading(policy: AiPolicy, known: boolean): boolean {
  const notes = [
    policy.autonomousAgents,
    policy.priorArrangement,
    policy.newContributors,
    policy.models?.policy,
  ];
  // A question that the file does not mention is answered in the statement, says the format.
  const elsewhere = policy.exceptions || (policy.statement !== undefined && !mayActAlone(policy));
  return Boolean((elsewhere && !known) || policy.undecided.length || notes.some((part) => part?.notes));
}

function confirmations(policy: AiPolicy, path: string, types: TaskType[], known: boolean): Condition[] {
  const wanted = new Map<string, TaskType[]>();
  const ask = (statement: string, type: TaskType): void => {
    wanted.set(statement, [...(wanted.get(statement) ?? []), type]);
  };
  for (const type of types) {
    const effective = [...CONTENT[type], ...EVERY_PULL_REQUEST].map((scope) => resolved(policy, scope));
    for (const requirement of new Set(effective.flatMap((stance) => stance.requirements ?? []))) {
      const statement = CONFIRM[requirement];
      if (statement) ask(statement, type);
      else if (requirement === 'tests-pass' && type === 'documentation')
        ask("The project's existing tests pass with this change.", type);
    }
    if (effective.some((stance) => stance.humanReview === 'required')) ask(REVIEWED, type);
    // "Whoever submits, or runs the agent that does": the volunteer, wherever agents may act alone.
    if (!mayActAlone(policy) && effective.some((stance) => stance.accountability)) ask(ANSWERS, type);
    if (policy.disclosureFormat && effective.some((stance) => stance.disclosure === 'required'))
      ask(`This pull request discloses AI use in the form that ${path} asks for.`, type);
    // A neutral file has no stance by its nature, but what it refers to still has to be read.
    const unsaid = policy.summary !== 'neutral' && effective.some((s) => !s.stance || s.notes);
    if (needsReading(policy, known) || unsaid) {
      const where = policy.statement ? ` (${plain(policy.statement, 200)})` : '';
      ask(`I have read ${path} and the project's AI policy${where}, and this change follows both.`, type);
    }
  }
  return [...wanted].map(([statement, forTypes]) => ({
    kind: 'sponsor_confirms',
    types: forTypes,
    statement,
  }));
}

export const aiPolicy: SourceAdapter = {
  id: 'ai-policy',
  repo_files: [...FILES, ...PROSE_FILES],
  interpretRepository(files, repo) {
    const merged: Rules = { limits: {}, conditions: [] };
    let found = false;
    // The format lets the first file win. Two files that disagree are a risk, so here each one must be satisfied.
    for (const path of FILES) {
      const content = files[path] ?? null;
      if (content === null) continue;
      found = true;
      const result = interpretPolicyFile(
        path,
        content,
        repo.policy_text === null ? null : (repo.guidelines ?? []),
      );
      if (result.kind !== 'restricts') return result;
      merged.conditions.push(...result.conditions);
      const { types, sign_off: signOff, excluded_labels: labels } = result.limits;
      if (types) {
        merged.limits.types = types.filter((type) => merged.limits.types?.includes(type) ?? true);
        if (merged.limits.types.length === 0)
          return {
            kind: 'forbids',
            reason: `Your AI policy files (${FILES.join(', ')}) leave no accepted task type.`,
          };
      }
      if (labels) merged.limits.excluded_labels = labels;
      if (signOff && merged.limits.sign_off && merged.limits.sign_off !== signOff)
        return {
          kind: 'forbids',
          reason: `${path} asks for a different sign-off than your other AI policy file.`,
        };
      if (signOff) merged.limits.sign_off = signOff;
    }
    for (const path of PROSE_FILES) {
      if ((files[path] ?? null) === null) continue;
      found = true;
      // The maintainer has said that it fits our kind of help, so the assistants read it and no person has to.
      if (repo.guidelines?.includes(path)) continue;
      merged.conditions.push({
        kind: 'sponsor_confirms',
        types: TYPES,
        statement: `I have read ${path} in the project and this change follows it.`,
      });
    }
    return found ? { kind: 'restricts', ...merged } : { kind: 'absent' };
  },
};
