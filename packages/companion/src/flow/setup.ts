import { type Device, type Info, OwnerSchema, PRODUCT, ROLES, type Role } from '@invitedhands/protocol';
import { KNOWN_AGENTS } from '../agents.ts';
import { boardOrigin, Forgotten } from '../client.ts';
import { type Config, ConfigSchema } from '../config.ts';
import { type Context, NO_BOARD } from '../context.ts';
import { CliError, EXIT } from '../errors.ts';
import { findProgram } from '../platform/index.ts';
import { MINUTES_TO_WRITE } from '../policy/describe.ts';
import { RecordStore } from '../record/store.ts';
import { type Identity, NO_ACCOUNT, namesNoAccount } from '../state/key-store.ts';
import { type Choice, plural } from '../terminal.ts';
import { accountOfGist, GIST_AFTERWARDS, gistAt } from './proof.ts';

/** The questions of the first setup and what saving the answers means. The command and the local page share them. */

const { bin } = PRODUCT;

/** What somebody can do for a project, in any mix. The hint of each has to fit into one row of a form. */
export const PARTS = {
  review: {
    roles: ['correctness', 'security'],
    label: 'Review changes',
    hint: 'Reads a change and says what is wrong.',
  },
  write: {
    roles: ['implementer'],
    label: 'Write changes',
    hint: 'Small ones, as pull requests in your name.',
  },
  test: { roles: ['test_run'], label: 'Run tests', hint: 'Runs code of projects on this computer.' },
} as const satisfies Record<string, { roles: Role[]; label: string; hint: string }>;
export type Part = keyof typeof PARTS;
export const PART_NAMES = Object.keys(PARTS) as Part[];
const rolesIn = (part: Part): readonly Role[] => PARTS[part].roles;
export const rolesOf = (parts: readonly Part[]): Role[] =>
  ROLES.filter((role) => parts.some((part) => rolesIn(part).includes(role)));
/** Null for no part at all, and for a mix that only an editor can make, such as one kind of review alone. */
export function partsOf(roles: readonly Role[]): Part[] | null {
  const parts = PART_NAMES.filter((part) => rolesIn(part).some((role) => roles.includes(role)));
  const isWhole = rolesOf(parts).join() === ROLES.filter((role) => roles.includes(role)).join();
  return parts.length > 0 && isWhole ? parts : null;
}

export const ABOUT_TESTS = [
  'That runs the code of projects on your computer, in a closed box',
  'without a network. No box is perfectly tight, so say no on a computer from which nothing may ever get out.',
  'It needs Docker or Podman, a large program, and each project downloads something that is removed',
  'again after the job. You can help without this, and then nothing of a project is ever run here.',
].join(' ');

/** Everything about Docker, containers and images is only for whoever chose this. */
export const runsTests = ({ roles }: Pick<Config, 'roles'>): boolean => roles.includes('test_run');

/** This program runs tests by itself. Everything else is done by an assistant. */
export const needsAssistant = (roles: readonly Role[]): boolean => roles.some((role) => role !== 'test_run');

/** What somebody chose and this computer can do. Running tests is left when no assistant may work. */
const chosenNow = ({ roles, adapter, consent }: Config): Role[] =>
  roles.filter((role) => role === 'test_run' || (adapter !== null && consent.agent_use !== null));
/** Nobody chooses the final check. It comes with reviewing, when a maintainer named this person. */
export function possibleRoles(config: Config): Role[] {
  const now = chosenNow(config);
  const reviews = now.some((role) => role === 'correctness' || role === 'security');
  return reviews ? [...now.filter((role) => role !== 'final'), 'final'] : now;
}

/** The one yes to jobs that start by themselves. */
export const saidYes = ({ schedule, consent }: Pick<Config, 'schedule' | 'consent'>): boolean =>
  schedule.enabled && consent.unattended !== null;
/** Tests start code that a stranger may have written, so they run only while somebody is there. */
export const rolesAlone = (config: Config): Role[] =>
  possibleRoles(config).filter((role) => role !== 'test_run');

/** False when nothing at all is possible yet. */
export const onlyRunsTests = (config: Config): boolean => {
  const possible = possibleRoles(config);
  return possible.length > 0 && !needsAssistant(possible);
};

export const ROLE_TEXT: Record<Role, string> = {
  implementer: 'write a small change',
  correctness: 'review a change for mistakes',
  security: 'review a change for security problems',
  test_run: 'run the tests of a change',
  final: 'make the final check of a change',
};

