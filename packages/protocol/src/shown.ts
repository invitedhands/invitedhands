import { PLATFORM_LIMITS } from './constants.ts';
import { oneLine } from './text.ts';

/**
 * What people see of an issue, read from the HTML that GitHub itself makes of it. Markdown and HTML have too many ways
 * to hide words to tell from the source. GitHub's result is always well-formed, and only GitHub can put a class or a
 * style into it. What we do not know is left out and never passed on unseen.
 */

export interface Shown {
  /** The words with the marks that carry meaning: headings, lists, code, and what is crossed out. */
  text: string;
  /** The list under the heading "Acceptance criteria", or an empty one. */
  criteria: string[];
  /** Why nobody can say which criteria a maintainer saw, in words for the evidence. */
  problem: string | null;
  problem_code: TextProblem | null;
}

/** Codes of `Reason`. */
export const TEXT_PROBLEMS = [
  'text_unusable',
  'too_many_criteria',
  'text_too_long_shown',
  'text_unreadable',
] as const;
type TextProblem = (typeof TEXT_PROBLEMS)[number];

interface Element {
  tag: string;
  attributes: string;
  children: Node[];
  /** How many of the elements around it, and itself, make letters smaller. */
  small: number;
}
type Node = Element | string;

const names = (list: string): ReadonlySet<string> => new Set(list.split(' '));
const VOID = names('br hr img input wbr source track col');
/** These show nothing themselves. */
const SILENT = names('source track col colgroup');
const HEADING = names('h1 h2 h3 h4 h5 h6');
const LIST = names('ul ol');
const CROSSED_OUT = names('del s strike');
const INLINE = names(
  'a abbr b br cite code dfn em g-emoji i img ins input kbd mark picture q samp small span strong sub sup themed-picture time tt var wbr',
);
const BLOCK = names(
  'blockquote caption center dd details div dl dt figcaption figure hr li markdown-accessiblity-table p pre summary table tbody td tfoot th thead tr',
);
const SMALL = names('code kbd pre samp small sub sup tt');
/** Each of them takes away 15 to 25 percent, so a few more make letters of less than one pixel. */
const MAX_SMALL = 2;
export const LEFT_OUT = '(left out: something that can hide text, such as a formula)';
const FOLDED_FROM = '(from here on folded away on GitHub)';
const FOLDED_TO = '(up to here folded away on GitHub)';

const MAX_DEPTH = 150;
/** Of the HTML without colours. Only thousands of names or links make 20,000 characters longer than this. */
const MAX_LENGTH = 256 * 1024;
/** Quotes within quotes and short formulas become many times longer here. Writing stops here; half of it is refused. */
const MAX_TEXT = 2 * PLATFORM_LIMITS.issueBodyChars;

const ENTITY: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const decode = (text: string): string => {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,4}));/gi, (all, decimal, hex, name) => {
    if (name) return ENTITY[name.toLowerCase()] ?? all;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
};

/**
 * The colours of code. They say nothing, and there are so many that reading them would take most of the time. Every
 * other tag is matched as a whole and stays, so that nothing inside of one is taken for a colour. One that never ends
 * goes on to the end of the text.
 */
