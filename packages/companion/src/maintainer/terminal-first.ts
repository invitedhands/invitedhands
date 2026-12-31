import { FEATURES, type Feature } from '@invitedhands/protocol';
import { aboutMine, howMine, type MyChecks, mayCheckMine } from '../background/my-checks.ts';
import type { Context } from '../context.ts';
import { repositoriesOf } from '../discovery/scan.ts';
import type { Setting } from '../draft/index.ts';
import { type Choice, safe } from '../terminal.ts';
import {
  answerRisk,
  applyStricter,
  LAST_LOOK,
  PURPOSE,
  RISK,
  RISKS,
  riskNow,
  riskSuggested,
  SAY_MORE,
  STRICTER,
  STRICTER_PRICE,
  stricterSays,
  TELL,
  WHY_TELL,
} from './about.ts';
import {
  ASK,
  aboutLastLook,
  amountChoices,
  applyBasics,
  applyShort,
  applyTests,
  basicsNow,
  firstLastLook,
  firstTester,
  lastLooks,
  logins,
  myselfAlone,
  namesFor,
  needsTests,
  ONLY_ONE,
  SECURITY_REVIEWS,
  SHORT,
  type Short,
  SUBMISSIONS,
  type Tests,
  THEIR_NAMES,
  TYPES,
  testChoices,
  testedByChoices,
  testsMissing,
  WANTS,
  type Whose,
  whichChoices,
  whoseNow,
  YOUR_NAME,
} from './basics.ts';
import type { ProjectSetup } from './project.ts';
import { hasAssistant } from './suggest.ts';
import { AI_HINT, type Changes, shown } from './terminal-changes.ts';
import { ABOUT_SECURITY, HINTS, originsOf } from './words.ts';

/** The first questions about a policy at a terminal, and those about what nobody can see in the code. */

export class FirstQuestions {
  readonly #ctx: Context;
  readonly #setup: ProjectSetup;
  readonly #changes: Changes;
  /** Whoever just said no to a last look is not asked again. */
  #askedLastLook = false;
  /** What the person said yes to, next to their own name for the final check. It begins when the file is written. */
  alone: MyChecks | null = null;
  /** Typed once, for both checks. */
  #me: string | null = null;

  constructor(ctx: Context, setup: ProjectSetup, changes: Changes) {
    this.#ctx = ctx;
    this.#setup = setup;
    this.#changes = changes;
  }

