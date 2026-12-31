import type { FakeGitHub } from '@invitedhands/github/fake';
import { buildFileChange, type Changeset, URI } from '@invitedhands/protocol';
import { commitOf, type Files, type Project, type PullRequest } from './github.ts';

/**
 * A pull request by a stranger that nobody of the project has read for weeks. The tests pass where GitHub runs them, and
 * for everybody east of London the new form of a day gives an answer that is one day early.
 */

const SOURCE = 'src/harvest.js';
const TEST = 'test/harvest.test.js';
const NUMBER = 7;
const WEEKS = 5;
const WEEK = 7 * 24 * 60 * 60 * 1000;
export const LINE_WITH_MISTAKE = 'const start = Date.parse(sown);';

const NEW_TEST = `
test('takes a day without the zeros', () => {
  assert.equal(harvestDay('2027-4-1', 60), '2027-05-31');
});
`;

function edited(files: Files): Files {
  const source = files[SOURCE]?.replace(/const start = .+/, LINE_WITH_MISTAKE);
  if (!source?.includes(LINE_WITH_MISTAKE)) throw new Error('the example project looks different now');
  return { [SOURCE]: source, [TEST]: files[TEST]! + NEW_TEST };
}

export interface WaitingPull {
  number: number;
  weeks: number;
  pull: PullRequest;
  changeset: Changeset;
}

/** Opens it at the stand-in for GitHub. `project` is what it was made from. */
export async function openWaitingPull(
  github: FakeGitHub,
  { owner, name }: { owner: string; name: string },
  { files, commit }: Project,
  now: number,
): Promise<WaitingPull> {
  const after = edited(files);
  const title = 'Take days such as 2027-4-1 as well';
  const pull = {
    ...{ project: name, author: 'sam-stranger', title, message: title },
    body: 'I keep my list by hand and never write the zeros. Now `harvestDay` takes both. All tests pass.',
    files: { ...files, ...after },
  };
  await github.addPullRequest(
    { owner, name },
    {
      ...{ number: NUMBER, author: { login: pull.author, is_bot: false }, body: pull.body },
      ...{ head_commit: commitOf(pull), merge_base: commit, after },
      before: Object.fromEntries(Object.keys(after).map((path) => [path, files[path]!])),
      snapshot: { title, created_at: now - WEEKS * WEEK },
    },
  );
  const changes = Object.entries(after).map(([path, text]) => buildFileChange(path, files[path]!, text));
  const changeset = {
    ...{ schema: URI.candidate, baseline_commit: commit },
    files: (await Promise.all(changes)).filter((change) => change !== null),
  };
  return { number: NUMBER, weeks: WEEKS, pull, changeset };
}