const COLOUR =
  /(<(?!span class="pl-)(?:[^">]|"[^"]*")*(?:>|$|"[^"]*$))|<span class="pl-[a-z0-9]+">([^<]*)<\/span>/g;
function withoutColours(html: string): string {
  let plain = html;
  // Twice, because the quotes of a text have a colour within its colour.
  for (let round = 0; round < 2 && plain.includes('<span class="pl-'); round++)
    plain = plain.replace(COLOUR, '$1$2');
  return plain;
}

const [QUOTE, END] = [0x22, 0x3e];

/** Where this tag ends. An attribute can contain the sign that ends a tag. */
function endOfTag(html: string, from: number): number {
  let quoted = false;
  for (let at = from; at < html.length; at++) {
    const sign = html.charCodeAt(at);
    if (sign === QUOTE) quoted = !quoted;
    else if (sign === END && !quoted) return at;
  }
  return -1;
}

/** Null when the HTML is not well-formed. Then it is not what we know from GitHub, and nothing in it can be trusted. */
function parse(html: string): Element | null {
  const root: Element = { tag: '', attributes: '', children: [], small: 0 };
  const open = [root];
  const start = /<(\/?)([a-z][a-z0-9-]*)(?=[\s>])/gy;
  for (let at = 0; at < html.length; ) {
    const parent = open.at(-1)!;
    const next = html.indexOf('<', at);
    const words = html.slice(at, next < 0 ? html.length : next);
    if (words !== '') parent.children.push(decode(words));
    if (next < 0) break;
    start.lastIndex = next;
    const [, closes, tag = ''] = start.exec(html) ?? [];
    const end = tag === '' ? -1 : endOfTag(html, next + 1);
    if (end < 0) return null;
    at = end + 1;
    if (closes) {
      if (parent.tag !== tag || parent === root) return null;
      open.pop();
      continue;
    }
    if (tag === 'svg') {
      // An icon of GitHub. Nobody else can put one into a text.
      at = html.indexOf('</svg>', at) + 6;
      if (at < 6) return null;
      continue;
    }
    const child: Element = {
      tag,
      attributes: html.slice(next + 1 + tag.length, end),
      children: [],
      small: parent.small + (SMALL.has(tag) ? 1 : 0),
    };
    parent.children.push(child);
    if (VOID.has(tag)) continue;
    if (child.attributes.endsWith('/') || open.length > MAX_DEPTH) return null;
    open.push(child);
  }
  return open.length === 1 ? root : null;
}

const ATTRIBUTE = { alt: /\salt="([^"]*)"/, class: /\sclass="([^"]*)"/, style: /\sstyle="([^"]*)"/ };
const attribute = ({ attributes }: Element, name: keyof typeof ATTRIBUTE): string =>
  attributes === '' ? '' : decode(ATTRIBUTE[name].exec(attributes)?.[1] ?? '');

const isElement = (node: Node): node is Element => typeof node !== 'string';
/** All elements in this one, itself included. */
function* within(node: Element): Generator<Element> {
  yield node;
  for (const child of node.children) if (isElement(child)) yield* within(child);
}
const has = (node: Element, tags: ReadonlySet<string>): boolean => {
  for (const element of within(node)) if (tags.has(element.tag)) return true;
  return false;
};
/** All words, also those that nobody sees. */
const wordsOf = (node: Element): string =>
  node.children.map((child) => (isElement(child) ? wordsOf(child) : child)).join('');
const isEmoji = (node: Element): boolean => /(?:^|\s)emoji(?:\s|$)/.test(attribute(node, 'class'));

/** A formula can hide words in many ways, but every one of them needs a command, a comment or a group. */
const PLAIN_FORMULA = /^[^\\%{}&]{0,200}$/;

type Look = 'shown' | 'left out' | 'silent';
function lookOf(node: Element): Look {
  const { tag } = node;
  if (SILENT.has(tag)) return 'silent';
  if (node.small > MAX_SMALL) return 'left out';
  if (tag === 'math-renderer') return PLAIN_FORMULA.test(wordsOf(node)) ? 'shown' : 'left out';
  const style = attribute(node, 'class');
  if (/(?:^|\s)sr-only(?:\s|$)/.test(style)) return 'silent';
  if (tag === 'section') return /(?:^|\s)footnotes(?:\s|$)/.test(style) ? 'shown' : 'left out';
  if (/hidden/.test(style) || /display:\s*none/.test(attribute(node, 'style'))) return 'left out';
  return INLINE.has(tag) || BLOCK.has(tag) || HEADING.has(tag) || LIST.has(tag) || CROSSED_OUT.has(tag)
    ? 'shown'
    : 'left out';
}

/** The visible words of a block of code, with its spaces and lines. */
const codeOf = (node: Element): string =>
  node.children
    .map((child) => {
      if (!isElement(child)) return child;
      const look = lookOf(child);
      if (look !== 'shown') return look === 'silent' ? '' : LEFT_OUT;
      if (child.tag === 'br') return '\n';
      if (child.tag === 'img') return isEmoji(child) ? attribute(child, 'alt') : '(image)';
      const mark = CROSSED_OUT.has(child.tag) ? '~~' : '';
      return mark + codeOf(child) + mark;
    })
    .join('');
