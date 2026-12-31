import { PRODUCT } from '@invitedhands/protocol';
import { CliError, EXIT } from '../errors.ts';
import type { OwnRequest } from '../own/index.ts';

/** What a maintainer types to say what their own AI should do. */

export const MOST_AT_ONCE = 50;
const NUMBER = /^#?([1-9]\d{0,8})$/;
const { bin } = PRODUCT;

/** Numbers are issues or pull requests, and everything else is one sentence. A single word is a slip of the hand. */
export function requestsIn(typed: string, check = false): OwnRequest[] {
  const text = typed.trim();
  const numbers = text.split(/[\s,]+/).map((word) => Number(NUMBER.exec(word)?.[1] ?? 0));
  if (numbers.every((number) => number > 0))
    return [...new Set(numbers)].map((number) => ({ kind: check ? 'check' : 'issue', number }));
  if (check)
    throw new CliError(EXIT.usage, `Name the pull request by its number, such as: ${bin} do --check 45`);
  if (!/\S\s+\S/.test(text))
    throw new CliError(
      EXIT.usage,
      'Say in a sentence what your AI should do, or give the number of an issue. For example:',
      null,
      [`  ${bin} do 12`, `  ${bin} do "Sort the list by date"`],
    );
  return [{ kind: 'sentence', text }];
}
