import { PRODUCT } from '@invitedhands/protocol/certificate';
import { z } from 'zod';

/**
 * The small text at GitHub with which an account says that a computer is its own. The board reads it once, and the
 * check of a pull request reads the same version again later. Both have to agree about what counts, so it is here.
 */

/** From the launch on these words never change, or no proof that somebody made before would count any more. */
export const proofText = (deviceId: string, origin: string): string =>
  `${PRODUCT.name} device enrolment\ndevice: ${deviceId}\nboard: ${origin}`;

/**
 * Line by line and nothing else. A text that only repeats these words somewhere would prove nothing. Spaces around a line
 * do not count, because some programs move every line to the right, and people copy it from there.
 */
export function isProof(text: string, deviceId: string, origin: string): boolean {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim());
  return lines.join('\n').replace(/^\n+|(?<!\n)\n+$/g, '') === proofText(deviceId, origin);
}

export const GistSchema = z.object({
  /** Missing when nobody was signed in who made it. Then it says nothing about an account. */
  owner: z.object({ login: z.string(), id: z.int() }).nullish(),
  files: z.record(z.string(), z.object({ content: z.string().nullish() }).nullable()),
  history: z.array(z.object({ version: z.string().regex(/^[0-9a-f]{40}$/) })),
});

export const textOfGist = ({ files }: Pick<z.infer<typeof GistSchema>, 'files'>): string =>
  Object.values(files)
    .map((file) => file?.content ?? '')
    .join('\n');