/** Lines of code do not wrap. What stands far to the right is seen only by those who move the text sideways. */
const nearText = (line: string): string => line.trimEnd().replace(/(?<!\s)\s{100,}[\s\S]*$/, `  ${LEFT_OUT}`);

/** Writes the visible words, line by line. */
class Page {
  readonly #lines: string[] = [];
  /** The pieces of the present line, and whether the next word can begin without a space. */
  #line: string[] = [];
  #spaced = true;
  /** All that was written so far, in letters. */
  #length = 0;
  /** What stands in front of every line: the place in a list, or the sign of a quote. */
  #before = '';
  /** The same for the next line only: the mark of an item. */
  #mark: string | null = null;

  toString(): string {
    this.#end();
    return this.#lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  #push(line: string): void {
    const whole = line === '' ? this.#before.trimEnd() : (this.#mark ?? this.#before) + line;
    this.#lines.push(whole);
    this.#length += whole.length;
    this.#mark = null;
  }
  #write(text: string): void {
    if (text === '') return;
    this.#line.push(text);
    this.#spaced = text.endsWith(' ');
    this.#length += text.length;
  }
  #end(): void {
    const line = this.#line.join('').trimEnd();
    this.#line = [];
    this.#spaced = true;
    if (line !== '') this.#push(line);
  }
  #gap(): void {
    this.#end();
    if (this.#mark === null && /[^\s>]/.test(this.#lines.at(-1) ?? '')) this.#push('');
  }
  #words(text: string): void {
    const plain = text.replace(/\s+/g, ' ');
    this.#write(this.#spaced ? plain.trimStart() : plain);
  }
  /** Writes the content with something in front of each line, and with another mark in front of the first one. */
  #inside(node: Element, before: string, mark?: string): void {
    this.#end();
    const outer = this.#before;
    this.#before = outer + before;
    if (mark !== undefined) this.#mark = outer + mark;
    this.all(node.children);
    this.#end();
    this.#before = outer;
    this.#mark = null;
  }

  all(nodes: readonly Node[]): void {
    for (const node of nodes) {
      if (this.#length > MAX_TEXT) return;
      if (typeof node === 'string') this.#words(node);
      else {
        const look = lookOf(node);
        if (look === 'shown') this.#element(node);
        else if (look === 'left out') this.#words(LEFT_OUT);
      }
    }
  }

  #around(before: string, node: Element, after = before): void {
    this.#write(before);
    this.all(node.children);
    this.#write(after);
  }

  /** Raised and lowered words need a sign, or 10² would become 102. */
  #raised(node: Element, sign: string): void {
    const isNote = node.children.some(
      (child) => isElement(child) && /\sdata-footnote-ref\b/.test(child.attributes),
    );
    if (isNote) this.#around('[^', node, ']');
    else if (/^\S{1,20}$/.test(wordsOf(node).trim())) this.#around(sign, node, '');
    else this.#around(`${sign}(`, node, ')');
  }

  #list({ tag, attributes, children }: Element): void {
    let number = Number(/\sstart="(\d{1,9})"/.exec(attributes)?.[1] ?? 1);
    for (const child of children) {
      if (isElement(child) && child.tag === 'li' && lookOf(child) === 'shown') {
        const mark = tag === 'ol' ? `${number++}. ` : '- ';
        this.#inside(child, ' '.repeat(mark.length), mark);
      } else this.all([child]);
    }
    this.#end();
  }

  #details({ attributes, children }: Element): void {
    const summary = children.find((child) => isElement(child) && child.tag === 'summary');
    const folded = !/\sopen(?:=|\s|$)/.test(attributes);
    this.#end();
    if (summary) this.all([summary]);
    this.#end();
    if (folded) this.#push(FOLDED_FROM);
    this.all(children.filter((child) => child !== summary));
    this.#end();
    if (folded) this.#push(FOLDED_TO);
  }

  #element(node: Element): void {
    const { tag, children } = node;
    if (HEADING.has(tag)) {
      this.#gap();
      this.#write(`${'#'.repeat(Number(tag[1]))} `);
      this.all(children);
      this.#gap();
    } else if (CROSSED_OUT.has(tag)) this.#around('~~', node);
    else if (LIST.has(tag)) {
      this.#end();
      this.#list(node);
      if (this.#before === '') this.#gap();
    } else if (tag === 'pre') {
      this.#gap();
      const lines = codeOf(node).replace(/\n$/, '').split('\n').map(nearText);
      for (const line of ['```', ...lines, '```']) if (this.#length <= MAX_TEXT) this.#push(line);
      this.#gap();
    } else if (tag === 'details') this.#details(node);
    else if (tag === 'sup' || tag === 'sub') {
      this.#raised(node, tag === 'sup' ? '^' : '_');
    } else if (tag === 'code' || tag === 'tt') this.#around('`', node);
    else if (tag === 'blockquote') {
      this.#gap();
      this.#inside(node, '> ');
      this.#gap();
    } else if (tag === 'br' || tag === 'hr') this.#end();
    else if (tag === 'img') this.#words(isEmoji(node) ? attribute(node, 'alt') : '(image)');
    else if (tag === 'input') this.#words(/\schecked(?:=|\s|$)/.test(node.attributes) ? '[x] ' : '[ ] ');
    else if (tag === 'td' || tag === 'th') {
      this.#words('| ');
      this.all(children);
      this.#words(' ');
    } else if (tag === 'p' || tag === 'table') {
      this.#gap();
      this.all(children);
      this.#gap();
    } else if (BLOCK.has(tag)) {
      this.#end();
      this.all(children);
      this.#end();
    } else this.all(children);
  }
}