/** What the same parts mean when large work has to be split first. Nothing is built or run then. */
const PLAN_ROLE_TEXT: Record<Role, string> = {
  ...ROLE_TEXT,
  implementer: 'suggest how to split large work into parts',
  correctness: 'review a suggested split for gaps',
  security: 'review a suggested split for risks',
};
export const roleText = (role: Role, isPlan = false): string => (isPlan ? PLAN_ROLE_TEXT : ROLE_TEXT)[role];
export const partsText = (roles: readonly Role[], plans: boolean): string =>
  [...roles.map((role) => ROLE_TEXT[role]), ...(plans ? [PLAN_ROLE_TEXT.implementer] : [])].join(', ');

/** What one plan may need, because the whole project is read for it. More than other jobs, so it takes a yes of its own. */
export const PLAN_NEEDS = { minutes: 20, turns: 100, usd: 4 } as const;
type Budget = Config['budget'];

/** Only for whoever also writes changes. */
export const ASK_PLANS = 'Do you also want to suggest how large work can be split into small parts?';
export const ABOUT_PLANS = `It is only text, and you see each job first. The whole project is read for it, so this raises your limit: every job may then take up to ${PLAN_NEEDS.minutes} minutes, ${PLAN_NEEDS.turns} steps of your assistant and about ${PLAN_NEEDS.usd} US dollars of your allowance.`;
export const PLANS_BRIEFLY = `The whole project is read for it, so each job may then take up to ${PLAN_NEEDS.minutes} minutes, ${PLAN_NEEDS.turns} steps and about ${PLAN_NEEDS.usd} US dollars of your allowance.`;

export const coversPlans = ({
  max_minutes_per_job: minutes,
  max_turns_per_job: turns,
  max_estimated_usd_per_job: usd,
}: Budget): boolean =>
  minutes >= PLAN_NEEDS.minutes && turns >= PLAN_NEEDS.turns && (usd === null || usd >= PLAN_NEEDS.usd);

/** Only a yes to plans raises a limit, and taking it back lowers it again. */
function budgetWith({ jobs, minutes, plans }: Answers, old: Config): Budget {
  const budget = { ...old.budget, max_jobs_per_week: jobs, max_minutes_per_job: minutes };
  const { max_turns_per_job: turns, max_estimated_usd_per_job: usd } = budget;
  if (plans)
    return {
      ...budget,
      max_minutes_per_job: Math.max(minutes, PLAN_NEEDS.minutes),
      max_turns_per_job: Math.max(turns, PLAN_NEEDS.turns),
      max_estimated_usd_per_job: usd === null ? null : Math.max(usd, PLAN_NEEDS.usd),
    };
  if (!old.write_plans) return budget;
  const usual = ConfigSchema.shape.budget.parse(undefined);
  return {
    ...budget,
    max_turns_per_job: Math.min(turns, usual.max_turns_per_job),
    max_estimated_usd_per_job: usd === null ? null : Math.min(usd, usual.max_estimated_usd_per_job ?? usd),
  };
}

export const PLAN_NOTICE = [
  'Your assistant runs under your own account, plan and terms, and uses your allowance or money.',
  'If an employer or school pays for the plan, you need their permission first.',
];

export const CONSENT_TEXT = {
  network:
    'Contact the noticeboard, which hands out the work, when you use something that needs it. You choose which one.',
  agentUse: 'Let your assistant work on jobs that you allow.',
  attribution: 'Show your GitHub name publicly next to the work you hand in, marked as AI-assisted.',
};

export const KEEPS_LOG =
  'This computer keeps a log of each job, only for you. Its fingerprint goes along with the result, so that you can show later how it was done, if you want to.';

/** What no job can start without, in words that follow "You have not agreed to". */
export function missingPermissions(config: Config): string[] {
  const { consent, roles, adapter } = config;
  const idle = roles.length > 0 && adapter !== null && possibleRoles(config).length === 0;
  return [
    ...(consent.network === null ? ['contacting the board'] : []),
    ...(idle ? ['letting your assistant work on jobs'] : []),
    ...(consent.attribution === null ? ['showing your GitHub name next to the work'] : []),
  ];
}

/** Said before somebody picks a limit, and again when the picked one is too short. */
export const ABOUT_MINUTES = `Writing a change whose tests run here takes more than ${MINUTES_TO_WRITE} minutes. The tests need their time on top.`;

