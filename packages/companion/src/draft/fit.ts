import { PLATFORM_LIMITS } from '@invitedhands/protocol';
import { policyIssues, withEntries } from './edit.ts';
import { policyFile } from './file.ts';
import type { Setting } from './settings.ts';
import type { Entry, PolicyDraft } from './types.ts';

/** Is told about every entry that has to go. */
export type Drop = (what: string, value: unknown, why: string) => void;

/** The draft without the entries that the format refuses or that make the file too large. */
export function fitted(draft: PolicyDraft, drop: Drop): PolicyDraft {
  return withinTheSize(withinTheFormat(draft, drop), drop);
}

function withinTheFormat(draft: PolicyDraft, drop: Drop): PolicyDraft {
  let result = draft;
  for (;;) {
    const [issue] = policyIssues(result);
    if (!issue) return result;
    const { setting, why } = issue;
    const list = setting ? result[setting] : undefined;
    if (!setting || !list) throw new Error(`the format refuses a draft without saying where: ${why}`);
    // A problem with the whole list is one of length, so the last one goes.
    const at = issue.entry ?? list.length - 1;
    drop(setting, list[at]?.value, why);
    result = withEntries(result, setting, list.toSpliced(at, 1));
  }
}

/** The longest texts give way first, and protected files last. */
function withinTheSize(draft: PolicyDraft, drop: Drop): PolicyDraft {
  let result = draft;
  while (Buffer.byteLength(policyFile(result)) > PLATFORM_LIMITS.policyBytes) {
    const size = ([setting, entries]: [Setting, readonly Entry[]]): number =>
      setting === 'changes.protected_paths' ? 0 : entries.reduce((sum, { value }) => sum + value.length, 0);
    const [setting, list] = (Object.entries(result) as [Setting, readonly Entry[]][]).reduce((a, b) =>
      size(b) > size(a) ? b : a,
    );
    drop(setting, list.at(-1)!.value, `the file may have at most ${PLATFORM_LIMITS.policyBytes / 1024} KB`);
    result = withEntries(result, setting, list.slice(0, -1));
  }
  return result;
}