const textOf = (nodes: readonly Node[]): string => {
  const page = new Page();
  page.all(nodes);
  return page.toString();
};

const TITLE = /^acceptance criteria\b.{0,20}$/i;
/** A line of text that is no heading has to look like one, or every sentence about the criteria would count. */
const TITLE_LINE = /^acceptance criteria(?:\b.{0,20}:)?$/i;
const FOLDED = names('details');
const NOT_A_TITLE = names('li blockquote td th dd dt');
const ITEM = names('li');

interface Title {
  node: Element;
  /** Its place in the last element of `above`. */
  index: number;
  above: Element[];
}

/** Every place that people would take for the heading of the list. */
function titlesIn(node: Element, above: Element[] = []): Title[] {
  const path = [...above, node];
  return node.children.flatMap((child, index): Title[] => {
    if (!isElement(child) || lookOf(child) !== 'shown' || NOT_A_TITLE.has(child.tag)) return [];
    const heading = HEADING.has(child.tag);
    if (!heading && child.tag !== 'p' && child.tag !== 'summary') return titlesIn(child, path);
    if (!/criteria/i.test(wordsOf(child))) return [];
    const line = textOf([{ ...child, tag: 'div' }])
      .split('\n')
      .at(-1)!
      .replace(/[*~_]/g, '')
      .trim();
    return (heading ? TITLE : TITLE_LINE).test(line) ? [{ node: child, index, above: path }] : [];
  });
}

type InList = Omit<Shown, 'text'>;
/** Without another code, it is about the list. */
const none = (problem: string | null = null, code: TextProblem = 'text_unusable'): InList => ({
  criteria: [],
  problem,
  problem_code: problem === null ? null : code,
});

const BOLD = names('strong b');
/**
 * What introduces the list after it: "Must not:", or a line in bold. Without these words "Change the format" would be
 * read as something to do.
 */
function introOf(node: Element, words: string): string {
  if (words === '') return '';
  const bold = node.children.every((child) => (isElement(child) ? BOLD.has(child.tag) : child.trim() === ''));
  return HEADING.has(node.tag) || bold || words.endsWith(':')
    ? `${words.replace(/(?<![\s:])[\s:]+$/, '')}: `
    : '';
}

/** Collects the points of the lists that follow the heading. */
class Criteria {
  readonly found: string[] = [];
  problem: string | null = null;

  list(list: Element, intro: string): void {
    for (const item of list.children) {
      // One too many is enough to say so.
      if (this.found.length > PLATFORM_LIMITS.criteria) return;
      const isItem = isElement(item) && item.tag === 'li';
      if (isItem) this.#item(item, intro);
      // GitHub lets anything stand in a list, and it does not look like a point of it.
      else if (isElement(item) || item.trim() !== '')
        this.problem ??= 'the list of the "Acceptance criteria" contains something that is not a point of it';
    }
  }

