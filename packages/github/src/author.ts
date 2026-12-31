import { inertTitle } from '@invitedhands/protocol';
import { SubmissionError } from './git.ts';

export interface CommitIdentity {
  name: string;
  email: string;
}

/**
 * The name and address of a commit without signs that programs obey, such as `[skip ci]` or `Fixes #9`. When a
 * maintainer squashes the commits of a pull request, GitHub writes every author into the new message.
 */
export const plainAuthor = ({ name, email }: CommitIdentity): CommitIdentity => ({
  name: inertTitle(name, 200),
  email: email.replace(/[\s<>[\]#]/g, ''),
});

function requireUsable({ name, email }: CommitIdentity): void {
  for (const value of [name, email])
    if (!value.trim() || value.length > 200 || /[\u0000-\u001f<>]/.test(value))
      throw new SubmissionError('the commit author name or email is not usable');
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new SubmissionError('the commit author email is not valid');
}

/** For a commit of ours. An address can be right as it was given, and broken without those signs. */
export function usableAuthor(given: CommitIdentity): CommitIdentity {
  requireUsable(given);
  const plain = plainAuthor(given);
  requireUsable(plain);
  return plain;
}
