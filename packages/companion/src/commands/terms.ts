import { PRODUCT, repoKey } from '@invitedhands/protocol';
import type { Command } from '../command.ts';
import {
  budgetGap,
  type Conditional,
  DECISION_TEXT,
  describeCondition,
  hasCondition,
  otherWay,
  viewConditions,
  WAIVED,
} from '../conditions.ts';
import type { Context } from '../context.ts';
import { EXIT, type ExitCode } from '../errors.ts';
import { acceptCondition, endCondition } from '../flow/contribute.ts';
import { fetchRepositories, indexByKey, repoArgument } from '../repositories.ts';
import type { Notices } from '../state/notices.ts';

const { bin } = PRODUCT;
type StoredDecision = NonNullable<Notices['conditions'][string]['decision']>;

const terms: Command = {
  name: 'terms',
  summary: 'Decide about a project that asks for something in return, in its licence.',
  usage: ['terms <owner/name>', 'terms <owner/name> --withdraw'],
  about: [
    'Some maintainers make contributing a condition of using their software, in their own licence. This shows the',
    'terms and three equal choices: accept them, use another way that the maintainer offers, or stop using the project.',
    'Whatever you choose starts nothing, changes no limit and is not reported to anyone.',
  ],
  options: {
    withdraw: { type: 'boolean', help: 'Take back an earlier acceptance.' },
  },
  positionals: { min: 1, max: 1 },
  async run(ctx, args): Promise<ExitCode> {
    const { term } = ctx;
    const config = ctx.requireConfig();
    const repo = repoArgument(args.rest[0], 'terms');
    const key = repoKey(repo);
    if (args.flag('withdraw')) {
      if (!config.commitments.some((item) => repoKey(item) === key)) {
        term.print(`You have not promised anything to ${repo.owner}/${repo.name}.`);
        return EXIT.ok;
      }
      endCondition(ctx, key, null, 'withdrawn');
      term.print(
        `Your promise to ${repo.owner}/${repo.name} is taken back on this computer.`,
        'Whether you may keep using the software is between you and its licence.',
      );
      return EXIT.ok;
    }
    const entry = indexByKey(await fetchRepositories(ctx, config)).get(key);
    if (!entry || !hasCondition(entry)) {
      term.print(`${repo.owner}/${repo.name} asks for nothing in return, as far as the board knows.`);
      return EXIT.ok;
    }
    const [view] = await viewConditions(ctx, config, [entry]);
    term.print(...describeCondition(entry), '', DECISION_TEXT[view!.decision]);
    ctx.requireAttended('Deciding', 'nothing');
    const choice = await term.choose<StoredDecision>('What would you like to do? All three are fine.', [
      { value: 'accepted', label: 'Accept: I intend to help as described' },
      {
        value: 'alternative',
        label: entry.condition.alternative_url
          ? 'Use the other way that the maintainer offers'
          : 'Ask the maintainer for another way (none is named)',
      },
      { value: 'remove', label: 'Stop using the project' },
    ]);
    if (choice === 'accepted') await accept(ctx, entry);
    else {
      if (choice === 'alternative') {
        term.print(
          '',
          ...(entry.condition.alternative_url
            ? otherWay(entry.condition)
            : [`Their repository: https://github.com/${entry.owner}/${entry.name}`]),
          'This program does not contact them for you.',
        );
      } else term.print('', 'Nothing was removed. Your package manager does that, in your own project.');
      endCondition(ctx, key, view!.digest, choice);
    }
    return EXIT.ok;
  },
};

async function accept(ctx: Context, entry: Conditional): Promise<void> {
  const { term } = ctx;
  const config = await acceptCondition(ctx, entry);
  term.print(
    '',
    `Saved on this computer: ${entry.condition.contributions_per_month} completed jobs a month for ${entry.owner}/${entry.name}. ${WAIVED}`,
    'Nothing was started, and no limit was raised.',
  );
  const gap = budgetGap(config);
  if (gap) term.print(gap, `To change it yourself: ${bin} setup`);
  term.print(
    `To do a job: ${bin} work --project ${entry.owner}/${entry.name}`,
    `To see your progress: ${bin} status`,
    `To take this back: ${bin} terms ${entry.owner}/${entry.name} --withdraw`,
  );
}

export const termsCommands = [terms];
