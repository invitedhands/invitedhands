import { readFileSync, writeFileSync } from 'node:fs';
import {
  BOARD_REASONS,
  type NextLook,
  SENTENCE_CODES,
  sentenceOf,
  UNKNOWN_SENTENCE,
} from '@invitedhands/protocol';
import { VERDICT } from '../../src/flow/result-words.ts';
import * as inbox from '../../src/maintainer/inbox.ts';
import { NOT_KNOWN_YET } from '../../src/maintainer/listing.ts';
import { FINISH, MISSING, NAMED, ONLY_TESTS, STARTED } from '../../src/maintainer/open-checks.ts';
import { MANY_OPEN } from '../../src/maintainer/own-look.ts';
import { SAYS } from '../../src/maintainer/preview.ts';
import * as back from '../../src/maintainer/went-back.ts';

/**
 * The page of the board that shows a maintainer their list says the same as the program, and it has no build step. So
 * its words are written from here into a file that is checked in. After a change of the words:
 * `node packages/companion/test/cli/page-words.ts --write`
 */

const FILE = new URL('../../../web/words.js', import.meta.url);
/** Stands in no sentence of ours. */
const SOME_NUMBER = 987_654_321;
const ending = (next: NextLook): string =>
  sentenceOf({ says: 'pull_request_empty', with: { next } }).slice(
    sentenceOf({ says: 'pull_request_empty', with: { next: 'nothing' } }).length,
  );

/** A sentence with its gaps. The protocol only gives out finished ones. */
function withGaps(says: string): string {
  const plain = sentenceOf({ says });
  if (plain !== UNKNOWN_SENTENCE) return plain;
  const ended = sentenceOf({ says, with: { next: 'nothing' } });
  if (ended !== UNKNOWN_SENTENCE) return `${ended}{next}`;
  const dated = sentenceOf({ says, with: { day: '2027-05-03' } });
  if (dated !== UNKNOWN_SENTENCE) return dated.replace('3 May 2027', '{day}');
  return sentenceOf({ says, with: { number: SOME_NUMBER } }).replace(String(SOME_NUMBER), '{number}');
}

const words = {
  groups: inbox.GROUPS.filter(({ name }) => name !== 'open'),
  counted: inbox.COUNTED.filter(({ name }) => name !== 'open'),
  ...{ what: inbox.WHAT, ended: inbox.ENDED, asked: inbox.ASKED, done: inbox.DONE },
  ...{ said_by: inbox.SAID_BY, by_board: Object.values(BOARD_REASONS), read_report: inbox.READ_REPORT },
  ...{ look: inbox.LOOK, note: inbox.INBOX_NOTE },
  ...{
    started: STARTED,
    missing: MISSING,
    named: NAMED,
    only_tests: ONLY_TESTS,
    under_way: inbox.UNDER_WAY,
    finish: FINISH,
  },
  ...{ stage: back.STAGE, counted_text: back.COUNTED_TEXT, reasons: back.REASON_TEXT, answer: back.ANSWER },
  ...{ step_in: back.STEP_IN },
  ...{ still_open: back.STILL_OPEN, the_test: back.THE_TEST, no_answer: back.NO_ANSWER },
  ...{ named_check: inbox.NAMED_CHECK, named_roles: inbox.NAMED_ROLES },
  ...{ not_known_yet: NOT_KNOWN_YET, many_open: MANY_OPEN },
  ...{ who: SAYS, verdict: VERDICT },
  next: { nothing: ending('nothing'), label: ending('label'), push: ending('push') },
  unknown: UNKNOWN_SENTENCE,
  sentences: Object.fromEntries(SENTENCE_CODES.map((code) => [code, withGaps(code)])),
};

export const written = (): string => readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n');
export const wanted = `/* Written from the words of the program by packages/companion/test/cli/page-words.ts. Do not change it by hand. */
// biome-ignore format: written by a program
globalThis.ListWords = ${JSON.stringify(words, null, 2)};
`;

if (process.argv.includes('--write')) writeFileSync(FILE, wanted);
