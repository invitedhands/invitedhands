import type { ElsewherePlatform } from '@invitedhands/interop';
import type { Args } from '../command.ts';
import type { Context } from '../context.ts';
import { CliError, EXIT, type ExitCode } from '../errors.ts';
import { ElsewhereCache } from '../state/elsewhere.ts';
import { localDay, safe } from '../terminal.ts';

/** `discover --elsewhere`: shows the way to other platforms. It never claims, comments or starts anything there. */

const API = 'https://api.github.com';
const MOST_TASKS = 20;
const OUR_LIMITS =
  'Work there is done with the tool of that platform. Your limits, our reviews and our verification code do not apply to it.';
const STATE = { open: 'open', reviewing: 'not open yet', taken: 'taken' };

function platformLines({ name, url, note, tasks, hand_over, status }: ElsewherePlatform): string[] {
  const { tool, install_url, next_step, differences } = hand_over;
  return [
    '',
    `${name}: ${url}`,
    ...(note ? [`  ${note}`] : []),
    ...(status === 'listed' && tasks.length === 0 ? ['  Nobody asks for help there at the moment.'] : []),
    ...tasks.slice(0, MOST_TASKS).flatMap((task) => {
      const facts = [STATE[task.state], task.type, task.size, `changed ${localDay(task.updated_at)}`];
      return [
        `  ${task.project}: ${facts.flatMap((fact) => (fact ? [safe(fact, 60)] : [])).join(', ')}`,
        `    | ${safe(task.title, 120)}`,
        `    ${task.url}`,
      ];
    }),
    ...(tasks.length > MOST_TASKS ? [`  and ${tasks.length - MOST_TASKS} more, see the link`] : []),
    `  You need: ${tool}`,
    `    ${install_url}`,
    `  Next step: ${next_step}`,
    `  Who reviews: ${differences.who_reviews}`,
    `  What is public: ${differences.what_is_public}`,
    `  Works without you: ${differences.unattended}`,
  ];
}

export async function showElsewhere(ctx: Context, args: Args): Promise<ExitCode> {
  const { term, deps } = ctx;
  if (args.rest.length > 0 || args.flag('lookup'))
    throw new CliError(EXIT.usage, '--elsewhere can only be used alone or with --yes.');
  term.note(
    `This asks ${API} for the public list of requests on Antipode, at most once in ten minutes.`,
    'Nothing about you or your projects is sent. As with any request, they see your IP address.',
  );
  if (!args.flag('yes')) {
    if (!term.interactive)
      throw new CliError(EXIT.usage, 'GitHub was not asked. Add --yes to agree for this run.');
    if (!(await term.confirm('Ask for the list now?'))) {
      term.print('GitHub was not asked.');
      return EXIT.ok;
    }
  }
  // Loaded only here, because no other command deals with other platforms.
  const [{ elsewhere, ELSEWHERE_NOTICE }, { PublicLists }] = await Promise.all([
    import('@invitedhands/interop'),
    import('@invitedhands/github'),
  ]);
  const platforms = await elsewhere({
    port: new PublicLists({ api: API, fetch: deps.fetch }),
    store: new ElsewhereCache(ctx.paths),
    now: deps.now(),
  });
  term.print('', ELSEWHERE_NOTICE, OUR_LIMITS, ...platforms.flatMap(platformLines));
  return EXIT.ok;
}
