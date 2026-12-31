import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { infoOf, type Setting } from '../draft/index.ts';
import { CliError } from '../errors.ts';
import { atTerminal } from '../flow/person.ts';
import { CONDITION_NOTICE } from '../policy/describe.ts';
import { LICENCE_FILES } from '../policy/licence.ts';
import { type Choice, plural, safe } from '../terminal.ts';
import { applyTerms, type Terms } from './basics.ts';
import type { Listed, ProjectSetup, Whose } from './project.ts';
import { type Suggested, suggestWith, usableAgents } from './suggest.ts';
import {
  AFTER,
  choicesOf,
  currentText,
  effectOf,
  FROM_AI,
  HINTS,
  isSwitch,
  originOf,
  originsOf,
  SECTIONS,
  titleOf,
  valueText,
} from './words.ts';

/** Changes to a policy at a terminal: what an assistant suggests, and each setting by itself. */

/** Values and quotes come from files or from a model, so nothing in them may steer the terminal. */
export const shown = (setting: Setting, value: string): string => safe(valueText(setting, value), 1000);
const mark = ({ setting, entry }: Listed): string[] => [
  `  ${titleOf(setting)}: ${shown(setting, entry.value)}`,
  `    ${safe(originOf(entry), 500)}`,
  ...[effectOf(setting, entry)].flatMap((effect) => (effect ? [`    ${effect}`] : [])),
];

export const AI_HINT = 'It uses your own AI plan. You see the limits first, and you decide about each point.';

export class Changes {
  readonly #ctx: Context;
  readonly #setup: ProjectSetup;

  constructor(ctx: Context, setup: ProjectSetup) {
    this.#ctx = ctx;
    this.#setup = setup;
  }

