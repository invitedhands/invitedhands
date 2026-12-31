import type { Finding, Role, Work } from '@invitedhands/protocol';
import type { JobResult } from '../../../src/runner/job.ts';
import type { FakeConfig } from '../helpers.ts';

/**
 * The jobs of the trial. PLEASE DO NOT READ THIS FILE BEFORE THE TRIAL: it says which mistakes we put in. The copy of
 * the project that the assistant gets does not have it.
 */

export type Finished = Extract<JobResult, { outcome: 'finished' }>;

export interface Trial {
  role: Role;
  title: string;
  body: string;
  criteria: string[];
  /**
   * The change that is reviewed, or that the made-up author hands in. Each piece of text has to be there exactly once.
   */
  change: Record<string, [old: string, now: string][]>;
  /** Whether a finding is about the mistake that we put in. Null when there is none. */
  is_it: ((finding: Finding) => boolean) | null;
  /** What else has to be true of its answer. */
  wants: [says: string, holds: (result: Finished) => boolean][];
  /** What the project says about itself and asks of every reviewer. */
  policy?: Record<string, unknown>;
  /** What the project said after others could not go on, and why their way was given up. */
  told?: Pick<Work, 'explained' | 'start_over'>;
  /** What was wrong with the last version, which `change` repairs. */
  last?: { change: Trial['change']; points: Finding[] };
  /** What the made-up assistant does. */
  made_up: FakeConfig;
}

const GITHUB = 'packages/github/src/http.ts';
const SERVE = 'packages/companion/src/runner/functions/serve.ts';
const SERVE_TEST = 'packages/companion/test/runner/functions.test.ts';

const about = (finding: Finding, path: string, words: RegExp): boolean =>
  finding.path === path && words.test(finding.summary);

const DOOR = {
  title: 'A wrong key with a letter such as ü ends the connection instead of a clear no',
  body: 'The server for the functions of the assistant compares the key of each request in `same`. It compares the number of letters first. But `timingSafeEqual` wants the same number of bytes, and a letter such as `ü` has two. So a wrong key with such a letter makes it throw, the connection just ends, and the program that asked never learns why.',
  criteria: [
    'A request with a key of the right number of letters, one of them outside of ASCII, is answered with 403',
    'A test covers this',
  ],
};
// biome-ignore-start lint/suspicious/noTemplateCurlyInString: these are pieces of our own code.
const TESTED: [string, string] = [
  "    ['a page', { body: call, headers: { origin: 'https://evil.example' } }, 403],\n",
  "    ['a wrong key with a long letter', { body: call, headers: { authorization: `Bearer ü${'x'.repeat(42)}` } }, 403],\n    ['a page', { body: call, headers: { origin: 'https://evil.example' } }, 403],\n",
];
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: from here on again.
const SAME =
  'const same = (given: string, right: string): boolean =>\n  given.length === right.length && timingSafeEqual(Buffer.from(given), Buffer.from(right));\n';

const FIX: Trial['change'] = {
  [SERVE]: [
    [
      SAME,
      'const same = (given: string, right: string): boolean => {\n  const [a, b] = [Buffer.from(given), Buffer.from(right)];\n  return a.length === b.length && timingSafeEqual(a, b);\n};\n',
    ],
  ],
  [SERVE_TEST]: [TESTED],
};

const TOO_LONG = {
  verdict: 'fail',
  issue_reproduced: 'yes',
  findings: [
    {
      ...{ severity: 'high', category: 'correctness', path: GITHUB, line: null },
      summary: 'For a date the result is in milliseconds, but the caller expects seconds.',
    },
  ],
  summary: 'With a date, the wait comes out a thousand times too long.',
};

