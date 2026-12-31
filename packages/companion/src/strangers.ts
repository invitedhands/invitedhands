import { safe } from './terminal.ts';

/**
 * Words that did not come with this program. Whoever has taken over the service or a project can write anything there,
 * and people trust what they take for ours. So such words always carry a mark, and never stand in a sentence of ours.
 */

/** The pull request says the same to its author. The easiest trick of all needs no hole, only a message to a person. */
export const NOBODY_ASKS =
  'We never write to you to make you run a command, install something, sign in or send a code. You never have to do any of that, whoever asks.';

/** One that finds too much only adds a true sentence. */
const WANTS_SOMETHING =
  /:\/\/|\bwww\.|`|\b(?:run|install|download|update|paste|sign in|log ?in|password|token|terminal|command|curl)\b|\b(?:send|enter|type|give)\b[^.]*\bcode\b/i;

/** `who` starts the sentence. Nothing at all when there are no words. */
export function theirWords(who: string, words: string | string[] | null): string[] {
  const said = [words ?? []].flat().map((text) => safe(text, 300));
  const shown = said.filter((text) => text.trim() !== '');
  if (shown.length === 0) return [];
  return [
    `${who} says:`,
    ...shown.map((text) => `  | ${text}`),
    ...(shown.some((text) => WANTS_SOMETHING.test(text)) ? [NOBODY_ASKS] : []),
  ];
}

export const BOARD = 'The board';

/** Said at the start, because it is the first worry of whoever lends an assistant to strangers. */
export const WHAT_THE_AI_SEES = [
  'What the AI sees: the public project and the task, nothing else. It gets no tool that reaches your files, your programs or',
  'the internet. So a project or an issue that tries to trick it finds nothing on your computer to take or to change.',
];
