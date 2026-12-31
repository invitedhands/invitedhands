import {
  buildFileChange,
  type Changeset,
  canonicalJson,
  type Finding,
  PLATFORM_LIMITS,
  URI,
  utf8,
  type Work,
} from '@invitedhands/protocol';
import { HEAD } from './world.ts';

/** Changes and reviews for measuring: the largest the protocol allows, and an ordinary one. */

/** Twenty new files with a thousand lines and `bytes` bytes in total. `seed` makes each one different. */
export async function largestChange(
  seed: number,
  bytes: number = PLATFORM_LIMITS.candidateBytes,
): Promise<Changeset> {
  const files = [];
  const width = Math.floor((bytes - 9000) / 1000);
  for (let f = 0; f < PLATFORM_LIMITS.maxFiles; f++) {
    const lines = Array.from({ length: 50 }, (_, i) =>
      `${seed}.${f}.${i} The quick brown fox jumps over the lazy dog. `.repeat(6).slice(0, width),
    );
    files.push((await buildFileChange(`docs/section-${f}/chapter.md`, null, lines.join('\n')))!);
  }
  const changeset: Changeset = { schema: URI.candidate, baseline_commit: HEAD, files };
  const room = bytes - utf8.encode(canonicalJson(changeset)).length;
  if (room < 0 || room > 9000) throw new Error(`the change misses the size by ${room} bytes`);
  changeset.files[0]!.hunks[0]!.add[0] += 'x'.repeat(room);
  return changeset;
}

/** Three new files with 120 lines in total. */
export async function ordinaryChange(seed: number): Promise<Changeset> {
  const files = [];
  for (let f = 0; f < 3; f++) {
    const lines = Array.from(
      { length: 40 },
      (_, i) => `${seed}.${f}.${i} The quick brown fox jumps over it.`,
    );
    files.push((await buildFileChange(`docs/section-${f}.md`, null, lines.join('\n')))!);
  }
  return { schema: URI.candidate, baseline_commit: HEAD, files };
}

export const reviewOf = (count: number, length: number) => ({
  summary: 'Measured. '.repeat(count === PLATFORM_LIMITS.maxFindings ? 100 : 20),
  findings: Array.from(
    { length: count },
    (_, i): Finding => ({
      severity: 'low',
      category: 'maintainability',
      path: 'docs/section-1.md',
      line: i + 1,
      summary: `Finding ${i}: `.padEnd(length, 'This sentence could be clearer. '),
    }),
  ),
});

/** A review names files of the change that it is about. Everything else is only for the maintainer. */
export const about = ({ candidate }: Work, { summary, findings }: ReturnType<typeof reviewOf>) => {
  const { path } = candidate!.changeset.files[0]!;
  return { summary, findings: findings.map((finding) => ({ ...finding, path })) };
};

export const longestReview = reviewOf(PLATFORM_LIMITS.maxFindings, 600);
export const ordinaryReview = reviewOf(3, 200);
