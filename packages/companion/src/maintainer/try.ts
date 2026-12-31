import { type Policy, plannedCommands, type TestProfile } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import type { CommandOutcome, SandboxProbe, SuiteOutcome } from '../contracts.ts';
import type { Folder } from '../discovery/folder.ts';
import { CliError, EXIT } from '../errors.ts';
import { alone } from '../flow/alone.ts';
import { askForImage } from '../flow/images.ts';
import type { Person } from '../flow/person.ts';
import { DEFAULT_MINUTES, runsForVolunteers } from '../policy/describe.ts';
import type { RunnerPort } from '../runner-port.ts';
import { SandboxError } from '../sandbox/errors.ts';
import { fullText, plural, safe } from '../terminal.ts';
import { copyProject, everything } from './copy.ts';

/**
 * Runs the tests of a policy once, on the files that Git knows, in the same container that volunteers use. So a plan
 * that cannot work for them is found before anybody spends time on it.
 */

export interface TryResult {
  works: boolean;
  lines: string[];
  /** The person did not want the download, so nobody asks them to try it again. */
  declined?: true;
}

/** For the start of the container and everything that is not a command of the project. */
const SPARE_MINUTES = 5;
/** A volunteer needs the tests before and after the change, so a slow suite costs them a multiple. */
const SLOW_MS = 3 * 60_000;
const LOG_LINES = 25;

const ENDED: Record<CommandOutcome['outcome'], string> = {
  pass: 'works',
  fail: 'FAILS',
  timeout: 'TOOK TOO LONG',
};

const seconds = (ms: number): string => plural(Math.max(1, Math.round(ms / 1000)), 'second');

/**
 * As many tries as the person needs. What was downloaded for the first one is still there for the next, and goes when the
 * person is finished.
 */
export class Trials {
  readonly #ctx: Context;
  #runner: RunnerPort | null = null;

  constructor(ctx: Context) {
    this.#ctx = ctx;
  }

