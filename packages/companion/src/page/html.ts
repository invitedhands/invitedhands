import { createHash } from 'node:crypto';
import { PRODUCT } from '@invitedhands/protocol';

/** Builds pages as text. Everything put into a template is escaped unless it is itself the result of a template. */

export class Html {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
type Value = Html | string | number | null | false | Value[];

function render(value: Value): string {
  if (value === null || value === false) return '';
  if (Array.isArray(value)) return value.map(render).join('');
  return value instanceof Html ? value.text : String(value).replace(/[&<>"']/g, (char) => ENTITIES[char]!);
}

export function html(strings: TemplateStringsArray, ...values: Value[]): Html {
  return new Html(strings.map((text, index) => text + render(values[index] ?? null)).join(''));
}

const STYLE = `
:root{color-scheme:light dark;--line:#8886;--accent:#1a5fb4}
@media(prefers-color-scheme:dark){:root{--accent:#7db3f5}}
body{font:1.05rem/1.55 system-ui,sans-serif;max-width:44rem;margin:0 auto;padding:1rem}
header,footer{padding:.5rem 0}nav a{margin-right:1rem}a{color:var(--accent)}
h1{font-size:1.5rem;margin:.75rem 0}h2{font-size:1.2rem;margin:0 0 .5rem}
section,fieldset{border:1px solid var(--line);border-radius:.6rem;padding:1rem;margin:1rem 0}
legend{font-weight:600;padding:0 .4rem}label.choice{display:block;padding:.35rem 0}
label.field{display:block;margin:.75rem 0}input:not([type=radio],[type=checkbox]),textarea,select{font:inherit;display:block;width:100%;box-sizing:border-box;padding:.5rem;margin-top:.25rem}
input[type=number]{width:7rem}textarea.code{font:.9rem/1.4 monospace}
button{font:inherit;padding:.6rem 1rem;margin:.25rem .4rem .25rem 0;border:1px solid var(--accent);border-radius:.5rem;background:transparent;color:inherit;cursor:pointer}
button:hover,button:focus-visible{outline:3px solid var(--accent);outline-offset:1px}
p{margin:.4rem 0;overflow-wrap:anywhere;white-space:pre-wrap}blockquote{margin:.4rem 0;padding:.2rem .8rem;border-left:4px solid var(--line);overflow-wrap:anywhere;white-space:pre-wrap}
pre{white-space:pre-wrap;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:.4rem;padding:.6rem}
strong.decided{display:block;border-left:4px solid var(--accent);padding-left:.6rem}
.notice{border-color:var(--accent);border-width:2px}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.3rem .6rem .3rem 0;border-bottom:1px solid var(--line);vertical-align:top}
form:has([name=want-work]):not(:has([name=want-work]:checked)) .if-work,form:has([name=want-checks]):not(:has([name=want-checks]:checked)) .if-checks,form:has([name=want-work]):not(:has([name=want-work]:checked,[name=want-checks]:checked,[name=want-plans]:checked)) .if-help,form:has([name=want-checks]):not(:has([name=want-checks]:checked)):not(:has([name=want-work]:checked):has([name^=type-]:not([name=type-documentation]):checked)) .if-tests,form:has([name=submission][value=preview]:checked) .if-sent,form:has([name=last_look][value=anybody]:checked) .if-last_look,form:has([name=security][value=anybody]:checked) .if-security,form:has([name=tests]):not(:has([name=tests][value=own]:checked)) .if-own,form:has([name=risk]):not(:has([name=risk][value=high]:checked)) .if-high,form:not(:has([name=support][value=until]:checked)) .if-until,form:not(:has([name=support][value=own]:checked)) .if-write{display:none}
.item{border-top:1px solid var(--line);padding:.6rem 0}.ask{border-left:4px solid var(--accent);padding-left:.8rem}.problem{color:light-dark(#b00020,#ff9aa8)}summary{cursor:pointer;padding:.3rem 0}.hint{opacity:.8;font-size:.95rem}`;

/** Only this one style is allowed. No script runs on any page, not even ours. */
export const CONTENT_POLICY = [
  "default-src 'none'",
  `style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`,
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

export interface Shell {
  title: string;
  body: Html;
  /** Where the page belongs, for its links. Null for a page without a session. */
  base: string | null;
  /** Loads this address again after some seconds. */
  refresh?: { seconds: number; to: string };
  /** How long the page stays open without use, when it is longer than usual. */
  stays?: string;
}

const LINKS: [string, string][] = [
  ['my-project', 'My policy'],
  ['inbox', 'What waits for me'],
  ['ask', 'Ask for something'],
  ['split', 'Large work'],
  ['check', 'Check a pull request'],
  ['cra', 'EU law'],
];

export function document({ title, body, base, refresh, stays = 'ten minutes' }: Shell): string {
  const nav =
    base === null
      ? null
      : html`<nav aria-label="Pages">${LINKS.map(([to, text]) => html`<a href="${base}${to}">${text}</a>`)}</nav>`;
  return `<!doctype html>${
    html`<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh ? html`<meta http-equiv="refresh" content="${refresh.seconds}; url=${refresh.to}">` : null}
<title>${title} - ${PRODUCT.name}</title><style>${new Html(STYLE)}</style></head><body>
<header><strong>${PRODUCT.name}</strong>${nav}</header>
<main><h1>${title}</h1>${body}</main>
<footer class="hint"><p>This page exists only on this computer. It closes after ${stays} without use.</p></footer>
</body></html>`.text
  }`;
}

/** For our own sentences, where only names of files, packages and settings are between backticks. */
export const coded = (text: string): (Html | string)[] =>
  text.split('`').map((part, index) => (index % 2 === 1 ? html`<code>${part}</code>` : part));

/** Our plain-text lines as paragraphs. What strangers wrote ("  | ") becomes a visible quote. */
export function prose(lines: string[]): Html[] {
  return lines
    .flatMap((line) => line.split('\n'))
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const quoted = /^\s*\| ?(.*)$/.exec(line);
      return quoted ? html`<blockquote>${quoted[1]!}</blockquote>` : html`<p>${line.trimEnd()}</p>`;
    });
}
