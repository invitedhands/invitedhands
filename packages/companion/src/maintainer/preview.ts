import { setTimeout as wait } from 'node:timers/promises';
import {
  changesetStats,
  type Policy,
  PRODUCT,
  type Preview,
  type RepoRef,
  type Role,
  renderDiff,
} from '@invitedhands/protocol';
import { BoardError } from '../client.ts';
import type { Context } from '../context.ts';
import { repositoryOf } from '../discovery/scan.ts';
import { CliError, EXIT } from '../errors.ts';
import { VERDICT } from '../flow/result-words.ts';
import { checkPolicyText } from '../policy/check.ts';
import { fullText, plural } from '../terminal.ts';
import { LOOK } from './inbox.ts';
import { boardFor } from './listing.ts';
import type { ProjectSetup } from './project.ts';

/**
 * One finished change for a project that wants only previews. Nobody signed it and nobody can send it, so it is shown as
 * what it would look like and never as something that was checked.
 */

export const SAYS: Record<Role, string> = {
  implementer: 'Whoever wrote it, or their AI',
  correctness: 'Whoever looked for mistakes, or their AI',
  security: 'Whoever looked for risks, or their AI',
  test_run: 'Whoever ran the tests',
  final: 'Whoever had the last look, or their AI',
};

/** `where`: how somebody changes the answer, in a terminal or on the page. */
export const theRealThing = (where: string): string =>
  `To get finished changes as pull requests from now on, answer "Yes, send it" ${where}. What is finished already is not sent afterwards.`;
export const IN_TERMINAL = `in your policy: ${PRODUCT.bin} policy init`;
export const ON_PAGE = 'under "My policy"';

/** The board can be slow or gone, and nobody should wait for one sentence. */
const PATIENCE_MS = 5000;
const known = new WeakMap<ProjectSetup, Promise<number>>();

/** What ends when a project that only wanted previews wants the real thing. Said before the file is saved. */
export async function whatEnds(ctx: Context, setup: ProjectSetup, next: Policy): Promise<string[]> {
  if (setup.before === null || !next.enabled || next.submission.mode === 'preview') return [];
  const before = await checkPolicyText(setup.before);
  if (!before.ok || before.policy.submission.mode !== 'preview') return [];
  const asked = known.get(setup) ?? finishedPreviews(ctx, repositoryOf(setup.folder));
  known.set(setup, asked);
  const count = await asked;
  if (count === 0) return [];
  return [
    `${plural(count, 'finished preview')} ${count === 1 ? 'ends' : 'end'} when you switch. ${count === 1 ? 'Its issue is' : 'Their issues are'} offered again.`,
  ];
}

/** None when nobody can say. */
async function finishedPreviews(ctx: Context, repo: RepoRef | null): Promise<number> {
  const board = await boardFor(ctx, null);
  if (!repo || !board) return 0;
  const list = await Promise.race([
    ctx
      .client(board, null)
      .results(repo, null)
      .catch(() => null),
    wait(PATIENCE_MS, null, { ref: false }),
  ]);
  return list?.previews.length ?? 0;
}

export const readCommand = (repository: string, issue: number): string =>
  `${PRODUCT.bin} inbox ${repository} --preview ${issue}`;

export async function readPreview(
  ctx: Context,
  repo: RepoRef,
  issue: number,
  board: string,
): Promise<Preview> {
  const none = new CliError(EXIT.problem, `There is no finished preview for issue #${issue}.`);
  const preview = await ctx
    .client(board, null)
    .preview(repo, issue)
    .catch((error: unknown) => {
      throw error instanceof BoardError && error.status === 404 ? none : error;
    });
  const { owner, name } = preview.repository;
  const same = `${owner}/${name}`.toLowerCase() === `${repo.owner}/${repo.name}`.toLowerCase();
  if (!same || preview.issue !== issue) throw none;
  return preview;
}

/** Lines that begin with "|" are words of strangers. The issue is named from what the person asked for. */
export function previewLines(preview: Preview, repo: RepoRef, where: string): string[] {
  const { title, changeset, statements, notes, issue } = preview;
  const { files, lines } = changesetStats(changeset);
  return [
    `A preview: this is what volunteers would have offered you for issue #${issue} of ${repo.owner}/${repo.name}. Nothing was sent, and nobody signed it. Its title:`,
    fullText(title),
    '',
    `The change: ${plural(files, 'file')}, ${plural(lines, 'line')}.`,
    fullText(renderDiff(changeset)),
    ...(notes.length > 0 ? ['', LOOK, ...notes.map((note) => fullText(note))] : []),
    ...statements.flatMap(({ role, verdict, summary, findings }) => [
      '',
      `${SAYS[role]}${role === 'implementer' ? '' : `: ${VERDICT[verdict]}, ${findings.length === 0 ? 'no findings' : plural(findings.length, 'finding')}`}`,
      fullText(summary),
      ...findings.map(({ severity, summary: what, path, line }) =>
        fullText(`${severity}: ${what}${path ? ` (${path}${line ? `, line ${line}` : ''})` : ''}`),
      ),
    ]),
    '',
    theRealThing(where),
  ];
}
