import { PRODUCT } from '@invitedhands/protocol';
import { compareVersions } from '@invitedhands/protocol/versions';
import { KNOWN_AGENTS } from '../agents.ts';
import { Timer } from '../background/timer.ts';
import type { Command } from '../command.ts';
import type { Config } from '../config.ts';
import { type Context, NO_BOARD } from '../context.ts';
import type { AgentAdapter, SandboxProbe, SupportLevel } from '../contracts.ts';
import { EXIT, type ExitCode, messageOf } from '../errors.ts';
import { isForgotten, NOT_KNOWN } from '../flow/connect.ts';
import { needsAssistant, runsTests, saidYes } from '../flow/setup.ts';
import { pauseAll } from '../flow/stop.ts';
import { findProgram } from '../platform/index.ts';
import { versionAndSystem } from '../program/own.ts';
import { exposedBits, lstatOrNull } from '../state/files.ts';
import { safe } from '../terminal.ts';
import { schedule } from './schedule.ts';

const { bin } = PRODUCT;
/** The same as in the `package.json` of the whole project. */
export const OLDEST_NODE = '24.11.0';

const LEVEL: Record<SupportLevel, string> = {
  verified: 'yes, tested with the real tool',
  untested_live: 'yes, but tested only against an imitation of the tool',
  disabled: 'no',
};

/** The way to it is there before the offer is, and nobody should look for a switch that is not there. */
const byItself = (ctx: Context, level: SupportLevel): string =>
  level === 'disabled' || ctx.deps.system?.jobs ? LEVEL[level] : 'not switched on in this version';

const assistants: Command = {
  name: 'assistants',
  summary: 'See which AI assistants can do the work, and their limits.',
  usage: ['assistants', 'assistants --json'],
  about: ['Looks only for the programs on this computer. It reads no settings and no login.'],
  options: { json: { type: 'boolean', help: 'Print the list as JSON.' } },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const list = await (await ctx.deps.runner()).adapters();
    const rows = list.map((adapter) => {
      const known = KNOWN_AGENTS.find((agent) => agent.id === adapter.id);
      const found = known ? findProgram(known.executable, ctx.deps) : null;
      return { adapter, installed: known ? found !== null : true };
    });
    if (args.flag('json')) {
      term.json(
        rows.map(({ adapter, installed }) => ({
          id: adapter.id,
          name: adapter.display_name,
          provider: adapter.provider,
          installed,
          ...adapter.support,
        })),
      );
      return EXIT.ok;
    }
    const STOP = {
      provider_enforced: 'the provider stops at its limit',
      client_estimate: 'an estimate by the assistant, not a billing limit',
      time_only: 'time only',
    };
    for (const { adapter, installed } of rows) {
      const { support } = adapter;
      term.print(
        `${adapter.display_name} (${adapter.id})`,
        `  On this computer: ${installed ? 'yes' : 'not found'}`,
        `  With you present: ${LEVEL[support.attended]}`,
        `  By itself: ${byItself(ctx, support.unattended)}`,
        `  Limits: ${support.limits}`,
        `  What stops spending: ${STOP[support.spend_stop]}`,
        ...(support.terms_url
          ? [
              `  Provider terms: ${support.terms_url}${support.terms_checked ? ` (read on ${support.terms_checked})` : ''}`,
            ]
          : []),
        '',
      );
    }
    term.print(`To choose one: ${bin} setup`);
    return EXIT.ok;
  },
};

interface Finding {
  level: 'ok' | 'problem' | 'skipped';
  what: string;
  detail: string;
}

const ok = (what: string, detail: string): Finding => ({ level: 'ok', what, detail });
const problem = (what: string, detail: string): Finding => ({ level: 'problem', what, detail });
const skipped = (what: string, detail: string): Finding => ({ level: 'skipped', what, detail });

function aboutSettings(ctx: Context): { config: Config | null; finding: Finding } {
  try {
    const config = ctx.configs.load();
    return {
      config,
      finding: config ? ok('Settings', ctx.paths.config) : problem('Settings', `none yet, run: ${bin} setup`),
    };
  } catch (error) {
    return { config: null, finding: problem('Settings', messageOf(error)) };
  }
}

