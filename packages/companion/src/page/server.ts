import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { PRODUCT } from '@invitedhands/protocol';
import type { Context } from '../context.ts';
import type { ProjectSetup } from '../maintainer/project.ts';
import type { SplitWork } from '../maintainer/split.ts';
import { PageApp } from './app.ts';
import { isOurUser } from './caller.ts';
import { Fields } from './fields.ts';
import { CONTENT_POLICY, document, html } from './html.ts';
import { LONG_SPLIT_FORMS } from './split.ts';

/**
 * The local page. Whoever can use it can answer for the person, so it accepts only the one browser that opened the
 * one-time link: right host (against DNS rebinding), right origin and hidden value (against other websites), and a
 * cookie that scripts cannot read and other sites cannot send. Other users of this computer are refused before that.
 */

const ADDRESS = '127.0.0.1';
const IDLE_MS = 10 * 60 * 1000;
const MAX_BODY = 16 * 1024;
/** For forms with whole texts, where each character can take several places. */
const MAX_LONG_BODY = 256 * 1024;
const LONG_FORMS = [
  ...['my-project-text', 'my-project-hand', 'my-project-about', 'my-project-entry', 'ask-start', 'ask-edit'],
  'do-start',
  'cra-save',
  'cra-rules',
  ...LONG_SPLIT_FORMS,
];

/** Nobody may end up stuck, so both places that can lead here say what to type. */
export const INSTEAD = `Type "${PRODUCT.bin} help" in the terminal where the program runs: every button of the page is also a command there.`;
const PATIENT = 6;
/** Old links are only kept to say that they were replaced. */
const LINKS_KEPT = 32;

