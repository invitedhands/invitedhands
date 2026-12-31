import type { Interpretation, SourceAdapter } from '@invitedhands/interop';

/**
 * A complete adapter for a made-up platform, "Plain Invitation". Its file, `.plain-invitation.json`, looks like:
 *
 *     { "version": 1, "paused": false, "max_changed_lines": 80 }
 *
 * Copy this file, change the parts for your format and run `checkAdapter` on it.
 */

const FILE = '.plain-invitation.json';

function interpret(text: string): Interpretation {
  const forbid = (what: string): Interpretation => ({ kind: 'forbids', reason: `${FILE} ${what}` });
  // Anything that is not exactly the published format is a refusal. Never guess what a maintainer meant.
  const refuse = forbid('is not a valid version 1 file. Correct it, or delete it if you no longer use it.');
  if (text.length > 4_096) return refuse;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return refuse;
  }
  if (typeof data !== 'object' || data === null) return refuse;
  const { version, paused, max_changed_lines: lines } = data as Record<string, unknown>;
  if (version !== 1 || typeof paused !== 'boolean') return refuse;
  if (typeof lines !== 'number' || !Number.isInteger(lines) || lines < 1 || lines > 1000) return refuse;
  if (paused) return forbid('has "paused": true, so the project takes no work from agents now.');
  return {
    kind: 'restricts',
    // State only what the file states. It can make our own rules stricter, and never looser.
    limits: { max_diff_lines: lines },
    conditions: [],
    invites: `${FILE} invites the members of Plain Invitation. See how to help there: plain-invitation.example`,
  };
}

export const plainInvitation: SourceAdapter = {
  id: 'plain-invitation',
  repo_files: [FILE],
  interpretRepository(files) {
    const text = files[FILE] ?? null;
    return text === null ? { kind: 'absent' } : interpret(text);
  },
};