/** A review needs no Git, so nobody else reads about it. */
function aboutGit(config: Config | null): Finding[] {
  if (!config?.roles.includes('implementer')) return [];
  return [
    findProgram('git') !== null
      ? ok('Git', 'is installed')
      : problem('Git', 'is not installed. Without it, no change that you write can be sent'),
  ];
}

const aboutFolders = ({ paths }: Context): Finding[] =>
  [paths.configDir, paths.stateDir].flatMap((dir) => {
    const stats = lstatOrNull(dir);
    if (!stats) return [];
    if (stats.isSymbolicLink()) return [problem('Private folder', `${dir} is a symbolic link`)];
    return [
      exposedBits(stats) !== 0
        ? problem('Private folder', `${dir} is open to other users`)
        : ok('Private folder', dir),
    ];
  });

/** With the board that this computer is connected to, or that is in the settings. */
async function aboutConnection(
  ctx: Context,
  config: Config | null,
  offline: boolean,
): Promise<{ board: string | null; finding: Finding }> {
  let board = config?.board ?? null;
  try {
    const identity = await ctx.keys.load();
    if (identity?.enrolled) {
      board = identity.board;
      const asked = !offline && config?.consent.network != null;
      return {
        board,
        finding:
          asked && (await isForgotten(ctx, identity))
            ? problem('Connection', `${NOT_KNOWN} To connect it again: ${bin} connect`)
            : ok('Connection', `to ${identity.board} as ${identity.enrolled.login}`),
      };
    }
    return {
      board,
      finding:
        (board ?? ctx.usualBoard) === null
          ? skipped('Connection', NO_BOARD)
          : problem('Connection', `none yet. To connect: ${bin} connect`),
    };
  } catch (error) {
    return { board, finding: problem('Connection', messageOf(error)) };
  }
}

async function aboutBoard(
  ctx: Context,
  board: string | null,
  config: Config | null,
  offline: boolean,
): Promise<Finding> {
  if (offline) return skipped('Board', 'not asked (--offline)');
  if (!config) return skipped('Board', 'not asked before the setup');
  if (config.consent.network == null) return skipped('Board', 'not asked, because you did not allow it');
  if (board === null) return skipped('Board', 'there is none yet');
  try {
    const info = await ctx.client(board, null).info();
    return ok(
      'Board',
      `answers${info.simulated ? ', it is a simulation' : ''}${info.accepting_work ? '' : ', it has paused all work'}`,
    );
  } catch (error) {
    return problem('Board', messageOf(error));
  }
}

async function aboutAssistant(adapters: AgentAdapter[], config: Config | null): Promise<Finding> {
  if (config && !needsAssistant(config.roles))
    return ok('Assistant', 'none is needed, because this computer only runs tests');
  const adapter = adapters.find((item) => item.id === config?.adapter);
  if (!adapter) return problem('Assistant', `none chosen, run: ${bin} setup`);
  const { installed, version, problems } = await adapter.detect();
  const what = [adapter.display_name, safe(version ?? '', 60), ...(installed ? [] : ['is not installed'])];
  const why = problems.map((text) => safe(text, 200)).join('; ');
  if (installed && problems.length === 0 && (await adapter.authStatus()).state === 'signed_out')
    return problem('Assistant', `Sign in to ${adapter.display_name} first, then run: ${bin} doctor`);
  const detail = `${what.filter(Boolean).join(' ')}${why && `: ${why}`}`;
  return (installed && problems.length === 0 ? ok : problem)('Assistant', detail);
}

async function aboutRunner(ctx: Context, config: Config | null, withSandbox: boolean): Promise<Finding[]> {
  const findings: Finding[] = [];
  try {
    const runner = await ctx.deps.runner();
    findings.push(await aboutAssistant(await runner.adapters(), config));
    if (withSandbox) {
      const probe = await (await runner.sandbox()).probe();
      findings.push((probe.available ? ok : problem)('Isolated container', describeProbe(probe)));
    }
    // Nobody else needs a container, so nobody else reads about one.
    else if (config !== null && runsTests(config))
      findings.push(skipped('Isolated container', 'not tested, use --sandbox to start a test container'));
  } catch (error) {
    findings.push(problem('Job runner', messageOf(error)));
  }
  return findings;
}

