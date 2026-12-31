import { homedir } from 'node:os';
import { oneLine, redactSecrets, shorten } from '@invitedhands/protocol';
import { hideFolder } from '../platform/index.ts';

/** What an assistant wrote, before others may read it. */

/** A version (`react@18.0.0-rc.one`), a picture (`logo@2x.png`) and the address of a repository (`git@…`) are none. */
const EMAIL =
  /(?<![^\s@<>()[\]{}"'`,;:\\/|=])(?!git@)[^\s@<>()[\]{}"'`,;:\\/|=]+@(?!v?\d+\.\d|\dx\.)(?!(?:[\w-]+\.)*example\.com(?!\.?[\p{L}\p{N}_-]))[\p{L}\p{N}._-]{1,250}\.\p{L}{2,}/gu;

/**
 * Prepares agent text for upload: nothing invisible, no local paths, no credentials, no email addresses, and never
 * longer than `max`. An assistant can know the address of the person, and nobody else's belongs into a public text.
 */
export function publicText(text: string, max: number): string {
  let clean = text.toWellFormed().split('\n').map(oneLine).join('\n');
  clean = hideFolder(clean, homedir(), '[local folder]').replace(EMAIL, '[email address]');
  clean = shorten(redactSecrets(clean).trim(), max);
  // Cutting can leave something that looks like a whole credential. The protocol would replace it with longer text.
  return redactSecrets(clean) === clean ? clean : shorten('(removed: it looked like a credential)', max);
}
