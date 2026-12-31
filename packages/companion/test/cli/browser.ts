import assert from 'node:assert/strict';
import http from 'node:http';
import type { TestContext } from 'node:test';
import { Context } from '../../src/context.ts';
import { openPage } from '../../src/page/server.ts';
import type { Person } from './helpers.ts';

/** A small stand-in for a browser: cookies, forms and the page's own refresh. No real browser is used. */

export interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

export function send(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: options.method ?? 'GET', headers: options.headers });
    request.on('error', reject);
    request.on('response', (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (part) => {
        text += part;
      });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, text }));
    });
    request.end(options.body);
  });
}

export const decoded = (text: string): string =>
  text
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
export const plain = (text: string): string =>
  decoded(text.replace(/<style>.*?<\/style>/gs, '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');

/** What a browser sends for a form that nobody has touched. */
function untouched(inside: string): URLSearchParams {
  const fields = new URLSearchParams();
  const of = (tag: string, name: string): string | null => {
    const found = new RegExp(` ${name}="([^"]*)"`).exec(tag);
    return found ? decoded(found[1]!) : null;
  };
  for (const [tag, name, text] of inside.matchAll(
    /<input[^>]*>|<textarea name="([^"]*)"[^>]*>(.*?)<\/textarea>|<select name="[^"]*">.*?<\/select>/gs,
  )) {
    const own = name ?? of(tag, 'name');
    if (own === null) continue;
    if (tag.startsWith('<textarea')) fields.set(own, decoded(text!));
    else if (tag.startsWith('<select')) {
      const options = [...tag.matchAll(/<option value="[^"]*"[^>]*>/g)].map(([option]) => option);
      const chosen = options.find((option) => / selected/.test(option)) ?? options[0];
      if (chosen) fields.set(own, of(chosen, 'value') ?? '');
    } else if (/type="checkbox"/.test(tag)) {
      // Several marks may have the same name.
      if (/ checked/.test(tag)) fields.append(own, of(tag, 'value') ?? '');
    } else if (!/type="radio"/.test(tag) || / checked/.test(tag)) fields.set(own, of(tag, 'value') ?? '');
  }
  return fields;
}

/**
 * What a page of ours may lead to. Every page of every test is held against this list, so no text of a project, an issue,
 * an assistant or a board can become a link without a test that fails.
 */
const OURS = [
  /^\/[\w-]+\/[\w/-]*$/,
  /^https:\/\/github\.com\/(?:acme|mira-maintainer)\/[\w-]+(?:\/(?:(?:issues|pull)\/\d+|fork|labels|security|releases\/new|settings\/(?:security_analysis|branches)|(?:issues|pulls)\?q=[^&]*))?$/,
  /^https:\/\/github\.com\/(?:acme|mira-maintainer)\/[\w-]+\/issues\/new\?(?:title|body)=/,
  /^https:\/\/github\.com\/settings\/(?:personal-access-tokens(?:\/new\?name=[^"]*)?|tokens)$/,
  /^https:\/\/gist\.github\.com\/$/,
  /^https:\/\/github\.com\/(?:acme|mira-maintainer)\/widgets\/compare\/main\.\.\.author:[\w./-]+$/,
  /^https:\/\/eur-lex\.europa\.eu\/(?:eli\/reg\/2024\/2847\/oj|legal-content\/EN\/TXT\/\?uri=OJ:C_202606013)$/,
  /^https:\/\/www\.enisa\.europa\.eu\/cra-srp\/$/,
  /^https:\/\/github\.com\/(?:password_reset|settings\/(?:security|sessions|keys|tokens|applications|security-log))$/,
  /^https:\/\/github\.com\/(?:acme|mira-maintainer|invitedhands|OWNER)\/[\w-]+\/(?:activity|security\/advisories\/new|settings\/(?:access|keys|hooks|actions\/runners|secrets\/actions))$/,
  /^https:\/\/github\.com\/advisories\/GHSA(?:-[0-9a-z]{4}){3}$/,
  /^https:\/\/www\.npmjs\.com\/(?:support|package\/[\w@/.~-]+)$/,
  /^https:\/\/board\.(?:test|example)\/evidence\/[\w:?=&%./-]+$/,
];
export function leadsOnlyToOurs(html: string): void {
  assert.doesNotMatch(
    html,
    /<(?:script|img|iframe|object|embed)\b/i,
    'no page of ours brings anything along',
  );
  for (const [, name, value] of html.matchAll(/\s(href|src|action|formaction|srcset|data|ping)="([^"]*)"/g)) {
    const address = decoded(value!);
    assert.ok(
      OURS.some((pattern) => pattern.test(address)),
      `a page of ours leads to ${name}="${address}"`,
    );
  }
  for (const [, address] of html.matchAll(/http-equiv="refresh" content="\d+; url=([^"]*)"/g))
    assert.match(decoded(address!), OURS[0]!);
}

export class Browser {
  html = '';
  base = '';
  readonly origin: string;
  readonly #cookies = new Map<string, string>();

  constructor(link: string) {
    this.origin = new URL(link).origin;
  }

  static async open(link: string): Promise<Browser> {
    const browser = new Browser(link);
    const first = await browser.get(new URL(link).pathname);
    assert.equal(first.status, 200, first.text);
    const next = /http-equiv="refresh" content="0; url=([^"]+)"/.exec(first.text);
    assert.ok(next, 'the link leads on by itself');
    // It can lead to one page in particular, such as the setup of a project.
    browser.base = next[1]!.replace(/[^/]*$/, '');
    assert.equal((await browser.get(next[1]!)).status, 200);
    return browser;
  }

  get text(): string {
    return plain(this.html);
  }

  cookie(path: string): string {
    return [...this.#cookies].flatMap(([at, pair]) => (path.startsWith(at) ? [pair] : [])).join('; ');
  }

  async get(path: string): Promise<Answer> {
    const answer = await send(this.origin + path, { headers: { cookie: this.cookie(path) } });
    for (const line of answer.headers['set-cookie'] ?? [])
      this.#cookies.set(/Path=([^;]+)/.exec(line)![1]!, line.split(';')[0]!);
    this.html = answer.text;
    leadsOnlyToOurs(answer.text);
    return answer;
  }

  /** The form with this button, filled in as given. With `about`, the one that also contains this. */
  form(
    label: string | RegExp,
    fields: Record<string, string> = {},
    about?: RegExp,
  ): { path: string; body: string } {
    for (const [, path, inside] of this.html.matchAll(
      /<form(?: class="[a-z]+")? method="post" action="([^"]+)">(.*?)<\/form>/gs,
    )) {
      if (about && !about.test(decoded(inside!))) continue;
      for (const [, attributes, text] of inside!.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)) {
        const shown = plain(text!);
        if (typeof label === 'string' ? shown !== label : !label.test(shown)) continue;
        const body = untouched(inside!);
        for (const [name, value] of Object.entries(fields)) body.set(name, value);
        const own = /name="([^"]+)" value="([^"]*)"/.exec(attributes!);
        if (own) body.set(own[1]!, decoded(own[2]!));
        return { path: path!, body: body.toString() };
      }
    }
    return assert.fail(`no button matches ${label}:\n${this.text}`);
  }

  post(path: string, body: string, headers: Record<string, string> = {}): Promise<Answer> {
    const type = 'application/x-www-form-urlencoded';
    const all = {
      ...{ origin: this.origin, 'sec-fetch-site': 'same-origin', 'content-type': type },
      ...{ cookie: this.cookie(path), ...headers },
    };
    return send(this.origin + path, { method: 'POST', headers: all, body });
  }

  async press(label: string | RegExp, fields: Record<string, string> = {}, about?: RegExp): Promise<Answer> {
    const { path, body } = this.form(label, fields, about);
    const answer = await this.post(path, body);
    if (answer.status !== 303) {
      this.html = answer.text;
      leadsOnlyToOurs(answer.text);
      return answer;
    }
    return this.#settled(answer.headers.location!);
  }

  /** Follows the refresh of the working page until there is something to answer. */
  async #settled(path: string): Promise<Answer> {
    let next = path;
    for (let tries = 0; ; tries++) {
      const answer = await this.get(next);
      const refresh = /http-equiv="refresh" content="\d+; url=([^"]+)"/.exec(answer.text);
      if (!refresh || tries > 200) return answer;
      next = refresh[1]!;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

/** A person who opens the link that the program printed. */
export async function visit(t: TestContext, person: Person, idleMs?: number) {
  const page = await openPage(new Context(person.deps()), idleMs);
  t.after(() => page.close());
  const link = page.freshLink();
  return { page, link, browser: await Browser.open(link) };
}