/** Why less is possible than this person chose, or null. Jobs still come, so nobody would notice by themselves. */
export function limitedBy(config: Config): string | null {
  const left = chosenNow(config);
  const minutes = config.budget.max_minutes_per_job;
  if (left.includes('implementer') && runsTests(config) && minutes <= MINUTES_TO_WRITE)
    return `Your limit of ${plural(minutes, 'minute')} for one job is too short to write a change whose tests run here. That takes more than ${MINUTES_TO_WRITE}, and the tests need their time on top.`;
  if (left.length === 0 || left.length === config.roles.length) return null;
  return `Only tests can be run here, because you have not ${config.adapter === null ? 'chosen an assistant' : 'allowed your assistant to work on jobs'}.`;
}

export interface Answers {
  /** Null when nobody was asked, such as a script. */
  wherever: boolean | null;
  roles: Role[];
  adapter: string | null;
  jobs: number;
  minutes: number;
  network: boolean;
  agentUse: boolean;
  attribution: boolean;
  /** Only together with writing changes. */
  plans: boolean;
  /** Only for whoever runs tests. */
  keepImages: boolean;
}

/** Who does the work, by the name that people know. */
export const workerName = (adapter: string | null): string =>
  adapter === null
    ? 'not chosen yet'
    : (KNOWN_AGENTS.find(({ id }) => id === adapter)?.name ?? `the ${adapter} assistant`);

export interface Agents {
  found: string[];
  /** The names of those that cannot be used, and why, and which one can when nothing here can. */
  blocked: string[];
  unusable: string[];
  choices: Choice<string | null>[];
  /** When there is exactly one, nobody has to be asked. */
  only: string | null;
  /** Docker or Podman is there. Without them, tests of projects cannot run here. */
  containers: boolean;
}

/** Looks for file names only. Nothing is started. */
export async function agentsHere(ctx: Context): Promise<Agents> {
  const supported = await (await ctx.deps.runner()).adapters();
  const found = KNOWN_AGENTS.filter((agent) => findProgram(agent.executable, ctx.deps) !== null).map(
    (agent) => ({ ...agent, support: supported.find((item) => item.id === agent.id)?.support }),
  );
  const usable = found.filter((agent) => agent.support && agent.support.attended !== 'disabled');
  // Only the practice world has one. It is no program, so there is no file to look for.
  const pretend = supported.filter(({ provider }) => provider === 'simulated');
  const [first, second] = [...usable, ...pretend];
  const blocked = found.filter((agent) => !usable.includes(agent));
  const works = supported
    .filter(({ support }) => support.attended !== 'disabled')
    .map(({ display_name }) => display_name);
  return {
    only: first && !second ? first.id : null,
    containers: ['docker', 'podman'].some((name) => findProgram(name, ctx.deps) !== null),
    found: found.map((agent) => agent.name),
    blocked: blocked.map(({ name }) => name),
    unusable: [
      ...blocked.map((agent) => agent.support?.limits ?? `${agent.name} cannot work here yet.`),
      ...(first || works.length === 0
        ? []
        : [
            `What can do the work today: ${works.join(', ')}. Once it is on this computer, run: ${bin} setup`,
          ]),
    ],
    choices: [
      ...usable.map((agent) => ({ value: agent.id, label: agent.name })),
      ...pretend.map((agent) => ({ value: agent.id, label: agent.display_name })),
      { value: null, label: 'Decide later' },
    ],
  };
}

/**
 * The yes to jobs without questions was given for exactly this. It stays when only the amount changes or less is done.
 * Anything else asks again.
 */
const sameYes = (answers: Answers, board: string | null, old: Config): boolean =>
  answers.network &&
  answers.agentUse &&
  answers.attribution &&
  answers.adapter === old.adapter &&
  board === old.board &&
  answers.plans === old.write_plans &&
  answers.roles.every((role) => old.roles.includes(role));

const firstConfig = (board: string | null): Config => ConfigSchema.parse({ version: 1, board, login: null });

export const saveAnswers = (ctx: Context, answers: Answers, board: string | null): Config =>
  ctx.configs.update(applying(ctx, answers, board), firstConfig(board));

/** What would be saved for somebody new. */
export const configFor = (ctx: Context, answers: Answers): Config =>
  applying(ctx, answers, null)(firstConfig(null));

