import { appendFileSync, readFileSync } from 'node:fs';
import { ourRecord } from '../companion/src/record/ours.ts';
import { checkPullRequestUrl } from '../github/src/check.ts';
import { placeOf } from '../github/src/report-words.ts';
import { oneLine, shorten } from '../protocol/src/text.ts';

/**
 * GitHub Action entry point. Fails when a pull request claims a verification that it does not have, or when that
 * cannot be found out. Objections only warn: they come from one volunteer, and the maintainer decides.
 */

const input = (name: string): string => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim();
/** Workflow commands are line based, so untrusted text must never start a new line. A percent sign can hide one. */
const line = (text: string, most = 300): string => shorten(oneLine(text.replaceAll('%', ' ')), most);
/** Nobody can end the quotation and go on as if it were us. */
const quoted = (text: string): string => `"${line(text.replaceAll('"', "'"), 2000)}"`;

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8')) as {
  pull_request?: { number?: number; head?: { ref?: string } };
};
const number = event.pull_request?.number;
if (!number || !input('board') || !input('board-key')) {
  console.log('::error::This check needs a pull_request event and both board inputs.');
  process.exit(1);
}

/** Of the branch now. The event still has the old one when the branch was renamed since. */
let branch = '';
const result = await checkPullRequestUrl(
  `https://github.com/${process.env.GITHUB_REPOSITORY}/pull/${number}`,
  {
    board: input('board'),
    board_key: input('board-key').split(/\s+/),
    record: ourRecord(),
    github_token: input('github-token') || undefined,
    on_branch: (name) => {
      branch = name;
    },
  },
);
// A branch named like ours without a code is someone borrowing the name, whatever was said about its content.
const without = ['no_code', 'checked', 'objections'].includes(result.status);
const borrowed = [branch, event.pull_request?.head?.ref ?? ''].some((ref) =>
  ref.startsWith('ai-contribution/'),
);
const pretends = without && borrowed;
const passed = result.status === 'genuine' || (without && !pretends);
const level = !passed ? 'error' : result.status === 'objections' ? 'warning' : 'notice';

console.log(`::${level} title=AI contribution check::${line(result.summary)}`);
if (result.report) {
  const { merge_base, base_branch } = result.report;
  console.log(
    `::notice title=What they looked at::${line(`The people looked at it together with commit ${merge_base}, from which it started. What came into ${base_branch.slice(0, 100)} since then was not part of it. That matters when the pull request is old.`)}`,
  );
}
// It names every account, so it can be longer than the rest.
if (result.signers) console.log(`::notice title=Who signed::${line(result.signers, 1500)}`);
if (result.reported) console.log(`- ${line(result.reported)}`);
if (pretends) console.log('- the branch is named like a verified contribution');
for (const remark of [...result.objections, ...result.remarks])
  console.log(
    `- ${remark.what}. The reviewer wrote: ${quoted([placeOf(remark) ?? [], remark.text].flat().join(': '))}`,
  );
if (result.done.length > 0) console.log(`- ${line(result.done.join(' '))}`);
for (const problem of result.problems)
  console.log(`::${passed ? 'warning' : 'error'} title=AI contribution check::${line(problem)}`);
// Nobody reads the log of a green check, so GitHub shows these next to it.
for (const note of result.notes) console.log(`::warning title=Look at these files::${line(note)}`);
if (result.head_commit) console.log(`Checked commit ${result.head_commit}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `status=${result.status}\n`);
process.exitCode = passed ? 0 : 1;
