import { type GateCheck, stopsChange } from '@invitedhands/protocol';

/**
 * The board changes for everybody at once, a program days later, and the check in a project perhaps never. So the list of
 * checks in a file can differ from the one that is worked out here, and that alone is no reason to stop. The own list
 * counts and is always shown. What only the file says is shown as well, as the words of the file.
 */

/** The names of the checks that stand in the way here and not in the file, or the other way round. */
export function disagreeing(own: readonly GateCheck[], file: readonly GateCheck[]): string[] {
  const stops = (list: readonly GateCheck[], id: string): boolean =>
    list.some((check) => check.id === id && stopsChange(check));
  const both = new Set(own.map(({ id }) => id).filter((id) => file.some((check) => check.id === id)));
  return [...both].filter((id) => stops(own, id) !== stops(file, id));
}

/** Nobody checked these words, so they must not push the own ones off the screen. */
const MOST = 10;
const LONGEST = 300;

/** What the file wants somebody to look at, and the own list does not. */
export const onlyInFile = (own: readonly GateCheck[], file: readonly GateCheck[]): GateCheck[] =>
  file
    .filter(
      ({ id, status }) => status !== 'pass' && !own.some((one) => one.id === id && one.status !== 'pass'),
    )
    .slice(0, MOST)
    .map(({ id, status, detail }) => ({ id, status, detail: detail.slice(0, LONGEST) }));

/** Neither true nor false for whoever reads it: a newer board knows more, and a dishonest one can write anything. */
export const ONLY_IN_FILE =
  'Only the evidence says this. It was not found here, perhaps because this program is older';