function applying(ctx: Context, answers: Answers, board: string | null): (old: Config) => Config {
  const now = ctx.deps.now();
  const stamp = (given: boolean, before: number | null): number | null => (given ? (before ?? now) : null);
  return (old) => {
    // Legacy configs with `unattended` set but no recorded `with_plan` must ask again rather than keep unattended on.
    const same =
      sameYes(answers, board, old) &&
      (old.consent.unattended === null || typeof old.consent.with_plan === 'boolean');
    // Another address is another board. What was agreed to with the one before says nothing about this one.
    const usual = (address: string | null): string | null => address ?? ctx.usualBoard;
    const moved = usual(old.board) !== null && usual(board) !== usual(old.board);
    const before = moved ? null : old.consent;
    return {
      ...old,
      board,
      wherever: answers.wherever ?? old.wherever,
      roles: answers.roles,
      write_plans: answers.plans,
      keep_images: answers.keepImages,
      adapter: answers.adapter,
      budget: budgetWith(answers, old),
      consent: {
        network: stamp(answers.network, before?.network ?? null),
        agent_use: stamp(answers.agentUse, before?.agent_use ?? null),
        attribution: stamp(answers.attribution, before?.attribution ?? null),
        unattended: same ? old.consent.unattended : null,
        github_login: same ? old.consent.github_login : null,
        ...(same && old.consent.open_for_others ? { open_for_others: old.consent.open_for_others } : {}),
        ...(same && old.consent.own_checks ? { own_checks: old.consent.own_checks } : {}),
        ...(same && old.consent.unattended !== null && typeof old.consent.with_plan === 'boolean'
          ? { with_plan: old.consent.with_plan }
          : {}),
      },
      schedule: { enabled: same && old.schedule.enabled },
      any_project: same && old.any_project && answers.wherever !== false,
      commitments: moved ? [] : old.commitments,
    };
  };
}

export function originArgument(text: string): string {
  try {
    return boardOrigin(text);
  } catch (error) {
    throw new CliError(EXIT.usage, (error as Error).message);
  }
}

// ---------------------------------------------------------------- connecting this computer

const DISCONNECTED = {
  here: 'The board deleted this computer from its list, and the key that was saved here is gone.',
  everywhere:
    'The board deleted all computers of your account from its list, and the key that was saved here is gone. The others learn at their next question that they are not connected.',
  before: 'The board did not know this computer any more. The key that was saved here is gone.',
};

export function loginArgument(login: string | null): string {
  if (login !== null && OwnerSchema.safeParse(login).success) return login;
  throw new CliError(
    EXIT.usage,
    'Your GitHub name is needed. It is the part after "github.com/" in the address of your own page at GitHub.',
    `Without a question: ${bin} connect --login <name>`,
  );
}

/** The key of this computer, or null. Refuses when it already belongs to another board. */
export async function knownDevice(ctx: Context, origin: string): Promise<Identity | null> {
  const identity = await ctx.keys.load();
  if (!identity?.enrolled || identity.board === origin) return identity;
  throw new CliError(
    EXIT.setup,
    `This computer is already connected to ${identity.board}, and only one at a time is possible.`,
    `To leave that one first: ${bin} disconnect`,
  );
}

/** The key stays the same between showing the text and finishing, so the gist keeps matching. */
export async function deviceKey(ctx: Context, origin: string): Promise<Identity> {
  const before = await knownDevice(ctx, origin);
  return before?.board === origin ? before : await ctx.keys.create(origin);
}

export interface Enrolment {
  origin: string;
  info: Info;
  identity: Identity;
  /** Null when only the address of the gist says it. */
  login: string | null;
  /** Null only at a board that is a simulation. */
  gist: string | null;
}

export interface Joined {
  login: string;
  standing: Device['standing'];
  /** The board says that it never met this account before. */
  isNew: boolean;
}

