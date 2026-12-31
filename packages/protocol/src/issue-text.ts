import { PLATFORM_LIMITS } from './constants.ts';
import type { IssueSnapshot } from './snapshot.ts';

/**
 * The words of an issue for sources that only know its Markdown, such as an issue that is not on GitHub yet. For an
 * issue on GitHub, `readShown` reads what GitHub really displays, and that decides.
 */

/** Cuts out HTML tags. A tag that never ends hides everything after it. */
function withoutTags(text: string): string {
  let kept = '';
  let from = 0;
  for (let at = text.indexOf('<'); at >= 0; at = text.indexOf('<', at)) {
    if (!/[a-z!?/]/i.test(text[at + 1] ?? '')) {
      at++;
      continue;
    }
    kept += text.slice(from, at);
    let end = at + 1;
    while (end < text.length && text[end] !== '>') {
      const quote = text[end];
      end = quote === '"' || quote === "'" ? text.indexOf(quote, end + 1) : end;
      if (end < 0) return kept;
      end++;
    }
    from = end + 1;
    at = from;
  }
  return kept + text.slice(from);
}

/** Our own reading of what an issue shows, for sources that know only the raw text. It rather removes too much. */
export function visibleBody(body: string): string {
  const text = body.replaceAll('\r', '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  return withoutTags(text)
    .replace(/^ {0,3}\[[^\]\n]{1,200}\]:.*$/gm, '')
    .replace(/\]\([^)\n]{0,1000}\)/g, ']');
}

/** The text that agents get. What a maintainer could not read, they did not approve. */
export const issueText = ({ body, shown }: Pick<IssueSnapshot, 'body' | 'shown'>): string =>
  (shown?.text ?? visibleBody(body)).slice(0, PLATFORM_LIMITS.issueBodyChars).toWellFormed();

const HEADING = /^\s{0,3}(#{1,6}\s+|\*\*)?acceptance criteria\b.{0,20}$/i;
const ITEM = /^(\s{0,8})(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.+)/;
/** What ends an item without an empty line: a heading, a quote, a fence, a table, a line across the page or HTML. */
const NEXT_BLOCK = /^\s{0,3}(?:#{1,6}\s|>|```|~~~|\||<|(?:[-*_]\s*){3,}$)/;

/** The lines outside of blocks of code and of comments. A block that never ends reaches to the end of the text. */
function withoutCode(text: string): string[] {
  let fence: string | null = null;
  let comment = false;
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})([^`]*)$/.exec(line);
    if (fence !== null) {
      if (mark && mark[1]!.startsWith(fence) && mark[2]!.trim() === '') fence = null;
    } else if (comment || /^ {0,3}<!--/.test(line)) comment = !line.includes('-->');
    else if (mark) fence = mark[1]!;
    else kept.push(line);
  }
  return kept;
}
/** Any tag, also the end of one or a comment. An address in angle brackets is none. */
const TAG = /<(?!https?:)[a-z!/?]/i;
const CODE_SPAN = /(?<!`)(`{1,3})(?!`)[^\n]{1,300}?(?<!`)\1(?!`)/g;

/**
 * Reads the list under the heading "Acceptance criteria" from Markdown, for texts that GitHub does not have yet. What
 * is on GitHub is read with `readShown` instead. This one knows no HTML, so with a tag in the text there is no list.
 */
export function acceptanceCriteria(body: string): string[] {
  const lines = withoutCode(body.slice(0, PLATFORM_LIMITS.issueBodyChars).replaceAll('\r', ''));
  const start = lines.findIndex((line) => HEADING.test(line));
  if (start < 0 || lines.slice(start + 1).some((line) => HEADING.test(line))) return [];
  const end = lines.findIndex((line, index) => index > start && /^\s{0,3}#{1,6}\s/.test(line));
  const above = lines.slice(0, start);
  const below = lines.slice(start + 1, end < 0 ? undefined : end);
  if ([...above, ...below].some((line) => TAG.test(line.replace(CODE_SPAN, '')))) return [];
  const items: string[] = [];
  let open = false;
  for (const line of below) {
    const item = ITEM.exec(line);
    if (item) items.push(item[2]!.trim());
    // The rest of an item that its author wrapped. Markdown does not ask for spaces in front of it.
    else if (items.length > 0 && (/^\s{2,}\S/.test(line) || (open && !NEXT_BLOCK.test(line))))
      items.push(`${items.pop()} ${line.trim()}`.trim());
    open = line.trim() !== '' && items.length > 0;
  }
  const { criteria, criterionChars } = PLATFORM_LIMITS;
  return items.length > criteria || items.some((item) => item.length > criterionChars) ? [] : items;
}