  get #term(): Context['term'] {
    return this.#ctx.term;
  }

  get #login(): string | null {
    return this.#ctx.configs.load()?.login ?? this.#me;
  }

  async basics(): Promise<void> {
    const term = this.#term;
    const setup = this.#setup;
    const now = basicsNow(setup);
    const why = setup.answered ? 'kept' : undefined;
    const { wants, is_short } = await this.#wants(now.wants);
    if (is_short) {
      const chosen = applyShort(setup, wants);
      if (chosen) term.print(chosen);
      return this.tests();
    }
    const works = wants.includes('work');
    const types = works ? await term.chooseSeveral(ASK.types, TYPES, now.types) : now.types;
    const checks = wants.includes('checks')
      ? await term.choose(ASK.checks, whichChoices(now.checks), now.checks, why)
      : now.checks;
    const tester = firstTester(setup, wants);
    const tested_by = needsTests({ wants, types })
      ? await term.choose(ASK.tested_by, testedByChoices(setup, tester), tester, why)
      : now.tested_by;
    const submission = works
      ? await term.choose(ASK.submission, SUBMISSIONS, now.submission, why)
      : now.submission;
    const sent = works && submission !== 'preview';
    const amount = sent
      ? await term.choose(ASK.amount, amountChoices(now.amount), now.amount, why)
      : now.amount;
    let { last_look, security } = now;
    if (sent) {
      this.#askedLastLook = true;
      const has_ai = await hasAssistant(this.#ctx);
      const repos = repositoriesOf(setup.folder);
      const alone = await mayCheckMine(this.#ctx, repos);
      last_look = await this.#whose(
        `${ASK.last_look}\n  ${aboutLastLook(has_ai)}`,
        lastLooks(alone ? 'typed' : await howMine(this.#ctx, repos[0] ?? null)),
        last_look,
        firstLastLook(setup, now, { me: this.#login, has_ai }),
        alone,
      );
      security = await this.#whose(`${ASK.security}\n  ${ABOUT_SECURITY}`, SECURITY_REVIEWS, security, {
        whose: whoseNow(security, this.#login),
        why: why ?? 'recommended',
      });
    }
    applyBasics(setup, { wants, types, checks, tested_by, submission, amount, last_look, security });
    await this.tests();
  }

  /** The short ways stand first, and only where nothing was chosen yet. */
  async #wants(now: Feature[]): Promise<{ wants: Feature[]; is_short: boolean }> {
    if (now.length > 0)
      return { wants: await this.#term.chooseSeveral(ASK.wants, WANTS, now), is_short: false };
    const picked = await this.#term.chooseSeveral<Feature | Short>(ASK.wants, [...SHORT, ...WANTS], []);
    const short = SHORT.filter(({ value }) => picked.includes(value));
    return {
      wants: FEATURES.filter(
        (feature) => picked.includes(feature) || short.some((one) => one.feature === feature),
      ),
      is_short: short.length > 0 && short.length === picked.length,
    };
  }

  async #whose(
    question: string,
    choices: Choice<Whose>[],
    now: string[],
    first: { whose: Whose; why: 'kept' | 'recommended' },
    alone: MyChecks | null = null,
  ): Promise<string[]> {
    const term = this.#term;
    const me = this.#login;
    const all = alone ? [...choices, myselfAlone(aboutMine(this.#ctx, alone))] : choices;
    const chosen = await term.choose<Whose | 'me_alone'>(question, all, first.whose, first.why);
    const answer = chosen === 'me_alone' ? 'me' : chosen;
    if (alone) this.alone = chosen === 'me_alone' ? alone : null;
    if (answer === whoseNow(now, me)) return now;
    if (answer === 'me' && me) {
      term.print(`  ${YOUR_NAME}: ${me}`);
      return [me];
    }
    let names: string[] = [];
    if (answer !== 'anybody')
      for (let attempt = 0; attempt < 5 && names.length === 0; attempt++) {
        const text = await term.ask(`${answer === 'me' ? YOUR_NAME : THEIR_NAMES}:`);
        this.#changes.attempt(() => {
          names = namesFor(answer, text);
        });
      }
    if (answer === 'me') this.#me = names[0] ?? null;
    else if (names.length === 1) term.print(ONLY_ONE);
    return names;
  }

  /** Only when a volunteer has to run them and nobody knows how. */
  async tests(): Promise<void> {
    while (testsMissing(this.#setup)) {
      const tests = await this.#term.choose<Tests | 'ai'>(ASK.tests, [
        ...testChoices(this.#setup),
        { value: 'ai', label: 'I do not know. Let my AI read the project and find out', hint: AI_HINT },
      ]);
      if (tests === 'ai') {
        await this.#changes.withAgent();
        continue;
      }
      applyTests(this.#setup, tests);
      if (tests === 'own') await this.#ownCommands();
      return;
    }
  }

  async #ownCommands(): Promise<void> {
    this.#term.print(
      '',
      'Your commands run in a container with your files and without a network. Only the commands that fetch packages',
      'reach the public websites for packages. A command works when it ends without an error.',
    );
    const ask: [Setting, string][] = [
      ['test_plan.image', 'Container image with your tools, such as golang:1.25:'],
      ['test_plan.tests', 'Command that runs your tests:'],
      ['test_plan.prepare', 'Command that fetches packages, or nothing:'],
      ['test_plan.checks', 'Another check, such as a linter, or nothing:'],
    ];
    for (const [setting, question] of ask) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const answer = await this.#term.ask(question);
        if (this.#changes.attempt(() => this.#setup.change(setting, answer === '' ? [] : [answer]))) break;
      }
    }
  }

  async tell(): Promise<void> {
    const term = this.#term;
    const setup = this.#setup;
    const suggested = riskSuggested(setup);
    term.print('', `${TELL}. ${WHY_TELL}`);
    if (suggested)
      term.print(
        `Your AI thinks: ${shown('about.risk', suggested.value)}.`,
        ...originsOf(suggested).map((line) => `  ${safe(line, 500)}`),
      );
    const now = riskNow(setup);
    answerRisk(setup, await term.choose(RISK, RISKS, now, now ? 'kept' : undefined));
    if (riskNow(setup) === 'high') await this.#stricter();
    await this.#purpose();
    for (;;) {
      const setting = await term.choose<Setting | null>(
        'Do you want to say more? All of it is optional.',
        [
          { value: null, label: 'No, that is enough' },
          ...SAY_MORE.map((name) => this.#changes.asChoice(name)),
        ],
        null,
        'usual',
      );
      if (setting === null) return;
      await this.#changes.changeOne(setting);
    }
  }

  async #purpose(): Promise<void> {
    const own = this.#setup.counted()['about.purpose'] ?? [];
    this.#term.print(
      '',
      ...(own.length > 0
        ? ['You say now:', ...own.map(({ value }) => `  ${shown('about.purpose', value)}`)]
        : [HINTS['about.purpose']!]),
    );
    const answer = await this.#term.ask(
      `${PURPOSE} (Enter to ${own.length > 0 ? 'keep it' : 'leave it out'})`,
    );
    if (answer !== '') this.#changes.attempt(() => this.#setup.change('about.purpose', [answer]));
  }

  async #stricter(): Promise<void> {
    const term = this.#term;
    const says = stricterSays(this.#setup);
    if (says.length > 0) {
      term.print('', ...says.map((line) => `  ${line}`), `  ${STRICTER_PRICE}`);
      if (await term.confirm(STRICTER)) applyStricter(this.#setup);
    }
    if (this.#askedLastLook || this.#setup.counted()['quality.trusted_reviewers']) return;
    term.print('', LAST_LOOK, `  ${HINTS['quality.trusted_reviewers']}`);
    for (let attempt = 0; attempt < 5; attempt++) {
      const names = await term.ask('GitHub names, separated by spaces, or nothing:');
      if (this.#changes.attempt(() => this.#setup.change('quality.trusted_reviewers', logins(names)))) return;
    }
  }
}
