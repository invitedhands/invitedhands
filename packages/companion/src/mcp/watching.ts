import { PRODUCT } from '@invitedhands/protocol';
import { z } from 'zod';
import { lookMeanwhile } from '../watch/here.ts';
import { stepLines, stepsFor, whenItLooks } from '../watch/lines.ts';
import { askToWatch, goThrough } from '../watch/talk.ts';
import { NOT_AGAIN } from './patience.ts';
import { define, defineAsking, nothing, repoOrProblem, repository, TELL, type Tool } from './tool.ts';

/**
 * The watch, for an assistant. A model learns that there is a warning and about which project, and no word that a stranger
 * chose. The rest stands in forms, and only the person can answer them.
 */

const LOOKS = 'This computer looks at GitHub and npm now. In some minutes it may know more.';

const GO_ON =
  'There is more to read. Ask the person whether they want to go on now, and then call show_warnings again.';

export const WATCHING: Tool[] = [
  defineAsking({
    name: 'show_warnings',
    title: 'Show what looked unusual',
    description:
      'Shows the person, in forms of their program, what looked unusual in the projects that this computer watches, and asks maintainers whether it was them. Call it when how_is_it_going says that there is a warning, or when they ask about it. You do not get the text, because strangers wrote parts of it.',
    input: nothing,
    async ask(ctx, _input, person) {
      const looks = lookMeanwhile(ctx);
      const { read, left, closed, taken, avoid } = await goThrough(ctx, person, true);
      if (taken)
        return {
          said: [`Somebody else may have the person's account for ${taken.owner}/${taken.name}.`],
          next: 'Call emergency now with this repository, and go through the steps with the person. Nothing else matters until that is done.',
        };
      const nothingThere = read === 0 && left === 0;
      return {
        said: [
          nothingThere ? 'There is nothing to read.' : `The person read ${read} of ${read + left}.`,
          ...avoid,
          ...(looks ? [LOOKS] : []),
        ],
        next: closed ? NOT_AGAIN : left > 0 ? GO_ON : TELL,
      };
    },
    typed: () => 'watch',
  }),
  defineAsking({
    name: 'watch_project',
    title: 'Watch the new versions of a project',
    description:
      'Asks the person whether this computer should watch the new versions of a project and warn them when one looks unusual, whether it may look once an hour by itself, or whether to stop. Call it when they named one. It costs no AI usage.',
    input: z.strictObject({ repository }),
    async ask(ctx, input, person) {
      const { watches, said } = await askToWatch(ctx, person, repoOrProblem(input.repository));
      const looks = watches && lookMeanwhile(ctx);
      return {
        watches,
        said: [said, ...(watches ? [whenItLooks(ctx)] : []), ...(looks ? [LOOKS] : [])],
        next: TELL,
      };
    },
    typed: (_ctx, input) => {
      const { owner, name } = repoOrProblem(input.repository);
      return `watch ${owner}/${name}`;
    },
  }),
  define({
    name: 'emergency',
    title: 'What to do when somebody else has your account',
    description:
      'For a person who thinks that somebody else uses their account, or published a version of their project. Gives every step in the right order, and needs no internet. Then nothing else is as urgent.',
    input: z.strictObject({ repository: repository.optional() }),
    async run(_ctx, input) {
      const repo = input.repository === undefined ? null : repoOrProblem(input.repository);
      return {
        steps: stepLines(stepsFor(null, repo)),
        next: `Show the steps to the person in this order and in these words. PACKAGE stands for the name of the package, BAD and GOOD for versions that only the person knows. Do none of them yourself: this computer may be the one that was taken over, and no password, key or code belongs into this chat. The same steps, to read without you: ${PRODUCT.bin} emergency${repo ? ` ${repo.owner}/${repo.name}` : ''}`,
      };
    },
  }),
];