function aboutBackground(ctx: Context, config: Config | null): Finding[] {
  if (!config || !saidYes(config)) return [];
  const what = 'Help in the background';
  const { on, where } = new Timer(ctx);
  const { hold } = ctx.notices.load().background;
  if (!on) return [problem(what, `the entry is missing in ${where}`)];
  return [hold ? problem(what, hold.text) : ok(what, `an entry in ${where}`)];
}

async function examine(ctx: Context, offline: boolean, withSandbox: boolean): Promise<Finding[]> {
  const { node } = process.versions;
  const settings = aboutSettings(ctx);
  const { config } = settings;
  const connection = await aboutConnection(ctx, config, offline);
  return [
    ok(PRODUCT.name, versionAndSystem(ctx.deps.platform)),
    (compareVersions(node, OLDEST_NODE) >= 0 ? ok : problem)(
      'Node.js',
      `version ${node}, ${OLDEST_NODE} or newer is needed`,
    ),
    settings.finding,
    ...aboutGit(config),
    ...aboutFolders(ctx),
    connection.finding,
    await aboutBoard(ctx, connection.board ?? ctx.usualBoard, config, offline),
    ...(await aboutRunner(ctx, config, withSandbox)),
    ...aboutBackground(ctx, config),
  ];
}

const describeProbe = (probe: SandboxProbe): string =>
  `${probe.kind}, strength: ${probe.strength.replaceAll('_', ' ')}. ${probe.notes.map((note) => safe(note, 200)).join('; ')}`;

/** A person answers, because the last change may have been a permission that they took back. */
async function offerOlderSettings(ctx: Context): Promise<void> {
  const { term } = ctx;
  term.print(
    '',
    'The settings from before the last change are still here. The ones of now would be kept as well.',
  );
  if (!(await term.confirm('Bring those back?'))) return;
  const name = ctx.configs.rollback();
  // They may be from before a stop, or from before the person took this yes back.
  const alone = saidYes(ctx.requireConfig());
  if (alone) pauseAll(ctx);
  term.print(
    `The settings from ${name} are back. Look at them once, because they are older: ${bin} setup`,
    ...(alone
      ? [
          'In them, this computer helps by itself. Volunteer work is paused until you have looked.',
          `To go on: ${bin} resume`,
          `To be asked before each job: ${bin} schedule off`,
        ]
      : []),
  );
}

const doctor: Command = {
  name: 'doctor',
  summary: 'Check that everything needed is in place.',
  usage: ['doctor', 'doctor --sandbox'],
  about: [
    'Changes nothing. When your settings cannot be read, it asks whether to bring the previous ones back.',
  ],
  options: {
    sandbox: {
      type: 'boolean',
      help: 'For people who run tests: also start a short-lived test container to measure the isolation.',
    },
    offline: { type: 'boolean', help: 'Do not contact the board.' },
    json: { type: 'boolean', help: 'Print the result as JSON.' },
  },
  positionals: { min: 0, max: 0 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const findings = await examine(ctx, args.flag('offline'), args.flag('sandbox'));
    const bad = findings.filter((item) => item.level === 'problem').length;
    if (args.flag('json')) term.json(findings);
    else {
      const LABEL = { ok: 'OK', problem: 'PROBLEM', skipped: 'NOT CHECKED' };
      term.print(...findings.map((item) => `${LABEL[item.level]}: ${item.what}: ${item.detail}`));
      term.print('', bad === 0 ? 'No problem found.' : `${bad} of ${findings.length} need attention.`);
      if (ctx.attended && ctx.configs.isBroken()) await offerOlderSettings(ctx);
    }
    return bad === 0 ? EXIT.ok : EXIT.problem;
  },
};

export const systemCommands = [doctor, assistants, schedule];
