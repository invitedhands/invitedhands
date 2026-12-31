import { andList, type Policy, PRODUCT, type RepoRef } from '@invitedhands/protocol';
import { approvalLabel, kindLabel } from './labels.ts';
import type { PlanIssue } from './plan-editor.ts';
import type { PostOutcome } from './post-plan.ts';

/**
 * What the maintainer does on GitHub after the parts exist, and the way without a token. The approval is always a label
 * that a person puts on there.
 */

type Posted = Extract<PostOutcome, { kind: 'posted' }>;

const place = ({ owner, name }: RepoRef): string => `https://github.com/${owner}/${name}/issues`;

/** GitHub's own list of the open parts of one issue, the first ones on top. */
export const partsList = (repo: RepoRef, parent: number): string =>
  `${place(repo)}?${new URLSearchParams({
    q: `is:issue state:open parent-issue:"${repo.owner}/${repo.name}#${parent}" sort:created-asc`,
  })}`;

/** Every issue shows its own parts, too. */
export const wholeIssue = (repo: RepoRef, parent: number): string => `${place(repo)}/${parent}`;

/** Whatever keeps an approval from working in this project. */
function whoCounts({ tasks, submission }: Policy): string[] {
  return [
    ...(tasks.approvers.length > 0
      ? [`In your project only labels by ${andList(tasks.approvers)} count.`]
      : []),
    ...(submission.mode === 'preview'
      ? [
          `Your policy says "only a preview", so nothing finished is sent to you. You read it with: ${PRODUCT.bin} inbox`,
        ]
      : []),
  ];
}

export function afterPosting(posted: Posted, policy: Policy, now: number): string[] {
  const numbers = (parts: readonly { number: number }[]): string =>
    andList(parts.map(({ number }) => `#${number}`));
  const own = posted.parts.filter((part) => part.own);
  const { changed, without_kind, labels_count_from } = posted;
  return [
    ...(labels_count_from > now
      ? [
          `Wait until ${new Date(labels_count_from + 59_999).toTimeString().slice(0, 5)}. A label in the first two minutes does not count, because templates put labels on for anybody.`,
        ]
      : []),
    `Tick the parts that may start, all of them or only the first few, and choose "${approvalLabel(policy)}" under "Label" above the list. That is your approval.`,
    'You can approve all of them at once. A part starts only when the ones before it are closed.',
    ...(own.length > 0
      ? [
          `Leave out ${numbers(own)}. Volunteers may not change what is needed there, so you do that yourself.`,
        ]
      : []),
    ...(changed.length > 0
      ? [
          `${numbers(changed)} was changed on GitHub since it was created. Read it there before you approve it.`,
        ]
      : []),
    ...without_kind.map(
      ({ part, label }) =>
        `#${part.number} also needs the label "${label}", which says what kind of work it is.`,
    ),
    ...whoCounts(policy),
  ];
}

// ---------------------------------------------------------------- without a token

/** Offered first, because whoever has it only says yes to what they see. */
export const WITH_GH = 'with the login of "gh"';
export const ABOUT_GH =
  'The program by GitHub on this computer. You see the account before anything is created.';

/** GitHub's form cannot set parts and order, so with more parts than this the token saves a lot of clicking. */
export const MOST_BY_HAND = 3;
export const WHY_TOKEN =
  "GitHub's form cannot say which issue a part belongs to and which part comes first. With four or more parts that is a lot of clicking, and a part that starts too early costs somebody their work.";

export interface PartForm {
  title: string;
  /** GitHub's own form with the text in it. */
  link: string;
  /** Too long for a link, so the person pastes it. */
  body: string | null;
}

const LONGEST_LINK = 6000;

/** Without labels, because one from the moment of opening is no approval and must not look like one. */
export function partForm(repo: RepoRef, { title, body }: PlanIssue): PartForm {
  const address = (fields: Record<string, string>): string =>
    `${place(repo)}/new?${new URLSearchParams(fields)}`;
  const link = address({ title, body });
  return link.length <= LONGEST_LINK
    ? { title, link, body: null }
    : { title, link: address({ title }), body };
}

/** After the forms. Nothing on GitHub knows the order, so the person has to keep to it. */
export function afterForms(issues: readonly PlanIssue[], parent: number, policy: Policy): string[] {
  const titles = new Map(issues.map(({ part, title }) => [part.id, `"${title}"`]));
  const open = issues.filter(({ part }) => part.by === 'volunteer');
  const labels = ({ part }: PlanIssue): string => {
    const kind = kindLabel(policy, part.type);
    return andList([...(kind === null ? [] : [kind]), approvalLabel(policy)].map((label) => `"${label}"`));
  };
  return [
    `On the page of #${parent}, open the small menu next to "Create sub-issue" and choose "Add existing issue" for each part. Then GitHub shows them together.`,
    `Wait two minutes, because a label from the moment of opening does not count. "${approvalLabel(policy)}" is your approval.`,
    ...open.map((issue) => {
      const { title, part } = issue;
      const waits = part.after.map((id) => titles.get(id)!);
      const when = `when ${andList(waits)} ${waits.length === 1 ? 'is' : 'are'} finished, and not before`;
      return `Put ${labels(issue)} on "${title}" ${waits.length === 0 ? 'now' : when}.`;
    }),
    ...whoCounts(policy),
  ];
}
