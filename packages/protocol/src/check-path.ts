import { commandRunning } from './commands.ts';
import { matchesAny, protectedBy } from './paths.ts';
import type { Policy } from './policy.ts';
import {
  PLATFORM_PROTECTED_FOLDERS,
  PLATFORM_PROTECTED_PATHS,
  PROTECTED_BESIDE_PROMPTS,
} from './protected.ts';
import { foldName } from './text.ts';

/** Which files a volunteer may change in a project. */

type PathVerdict =
  | { allowed: true }
  | { allowed: false; rule: 'platform' | 'policy' | 'command' | 'not_allowed'; glob: string };

/** Names that agents and people look for. macOS and Windows open `AGENTS.md` for either way of writing it. */
const LOOKED_FOR =
  /^(?:agents(?:\.override)?|claude(?:\.local)?|gemini|skill|licen[cs]e|copying|notice|security)\./;

/**
 * A page about agents or licences is not an agent file or a licence, and `src/app/app.config.ts` is application code.
 * Only text formats for pages count: a `.txt` can be a list of packages that the build of the documentation installs.
 */
function isOrdinary(path: string): boolean {
  if (/(?:^|\/)\./.test(path) || matchesAny(PLATFORM_PROTECTED_FOLDERS, path)) return false;
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (/(?:^|\/)docs?\//.test(path))
    return /^[a-z0-9_-]+\.(?:md|rst|adoc)$/.test(name) && !LOOKED_FOR.test(name);
  return /(?:^|\/)src\//.test(path) && /^(?:app\.config|license|licence)\.[cm]?[jt]sx?$/.test(name);
}

/** What nobody may change in any project, whatever its policy says. The pattern that matches, or null. */
export const protectedEverywhere = (path: string): string | null =>
  isOrdinary(path) ? null : matchesAny([...PLATFORM_PROTECTED_PATHS, ...PROTECTED_BESIDE_PROMPTS], path);

export function checkPath(policy: Policy, path: string): PathVerdict {
  const platform = protectedEverywhere(path);
  if (platform) return { allowed: false, rule: 'platform', glob: platform };
  const own = protectedBy(policy.changes.protected_paths, path);
  if (own) return { allowed: false, rule: 'policy', glob: own };
  // Whoever could rewrite the threat model would decide what later reviewers look for.
  if (policy.about?.threat_model && foldName(policy.about.threat_model) === foldName(path))
    return { allowed: false, rule: 'policy', glob: path };
  const command = commandRunning(policy, path);
  if (command) return { allowed: false, rule: 'command', glob: command };
  if (!matchesAny(policy.changes.allowed_paths, path))
    return { allowed: false, rule: 'not_allowed', glob: path };
  return { allowed: true };
}
