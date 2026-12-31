import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Asking, Dialogue, Field, Form, Question } from '../flow/person.ts';
import { labelOf, pagesOf, ROWS, rowsOf } from './rows.ts';

/**
 * Questions that the agent program shows to the person ("elicitation"). An answer counts only when the program returns
 * it as the person's response. The model writes tool arguments, so nothing in them is ever an answer.
 */

/** `{}` means forms only, as in the first revisions. A program that only opens links cannot collect an answer. */
export function canShowForms(capabilities: unknown): boolean {
  if (typeof capabilities !== 'object' || capabilities === null || !('elicitation' in capabilities))
    return false;
  const { elicitation } = capabilities;
  if (typeof elicitation !== 'object' || elicitation === null) return false;
  return 'form' in elicitation || !('url' in elicitation);
}

const ALL = 'show_everything';
const NEXT = 'read_on';
/** Nobody reads more than this three rows at a time. Then all of it goes into a file. */
const MOST_PAGES = 8;

export type Asked = Asking & {
  id: string;
  /** How far the person has read on. */
  page: number;
  /** Where the text is that they wanted to read, once it was put there. */
  said: string | null;
};
export const firstPage = (asking: Asking & { id: string }): Asked => ({ ...asking, page: 0, said: null });

/** `titled`: the program knows titles for choices, and values that stand in a field already. */
export function elicitation(asked: Asked, titled: boolean): Record<string, unknown> {
  return asked.kind === 'form' ? toType(asked.form, titled) : toChoose(asked, titled);
}

function toType({ ask, facts, fields }: Form, titled: boolean): Record<string, unknown> {
  const property = ({ label, hint, length, whole, before, on }: Field): Record<string, unknown> => ({
    title: label,
    ...(hint ? { description: hint } : {}),
    ...(on !== undefined
      ? { type: 'boolean', default: on }
      : whole
        ? { type: 'integer', minimum: whole.min, maximum: whole.max }
        : {
            type: 'string',
            ...(length ? { minLength: length.min, maxLength: length.max } : {}),
            // Only what the same person typed a moment ago.
            ...(titled && before ? { default: before } : {}),
          }),
  });
  return {
    message: [...(ask ? [ask] : []), ...facts]
      .flatMap((fact) => fact.split('\n').flatMap((line) => rowsOf(line)))
      .join('\n'),
    requestedSchema: {
      type: 'object',
      properties: Object.fromEntries(fields.map((field) => [field.name, property(field)])),
      required: fields.map(({ name }) => name),
    },
  };
}

/** An address of ours that is longer cannot be typed or copied out of a form. */
const LINK_ROWS = 2;

/** The question first, because what stands below the fourth row is never seen. What does not fit is on the next page. */
function pagesFor({ question, said }: Asked & { kind: 'question' }): { ask: string[]; pages: string[][] } {
  const { ask, facts, brief, more, only, link, choices } = question;
  const address = link ? `${link.label}: ${link.address}` : '';
  const room = Math.max(1, ROWS - rowsOf(ask).length);
  const start = [...(said ?? '').split('\n'), rowsOf(address).length <= LINK_ROWS ? address : ''];
  // A choice has one row, so what it means stands here.
  const hints = choices.flatMap(({ label, hint }) =>
    hint ? [`- ${label}: ${hint}`] : labelOf(label) === label ? [] : [`- ${label}`],
  );
  const rest = [...(more ?? facts).flatMap((line) => line.split('\n')), ...hints];
  // One that is too long still comes in pages, because nothing that follows from a yes may get lost.
  const pages = only
    ? pagesOf([...start, ...only], room)
    : brief
      ? [...pagesOf([...start, ...brief], room), ...pagesOf(rest, room)]
      : pagesOf([...start, ...rest], room);
  return { ask: rowsOf(ask), pages: pages.length > 0 ? pages : [[]] };
}

function toChoose(asked: Asked & { kind: 'question' }, titled: boolean): Record<string, unknown> {
  const { question, page } = asked;
  const { ask, pages } = pagesFor(asked);
  const inFile = pages.length > MOST_PAGES;
  const choices = [
    ...question.choices.map(({ value, label }) => ({ value, label: labelOf(label) })),
    ...(question.details ? [{ value: ALL, label: labelOf(question.details.label) }] : []),
    ...(inFile && !question.details ? [{ value: ALL, label: 'Read all of it' }] : []),
    ...(pages.length > 1 && !inFile
      ? [
          {
            value: NEXT,
            label:
              page + 1 < pages.length ? `Read on (${page + 2} of ${pages.length})` : 'Back to the beginning',
          },
        ]
      : []),
  ];
  return {
    message: [...ask, ...(pages[inFile ? 0 : page] ?? [])].join('\n'),
    requestedSchema: {
      type: 'object',
      properties: {
        answer: {
          type: 'string',
          title: 'Your answer',
          // No `default`: a preselected answer would not be the person's.
          ...(titled
            ? { oneOf: choices.map(({ value, label }) => ({ const: value, title: label })) }
            : {
                enum: choices.map((choice) => choice.value),
                enumNames: choices.map((choice) => choice.label),
              }),
        },
      },
      required: ['answer'],
    },
  };
}

/** What goes into the file. Only the details when the facts were on the pages, because some of them are copied. */
const fileText = ({ facts, details }: Question, inFile: boolean): string =>
  [...(inFile || !details ? facts : []), ...(details ? [...(inFile ? [''] : []), details.text] : [])].join(
    '\n',
  );

const ResponseSchema = z.object({
  action: z.enum(['accept', 'decline', 'cancel']),
  content: z.record(z.string(), z.unknown()).nullish(),
});

/**
 * Passes a response on. Everything but an accepted, known choice counts as no. Returns the same question with the next
 * page, or with the place of the whole text, when the person wants to read before they answer.
 */
export async function deliver(
  talk: Pick<Dialogue<unknown>, 'answer'>,
  asked: Asked,
  response: unknown,
  show: (text: string) => Promise<string>,
): Promise<Asked | null> {
  const parsed = ResponseSchema.safeParse(response);
  const content = parsed.success && parsed.data.action === 'accept' ? parsed.data.content : null;
  if (asked.kind === 'question') {
    const { pages } = pagesFor(asked);
    const inFile = pages.length > MOST_PAGES;
    if (content?.answer === NEXT && pages.length > 1 && !inFile)
      return { ...asked, page: (asked.page + 1) % pages.length };
    if (content?.answer === ALL && (asked.question.details || inFile))
      return { ...asked, page: 0, said: await show(fileText(asked.question, inFile)) };
  }
  talk.answer(asked.id, asked.kind === 'form' ? content : content?.answer);
  return null;
}

/**
 * Handles for questions that the program answers with its next request. A handle is random, works once, belongs to one
 * exact tool call and says nothing about what it stands for, so there is nothing in it to forge.
 */
export class Handles {
  readonly #open = new Map<string, { call: string; asked: Asked }>();

  issue(call: string, asked: Asked): string {
    // Only the newest question can be answered.
    this.#open.clear();
    const handle = randomBytes(32).toString('base64url');
    this.#open.set(handle, { call, asked });
    return handle;
  }

  /** No question can be answered any more. */
  clear(): void {
    this.#open.clear();
  }

  take(handle: unknown, call: string): Asked | null {
    const found = typeof handle === 'string' ? this.#open.get(handle) : undefined;
    if (!found) return null;
    this.#open.clear();
    return found.call === call ? found.asked : null;
  }
}
