import { POLICY_PATH, type Policy, PRODUCT } from '@invitedhands/protocol';
import { checkMine, howMine } from '../background/my-checks.ts';
import type { Context } from '../context.ts';
import type { Folder } from '../discovery/folder.ts';
import { repositoriesOf, repositoryOf } from '../discovery/scan.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { noteNamed } from '../flow/last-look.ts';
import { atTerminal, type Person } from '../flow/person.ts';
import { whileWanted } from '../flow/stop.ts';
import { describePolicy, describeShort, runsForVolunteers } from '../policy/describe.ts';
import { NOT_READ } from '../policy/wrong-name.ts';
import { type Choice, copyText, safe } from '../terminal.ts';
import { noteMine } from '../watch/here.ts';
import { hasTold, TELL } from './about.ts';
import { basicsNow, type Mine, onlyLaw, wantsHelp } from './basics.ts';
import { lacksForm, mayWriteForm, writeForm } from './issue-form.ts';
import { whatEnds } from './preview.ts';
import { ProjectSetup, problemText, type Result, type Saved } from './project.ts';
import type { SwitchOff } from './save.ts';
import { AI_HINT, Changes } from './terminal-changes.ts';
import { FirstQuestions } from './terminal-first.ts';
import type { Trials, TryResult } from './try.ts';
import {
  GITHUB_WORDS,
  howToStop,
  nextSteps,
  readmeOffer,
  type Tried,
  typeToSwitchOff,
  WATCH_OFF,
} from './words.ts';

/** Writes the policy of a project with its maintainer at a terminal. `page/project.ts` shows the same steps with buttons. */

const { bin } = PRODUCT;

const TRIED: Record<Tried, string> = {
  not_tried: '(recommended before you publish it)',
  works: '(they worked)',
  fails: '(they did not work)',
};

/** Loaded only here, because everything else works without a container. */
export const newTrials = async (ctx: Context): Promise<Trials> => new (await import('./try.ts')).Trials(ctx);

export async function tryAtTerminal(
  ctx: Context,
  trials: Trials,
  folder: Folder,
  policy: Policy,
): Promise<TryResult> {
  ctx.term.print('', 'Trying your tests once, the way a volunteer would run them. Press Ctrl+C to stop.');
  const here = atTerminal(ctx);
  const person: Person = {
    ...here,
    tell: (...lines) => here.tell(...lines.map((line) => `  ${line}`)),
    choose: ctx.attended ? here.choose : async () => null,
  };
  return whileWanted(person, (signal) => trials.run(folder, policy, person, signal));
}

function printSaved(
  { term }: Context,
  folder: Folder,
  { file, policy, tried, warnings, is_first }: Saved,
  form: string | null,
  mine: Mine,
): void {
  const readme = is_first ? readmeOffer(policy) : null;
  term.print(`Written: ${file}`, ...(form ? [`Written: ${form}`] : []), 'Nothing was committed or pushed.');
  for (const warning of warnings) term.print(`Please check: ${safe(warning, 500)}`);
  term.print(
    '',
    'What you do next:',
    ...nextSteps(policy, tried, repositoryOf(folder), {
      form: form !== null,
      mine,
    }).flatMap(({ text, command, paste = [] }, index) => [
      `  ${index + 1}. ${text}${command ? `: ${bin} ${command}` : ''}`,
      ...paste.map((line) => `       ${line}`),
    ]),
    howToStop(policy),
    ...(readme ? ['', readme.text, `  ${readme.line}`] : []),
  );
}

class Guide {
  readonly #ctx: Context;
  readonly #setup: ProjectSetup;
  /** The way without it is an exception, until it is the only one. */
  #lookupFailed = false;
  #trials: Trials | null = null;
  readonly #changes: Changes;
  readonly #first: FirstQuestions;

  constructor(ctx: Context, setup: ProjectSetup) {
    this.#ctx = ctx;
    this.#setup = setup;
    this.#changes = new Changes(ctx, setup);
    this.#first = new FirstQuestions(ctx, setup, this.#changes);
  }

