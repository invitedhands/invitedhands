import path from 'node:path';
import { type Policy, PRODUCT } from '@invitedhands/protocol';
import { howMine } from '../background/my-checks.ts';
import type { Context } from '../context.ts';
import { repositoriesOf, repositoryOf } from '../discovery/scan.ts';
import { infoOf, type Setting } from '../draft/index.ts';
import { CliError, EXIT } from '../errors.ts';
import { noteNamed } from '../flow/last-look.ts';
import { whileWanted } from '../flow/stop.ts';
import { ABOUT, answerRisk, applyStricter, RISKS } from '../maintainer/about.ts';
import {
  type Amount,
  amountChoices,
  applyBasics,
  applyShort,
  applyTerms,
  applyTests,
  basicsNow,
  LAST_LOOKS,
  logins,
  namesFor,
  needsTests,
  onlyLaw,
  SECURITY_REVIEWS,
  SHORT,
  SUBMISSIONS,
  type TestedBy,
  TYPES,
  testChoices,
  testedByChoices,
  testsMissing,
  WANTS,
  wantsHelp,
  whichChoices,
} from '../maintainer/basics.ts';
import { lacksForm, writeForm } from '../maintainer/issue-form.ts';
import { whatEnds } from '../maintainer/preview.ts';
import { ProjectSetup, projectFolder, type Saved, WHOSE } from '../maintainer/project.ts';
import { hasAssistant, suggestWith } from '../maintainer/suggest.ts';
import { Trials } from '../maintainer/try.ts';
import { isSwitch, titleOf, usualOf } from '../maintainer/words.ts';
import type { PolicyProblem } from '../policy/check.ts';
import { lstatOrNull } from '../state/files.ts';
import { noteMine } from '../watch/here.ts';
import type { Place } from './app.ts';
import { craOffer } from './cra.ts';
import type { Fields } from './fields.ts';
import type { Shell } from './html.ts';
import {
  answerField,
  asTyped,
  chosenFrom,
  type Desk,
  decisionField,
  imageIdea,
  MORE,
  MORE_AND_TERMS,
  NAMES,
  OWN_COMMANDS,
  placeField,
  projectName,
  SWITCH_OFF,
  shownNow,
  shownText,
  TAKE_ALL,
  TRUSTED,
  type Typed,
  takeField,
  testsNow,
  ticked,
  valuesOf,
} from './project-fields.ts';
import { aboutView, basicsView, folderView, handView, testsView, textView } from './project-forms.ts';
import { reviewView, savedView } from './project-review.ts';
import { Talk } from './talk.ts';

/**
 * Writes the policy of a project with its maintainer, with buttons. It shows what `ProjectSetup` holds and passes on what the person presses.
 * The file is written by the button "Save to my project" and by nothing else.
 */

export const isProjectView = (view: string): boolean => /^my-project(?:-[a-z]+)?$/.test(view);

export class ProjectPage {
  readonly #ctx: Context;
  #setup: ProjectSetup | null = null;
  #begun = false;
  readonly #talk: Talk;
  #saved: (Saved & { setup: ProjectSetup }) | null = null;
  /** What the person typed and what is wrong with it, so that nothing has to be typed twice. */
  readonly #typed = new Map<string, Typed>();
  #text: { value: string; problems: PolicyProblem[] } | null = null;
  #tried: string[] | null = null;
  readonly #trials: Trials;
  readonly #law: (folder: string, notice: string[]) => Promise<string>;

  /** `law` opens the help with the law of the EU for a folder. */
  constructor(ctx: Context, law: (folder: string, notice: string[]) => Promise<string>) {
    this.#ctx = ctx;
    this.#law = law;
    this.#trials = new Trials(ctx);
    this.#talk = new Talk(ctx, 'my-project');
  }

  /** The person is in the middle of it, so nobody else may put another project in its place. */
  get busy(): boolean {
    return this.#talk.running || (this.#setup !== null && this.#begun);
  }

  /** From the command line or from an agent, before the person sees the page. */
  open(setup: ProjectSetup): void {
    this.#reset();
    this.#setup = setup;
    // From now on the suggestions belong to the person.
    this.#begun = setup.suggested;
  }