  get #term(): Context['term'] {
    return this.#ctx.term;
  }

  /** A wrong answer is explained and changes nothing. */
  attempt(change: () => void): boolean {
    try {
      change();
      return true;
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.#term.print(error.message);
      return false;
    }
  }

  async withAgent(): Promise<void> {
    const term = this.#term;
    // The run uses the person's own money, so only they can approve it.
    this.#ctx.requireAttended('Letting your AI read the project', 'page');
    const { agents, problems } = await usableAgents(this.#ctx);
    if (agents.length === 0) {
      term.print(
        '',
        'No AI assistant on this computer can do that from here.',
        ...problems.map((problem) => `  ${problem}`),
        `If your assistant is connected (${PRODUCT.bin} mcp --setup), you can also tell it: set up ${PRODUCT.name} for my project`,
      );
      return;
    }
    const adapter =
      agents.length === 1
        ? agents[0]!
        : await term.choose(
            'Which one should read the project?',
            agents.map((agent) => ({ value: agent, label: agent.display_name })),
          );
    // A run that does not work must not cost the answers that were given before it.
    let outcome: Suggested = 'failed';
    try {
      outcome = await suggestWith(atTerminal(this.#ctx), this.#setup, adapter);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      term.print('', ...error.lines);
    }
    if (outcome === 'suggested') await this.#review();
  }

  async decisions(): Promise<void> {
    const setup = this.#setup;
    const term = this.#term;
    if (setup.decisions.some(({ setting }) => setting !== 'about.risk'))
      term.print('', 'Only you can decide these. Without a yes, the careful default stays.');
    for (const decision of setup.decisions) {
      const { setting, value, question } = decision;
      // It has three answers and not two, and a step of its own.
      if (setting === 'about.risk') continue;
      term.print(
        '',
        `  ${titleOf(setting)}: ${shown(setting, value)}`,
        ...originsOf(decision).map((line) => `    ${safe(line, 500)}`),
        `    Without a yes it stays: ${safe(currentText(setup.counted(), setting), 300)}`,
      );
      const yes = await term.confirm(question);
      this.attempt(() => setup.decide(setting, value, yes));
    }
  }

  async #review(): Promise<void> {
    const setup = this.#setup;
    const term = this.#term;
    await this.decisions();
    if (setup.questions.length > 0)
      term.print('', 'Your AI could not find this out. Press Enter to skip one.');
    for (const { question, why, setting } of setup.questions) {
      term.print('', `  ${safe(question, 300)}`, `    ${safe(why, 300)}`);
      if (setting) term.print(`    Your answer goes into: ${titleOf(setting)}`);
      const answer = await term.ask(
        setting ? 'Your answer:' : 'Only for you to think about. Enter to go on:',
      );
      this.attempt(() => setup.answer(question, answer || null));
    }
    await this.#suggestions('project');
    await this.#suggestions('idea');
    if (setup.dropped.length > 0)
      term.print(
        '',
        `${plural(setup.dropped.length, 'suggestion')} could not be used:`,
        ...setup.dropped
          .slice(0, 20)
          .map(({ what, value, why }) => `  ${safe(what, 80)}: ${safe(value, 120)} (${safe(why, 200)})`),
      );
  }

  async #suggestions(which: Whose): Promise<void> {
    const setup = this.#setup;
    const waiting = setup.waiting(which);
    if (waiting.length === 0) return;
    this.#term.print('', `${FROM_AI[which]}:`, ...waiting.flatMap(mark));
    if (waiting.length === 1) return this.#one(waiting[0]!, true, which === 'project');
    const answer = await this.#term.choose(
      'What do you want to do with them?',
      [
        { value: 'all', label: `Accept all ${waiting.length}` },
        { value: 'each', label: 'Look at them one by one' },
        { value: 'none', label: 'Leave all of them out' },
      ],
      which === 'project' ? 'all' : undefined,
    );
    if (answer === 'all') setup.acceptAll(which);
    if (answer === 'none') setup.removeAll(which);
    if (answer !== 'each') return;
    for (const item of waiting) {
      if (!setup.isWaiting(item)) continue;
      this.#term.print('', ...mark(item));
      await this.#one(item, true);
    }
  }

  async #one({ setting, entry: { value } }: Listed, open: boolean, recommended = false): Promise<void> {
    const setup = this.#setup;
    const answer = await this.#term.choose(
      open ? 'Take it over?' : 'What should happen with it?',
      [
        { value: 'keep', label: open ? 'Accept' : 'Leave it as it is' },
        { value: 'change', label: 'Change it' },
        { value: 'remove', label: 'Remove it' },
      ],
      recommended ? 'keep' : undefined,
    );
    if (answer === 'keep' && open) setup.accept(setting, value);
    if (answer === 'remove') this.attempt(() => setup.remove(setting, value));
    if (answer !== 'change') return;
    for (let attempt = 0; attempt < 5; attempt++) {
      const text = await this.#value(setting);
      if (this.attempt(() => setup.replace(setting, value, text))) return;
    }
    this.#term.print('This was not changed.');
  }

  async #value(setting: Setting): Promise<string> {
    const choices = choicesOf(setting);
    return choices ? this.#term.choose(titleOf(setting), choices) : this.#term.ask(`${titleOf(setting)}:`);
  }

  asChoice(name: Setting): Choice<Setting> {
    const now = safe(currentText(this.#setup.counted(), name), 80);
    return { value: name, label: `${titleOf(name)} (now: ${now})` };
  }

  async change(): Promise<void> {
    const term = this.#term;
    const section = await term.choose(
      'What is it about?',
      SECTIONS.map((item) => ({ value: item, label: item.title })),
    );
    const setting = await term.choose(
      section.title,
      section.settings.map((name) => this.asChoice(name)),
    );
    await this.changeOne(setting);
  }

  async changeOne(setting: Setting): Promise<void> {
    const term = this.#term;
    const setup = this.#setup;
    if (setup.hasOwnText)
      term.print('The file is then written anew, so comments that somebody typed into it are lost.');
    // These settings only work together, so they are asked together.
    if (setting === 'invitation.mode' || setting.startsWith('invitation.condition')) {
      const terms = await this.#terms();
      if (this.attempt(() => applyTerms(setup, terms))) return;
      applyTerms(setup, null);
      term.print('The condition was left out.');
      return;
    }
    const { form } = infoOf(setting);
    const own = setup.all().filter((item) => item.setting === setting);
    if (form !== 'one' && own.length > 0) {
      const picked = await term.choose<Listed | null>(titleOf(setting), [
        ...own.map((item) => ({ value: item, label: shown(setting, item.entry.value) })),
        { value: null, label: 'Add another one' },
      ]);
      if (picked) return this.#one(picked, picked.open);
    }
    const choices = choicesOf(setting);
    const explained = setting.startsWith('about.') || isSwitch(setting) || AFTER[setting] !== undefined;
    const hint = explained ? HINTS[setting] : undefined;
    if (hint) term.print(hint);
    if (!choices) term.print(form === 'one' ? 'Press Enter for the default.' : 'Press Enter to add nothing.');
    const text = await this.#value(setting);
    if (text !== '') this.attempt(() => setup.add(setting, text));
    else if (form === 'one') this.attempt(() => setup.change(setting, []));
  }
  /** Null when the person thinks better of it, and then contributing stays voluntary. */
  async #terms(): Promise<Terms | null> {
    const term = this.#term;
    term.print('', ...CONDITION_NOTICE, '');
    if (!(await term.confirm('Do you want to announce such a condition?'))) return null;
    const terms =
      (await term.ask(`Licence file in this repository (Enter for ${LICENCE_FILES[0]}):`)) ||
      LICENCE_FILES[0]!;
    const contributions_per_month = await term.askNumber('Completed jobs a month', 1, 20);
    const applies_to = await term.ask('Who must contribute, for example "commercial use":');
    const alternative = await term.ask(
      'Web address of another way to use it, such as a paid licence, or nothing:',
    );
    return { terms, contributions_per_month, applies_to, alternative_url: alternative || null };
  }
}