  get #term(): Context['term'] {
    return this.#ctx.term;
  }

  begin(): Promise<void> {
    return this.#first.basics();
  }

  async finish(): Promise<ExitCode> {
    const term = this.#term;
    const setup = this.#setup;
    await this.#changes.decisions();
    for (;;) {
      const result = await setup.result();
      if (result.problems) term.print('', problemText(result.problems));
      else
        term.print(
          '',
          'This is your policy:',
          ...describeShort(result.intended).map((line) => `  ${line}`),
          ...(await whatEnds(this.#ctx, setup, result.intended)),
        );
      let answer = await term.choose('What now?', this.#menu(result));
      if (answer === 'more') answer = await term.choose('More:', this.#more(result));
      if (answer === 'stop') {
        term.print('Nothing was written.');
        return EXIT.declined;
      }
      if (answer === 'ai') {
        await this.#changes.withAgent();
        await this.#first.tests();
      }
      if (answer === 'try') await this.#tryTests();
      if (answer === 'about') await this.#first.tell();
      if (answer === 'basics') await this.#first.basics();
      if (answer === 'details') await this.#details(result);
      if (answer !== 'save' && answer !== 'plain') continue;
      const off = setup.endsWatch ? await this.#switchOff() : null;
      if (off === false) continue;
      if (answer === 'save' && setup.image && !(await this.#pinImage())) continue;
      return this.#save(off);
    }
  }

  /** False when the person does not type the name. Then the watch stays in the file, and nothing else changes. */
  async #switchOff(): Promise<SwitchOff | false> {
    const term = this.#term;
    const repo = repositoryOf(this.#setup.folder);
    const name = repo ? `${repo.owner}/${repo.name}` : this.#setup.name;
    term.print('', ...WATCH_OFF);
    const typed = await term.ask(`${typeToSwitchOff(name)} (Enter to leave it on):`);
    if (typed.trim().toLowerCase() === name.toLowerCase()) return { typed, name };
    this.#setup.keepWatch();
    term.print('The warning about unusual versions stays on. Nothing was written yet.');
    return false;
  }

  #saveLabel(): string {
    return this.#setup.before === null ? 'Save to my project' : 'Replace the file in my project';
  }

  /** What nearly everybody needs, and one line for the rest. Enter alone must never write a file, so nothing is recommended. */
  #menu(result: Result): Choice<string>[] {
    const { image } = this.#setup;
    const tries = this.#mayTry(result);
    // Without volunteers there is no AI to tell anything.
    const helped = wantsHelp(basicsNow(this.#setup));
    return [
      ...(result.problems
        ? []
        : [
            {
              value: 'save',
              label: this.#saveLabel(),
              ...(image
                ? {
                    hint: `First looks up the exact version of ${safe(image, 120)}, so that everybody uses the same one. This asks the public website that it comes from, once.`,
                  }
                : {}),
            },
          ]),
      ...(this.#lookupFailed ? this.#plain(result) : []),
      // Whoever comes back mostly wants another answer, such as real pull requests instead of a preview.
      ...(this.#setup.before === null
        ? []
        : [{ value: 'basics', label: 'Answer the first questions again' }]),
      ...(helped && !hasTold(this.#setup) ? [{ value: 'about', label: TELL }] : []),
      { value: 'details', label: 'Show details, or change something' },
      { value: 'stop', label: 'Stop without saving' },
      ...(helped
        ? [
            {
              value: 'more',
              label: `More: let my AI suggest rules and a checklist${tries ? ', or try my tests once' : ''}`,
            },
          ]
        : []),
    ];
  }

  #plain(result: Result): Choice<string>[] {
    const { image } = this.#setup;
    if (result.problems || !image) return [];
    return [
      {
        value: 'plain',
        label: `${this.#saveLabel()} without looking up ${safe(image, 120)}`,
        hint: 'Until somebody does, only documentation is accepted, and no tests are run.',
      },
    ];
  }

  #mayTry(result: Result): boolean {
    return !result.problems && runsForVolunteers(result.intended);
  }

  #more(result: Result): Choice<string>[] {
    const setup = this.#setup;
    const { image, suggested } = setup;
    return [
      {
        value: 'ai',
        label: suggested
          ? 'Let my AI read the project again'
          : 'Let my AI read the project and suggest rules, a checklist and tests',
        hint: AI_HINT,
      },
      ...(result.problems || !this.#mayTry(result)
        ? []
        : [
            {
              value: 'try',
              label: `Try my tests once in a container ${TRIED[setup.triedState(result.intended)]}`,
              ...(image ? { hint: `Also looks up the exact version of ${safe(image, 120)}.` } : {}),
            },
          ]),
      ...(this.#lookupFailed ? [] : this.#plain(result)),
      ...(hasTold(setup) ? [{ value: 'about', label: TELL }] : []),
      { value: 'back', label: 'Go back' },
    ];
  }

  async #details(result: Result): Promise<void> {
    const term = this.#term;
    if (!result.problems)
      term.print(
        '',
        'Everything that applies:',
        // Saving looks up the image first, so this is what the file will say.
        ...describePolicy(result.intended).map((line) => `  ${line}`),
        ...(result.points.length > 0
          ? ['', 'Still missing:', ...result.points.map((point) => `  ${safe(point, 400)}`)]
          : []),
      );
    const answer = await term.choose('What do you want to do?', [
      { value: 'change', label: 'Change or add something' },
      ...(this.#setup.before === null
        ? [{ value: 'basics' as const, label: 'Answer the first questions again' }]
        : []),
      { value: 'show', label: 'Show the whole file as text' },
      { value: 'back', label: 'Go back' },
    ]);
    if (answer === 'change') {
      await this.#changes.change();
      await this.#first.tests();
    }
    if (answer === 'basics') await this.#first.basics();
    if (answer === 'show')
      term.print(
        '',
        copyText(result.text),
        '',
        `To edit it as text, save it first and open it in your own editor. "${bin} policy check" then says whether it still works.`,
      );
  }

  async #save(off: SwitchOff | null): Promise<ExitCode> {
    this.#ctx.refuseAgents('Saving the policy of a project');
    const saved = await this.#setup.save(off);
    const repo = repositoryOf(this.#setup.folder);
    if (saved.policy.watch) noteMine(this.#ctx, repo);
    noteNamed(this.#ctx, repositoriesOf(this.#setup.folder), saved.policy);
    const form = await this.#form(saved);
    await this.#alone(saved.policy);
    printSaved(this.#ctx, this.#setup.folder, saved, form, await howMine(this.#ctx, repo));
    return EXIT.ok;
  }

  /** The file is written by then, so whatever goes wrong here only leads to the command that does the same later. */
  async #alone({ quality }: Policy): Promise<void> {
    const { alone } = this.#first;
    if (!alone || !quality.trusted_reviewers) return;
    try {
      await checkMine(this.#ctx, atTerminal(this.#ctx), alone);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.#term.print(...error.lines);
    }
  }

  /** Asked once, right after the first file. The policy is saved by then, so no trouble here may hide that. */
  async #form({ policy, is_first }: Saved): Promise<string | null> {
    const { folder } = this.#setup;
    if (!is_first || !lacksForm(folder, policy)) return null;
    if ((await atTerminal(this.#ctx).choose(mayWriteForm(folder, policy))) !== 'yes') return null;
    try {
      return writeForm(folder, policy);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.#term.print(...error.lines);
      return null;
    }
  }

  async close(): Promise<void> {
    await this.#trials?.close();
  }

  /** The exact image comes first, because that is the one a volunteer gets. */
  async #tryTests(): Promise<void> {
    const setup = this.#setup;
    if (setup.image && !(await this.#pinImage())) return;
    const result = await setup.result();
    if (result.problems) return;
    try {
      this.#trials ??= await newTrials(this.#ctx);
      const { works, lines } = await tryAtTerminal(this.#ctx, this.#trials, setup.folder, result.policy);
      setup.recordTry(result.policy, works);
      this.#term.print('', ...lines);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.#term.print('', ...error.lines);
    }
  }

  async #pinImage(): Promise<boolean> {
    try {
      const notes = await this.#setup.pinImage(this.#ctx.deps.fetch);
      this.#term.print('Found. Everybody now gets exactly this version.', ...notes);
      return true;
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.#lookupFailed = true;
      this.#term.print(error.message, 'You can try it again, or save the file without it.');
      return false;
    }
  }
}

export async function guideAtTerminal(
  ctx: Context,
  folder: Folder,
): Promise<{ code: ExitCode; law: ProjectSetup['law'] }> {
  const { term } = ctx;
  const setup = await ProjectSetup.begin(folder);
  const guide = new Guide(ctx, setup);
  term.print(
    `Set up ${PRODUCT.name} for ${folder.root}`,
    'You say once what you would like. The result is one file in your project, and nothing is written before you say so.',
    'What you do not choose stays off.',
    `The same with buttons in your browser: ${bin} policy init --page`,
  );
  if (setup.broken)
    term.print(
      '',
      `There is a ${POLICY_PATH} already, but it does not work. "${bin} policy check" says why. Saving would replace it.`,
    );
  if (setup.wrong_name) term.print('', setup.wrong_name, ...(setup.before === null ? [NOT_READ] : []));
  if (setup.answered)
    term.print('', `There is a ${POLICY_PATH} already. You start from it, and what you do not change stays.`);
  else {
    term.print(
      '',
      ...GITHUB_WORDS,
      '',
      'A few questions. After the first one, Enter takes the recommended answer. You can change everything later.',
    );
  }
  try {
    const begun = setup.answered;
    if (!begun) await guide.begin();
    if (!begun && onlyLaw(basicsNow(setup))) {
      term.print('', 'This needs no file in your project.');
      return { code: EXIT.ok, law: 'begin' };
    }
    return { code: await guide.finish(), law: setup.law };
  } finally {
    await guide.close();
  }
}