  #reset(): void {
    this.#setup = null;
    this.#begun = false;
    this.#talk.forget();
    this.#saved = null;
    this.#typed.clear();
    this.#text = null;
    this.#tried = null;
  }

  async stop(why: string): Promise<void> {
    await this.#talk.stop(why);
    await this.#trials.close();
  }

  // ---------------------------------------------------------------- what it shows

  async show(view: string, place: Place, notice: string[]): Promise<Shell | null> {
    const shown = await this.#show(view, place, notice);
    return shown && this.busy ? { ...shown, stays: 'an hour' } : shown;
  }

  /** The folder that the person is working on. Another tab can still show the forms of another one. */
  get #folder(): string | undefined {
    return (this.#setup ?? this.#saved?.setup)?.folder.root;
  }

  #about(place: Place): Place {
    const about = this.#folder;
    return about === undefined ? place : { ...place, about };
  }

  async #show(view: string, start: Place, notice: string[]): Promise<Shell | null> {
    let place = this.#about(start);
    const shown = this.#talk.show(place, notice);
    if (shown) return shown;
    if (this.#saved)
      return savedView(
        place,
        notice,
        this.#saved,
        { tried: this.#tried, mine: await howMine(this.#ctx, repositoryOf(this.#saved.setup.folder)) },
        craOffer(this.#ctx, place, this.#saved.setup.folder, this.#saved.setup.law),
      );
    const { cwd } = this.#ctx.deps;
    // Whoever starts in their project does not need to name it.
    if (!this.#setup && lstatOrNull(path.join(cwd, '.git')))
      this.#setup = await ProjectSetup.begin(projectFolder(cwd, undefined));
    const setup = this.#setup;
    place = this.#about(start);
    if (!setup || (view === 'my-project-folder' && !this.#begun)) return folderView(place, notice, cwd);
    const desk: Desk = {
      ...{ place, notice, typed: this.#typed, text: this.#text, tried: this.#tried, begun: this.#begun },
      login: () => this.#ctx.configs.load()?.login ?? '',
      ends: (next) => whatEnds(this.#ctx, setup, next),
    };
    switch (view) {
      case 'my-project-questions':
        return basicsView(desk, setup, {
          has_ai: await hasAssistant(this.#ctx),
          mine: await howMine(this.#ctx, repositoryOf(setup.folder)),
        });
      case 'my-project-hand':
        return handView(desk, setup);
      case 'my-project-about':
        return aboutView(desk, setup);
      case 'my-project-text':
        return textView(desk, setup);
      case 'my-project':
        if (!setup.answered)
          return basicsView(desk, setup, {
            has_ai: await hasAssistant(this.#ctx),
            mine: await howMine(this.#ctx, repositoryOf(setup.folder)),
          });
        return testsMissing(setup) ? testsView(desk, setup) : reviewView(desk, setup);
      default:
        return null;
    }
  }

  // ---------------------------------------------------------------- what its buttons do

  /** Where the person was, when a button did not work. */
  back(view: string): string {
    if (['my-project-basics', 'my-project-only'].includes(view))
      return this.#setup?.answered ? 'my-project-questions' : 'my-project';
    return ['my-project-hand', 'my-project-about', 'my-project-text'].includes(view) ? view : 'my-project';
  }

  async press(view: string, fields: Fields, notice: string[]): Promise<string> {
    // The button for another folder names that folder itself.
    if (view !== 'my-project-begin' && this.#folder !== undefined && fields.get('for') !== this.#folder)
      throw new CliError(EXIT.usage, 'That button was for another project. Nothing was changed.');
    if (view === 'my-project-leave') {
      if (!this.#saved) notice.push('Nothing was written.');
      // The browser may still show an earlier page with this button while the tests or an assistant run.
      await this.#talk.stop('you left the project');
      this.#reset();
      await this.#trials.close();
      return 'my-project';
    }
    if (await this.#talk.press(view, fields, notice)) return 'my-project';
    if (view === 'my-project-begin') {
      if (this.busy) return 'my-project';
      this.#reset();
      this.#setup = await ProjectSetup.begin(
        projectFolder(this.#ctx.deps.cwd, fields.text('folder') || undefined),
      );
      return 'my-project';
    }
    if (view === 'my-project-form') {
      const { setup, policy } = this.#saved ?? {};
      if (setup && policy && lacksForm(setup.folder, policy))
        notice.push(`Written: ${writeForm(setup.folder, policy)}`);
      return 'my-project';
    }
    // Exactly what stands in the file, so nothing is looked up for it any more.
    if (view === 'my-project-try' && this.#saved) this.#runTests(this.#saved.setup, this.#saved.policy);
    const setup = this.#setup;
    if (!setup) return 'my-project';
    this.#begun = true;
    const hadText = setup.hasOwnText;
    let next = 'my-project';
    switch (view) {
      case 'my-project-basics':
        if (!this.#answerBasics(setup, fields)) return 'my-project-questions';
        if (setup.before === null && onlyLaw(basicsNow(setup))) return this.#toLaw(setup, notice);
        if (fields.text('way') === 'ai' && wantsHelp(basicsNow(setup)))
          await this.#askAssistant(setup, notice);
        break;
      case 'my-project-only': {
        const short = chosenFrom(fields, 'only', SHORT);
        // These buttons are there only as long as nothing was chosen.
        if (setup.answered) break;
        const chosen = applyShort(
          setup,
          SHORT.flatMap(({ value, feature }) => (value === short ? [feature] : [])),
        );
        if (chosen) notice.push(chosen);
        break;
      }
      case 'my-project-tests':
        if (fields.text('way') === 'ai') await this.#askAssistant(setup, notice);
        else if (!this.#answerTests(setup, fields)) return 'my-project';
        break;
      case 'my-project-hand':
        this.#fillIn(setup, fields);
        if (this.#typed.size > 0) return view;
        break;
      case 'my-project-risk':
        answerRisk(setup, chosenFrom(fields, 'risk', RISKS));
        next = 'my-project-about';
        break;
      case 'my-project-about':
        this.#tell(setup, fields);
        if (this.#typed.size > 0) return view;
        break;
      case 'my-project-text':
        return this.#write(setup, (fields.get('text') ?? '').replaceAll('\r\n', '\n'));
      case 'my-project-try':
        await this.#try(setup, notice);
        break;
      case 'my-project-save':
        if (fields.text('keep') === 'watch') {
          setup.keepWatch();
          break;
        }
        if (this.#takeMarked(setup, fields)) fields.set('image', 'yes');
        if (fields.text('then') === 'change') {
          next = 'my-project-hand';
          break;
        }
        if (fields.text('image') === 'yes' && setup.image) await this.#pin(setup, notice);
        await this.#save(setup, fields);
        break;
      default:
        return 'my-project';
    }
    if (hadText && !setup.hasOwnText)
      notice.push('The file is now written anew, so comments that somebody typed into it are lost.');
    return next;
  }

  /** That needs no file, so there is nothing to save here. */
  #toLaw({ folder }: ProjectSetup, notice: string[]): Promise<string> {
    this.#reset();
    return this.#law(folder.root, notice);
  }

  /** False when the names in one of the last two questions do not work. Everything else is taken over by then. */
  #answerBasics(setup: ProjectSetup, fields: Fields): boolean {
    const now = basicsNow(setup);
    this.#typed.clear();
    const wants = ticked(fields, 'want', WANTS);
    if (wants.length === 0)
      throw new CliError(EXIT.usage, 'Please mark what you would like. Nothing was changed.');
    const works = wants.includes('work');
    const types = works ? ticked(fields, 'type', TYPES) : now.types;
    if (types.length === 0)
      throw new CliError(EXIT.usage, 'Please mark at least one kind of work. Nothing was changed.');
    const submission = works ? chosenFrom(fields, 'submission', SUBMISSIONS) : now.submission;
    const sent = works && submission !== 'preview';
    const named = { last_look: now.last_look, security: now.security };
    if (sent)
      for (const [name, choices] of [
        ['last_look', LAST_LOOKS],
        ['security', SECURITY_REVIEWS],
      ] as const) {
        const whose = chosenFrom(fields, name, choices);
        const text = fields.text(NAMES[name]);
        this.#attempt(NAMES[name], text, () => {
          named[name] = namesFor(whose, text);
        });
        if (this.#typed.has(NAMES[name])) this.#typed.set(name, { value: whose, problem: '' });
      }
    // The page hides the questions that do not matter for the other answers.
    applyBasics(setup, {
      ...{ wants, types },
      checks: wants.includes('checks') ? chosenFrom(fields, 'checks', whichChoices(now.checks)) : now.checks,
      tested_by: needsTests({ wants, types })
        ? chosenFrom<TestedBy>(fields, 'tested_by', testedByChoices(setup))
        : now.tested_by,
      submission,
      amount: sent ? chosenFrom<Amount | null>(fields, 'amount', amountChoices(now.amount)) : now.amount,
      ...named,
    });
    return this.#typed.size === 0;
  }

  /** False when one of the own commands does not work. The form then says which. */
  #answerTests(setup: ProjectSetup, fields: Fields): boolean {
    const tests = chosenFrom(fields, 'tests', testChoices(setup));
    this.#typed.clear();
    if (tests === 'own') {
      const asked = OWN_COMMANDS.map((setting): [Setting, string] => [setting, fields.text(`s:${setting}`)]);
      // The commands decide that they are the tests, so a wrong one leaves the question open.
      for (const [setting, text] of asked)
        this.#attempt(setting, text, () => setup.change(setting, text === '' ? [] : text.split('\n')));
      if (this.#typed.size > 0 || asked.some(([setting, text]) => setting === 'test_plan.tests' && !text)) {
        setup.change('test_plan.tests', []);
        setup.change('quality.test_profile', []);
        for (const [setting, value] of asked)
          if (!this.#typed.has(setting)) this.#typed.set(setting, { value, problem: '' });
        if (!asked[1]![1]) this.#typed.set('test_plan.tests', { value: '', problem: 'This is needed.' });
        return false;
      }
    }
    applyTests(setup, tests);
    return true;
  }

  async #pin(setup: ProjectSetup, notice: string[]): Promise<void> {
    const notes = await setup.pinImage(this.#ctx.deps.fetch);
    notice.push('Found. Everybody now gets exactly this version.', ...notes);
  }

  /**
   * Only what has a mark counts now. What the files of the project say and lost its mark is answered with a no.
   * True when the image of the tests is a new one from the AI, which is looked up without a second mark.
   */
  #takeMarked(setup: ProjectSetup, fields: Fields): boolean {
    const image = imageIdea(setup);
    const marked = (name: string): boolean => fields.get(name) === 'yes';
    for (const { setting, value } of [...setup.decisions])
      if (marked(decisionField(setting, value))) setup.decide(setting, value, true);
    for (const { question: ask } of [...setup.questions]) {
      const text = (fields.get(answerField(ask)) ?? '').trim();
      if (text !== '') setup.answer(ask, text);
    }
    for (const which of WHOSE)
      for (const item of setup.waiting(which)) {
        if (!setup.isWaiting(item)) continue;
        const { setting, entry } = item;
        if (marked(takeField(item)) || (which === 'idea' && marked(TAKE_ALL)))
          setup.accept(setting, entry.value);
        else if (which === 'project') setup.remove(setting, entry.value);
      }
    return image !== undefined && valuesOf(setup, 'test_plan.image')[0] === image;
  }

  async #save(setup: ProjectSetup, fields: Fields): Promise<void> {
    const name = projectName(setup);
    this.#saved = { ...(await setup.save({ typed: fields.get(SWITCH_OFF) ?? '', name })), setup };
    const repo = repositoryOf(setup.folder);
    if (this.#saved.policy.watch) noteMine(this.#ctx, repo);
    noteNamed(this.#ctx, repositoriesOf(setup.folder), this.#saved.policy);
    this.#setup = null;
  }

  #askAssistant(setup: ProjectSetup, notice: string[]): Promise<void> {
    return this.#talk.startAssistant(
      notice,
      {
        which: 'Which one should read the project?',
        done: 'Your AI is done. Now you decide.',
        without: 'You can go on without it.',
        none: `If your assistant is connected, you can also tell it: set up ${PRODUCT.name} for my project`,
      },
      (person, adapter) => suggestWith(person, setup, adapter),
    );
  }

  #attempt(name: string, value: string, change: () => void): void {
    try {
      change();
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      // The form shows it right next to the name of the setting.
      const setting = [...MORE_AND_TERMS, ...ABOUT, ...OWN_COMMANDS].find((item) => item === name);
      const problem = setting ? error.message.replace(`${titleOf(setting)}: `, '') : error.message;
      this.#typed.set(name, { value, problem });
    }
  }

  /**
   * Takes over every field that works. The others come back with what was typed and what is wrong. A field that is as it
   * was shown changes nothing, so an answer above it can still replace what it held.
   */
  #fillIn(setup: ProjectSetup, fields: Fields): void {
    const tests = setup.testedByProject ? null : chosenFrom(fields, 'tests', testChoices(setup));
    this.#typed.clear();
    const shown = shownNow(setup, MORE_AND_TERMS);
    this.#attempt('approvers', fields.text('approvers'), () =>
      setup.change('tasks.approvers', logins(fields.text('approvers'))),
    );
    if (tests !== null && tests !== testsNow(setup)) applyTests(setup, tests);
    const condition = fields.text('condition') === 'yes';
    this.#takeOver(setup, fields, condition ? MORE_AND_TERMS : MORE, shown);
    if (!condition) applyTerms(setup, null);
    else setup.change('invitation.mode', ['license_condition']);
  }

  /** `shown`: what the fields held when the person got them. */
  #takeOver(
    setup: ProjectSetup,
    fields: Fields,
    settings: readonly Setting[],
    shown: ReadonlyMap<Setting, string>,
  ): void {
    for (const setting of settings) {
      if (isSwitch(setting)) {
        this.#flip(setup, fields, setting, shown.get(setting));
        continue;
      }
      const text = fields.text(`s:${setting}`);
      if (!fields.has(`s:${setting}`) || text === shown.get(setting)) continue;
      const own = setup.counted()[setting] ?? [];
      const values = (infoOf(setting).form === 'one' ? [text] : text.split('\n')).map(
        (line) => own.find(({ value }) => asTyped(setting, value) === line)?.value ?? line,
      );
      this.#attempt(setting, text, () => setup.change(setting, text === '' ? [] : values));
    }
  }

  /** What is usual is left out of the file. */
  #flip(setup: ProjectSetup, fields: Fields, setting: Setting, before: string | undefined): void {
    const now = String(fields.get(`s:${setting}`) === 'yes');
    if (!fields.has(`shown:${setting}`) || now === before) return;
    this.#attempt(setting, now, () => setup.change(setting, now === usualOf(setting) ? [] : [now]));
  }

  #tell(setup: ProjectSetup, fields: Fields): void {
    const risk = chosenFrom(fields, 'risk', RISKS);
    const shown = shownNow(setup, ABOUT);
    const trusted = shownText(setup, TRUSTED);
    this.#typed.clear();
    answerRisk(setup, risk);
    // The page shows these two only to somebody who says that a lot is at stake.
    if (risk === 'high') {
      if (fields.get('stricter') === 'yes') applyStricter(setup);
      const names = fields.text(`s:${TRUSTED}`);
      if (names !== trusted) this.#attempt(TRUSTED, names, () => setup.change(TRUSTED, logins(names)));
    }
    this.#takeOver(setup, fields, ABOUT, shown);
    const wins = [...fields].flatMap(([name, value]) => (/^place-\d$/.test(name) && value ? [value] : []));
    if (fields.has(placeField(0)) && wins.join() !== valuesOf(setup, 'about.priorities').join())
      this.#attempt('about.priorities', '', () => setup.change('about.priorities', wins));
  }

  async #write(setup: ProjectSetup, text: string): Promise<string> {
    const problems = await setup.write(text);
    this.#text = problems && { value: text, problems };
    return problems ? 'my-project-text' : 'my-project';
  }

  async #try(setup: ProjectSetup, notice: string[]): Promise<void> {
    // The exact image comes first, because that is the one a volunteer gets.
    if (setup.image) await this.#pin(setup, notice);
    const result = await setup.result();
    if (result.problems) return;
    this.#runTests(setup, result.policy);
  }

  #runTests(setup: ProjectSetup, policy: Policy): void {
    this.#tried = null;
    this.#talk.start(async (person) => {
      const { works, lines } = await whileWanted(person, (signal) =>
        this.#trials.run(setup.folder, policy, person, signal),
      );
      this.#tried = lines;
      setup.recordTry(policy, works);
      return [works ? 'Your tests work.' : 'Your tests do not work yet. See below.'];
    });
  }
}