const secret = (): string => randomBytes(32).toString('base64url');
/** Compares without telling through its duration how much was right. */
function same(a: string, b: string): boolean {
  const digest = (text: string): Buffer => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export interface Page {
  /** A link that works once. A new one ends the session of the browser before it. */
  freshLink(): string;
  /** Opens a new link. When that does not work, the browser that has the page open keeps it. */
  openWith(open: (link: string) => Promise<boolean>): Promise<boolean>;
  readonly over: boolean;
  /** The person is working on something here, or an AI is. */
  readonly busy: boolean;
  /** Shows the policy of this project first. False when the page is busy. */
  showProject(setup: ProjectSetup): boolean;
  /** Shows this plan first. */
  showSplit(work: SplitWork): void;
  /** Resolves once the page is closed and running work was stopped. */
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

/** One browser. The random path keeps the cookie away from other programs that serve pages on this computer. */
interface Session {
  base: string;
  cookie: string;
  form: string;
}

class LocalPage implements Page {
  readonly closed: Promise<void>;
  over = false;
  readonly #app: PageApp;
  readonly #server: Server;
  readonly #idleMs: number;
  readonly #isOurs: (socket: Socket) => boolean;
  #origin = '';
  #token: string | null = null;
  readonly #used = new Map<string, Session>();
  #session: Session | null = null;
  #idle: NodeJS.Timeout | null = null;
  /** Where a one-time link leads. */
  #first = '';
  #done: () => void = () => undefined;

  constructor(ctx: Context, idleMs: number, isOurs: (socket: Socket) => boolean, byPerson: boolean) {
    this.#app = new PageApp(ctx, byPerson);
    this.#isOurs = isOurs;
    this.#idleMs = idleMs;
    this.closed = new Promise((resolve) => {
      this.#done = resolve;
    });
    this.#server = createServer({ maxHeaderSize: 16 * 1024, requestTimeout: 15_000 }, (request, response) => {
      this.#handle(request, response).catch(() => {
        if (!response.headersSent) this.#send(response, 500, 'Something went wrong', 'Please try again.');
        else response.destroy();
      });
    });
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, ADDRESS, resolve);
    });
    this.#origin = `http://${ADDRESS}:${(this.#server.address() as AddressInfo).port}`;
    this.#touch();
  }

  freshLink(): string {
    this.#token = secret();
    this.#session = null;
    this.#touch();
    return `${this.#origin}/${this.#token}`;
  }

  async openWith(open: (link: string) => Promise<boolean>): Promise<boolean> {
    const before = this.#session;
    const link = this.freshLink();
    const token = this.#token;
    if (await open(link)) return true;
    // Unless somebody came in by a link meanwhile, or a newer one was made.
    if (this.#session === null && this.#token === token) {
      this.#token = null;
      this.#session = before;
    }
    return false;
  }

  #touch(): void {
    if (this.#idle) clearTimeout(this.#idle);
    // Reading a long policy takes time, and closing the page would lose the answers.
    const { project, split, own } = this.#app;
    const wait = this.#idleMs * (project.busy || split.busy || own?.busy ? PATIENT : 1);
    if (!this.over) this.#idle = setTimeout(() => void this.close(), wait);
  }

  get busy(): boolean {
    const { project, split, own } = this.#app;
    return !this.over && (project.busy || split.busy || own?.busy === true);
  }

  showProject(setup: ProjectSetup): boolean {
    if (this.busy) return false;
    this.#app.project.open(setup);
    this.#first = 'my-project';
    return true;
  }

  showSplit(work: SplitWork): void {
    this.#app.split.open(work);
    this.#first = 'split';
  }

  async close(): Promise<void> {
    if (!this.over) {
      this.over = true;
      if (this.#idle) clearTimeout(this.#idle);
      await this.#app.stop();
      this.#server.close(() => this.#done());
      this.#server.closeIdleConnections();
      setTimeout(() => this.#server.closeAllConnections(), 1000).unref();
    }
    await this.closed;
  }

  #headers(response: ServerResponse): void {
    response.setHeader('Content-Security-Policy', CONTENT_POLICY);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    // Not `no-referrer`: browsers then hide the origin of our own forms as well.
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Connection', 'close');
  }

  #send(response: ServerResponse, status: number, title: string, text: string): void {
    this.#headers(response);
    response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(document({ title, body: html`<p>${text}</p>`, base: null }));
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { method, url = '/' } = request;
    if (this.over || `http://${request.headers.host}` !== this.#origin) {
      this.#send(response, 421, 'Wrong address', 'This page answers only at its own address.');
      return;
    }
    if (!this.#isOurs(request.socket)) {
      this.#send(
        response,
        403,
        'Not for this user',
        `This page belongs to another user of this computer, or it cannot be seen that you are the same one, for example from a Windows browser while the program runs in WSL. ${INSTEAD}`,
      );
      return;
    }
    if (method !== 'GET' && method !== 'POST') {
      this.#send(response, 405, 'Not possible', 'This page knows only links and buttons.');
      return;
    }
    const path = url.split('?')[0]!;
    if (method === 'GET' && this.#exchange(path.slice(1), request, response)) return;
    const session = this.#session;
    if (!session || !path.startsWith(session.base) || !this.#knows(request, session)) {
      this.#send(
        response,
        403,
        'Not open here',
        'Open this page again from your assistant or with the command.',
      );
      return;
    }
    this.#touch();
    const view = path.slice(session.base.length);
    const place = { base: session.base, form: session.form };
    if (method === 'GET') {
      const shell = await this.#app.show(view, place);
      this.#headers(response);
      response.writeHead(shell ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(
        document(
          shell ?? { title: 'Not found', body: html`<p>There is no such page.</p>`, base: session.base },
        ),
      );
      return;
    }
    const most = LONG_FORMS.includes(view) ? MAX_LONG_BODY : MAX_BODY;
    const fields = this.#fromOurForm(request) ? await this.#body(request, most) : null;
    // A new link can have ended the session while the form arrived.
    if (session !== this.#session || !fields || !same(fields.get('form') ?? '', session.form)) {
      this.#send(
        response,
        403,
        'Refused',
        'This did not come from a button on this page. Nothing was changed.',
      );
      return;
    }
    const after = await this.#app.act(view, fields);
    // What was pressed may have changed how long the page may stay open.
    this.#touch();
    if (after === 'close') {
      this.#send(response, 200, 'Closed', 'You can close this window.');
      void this.close();
      return;
    }
    this.#headers(response);
    response.writeHead(303, { Location: `${session.base}${after}` });
    response.end();
  }

  /** Turns a one-time link into a session. True when the request was about such a link. */
  #exchange(token: string, request: IncomingMessage, response: ServerResponse): boolean {
    if (this.#token !== null && same(token, this.#token)) {
      this.#token = null;
      const session = { base: `/${randomBytes(16).toString('hex')}/`, cookie: secret(), form: secret() };
      this.#session = session;
      this.#used.set(token, session);
      for (const old of [...this.#used.keys()].slice(0, -LINKS_KEPT)) this.#used.delete(old);
      this.#touch();
      // Also for the link itself, so that a reload in the same browser can be told apart from somebody else's visit.
      response.setHeader(
        'Set-Cookie',
        [session.base, `/${token}`].map(
          (at) => `page=${session.cookie}; Path=${at}; HttpOnly; SameSite=Strict`,
        ),
      );
      this.#enter(response, session);
      return true;
    }
    const before = this.#used.get(token);
    if (!before) return false;
    if (before === this.#session && this.#knows(request, before)) {
      this.#enter(response, before);
      return true;
    }
    // A newer link replaced this one. It opens nothing any more, and what goes on since then is not touched.
    if (before !== this.#session) {
      this.#send(
        response,
        403,
        'This link was replaced',
        'A newer link took its place. Open the page again from your assistant or with the command.',
      );
      return true;
    }
    // Somebody else had the link, before or after the person. Either way nothing may go on.
    this.#send(
      response,
      403,
      'This link was already used',
      'It works only once. To be safe, the page was closed and nothing is running. Open it again from your assistant or with the command.',
    );
    void this.close();
    return true;
  }

  /** A page that leads on, instead of a redirect: a cookie is not sent when another program started the chain. */
  #enter(response: ServerResponse, { base }: Session): void {
    this.#headers(response);
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const to = base + this.#first;
    const body = html`<p><a href="${to}">Continue</a></p>`;
    response.end(document({ title: 'Opening', body, base: null, refresh: { seconds: 0, to } }));
  }

  #knows(request: IncomingMessage, session: Session): boolean {
    const pairs = (request.headers.cookie ?? '').split(';').map((pair) => pair.trim());
    const cookie = pairs.find((pair) => pair.startsWith('page='));
    return cookie !== undefined && same(cookie.slice('page='.length), session.cookie);
  }

  #fromOurForm({ headers }: IncomingMessage): boolean {
    const site = headers['sec-fetch-site'];
    return (
      headers.origin === this.#origin &&
      (site === undefined || site === 'same-origin') &&
      headers['content-type'] === 'application/x-www-form-urlencoded'
    );
  }

  async #body(request: IncomingMessage, most: number): Promise<Fields | null> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of request as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > most) return null;
      parts.push(part);
    }
    return new Fields(Buffer.concat(parts).toString('utf8'));
  }
}

/** `byPerson`: somebody started it with a command. Without that the page never asks for a secret. */
export async function openPage(
  ctx: Context,
  idleMs = IDLE_MS,
  isOurs = isOurUser,
  byPerson = false,
): Promise<Page> {
  const page = new LocalPage(ctx, idleMs, isOurs, byPerson);
  await page.listen();
  return page;
}
