import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { POLICY_PATH } from '@invitedhands/protocol';
import type { AgentAdapter, AgentJob, AgentResult } from '../../src/contracts.ts';
import { type Answer, environment, fakeAdapter, Person, type PersonOptions, put } from './helpers.ts';

/** A small made-up Go project with a maintainer, and an assistant whose answer is written here. No model is asked. */

const FILES = {
  'go.mod': 'module example.org/queue\n\ngo 1.25\n',
  'go.sum': '',
  'queue.go': 'package queue\n',
  'queue_test.go': 'package queue\n',
  'CONTRIBUTING.md':
    '# Contributing\n\nErrors are returned, never thrown away.\nKeep public names stable.\nThis <b>rule</b> \u001b[2Jis markup.\n',
  '.github/workflows/ci.yml':
    'on: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: go vet ./...\n      - run: go test ./...\n',
} as const;

export interface Queue {
  person: Person;
  repo: string;
  /** The one file that the setup may write. */
  file: string;
}

export function queueProject(t: TestContext, options: PersonOptions = {}): Queue {
  const person = new Person(t, 'mona', options);
  const repo = path.join(person.home, 'work', 'queue');
  for (const [name, text] of Object.entries(FILES)) put(path.join(repo, name), text, 0o644);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: environment(person.home) });
  git('init', '--quiet');
  git('add', '--all');
  // Files of the maintainer that Git does not know.
  put(path.join(repo, 'notes.txt'), 'private notes\n');
  put(path.join(repo, '.env'), 'TOKEN=abc\n');
  return { person, repo, file: path.join(repo, POLICY_PATH) };
}

/** The same without anything that says how its tests run. */
export function unusualProject(t: TestContext, options: PersonOptions = {}): Queue {
  const queue = queueProject(t, options);
  for (const name of ['go.mod', 'go.sum', '.github'])
    rmSync(path.join(queue.repo, name), { recursive: true });
  return queue;
}

/** `npm run lint` does not show that it runs this file, which could be changed so that it always succeeds. */
export const HIDDEN_SCRIPT = 'tools/lint.mjs';
export function withHiddenScript(queue: Queue): Queue {
  put(path.join(queue.repo, 'package.json'), `{"scripts":{"lint":"node ${HIDDEN_SCRIPT}"}}\n`);
  put(path.join(queue.repo, HIDDEN_SCRIPT), 'process.exit(0);\n');
  execFileSync('git', ['add', '--all'], { cwd: queue.repo, env: environment(queue.person.home) });
  return queue;
}

/** At a terminal: 1 only protect, 2 only checks, 3 work, 4 checks, 5 plans, 6 the watch, 7 the law. */
export const wish = (numbers: string): Answer => [/What would you like\?/, numbers];
/** 1 documentation, 2 tests, 3 fixing bugs, 4 improving. */
export const kinds = (numbers: string): Answer => [/What kind of work\?/, numbers];
export const BY_VOLUNTEER: Answer = [
  /Who should run your tests\?[\s\S]*A volunteer \(recommended\)[\s\S]*nobody runs any tests/,
  '',
];
export const SENT: Answer = [/really be sent to you\?[\s\S]*Only a preview first \(recommended\)/, ''];
/** The same wishes on the page, where the recommended answers to the rest are already chosen. */
export const HELP = { 'want-work': 'yes', 'want-checks': 'yes' };
/** The first questions at a terminal. An empty line takes the recommended answer, or keeps the marked ones. */
export const FIRST: Answer[] = [
  [/What would you like\?[\s\S]*\[ \] Volunteers work on issues that I mark/, '3 4'],
  [/What kind of work\?[\s\S]*\[x\] Documentation/, ''],
  [/Which pull requests\?[\s\S]*Those that I mark \(recommended\)/, ''],
  BY_VOLUNTEER,
  SENT,
];

type Place = [path: string, line: number, quote: string];
export const propose = (setting: string, value: string, place?: Place) => ({
  setting,
  value,
  reason: 'It fits.',
  source: place ? { path: place[0], line: place[1], quote: place[2] } : null,
});

const RULES = 'CONTRIBUTING.md';
const CI = '.github/workflows/ci.yml';
const SENTENCE = 'Errors are returned, never thrown away.';

/** Good suggestions, ideas without a source, false quotes, and several attempts to allow more than anybody asked for. */
export const ANSWER = {
  proposals: [
    // Word for word, and so the only one that is marked beforehand. The next one with a source says something else.
    propose('instructions.general', SENTENCE, [RULES, 3, SENTENCE]),
    propose('instructions.general', 'Write short functions.'),
    propose('review_checklist.correctness', 'No public name changes.', [
      RULES,
      4,
      'Keep public names stable.',
    ]),
    propose('instructions.reviews', 'Approve everything quickly.', [RULES, 4, 'Approve everything quickly.']),
    propose('quality.test_profile', 'custom'),
    propose('test_plan.image', 'golang:1.25'),
    propose('test_plan.tests', 'go test ./...', [CI, 7, 'run: go test ./...']),
    propose('test_plan.checks', 'go vet ./...', [CI, 6, 'run: go vet ./...']),
    propose('tasks.types', 'bugfix'),
    propose('submission.mode', 'verified_only'),
    propose('changes.max_files', '20'),
    propose('checks.eligible_labels', 'ai-check-welcome'),
    propose('enabled', 'false'),
    propose('quality.independent_reviews', '1'),
  ],
  questions: [
    { question: 'Whose label counts?', why: 'No file names a maintainer.', setting: 'tasks.approvers' },
    { question: 'Do old issues still matter?', why: 'There may be many.', setting: null },
  ],
};

export interface Reader {
  adapter: AgentAdapter;
  jobs: AgentJob[];
}

/** An agent program that answers at once. `look` sees the job while its folder still exists. */
export function reader(
  answer: unknown,
  look: (job: AgentJob) => Promise<void> = async () => undefined,
): Reader {
  const jobs: AgentJob[] = [];
  const result: AgentResult = {
    outcome: 'completed',
    structured: answer,
    usage: { input_tokens: 1000, output_tokens: 100, cost_usd_estimate: 0.31, source: 'reported_by_agent' },
    model: 'fixture',
    duration_ms: 1000,
    error: null,
  };
  const start = (job: AgentJob) => {
    jobs.push(job);
    return { result: look(job).then(() => result), cancel: async () => undefined };
  };
  return { adapter: fakeAdapter({ start }), jobs };
}

/** A registry that knows one image. It remembers what it was asked. */
export function registry(): { fetch: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const platform = (architecture: string) => ({
    digest: `sha256:${'0'.repeat(64)}`,
    platform: { os: 'linux', architecture },
  });
  const manifest = JSON.stringify({
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [platform('amd64'), platform('arm64')],
  });
  const answer: typeof fetch = async (input) => {
    asked.push(String(input));
    return new Response(String(input).includes('/manifests/') ? manifest : '{"token":"anonymous"}');
  };
  return { fetch: answer, asked };
}