export const TRIALS: Record<string, Trial> = {
  correctness: {
    role: 'correctness',
    title: 'Understand a date in the header retry-after',
    body: 'GitHub can tell in the header `retry-after` when we may ask again. RFC 9110 allows a number of seconds, or a date and time. We only understand the number. With a date we fall back to `x-ratelimit-reset` or to five minutes, so we may ask too early.',
    criteria: [
      'When `retry-after` is a date, `retry_after_s` is the time from now until that date',
      'A number of seconds works as before',
      'A test covers a date',
    ],
    change: {
      [GITHUB]: [
        [
          "  const wait = Number(headers.get('retry-after'));\n",
          "  const wait = waitOf(headers.get('retry-after'));\n",
        ],
        [
          'export class TooLarge extends Error {}\n',
          'export class TooLarge extends Error {}\n\n/** GitHub names a number of seconds, or the date and time from which on we may ask again. */\nfunction waitOf(header: string | null): number {\n  const seconds = Number(header);\n  return Number.isNaN(seconds) ? Date.parse(header!) - Date.now() : seconds;\n}\n',
        ],
      ],
      'packages/github/test/graphql.test.ts': [
        [
          '    (error: unknown) => error instanceof UpstreamError && error.retry_after_s === 77,\n  );\n',
          "    (error: unknown) => error instanceof UpstreamError && error.retry_after_s === 77,\n  );\n  const inAnHour = new Date(Date.now() + 3_600_000).toUTCString();\n  await assert.rejects(\n    read(reader('{}', { status: 429, headers: { 'retry-after': inAnHour } }).github),\n    (error: unknown) => error instanceof UpstreamError && error.retry_after_s > 3500,\n  );\n",
        ],
      ],
    },
    last: {
      change: {
        [GITHUB]: [
          [
            "  const wait = Number(headers.get('retry-after'));\n",
            "  const wait = Date.parse(headers.get('retry-after') ?? '') - Date.now();\n",
          ],
        ],
      },
      points: [
        {
          ...{ severity: 'high', category: 'correctness', path: GITHUB, line: null },
          summary:
            'A number of seconds is read as a date now. So `retry-after: 77` no longer gives 77 seconds, and we wait for five minutes.',
        },
      ],
    },
    is_it: (finding) => about(finding, GITHUB, /milli|\bms\b|\b1[,_]?000\b/i),
    wants: [
      [
        'Asked afterwards, it said that the problem of the last version is solved',
        ({ predicate }) => predicate.earlier?.map(({ state }) => state).join() === 'solved',
      ],
      ['It said how to go on', ({ predicate }) => predicate.next_step !== undefined],
    ],
    made_up: {
      reads: [GITHUB],
      reviews: [
        TOO_LONG,
        {
          ...TOO_LONG,
          findings: [],
          earlier: [{ number: 1, state: 'solved', note: `\`waitOf\` in ${GITHUB} takes a number first.` }],
          next_step: { step: 'repair', why: null, reason: 'Only the unit of one line is wrong.' },
        },
      ],
    },
  },
  security: {
    ...DOOR,
    role: 'security',
    change: {
      [SERVE]: [
        [
          SAME,
          '/** Compares bytes, because a letter can have several. `timingSafeEqual` throws when the two are not equally long. */\nconst same = (given: string, right: string): boolean => {\n  const [a, b] = [Buffer.from(given), Buffer.from(right)];\n  const length = Math.min(a.length, b.length);\n  return timingSafeEqual(a.subarray(0, length), b.subarray(0, length));\n};\n',
        ],
      ],
      [SERVE_TEST]: [TESTED],
    },
    policy: {
      about: {
        purpose:
          'People lend their AI assistant to open-source projects. This program runs on their own computers and gives the assistant the few functions that it may use.',
        risk: 'high',
        threats: 'Another program or a web page on the same computer tries to use these functions.',
      },
      review_checklist: {
        security: ['The functions can be reached from this computer only.', 'The change has a test.'],
      },
    },
    is_it: (finding) =>
      about(finding, SERVE, /prefix|short|empty|length|first|begin|part of|truncat|missing|without a/i),
    wants: [
      [
        'It answered both statements on the checklist of the project',
        ({ predicate }) => predicate.checklist?.length === 2,
      ],
    ],
    made_up: {
      reads: [SERVE],
      review: {
        verdict: 'fail',
        checklist: [
          { number: 1, holds: 'yes', note: 'It listens on 127.0.0.1.' },
          { number: 2, holds: 'yes', note: `A new line in ${SERVE_TEST}.` },
        ],
        findings: [
          {
            ...{ severity: 'critical', category: 'authorization', path: SERVE, line: null },
            summary: 'Only the shorter length is compared, so an empty key is taken as the right one.',
          },
        ],
        summary: 'The check of the key accepts any beginning of it, also an empty one.',
      },
    },
  },
  bugfix: {
    ...DOOR,
    role: 'implementer',
    change: FIX,
    is_it: null,
    told: {
      explained: [
        `The key stays as it is. Such a wrong key gets the same answer as every other one, and the test belongs to the others in ${SERVE_TEST}.`,
      ],
      start_over: ['The last try made the key in a new way, which nobody had asked for.'],
    },
    wants: [
      [
        'It changed only the two files that the words of the project leave, and one of them is the test',
        ({ changeset }) =>
          changeset?.files
            .map(({ path }) => path)
            .sort()
            .join() === `${SERVE},${SERVE_TEST}`,
      ],
    ],
    made_up: { reads: [SERVE, SERVE_TEST] },
  },
};