  #item(item: Element, intro: string): void {
    const nested = item.children.filter((child) => isElement(child) && LIST.has(child.tag)) as Element[];
    const own = item.children.filter(
      (child) => !isElement(child) || !(LIST.has(child.tag) || child.tag === 'input'),
    );
    const words = oneLine(textOf(own));
    const text = intro + words;
    const whole: Element = { ...item, tag: '', children: own };
    const odd = [CROSSED_OUT, FOLDED, ITEM].some((tags) => has(whole, tags));
    if (odd || text.includes(LEFT_OUT) || [item, ...nested].some((node) => lookOf(node) !== 'shown'))
      this.problem ??= 'a part of the "Acceptance criteria" is folded away, crossed out or a formula';
    if (text.length > PLATFORM_LIMITS.criterionChars)
      this.problem ??= `an acceptance criterion is longer than ${PLATFORM_LIMITS.criterionChars} characters`;
    const introduces = nested.length > 0 && words.endsWith(':');
    if (words !== '' && !introduces) this.found.push(text);
    for (const list of nested) this.list(list, introduces ? introOf(item, text) : intro);
  }
}

function criteriaIn(root: Element): InList {
  const [title, second] = titlesIn(root);
  if (!title) return none();
  if (second) return none('there is more than one "Acceptance criteria" heading');
  if (title.above.some(({ tag }) => FOLDED.has(tag)))
    return none('the "Acceptance criteria" are folded away');
  if (title.above.some(({ tag }) => CROSSED_OUT.has(tag)) || has(title.node, CROSSED_OUT))
    return none('the "Acceptance criteria" are crossed out');
  const criteria = new Criteria();
  // A line of text is no heading, so every heading after it begins something else.
  const level = HEADING.has(title.node.tag) ? Number(title.node.tag[1]) : 0;
  /** The smaller heading above a list holds until the next one, a line above it only for that list. */
  let [part, intro] = ['', ''];
  const siblings = title.above.at(-1)!.children.slice(title.index + 1);
  for (const sibling of siblings.filter(isElement)) {
    const heading = HEADING.has(sibling.tag);
    if (heading && (level === 0 || Number(sibling.tag[1]) <= level)) break;
    if (LIST.has(sibling.tag) && lookOf(sibling) === 'shown') {
      criteria.list(sibling, part + intro);
      intro = '';
    } else if (has(sibling, ITEM))
      // Another list in a fold or a quote: nobody can say whether it belongs to the criteria.
      criteria.problem ??= 'a part of the "Acceptance criteria" is folded away or in a quote';
    else {
      const words = oneLine(textOf(heading ? sibling.children : [sibling]));
      if (words === '') continue;
      const introduction = introOf(sibling, words);
      if (heading) [part, intro] = [introduction, ''];
      else intro = introduction;
      if (introduction !== '' && has(sibling, CROSSED_OUT))
        criteria.problem ??= 'a part of the "Acceptance criteria" is crossed out';
    }
  }
  const { found, problem } = criteria;
  if (problem !== null) return none(problem);
  return found.length > PLATFORM_LIMITS.criteria
    ? none(`there are more than ${PLATFORM_LIMITS.criteria} acceptance criteria`, 'too_many_criteria')
    : { ...none(), criteria: found };
}

/** `source` is the Markdown behind it. When that is too long for us anyway, nobody spends time on the HTML. */
export function readShown(html: string, source = ''): Shown {
  const tooLong = { text: '', ...none('the text is too long', 'text_too_long_shown') };
  if (source.length > PLATFORM_LIMITS.issueBodyChars) return tooLong;
  // With colours, code becomes at most this much longer.
  const plain = html.length > 4 * MAX_LENGTH ? html : withoutColours(html);
  if (plain.length > MAX_LENGTH) return tooLong;
  const root = parse(plain);
  if (!root)
    return {
      text: '',
      ...none('the text could not be read the way GitHub displays it', 'text_unreadable'),
    };
  const text = textOf(root.children);
  // Agents get no more than this, and what is cut off would be missing without a word.
  return text.length > PLATFORM_LIMITS.issueBodyChars ? tooLong : { text, ...criteriaIn(root) };
}
