import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import { rowsOf } from '../mcp/rows.ts';
import { Html, html } from '../page/html.ts';
import { ensurePrivateDir, lstatOrNull, removePrivate, writePrivate } from '../state/files.ts';
import type { StatePaths } from '../state/paths.ts';

/**
 * Something long that a person wants to read, such as a change before it is sent. A form shows four rows, so it goes into
 * a file that only this person can open. Each question has a file of its own, or a second window of the assistant would
 * put another text into the one that the person is reading.
 */

/** Also the `.txt` files of earlier versions, so that they are removed as well. */
const NAME = /^read-[0-9a-f]{6}\.(?:txt|html)$/;
const DAY = 24 * 60 * 60 * 1000;

/** All that are there now. Uninstalling takes them along. */
export function filesToRead({ stateDir }: StatePaths): string[] {
  if (!lstatOrNull(stateDir)?.isDirectory()) return [];
  return readdirSync(stateDir)
    .filter((name) => NAME.test(name))
    .map((name) => path.join(stateDir, name));
}

/** In one row of a form wherever that is possible, so that somebody can copy it. Windows knows no short word for the home. */
function inOneRow(file: string, { home, platform }: Context['deps']): string {
  const [whole] = rowsOf(file);
  return whole === file || platform === 'win32' || home === '' || !file.startsWith(`${home}/`)
    ? file
    : `~${file.slice(home.length)}`;
}

const STYLE = `
:root{color-scheme:light dark;--line:#8886;--add:#d8f5d8;--del:#fde2e2;--head:#8882}
@media(prefers-color-scheme:dark){:root{--add:#12381f;--del:#4a1c1f}}
body{font:1.05rem/1.55 system-ui,sans-serif;max-width:60rem;margin:0 auto;padding:1rem}
p,blockquote{margin:.4rem 0;white-space:pre-wrap;overflow-wrap:anywhere}
blockquote{padding:.2rem .8rem;border-left:4px solid var(--line)}
pre{font:.9rem/1.45 ui-monospace,Consolas,monospace;border:1px solid var(--line);border-radius:.4rem;padding:.4rem 0;white-space:pre-wrap;overflow-wrap:anywhere}
pre span{display:block;padding:0 .7rem;min-height:1.45em}
.add{background:var(--add)}.del{background:var(--del)}.hunk,.file{background:var(--head);font-weight:600}`;

/** A line of a diff, as `changeLines` and `fileLines` indent it. */
const DIFF = /^ {4}(diff --git |--- |\+\+\+ |@@ |\\ |[+-](?: |$))/;
const KINDS: Record<string, string> = {
  '+ ': 'add',
  '- ': 'del',
  '+': 'add',
  '-': 'del',
  '@@ ': 'hunk',
  '\\ ': '',
};
const QUOTED = /^\s*\| ?(.*)$/;

const kindOf = (line: string): 'diff' | 'quote' | 'text' =>
  DIFF.test(line) ? 'diff' : QUOTED.test(line) ? 'quote' : 'text';

function block(kind: ReturnType<typeof kindOf>, lines: string[]): Html | Html[] {
  if (kind === 'quote')
    return html`<blockquote>${lines.map((line) => QUOTED.exec(line)![1]!).join('\n')}</blockquote>`;
  if (kind === 'text') return lines.filter((line) => line.trim() !== '').map((line) => html`<p>${line}</p>`);
  return html`<pre>${lines.map((line) => {
    const mark = DIFF.exec(line)![1]!;
    return html`<span class="${KINDS[mark] ?? 'file'}">${line.slice(4)}</span>`;
  })}</pre>`;
}

/** No script and nothing from elsewhere. Every character of the text is escaped. */
export function readingPage(text: string): string {
  const blocks: { kind: ReturnType<typeof kindOf>; lines: string[] }[] = [];
  for (const line of text.replace(/^\n+/, '').trimEnd().split('\n')) {
    const kind = kindOf(line);
    const last = blocks.at(-1);
    if (last?.kind === kind) last.lines.push(line);
    else blocks.push({ kind, lines: [line] });
  }
  return `<!doctype html>\n${
    html`<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${new Html("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'")}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>To read - ${PRODUCT.name}</title><style>${new Html(STYLE)}</style></head><body>
<main>${blocks.map(({ kind, lines }) => block(kind, lines))}</main>
</body></html>`.text
  }\n`;
}

/** All that a person reads before they let their assistant see a change. It fits into the three rows of a form. */
export const ABOUT_CHAT =
  'Usually a change opens in your browser and your assistant never reads it. In the chat it does, and text in a change could try to steer what it says. You still approve in a form.';

export interface ToRead {
  /** Two lines that say where it is. */
  said: string;
  /** For after the answer. */
  forget(): void;
}

export async function openToRead(ctx: Context, text: string): Promise<ToRead> {
  const { paths, deps } = ctx;
  ensurePrivateDir(paths.stateDir);
  // From a program that was ended before the answer came.
  for (const old of filesToRead(paths))
    if (deps.now() - (lstatOrNull(old)?.mtimeMs ?? 0) > DAY) removePrivate(old);
  const file = path.join(paths.stateDir, `read-${randomBytes(3).toString('hex')}.html`);
  writePrivate(file, readingPage(text));
  // Some programs cannot read hidden folders, so it never says only that it is open. The path has a line of its own, or a
  // form could break it.
  const opened = await deps.openText?.(file);
  return {
    said: `${opened ? 'It should be open now. It is in this file:' : 'It is in this file:'}\n${inOneRow(file, deps)}`,
    forget: () => void removePrivate(file),
  };
}