  async run(
    folder: Folder,
    policy: Policy,
    person: Pick<Person, 'tell' | 'choose'>,
    signal: AbortSignal,
  ): Promise<TryResult> {
    if (!runsForVolunteers(policy))
      return {
        works: true,
        lines: [
          policy.quality.require_independent_test_run
            ? 'Your policy accepts only documentation and runs no tests, so there is nothing to try.'
            : 'Your policy leaves the tests to your own project, so volunteers run nothing and there is nothing to try.',
        ],
      };
    const ctx = this.#ctx;
    return alone(ctx, async () => {
      this.#runner = await ctx.deps.runner();
      return runTests(ctx, this.#runner, { folder, policy, person, signal, keep_images: keepsImages(ctx) });
    });
  }

  /** Not while a try runs. */
  async close(): Promise<void> {
    const runner = this.#runner;
    this.#runner = null;
    if (!runner) return;
    const end = (keep_images: boolean) => runner.close({ keep_images }).catch(() => undefined);
    // Another job may have begun since the last try and use the same image. Then the next command removes it.
    await alone(this.#ctx, () => end(keepsImages(this.#ctx))).catch(() => end(true));
  }
}

/** Most maintainers have no settings here, because they need none. */
const keepsImages = (ctx: Context): boolean => ctx.configs.load()?.keep_images ?? false;

interface Trial {
  folder: Folder;
  policy: Policy;
  person: Pick<Person, 'tell' | 'choose'>;
  signal: AbortSignal;
  keep_images: boolean;
}

async function runTests(
  ctx: Context,
  runner: RunnerPort,
  { folder, policy, person, signal, keep_images }: Trial,
): Promise<TryResult> {
  const profile = policy.quality.test_profile;
  const tell = (line: string): void => person.tell(line);
  const sandbox = await runner.sandbox();
  tell('Checking that the container is really isolated.');
  const probe = await sandbox.probe();
  requireSandbox(probe, profile);
  const copy = await copyProject(folder, everything);
  let refused = false;
  try {
    for (const note of copy.notes) tell(note);
    const plan = policy.test_plan;
    const minutes = plan?.timeout_minutes ?? DEFAULT_MINUTES;
    tell(`Running the tests once on ${plural(copy.files, 'file')}. Your own folder is not changed.`);
    const started = ctx.deps.now();
    const outcome = await sandbox.run(
      profile,
      copy.project,
      {
        // Fetching packages has a limit of its own, of the same length.
        wall_clock_ms: (2 * minutes + SPARE_MINUTES) * 60_000,
        on_progress: (message) => tell(safe(message, 300)),
        confirm_download: askForImage(
          person,
          keep_images,
          () => {
            refused = true;
          },
          'It stays until you are finished here, and is then removed.',
        ),
        ...(plan
          ? {
              plan: {
                image: plan.image ?? null,
                prepare: plan.prepare ?? [],
                commands: plannedCommands(policy),
                command_ms: minutes * 60_000,
              },
            }
          : {}),
      },
      signal,
    );
    const lines = describeOutcome(outcome, profile, ctx.deps.now() - started);
    if (probe.kind === 'simulated') lines.lines.push('This was a simulation. No code ran.');
    return lines;
  } catch (error) {
    if (!(error instanceof SandboxError)) throw error;
    if (error.code === 'cancelled') throw new CliError(EXIT.declined, 'Stopped. Nothing was changed.');
    if (refused)
      return {
        works: false,
        declined: true,
        lines: [
          'Nothing was tried, because you did not agree to the download.',
          'Every volunteer is asked the same, so a smaller image lets more people help.',
        ],
      };
    return { works: false, lines: explain(error) };
  }
}

function requireSandbox(probe: SandboxProbe, profile: TestProfile): void {
  if (probe.available && probe.profiles.includes(profile)) return;
  throw new CliError(
    EXIT.setup,
    probe.available
      ? 'The container program on this computer cannot run this kind of test safely.'
      : 'Trying the tests needs an isolated container, and none is ready on this computer.',
    [...probe.notes.map((note) => safe(note, 300)), 'Docker or Podman is needed. Nothing was run.'].join(
      '\n',
    ),
  );
}

/** Said for the maintainer, who can change the plan. Every case is one that would stop each volunteer as well. */
function explain(error: SandboxError): string[] {
  const HINT: Record<SandboxError['code'], string> = {
    dependencies: 'Check the commands that fetch packages. They reach only the public websites for packages.',
    no_time: 'Allow more minutes, or leave out a slow command.',
    unsupported_project: 'Change the test plan, or choose another way to run your tests.',
    unavailable: 'This may be a problem of this computer or of the network. Try again later.',
    engine: 'This is a problem of the container program on this computer, not of your plan.',
    cancelled: '',
  };
  return [`It does not work yet: ${safe(error.message, 500)}.`, HINT[error.code]];
}

/** From the usual messages of `bindings`, `node-gyp-build` and Node.js. The maintainer would only see that a file is missing. */
const NOT_COMPILED =
  /Could not locate the bindings file|No native build was found|Cannot find module '[^'\n]*\.node'|was compiled against a different Node\.js version/;

function describeOutcome(
  { result, commands, log }: SuiteOutcome,
  profile: TestProfile,
  ms: number,
): TryResult {
  const lines: string[] = [];
  const broken = commands.filter(({ outcome }) => outcome !== 'pass');
  const suite = profile === 'custom' ? null : result;
  if (suite) {
    const none = suite.passed + suite.failed === 0;
    if (suite.timed_out) lines.push('The tests took too long and were stopped.');
    else if (none) lines.push('No test was found, so volunteers could not prove anything.');
    else
      lines.push(
        `Tests: ${suite.passed} passed, ${suite.failed} failed${suite.skipped > 0 ? `, ${suite.skipped} skipped` : ''}.`,
        ...suite.failed_tests.slice(0, 10).map((name) => `  fails: ${safe(name, 200)}`),
      );
  }
  for (const { kind, run, outcome, duration_ms } of commands)
    lines.push(
      `${kind === 'test' ? 'Test' : 'Check'} ${ENDED[outcome]} after ${seconds(duration_ms)}: ${safe(run, 300)}`,
    );
  const suiteWorks =
    !suite || (!suite.timed_out && suite.exit_code === 0 && suite.failed === 0 && suite.passed > 0);
  const works = suiteWorks && broken.length === 0;
  if (works)
    return {
      works,
      lines: [
        `It works. Everything ran in ${seconds(ms)}.`,
        ...lines,
        ...(ms > SLOW_MS
          ? ['A volunteer runs this two or three times for one change. Faster tests let more people help.']
          : []),
      ],
    };
  const checksOnly = suiteWorks && broken.every(({ kind }) => kind === 'check');
  return {
    works,
    lines: [
      checksOnly
        ? 'Your tests work, but a check does not pass on your current files.'
        : 'It does not work yet.',
      ...lines,
      checksOnly
        ? 'A check only helps when it passes today: what already fails before a change says nothing about the change.'
        : 'Volunteers start from these same files. As long as the tests fail here, they cannot show that a change works.',
      ...(NOT_COMPILED.test(log)
        ? [
            'A package that your tests need is compiled while it is installed, and that does not happen here. Leave out the tests that need it, or let volunteers work without tests.',
          ]
        : []),
      'The end of the output:',
      fullText(log.trimEnd().split('\n').slice(-LOG_LINES).join('\n')),
    ],
  };
}