/** Hands in the proof and saves the result. */
export async function connectDevice(
  ctx: Context,
  { origin, info, identity, login: named, gist }: Enrolment,
): Promise<Joined> {
  const { deviceId, publicKey: public_key } = identity.key;
  const { id, login } = gist === null ? { id: null, login: loginArgument(named) } : gistAt(gist, named);
  const seen = id === null ? null : await accountOfGist(ctx, id, { login, deviceId, origin });
  const proof = id === null ? { kind: 'simulated' as const } : { kind: 'gist' as const, gist_id: id };
  const device = await ctx.client(origin, identity).enroll({ public_key, login, proof });
  const { account } = device;
  if (
    device.device_id !== deviceId ||
    device.owner.toLowerCase() !== login.toLowerCase() ||
    (device.standing === 'verified' && account === undefined) ||
    (seen !== null && account !== seen)
  ) {
    throw new CliError(
      EXIT.network,
      'The board confirmed a different computer or GitHub account. Nothing was saved.',
    );
  }
  ctx.keys.markEnrolled({
    login,
    standing: device.standing,
    at: ctx.deps.now(),
    board_key: info.board_key,
    ...(account === undefined ? {} : { account }),
  });
  ctx.configs.update((old) => ({ ...old, board: origin, login }));
  return { login, standing: device.standing, isNew: device.known === false };
}

/** Said before every question whether the board should delete this computer. */
export const OPEN_WORK =
  'Your pull requests on GitHub stay. If a change that you wrote is still open, its verification code stops working, so better wait until it is merged or closed. If it is still in review, this account gets nothing to write for 30 days, also when you connect again. You can review then.';

/**
 * Remote first: without the key this computer could never prove that it may delete itself. Returns what to tell the
 * person.
 */
export async function disconnect(ctx: Context, everywhere = false): Promise<string[]> {
  const identity = await ctx.keys.load();
  if (!identity?.enrolled) {
    if (identity) ctx.keys.delete();
    return identity?.by_gh
      ? [
          'Your GitHub name was kept here from an earlier try to connect, and the address of the gist for it. Both are deleted.',
          'You can delete the gist at GitHub as well.',
        ]
      : [];
  }
  let what: keyof typeof DISCONNECTED = everywhere ? 'everywhere' : 'here';
  try {
    await ctx.client(identity.board, identity).deleteMine(everywhere);
  } catch (error) {
    if (!(error instanceof Forgotten)) throw error;
    what = 'before';
  }
  ctx.keys.delete();
  new RecordStore(ctx.paths).delete();
  return [DISCONNECTED[what], ...(identity.enrolled.standing === 'verified' ? [GIST_AFTERWARDS] : [])];
}

/** Somebody who wants to help only projects of their choice, and has named none. */
export const lacksProject = ({ wherever, projects }: Config): boolean =>
  wherever === false && projects.length === 0;
export const NO_PROJECT = [
  'You have not chosen a project yet, so no job can start.',
  `To name one: ${bin} projects add <owner/name>. To see which of the projects that you use ask for help, type this in the folder of a project: ${bin} discover`,
];

/** Whom this person helps, after "Helps: ". */
export function whomText({ wherever, projects }: Config): string {
  const chosen = projects.length > 0;
  if (wherever ?? !chosen)
    return `${chosen ? 'the projects that you chose first, then ' : ''}wherever help is needed`;
  return 'only the projects that you chose';
}

/** An empty list can mean any project, and taking the last one off it does not look like that. */
export function noneChosenAnyMore(before: Config, after: Config): string[] {
  const { wherever, any_project, projects } = after;
  const alone = saidYes(after);
  if (before.projects.length === 0 || projects.length > 0 || (alone && any_project)) return [];
  const last = 'That was the last project that you chose.';
  if (wherever === false) return [`${last} No job can start until you choose another one.`];
  return [
    ...(wherever === null ? [`${last} Now a job can come from any project that asks for help.`] : []),
    ...(alone ? ['This computer finds no job by itself until you choose a project again.'] : []),
  ];
}

/** What is still missing before a job can be offered, in one sentence, or null. */
export async function setupGap(ctx: Context, config: Config): Promise<string | null> {
  const identity = await ctx.keys.load();
  if (!identity?.enrolled || identity.board !== config.board)
    return (config.board ?? ctx.usualBoard) === null
      ? NO_BOARD
      : 'This computer is not connected to the noticeboard yet. It hands out the work.';
  if (namesNoAccount(identity.enrolled))
    return `${NO_ACCOUNT} Please connect once more: first ${bin} disconnect, then ${bin} connect`;
  const missing = missingPermissions(config);
  if (missing.length > 0) return `No job can start, because you have not agreed to: ${missing.join(', ')}.`;
  if (config.roles.length === 0) return 'You have not chosen yet how you want to help.';
  if (possibleRoles(config).length === 0) return 'You have not chosen yet which assistant does the work.';
  return lacksProject(config) ? NO_PROJECT.join(' ') : null;
}
